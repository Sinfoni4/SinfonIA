import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import {
  catalogOf,
  getModule,
  isModuleId,
  isSectorFeature,
  sectorFeature,
  sectorFeatureApplies,
  sectorFeaturesOf,
  type ComplianceState,
  type SectorChannel,
  type TechnicalState,
} from '../../modules/registry.js';
import { lastFeatureChanges, lockOrganization } from '../organization/feature-changes.js';
import { recordUsage } from '../usage/usage.service.js';

import { NETWORK_TYPES, NetworkError } from './network.service.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { PrismaClient } from '@prisma/client';

/**
 * Fase MOD-1: the modules of the companies a network or a CAA follows, and switching their
 * functions on or off directly (approved by the owner, 18/12/2026: no confirmation by the
 * company).
 *
 * The companies are those of an active membership (a network, MF9) or of an active delegation
 * given to the CAA as an organization (MF8). Only the sector, the name and which functions are on
 * leave the server: never data of the companies. Each change is written in the activity of the
 * company (by the network or CAA) and of the network or CAA (with the person), and turning a function on counts as an
 * activation (Fase 2E-2), done by the network or the CAA.
 */

export type ManagerKind = 'network' | 'caa';

type ManagedCompany = {
  orgId: string;
  name: string;
  module: string;
  enabledFeatures: string[];
  miniAppFeatures: string[];
  availableFeatures: string[];
};

export type MemberFeatureView = {
  id: string;
  label: string;
  description: string;
  /** Built, or still «in preparazione» (not switched on from here). */
  ready: boolean;
  /** The companies with it on in the dashboard and in the Mini App (their ids). */
  dashboard: string[];
  miniApp: string[];
  /** M10b-2: who switched it last, by company (its id); absent when nobody did, or not known. */
  lastChanges: Record<string, MemberFeatureChange>;
};

/**
 * M10b-2: who switched a function of a company last, as the network or CAA sees it: itself, the
 * company (never the person), the platform, or another network or CAA (never its name).
 */
export type MemberFeatureChange = {
  at: Date;
  by: 'self' | 'company' | 'platform' | 'other';
};

export type MemberModuleView = {
  code: string;
  title: string;
  description: string;
  technical: TechnicalState;
  compliance: ComplianceState;
  features: MemberFeatureView[];
  /** Companies with at least one of its functions on somewhere. */
  companiesOn: number;
};

export type MemberSectorView = {
  module: string;
  label: string;
  /** The edition of the catalog, when the sector has one. */
  edition: string | null;
  companies: Array<{ orgId: string; name: string }>;
  /** The modules of the catalog (empty when the sector has no catalog). */
  modules: MemberModuleView[];
  /** Functions of the sector outside the modules of the catalog. */
  extraFeatures: MemberFeatureView[];
};

export type MemberModulesView = {
  kind: ManagerKind;
  /** All the companies followed, of every sector. */
  companies: number;
  sectors: MemberSectorView[];
};

/** A network (or consortium, association) or a CAA: the organizations that follow companies. */
export async function requireManager(
  db: PrismaLike,
  orgId: string,
): Promise<{ id: string; name: string; kind: ManagerKind }> {
  const org = await db.tenant.findUnique({
    where: { id: orgId },
    select: { id: true, name: true, type: true },
  });
  if (!org) throw new NotFoundError('Organization not found');
  if (org.type === 'CAA') return { id: org.id, name: org.name, kind: 'caa' };
  if (NETWORK_TYPES.includes(org.type)) return { id: org.id, name: org.name, kind: 'network' };
  throw new NetworkError(
    'Funzione disponibile solo per reti, consorzi, associazioni e CAA',
    403,
    'NOT_A_NETWORK',
  );
}

const COMPANY_SELECT = {
  id: true,
  name: true,
  module: true,
  enabledFeatures: true,
  miniAppFeatures: true,
  availableFeatures: true,
} as const;

