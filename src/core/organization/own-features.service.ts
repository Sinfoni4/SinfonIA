import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import {
  getModule,
  isSectorFeature,
  sectorFeature,
  sectorFeatureApplies,
  sectorFeaturesOf,
  type SectorChannel,
} from '../../modules/registry.js';
import { FEATURE_LABELS, FEATURES, isFeature, type Feature } from '../features/features.js';
import { NETWORK_TYPES } from '../network/network.service.js';
import { recordUsage } from '../usage/usage.service.js';

import {
  featureLabel,
  lastFeatureChanges,
  lockOrganization,
  type FeatureChange,
} from './feature-changes.js';

import type { OrganizationType, PrismaClient } from '@prisma/client';

/**
 * M10b-2 (docs/mobile/PIANO_M10B.md, choices 4a and 7a): the administrator of an organization
 * turns its functions on and off, among those the platform allows: the functions of its sector
 * made available to it (`available_features`), the common ones not locked (`locked_features`).
 * Turning off is always possible for a function of the sector; no data is ever deleted.
 *
 * Who may change what is all that is decided here: what is on stays in the same lists as before,
 * read by the same checks on every channel.
 */

export class OwnFeatureError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403,
    readonly code: string,
  ) {
    super(message);
    this.name = 'OwnFeatureError';
  }
}

export type OwnCommonFeature = {
  id: Feature;
  label: string;
  on: boolean;
  /** Only the platform turns it on and off. */
  locked: boolean;
  lastChange: FeatureChange | null;
};

export type OwnSectorFeature = {
  id: string;
  label: string;
  description: string;
  /** Built, or still «in preparazione» (turned on by the platform only). */
  ready: boolean;
  /** The platform lets this organization turn it on. */
  available: boolean;
  dashboard: boolean;
  miniApp: boolean;
  lastChange: FeatureChange | null;
};

export type OwnFeatures = {
  sector: { module: string; label: string };
  common: OwnCommonFeature[];
  features: OwnSectorFeature[];
};

const SELECT = {
  type: true,
  module: true,
  disabledFeatures: true,
  lockedFeatures: true,
  enabledFeatures: true,
  miniAppFeatures: true,
  availableFeatures: true,
} as const;

/** The statistics of a network mean nothing to the organizations that are not one. */
function commonFor(type: OrganizationType): Feature[] {
  return FEATURES.filter((f) => f !== 'network_stats' || NETWORK_TYPES.includes(type));
}

export async function getOwnFeatures(prisma: PrismaClient, orgId: string): Promise<OwnFeatures> {
  const org = await prisma.tenant.findUnique({ where: { id: orgId }, select: SELECT });
  if (!org) throw new NotFoundError('Organization not found');
  const changes = (await lastFeatureChanges(prisma, [orgId])).get(orgId);
  return {
    sector: { module: org.module, label: getModule(org.module).label },
    common: commonFor(org.type).map((id) => ({
      id,
      label: FEATURE_LABELS[id],
      on: !org.disabledFeatures.includes(id),
      locked: org.lockedFeatures.includes(id),
      lastChange: changes?.get(id) ?? null,
    })),
    features: sectorFeaturesOf(org.module).map((f) => ({
      id: f.id,
      label: f.label,
      description: f.description,
      ready: f.ready,
      available: org.availableFeatures.includes(f.id),
      dashboard: org.enabledFeatures.includes(f.id),
      miniApp: org.miniAppFeatures.includes(f.id),
      lastChange: changes?.get(f.id) ?? null,
    })),
  };
}

export async function setOwnFeature(
  prisma: PrismaClient,
  input: {
    orgId: string;
    userId: string;
    feature: string;
    enabled: boolean;
    /** Functions of a sector only: where. */
    channel?: SectorChannel;
  },
  now = new Date(),
): Promise<OwnFeatures> {
  const { orgId, userId, feature, enabled, channel } = input;
  if (!isFeature(feature) && !isSectorFeature(feature)) {
    throw new NotFoundError('Feature not found');
  }
  if (isFeature(feature) === (channel !== undefined)) {
    throw new OwnFeatureError(
      isFeature(feature)
        ? 'Le funzioni comuni valgono ovunque: il canale si sceglie solo per quelle di settore'
        : 'Scegli dove: dashboard o telefono',
      400,
      'FEATURE_CHANNEL_INVALID',
    );
  }
  await withTransaction(prisma, async (tx) => {
    await lockOrganization(tx, orgId);
    const org = await tx.tenant.findUnique({ where: { id: orgId }, select: SELECT });
    if (!org) throw new NotFoundError('Organization not found');
    const without = (list: readonly string[]) => list.filter((f) => f !== feature);
    let data:
      | { disabledFeatures: string[] }
      | { enabledFeatures: string[] }
      | { miniAppFeatures: string[] };
    let was: boolean;
    if (isFeature(feature)) {
      if (!commonFor(org.type).includes(feature)) throw new NotFoundError('Feature not found');
      if (org.lockedFeatures.includes(feature)) {
        throw new OwnFeatureError(
          'Questa funzione la gestisce la piattaforma: chiedi a chi la amministra',
          403,
          'FEATURE_LOCKED',
        );
      }
      was = !org.disabledFeatures.includes(feature);
      // Stored the other way round: the list of those turned off.
      const rest = without(org.disabledFeatures);
      data = { disabledFeatures: enabled ? rest : [...rest, feature] };
    } else {
      if (!sectorFeatureApplies(feature, org.module)) {
        throw new OwnFeatureError(
          'Questo modulo non è del settore della tua organizzazione',
          400,
          'FEATURE_NOT_IN_SECTOR',
        );
      }
      if (enabled && !org.availableFeatures.includes(feature)) {
        throw new OwnFeatureError(
          'Questo modulo non è disponibile per la tua organizzazione: chiedi alla piattaforma',
          403,
          'FEATURE_NOT_AVAILABLE',
        );
      }
      if (enabled && !sectorFeature(feature)!.ready) {
        throw new OwnFeatureError(
          'Questo modulo è ancora in preparazione: lo attiva solo la piattaforma',
          400,
          'FEATURE_NOT_READY',
        );
      }
      const current = channel === 'miniapp' ? org.miniAppFeatures : org.enabledFeatures;
      was = current.includes(feature);
      const next = enabled ? [...without(current), feature] : without(current);
      data = channel === 'miniapp' ? { miniAppFeatures: next } : { enabledFeatures: next };
    }
    if (was === enabled) return;
    await tx.tenant.update({ where: { id: orgId }, data });
    await new AuditService(tx).logEvent({
      tenantId: orgId,
      userId,
      eventType: 'OWN_FEATURE_CHANGED',
      payload: {
        feature,
        name: featureLabel(feature),
        ...(channel ? { channel } : {}),
        action: enabled ? 'enabled' : 'disabled',
      },
    });
    // Fase 2E-2: turning a function on counts as an activation (turning it off does not).
    if (enabled) {
      await recordUsage(tx, [
        {
          key: `activation:${orgId}:feature:${feature}${channel === 'miniapp' ? ':miniapp' : ''}:${now.getTime()}`,
          tenantId: orgId,
          userId,
          kind: 'MODULE_ACTIVATED',
        },
      ]);
    }
  });
  return getOwnFeatures(prisma, orgId);
}
