import { sectorFeature } from '../../modules/registry.js';
import { FEATURE_LABELS, isFeature } from '../features/features.js';

import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';

/**
 * M10b-2 (docs/mobile/PIANO_M10B.md, choice 6a): the platform, the network or CAA that follows a
 * company and the company's own administrator all switch the same functions, and the last change
 * wins. Here: the lock that keeps two of them from overwriting each other, and who changed each
 * function last, read from the activity log.
 */

/** The label of a function, common or of a sector. */
export function featureLabel(id: string): string {
  return isFeature(id) ? FEATURE_LABELS[id] : (sectorFeature(id)?.label ?? id);
}

/**
 * Holds the row of an organization until the end of the transaction: its lists of functions are
 * read, changed and written whole, so two changes at once would lose one.
 */
export async function lockOrganization(tx: PrismaTx, orgId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM tenant WHERE id = ${orgId}::uuid FOR UPDATE`;
}

export type FeatureChange = {
  at: Date;
  by: 'platform' | 'network' | 'caa' | 'organization';
  /** The network or CAA, or the person of the organization (their email). */
  name: string | null;
};

/** The events that switch a function, as written in the activity of the organization. */
const EVENTS = [
  'ORGANIZATION_FEATURE_CHANGED',
  'ORGANIZATION_MODULES_CHANGED',
  'MEMBER_FEATURE_CHANGED',
  'OWN_FEATURE_CHANGED',
];

const PLACEHOLDER_EMAIL = /@local\.invalid$/i;

/**
 * Who switched each function last, for each organization: organization → function → change.
 * Changes made before M10b-2 may lack the function they were about: then nothing is said.
 */
export async function lastFeatureChanges(
  db: PrismaLike,
  orgIds: readonly string[],
): Promise<Map<string, Map<string, FeatureChange>>> {
  const result = new Map<string, Map<string, FeatureChange>>();
  if (orgIds.length === 0) return result;
  const rows = await db.auditLog.findMany({
    where: { tenantId: { in: [...orgIds] }, eventType: { in: EVENTS } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      tenantId: true,
      eventType: true,
      payload: true,
      createdAt: true,
      user: { select: { email: true } },
    },
  });
  for (const row of rows) {
    const payload = (row.payload ?? {}) as Record<string, unknown>;
    const features = Array.isArray(payload.features) ? payload.features : [payload.feature];
    let change: FeatureChange;
    if (row.eventType === 'OWN_FEATURE_CHANGED') {
      const email = row.user?.email ?? null;
      change = {
        at: row.createdAt,
        by: 'organization',
        name: email && !PLACEHOLDER_EMAIL.test(email) ? email : null,
      };
    } else if (row.eventType === 'MEMBER_FEATURE_CHANGED') {
      change = {
        at: row.createdAt,
        by: payload.by === 'caa' ? 'caa' : 'network',
        name: typeof payload.organization === 'string' ? payload.organization : null,
      };
    } else {
      change = { at: row.createdAt, by: 'platform', name: null };
    }
    const own = result.get(row.tenantId) ?? new Map<string, FeatureChange>();
    result.set(row.tenantId, own);
    for (const f of features) {
      if (typeof f === 'string' && !own.has(f)) own.set(f, change);
    }
  }
  return result;
}