/** The active companies followed now: active members, or companies delegating the CAA. */
async function managedCompanies(
  db: PrismaLike,
  manager: { id: string; kind: ManagerKind },
  now: Date,
): Promise<ManagedCompany[]> {
  type Row = {
    id: string;
    name: string;
    module: string;
    enabledFeatures: string[];
    miniAppFeatures: string[];
    availableFeatures: string[];
  };
  let rows: Row[];
  if (manager.kind === 'network') {
    const relations = await db.organizationRelation.findMany({
      where: {
        parentOrgId: manager.id,
        relationType: 'MEMBER_OF',
        status: 'ACTIVE',
        child: { status: 'ACTIVE' },
      },
      select: { child: { select: COMPANY_SELECT } },
    });
    rows = relations.map((r) => r.child);
  } else {
    const grants = await db.accessGrant.findMany({
      where: {
        granteeOrgId: manager.id,
        status: 'ACTIVE',
        validFrom: { lte: now },
        validUntil: { gt: now },
        grantor: { status: 'ACTIVE', NOT: { disabledFeatures: { has: 'delegations' } } },
      },
      select: { grantor: { select: COMPANY_SELECT } },
    });
    rows = grants.map((g) => g.grantor);
  }
  const byId = new Map<string, ManagedCompany>();
  for (const r of rows) {
    byId.set(r.id, {
      orgId: r.id,
      name: r.name,
      module: r.module,
      enabledFeatures: r.enabledFeatures,
      miniAppFeatures: r.miniAppFeatures,
      availableFeatures: r.availableFeatures,
    });
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'it'));
}

type LastChange = (orgId: string, feature: string) => MemberFeatureChange | undefined;

function featureView(
  id: string,
  companies: readonly ManagedCompany[],
  lastChange: LastChange,
): MemberFeatureView {
  const f = sectorFeature(id);
  return {
    id,
    label: f?.label ?? id,
    description: f?.description ?? '',
    ready: f?.ready ?? false,
    dashboard: companies.filter((c) => c.enabledFeatures.includes(id)).map((c) => c.orgId),
    miniApp: companies.filter((c) => c.miniAppFeatures.includes(id)).map((c) => c.orgId),
    lastChanges: Object.fromEntries(
      companies.flatMap((c) => {
        const change = lastChange(c.orgId, id);
        return change ? [[c.orgId, change]] : [];
      }),
    ),
  };
}

function sectorView(
  module: string,
  companies: readonly ManagedCompany[],
  lastChange: LastChange,
): MemberSectorView {
  const catalog = catalogOf(module);
  const modules: MemberModuleView[] = (catalog?.modules ?? []).map((m) => {
    const features = m.features.map((id) => featureView(id, companies, lastChange));
    const on = new Set(features.flatMap((f) => [...f.dashboard, ...f.miniApp]));
    return {
      code: m.code,
      title: m.title,
      description: m.description,
      technical: m.technical,
      compliance: m.compliance,
      features,
      companiesOn: on.size,
    };
  });
  // Every function of the sector outside the modules of the catalog (e.g. «Terreni»), so that
  // none is left out of the page.
  const inModules = new Set((catalog?.modules ?? []).flatMap((m) => m.features));
  const extra = sectorFeaturesOf(module)
    .map((f) => f.id)
    .filter((id) => !inModules.has(id));
  return {
    module,
    label: getModule(module).label,
    edition: catalog?.edition ?? null,
    companies: companies.map((c) => ({ orgId: c.orgId, name: c.name })),
    modules,
    extraFeatures: extra.map((id) => featureView(id, companies, lastChange)),
  };
}

/**
 * The modules of the companies followed, sector by sector: for each function, which companies
 * have it on. Sectors without functions of their own (generic) are left out.
 */
export async function listMemberModules(
  prisma: PrismaClient,
  managerOrgId: string,
  now = new Date(),
): Promise<MemberModulesView> {
  const manager = await requireManager(prisma, managerOrgId);
  const companies = await managedCompanies(prisma, manager, now);
  const changes = await lastFeatureChanges(
    prisma,
    companies.map((c) => c.orgId),
  );
  const lastChange: LastChange = (orgId, feature) => {
    const change = changes.get(orgId)?.get(feature);
    if (!change) return undefined;
    if (change.by === 'platform') return { at: change.at, by: 'platform' };
    if (change.by === 'organization') return { at: change.at, by: 'company' };
    return { at: change.at, by: change.name === manager.name ? 'self' : 'other' };
  };
  const sectors = [...new Set(companies.map((c) => c.module))]
    .filter((m) => isModuleId(m) && sectorFeaturesOf(m).length > 0)
    .sort()
    .map((m) =>
      sectorView(
        m,
        companies.filter((c) => c.module === m),
        lastChange,
      ),
    );
  return { kind: manager.kind, companies: companies.length, sectors };
}

/**
 * Switches one function of a sector on or off for a company followed, in the dashboard or in the
 * Mini App. A function still «in preparazione» is not switched on from here (the platform does it
 * from the console); switching off is always allowed.
 */
export async function setMemberFeature(
  prisma: PrismaClient,
  input: {
    managerOrgId: string;
    actorUserId: string;
    companyOrgId: string;
    feature: string;
    channel: SectorChannel;
    enabled: boolean;
  },
  now = new Date(),
): Promise<{ dashboard: boolean; miniApp: boolean }> {
  const { feature, channel, enabled } = input;
  if (!isSectorFeature(feature)) throw new NotFoundError('Feature not found');
  return withTransaction(prisma, async (tx) => {
    await lockOrganization(tx, input.companyOrgId);
    const manager = await requireManager(tx, input.managerOrgId);
    const company = (await managedCompanies(tx, manager, now)).find(
      (c) => c.orgId === input.companyOrgId,
    );
    if (!company) {
      throw new NetworkError(
        manager.kind === 'network'
          ? "L'azienda non è un'aderente attiva della rete"
          : "L'azienda non ha una delega attiva verso il CAA",
        403,
        'NOT_A_MANAGED_COMPANY',
      );
    }
    const definition = sectorFeature(feature)!;
    if (enabled && !sectorFeatureApplies(feature, company.module)) {
      throw new NetworkError(
        "Questa funzione non è del settore dell'azienda",
        400,
        'FEATURE_NOT_IN_SECTOR',
      );
    }
    if (enabled && !definition.ready) {
      throw new NetworkError(
        'Questa funzione è ancora in preparazione: la attiva solo la piattaforma',
        400,
        'FEATURE_NOT_READY',
      );
    }
    const toggle = (list: string[]) => {
      const rest = list.filter((f) => f !== feature);
      return enabled ? [...rest, feature] : rest;
    };
    const enabledFeatures =
      channel === 'dashboard' ? toggle(company.enabledFeatures) : company.enabledFeatures;
    const miniAppFeatures =
      channel === 'miniapp' ? toggle(company.miniAppFeatures) : company.miniAppFeatures;
    const was = (
      channel === 'dashboard' ? company.enabledFeatures : company.miniAppFeatures
    ).includes(feature);
    if (was !== enabled) {
      await tx.tenant.update({
        where: { id: company.orgId },
        data: {
          enabledFeatures,
          miniAppFeatures,
          // M10b-2: a function turned on by the network or CAA is the company's to manage too.
          ...(enabled && !company.availableFeatures.includes(feature)
            ? { availableFeatures: [...company.availableFeatures, feature] }
            : {}),
        },
      });
      const audit = new AuditService(tx);
      const details = {
        feature,
        name: definition.label,
        channel,
        action: enabled ? 'enabled' : 'disabled',
      };
      // The company sees which network or CAA did it; the person is not one of its members.
      await audit.logEvent({
        tenantId: company.orgId,
        userId: null,
        eventType: 'MEMBER_FEATURE_CHANGED',
        payload: { ...details, organization: manager.name, by: manager.kind },
      });
      await audit.logEvent({
        tenantId: manager.id,
        userId: input.actorUserId,
        eventType: 'MEMBER_COMPANY_FEATURE_CHANGED',
        payload: { ...details, organization: company.name },
      });
      // Fase 2E-2: turning a function on counts as an activation, done by the network or CAA.
      if (enabled) {
        await recordUsage(tx, [
          {
            key: `activation:${company.orgId}:feature:${feature}${channel === 'miniapp' ? ':miniapp' : ''}:${now.getTime()}`,
            tenantId: company.orgId,
            actorOrgId: manager.id,
            userId: input.actorUserId,
            kind: 'MODULE_ACTIVATED',
          },
        ]);
      }
    }
    return {
      dashboard: enabledFeatures.includes(feature),
      miniApp: miniAppFeatures.includes(feature),
    };
  });
}
