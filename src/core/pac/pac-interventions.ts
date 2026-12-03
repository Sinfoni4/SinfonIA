import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { sectorFeatureApplies } from '../../modules/registry.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { PacInterventionType, Prisma, PrismaClient } from '@prisma/client';

/**
 * Fase 5A (PAC-02): the interventions of the CAP, as data, never in the code.
 *
 * - The platform keeps the catalog from the console: code, name, type, the campaigns it applies
 *   to and the link to its official source. Every entry starts «non verificato»; only the
 *   platform verifies it, and any change makes it unverified again.
 * - A company may add an intervention of its own when the catalog lacks it: always unverified
 *   (the database refuses otherwise), seen only by that company.
 * - Nothing here says whether a company is entitled to an intervention: that is for the rules of
 *   Fase 5B, validated by a named person.
 */

export const PAC_FEATURE = 'pac_campaign';

export const PAC_INTERVENTION_TYPES: readonly PacInterventionType[] = [
  'DIRECT_PAYMENT',
  'ECOSCHEME',
  'RURAL_DEVELOPMENT',
  'OTHER',
];

export const PAC_INTERVENTION_TYPE_LABELS: Record<PacInterventionType, string> = {
  DIRECT_PAYMENT: 'Pagamento diretto',
  ECOSCHEME: 'Ecoschema',
  RURAL_DEVELOPMENT: 'Sviluppo rurale',
  OTHER: 'Altro',
};

const MAX_CODE = 40;
const MAX_NAME = 200;
const MAX_URL = 500;
const MAX_NOTES = 1000;
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

export class PacError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404 | 409 = 400,
    readonly code = 'PAC_INVALID',
  ) {
    super(message);
    this.name = 'PacError';
  }
}

/** «Campagne PAC» must be on for the organization (from the console), in an agricultural sector. */
export async function requirePac(db: PrismaLike, orgId: string): Promise<void> {
  const org = await db.tenant.findUnique({
    where: { id: orgId },
    select: { module: true, enabledFeatures: true },
  });
  if (!org) throw new NotFoundError('Organization not found');
  if (
    !org.enabledFeatures.includes(PAC_FEATURE) ||
    !sectorFeatureApplies(PAC_FEATURE, org.module ?? '')
  ) {
    throw new PacError(
      'La funzione «Campagne PAC» non è attiva per questa azienda',
      403,
      'PAC_OFF',
    );
  }
}

export type InterventionInput = {
  code: string;
  name: string;
  type: PacInterventionType;
  fromYear?: number | null;
  toYear?: number | null;
  sourceUrl?: string | null;
  notes?: string | null;
};

export type InterventionView = {
  id: string;
  code: string;
  name: string;
  type: PacInterventionType;
  typeLabel: string;
  fromYear: number | null;
  toYear: number | null;
  sourceUrl: string | null;
  notes: string | null;
  verified: boolean;
  /** Written by the company itself (never verified). */
  own: boolean;
  archivedAt: Date | null;
};

function text(value: string | null | undefined, label: string, max: number): string | null {
  const clean = (value ?? '').trim().replace(/\s+/g, ' ');
  if (clean.length > max) throw new PacError(`${label}: al massimo ${max} caratteri`);
  return clean || null;
}

function year(value: number | null | undefined, label: string): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || value < MIN_YEAR || value > MAX_YEAR) {
    throw new PacError(`${label}: un anno, per esempio 2027`);
  }
  return value;
}

/** The values of an intervention as stored. */
export function cleanIntervention(input: InterventionInput) {
  const code = text(input.code, 'Codice', MAX_CODE);
  const name = text(input.name, 'Nome', MAX_NAME);
  if (!code) throw new PacError('Codice: obbligatorio');
  if (!name) throw new PacError('Nome: obbligatorio');
  if (!PAC_INTERVENTION_TYPES.includes(input.type)) throw new PacError('Tipo non valido');
  const fromYear = year(input.fromYear, 'Dalla campagna');
  const toYear = year(input.toYear, 'Alla campagna');
  if (fromYear !== null && toYear !== null && toYear < fromYear) {
    throw new PacError('L’ultima campagna non può essere prima della prima');
  }
  const sourceUrl = text(input.sourceUrl, 'Fonte', MAX_URL);
  if (sourceUrl && !/^https?:\/\/[^\s]+$/i.test(sourceUrl)) {
    throw new PacError('Fonte: un indirizzo web che inizia con https://');
  }
  const notes = (input.notes ?? '').trim();
  if (notes.length > MAX_NOTES) throw new PacError(`Note: al massimo ${MAX_NOTES} caratteri`);
  return { code, name, type: input.type, fromYear, toYear, sourceUrl, notes: notes || null };
}

type InterventionRow = Prisma.PacInterventionGetPayload<object>;

export function interventionView(row: InterventionRow): InterventionView {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    type: row.type,
    typeLabel: PAC_INTERVENTION_TYPE_LABELS[row.type],
    fromYear: row.fromYear,
    toYear: row.toYear,
    sourceUrl: row.sourceUrl,
    notes: row.notes,
    verified: row.verification === 'VERIFIED',
    own: row.orgId !== null,
    archivedAt: row.archivedAt,
  };
}

/** Whether an intervention applies to the campaign of a year (open ends apply). */
export function appliesTo(i: { fromYear: number | null; toYear: number | null }, y: number) {
  return (i.fromYear === null || i.fromYear <= y) && (i.toYear === null || i.toYear >= y);
}

/** What a company sees: the catalog of the platform and its own, not archived. */
export function companyInterventionsWhere(orgId: string): Prisma.PacInterventionWhereInput {
  return { archivedAt: null, OR: [{ orgId: null }, { orgId }] };
}

/** The interventions a company may choose, for a year when given, verified first. */
export async function interventionChoices(
  db: PrismaLike,
  orgId: string,
  query: { year?: number; q?: string } = {},
): Promise<InterventionView[]> {
  const q = (query.q ?? '').trim();
  const rows = await db.pacIntervention.findMany({
    where: {
      AND: [
        companyInterventionsWhere(orgId),
        q
          ? {
              OR: [
                { code: { contains: q, mode: 'insensitive' } },
                { name: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {},
      ],
    },
    orderBy: [{ verification: 'desc' }, { code: 'asc' }],
    take: 500,
  });
  return rows
    .filter((r) => query.year === undefined || appliesTo(r, query.year))
    .map(interventionView);
}

type Who = { orgId: string; userId: string; actorOrgId?: string };

/** A company writes an intervention the catalog lacks: unverified, seen only by itself. */
export async function createCompanyIntervention(
  prisma: PrismaClient,
  actor: Who,
  input: InterventionInput,
): Promise<InterventionView> {
  const values = cleanIntervention(input);
  return withTransaction(prisma, async (tx) => {
    const row = await tx.pacIntervention.create({
      data: { ...values, orgId: actor.orgId, createdBy: actor.userId },
    });
    await new AuditService(tx).logEvent({
      tenantId: actor.orgId,
      userId: actor.userId,
      eventType: 'PAC_INTERVENTION_CREATED',
      payload: {
        interventionId: row.id,
        code: row.code,
        ...(actor.actorOrgId ? { byDelegation: true } : {}),
      },
    });
    return interventionView(row);
  });
}

// --- the platform --------------------------------------------------------------------------------

/** The catalog of the platform, archived ones too when asked. */
export async function listPlatformInterventions(
  db: PrismaLike,
  query: { archived?: boolean } = {},
): Promise<InterventionView[]> {
  const rows = await db.pacIntervention.findMany({
    where: { orgId: null, archivedAt: query.archived ? { not: null } : null },
    orderBy: [{ code: 'asc' }],
  });
  return rows.map(interventionView);
}

export async function createPlatformIntervention(
  db: PrismaLike,
  who: { userId: string },
  input: InterventionInput,
): Promise<InterventionView> {
  const row = await db.pacIntervention.create({
    data: { ...cleanIntervention(input), orgId: null, createdBy: who.userId },
  });
  return interventionView(row);
}

async function platformRow(db: PrismaLike, id: string) {
  const row = await db.pacIntervention.findFirst({ where: { id, orgId: null } });
  if (!row) throw new NotFoundError('Intervention not found');
  return row;
}

/** Any change makes the entry unverified again: it must be checked once more. */
export async function updatePlatformIntervention(
  db: PrismaLike,
  id: string,
  input: InterventionInput,
): Promise<InterventionView> {
  await platformRow(db, id);
  const row = await db.pacIntervention.update({
    where: { id },
    data: {
      ...cleanIntervention(input),
      verification: 'UNVERIFIED',
      verifiedAt: null,
      verifiedBy: null,
    },
  });
  return interventionView(row);
}

export async function archivePlatformIntervention(
  db: PrismaLike,
  id: string,
): Promise<InterventionView> {
  const before = await platformRow(db, id);
  if (before.archivedAt) return interventionView(before);
  const row = await db.pacIntervention.update({
    where: { id },
    data: { archivedAt: new Date() },
  });
  return interventionView(row);
}

/** The platform marks entries verified (after checking them against their source). */
export async function verifyPlatformInterventions(
  db: PrismaLike,
  who: { userId: string },
  ids: readonly string[],
): Promise<{ verified: number }> {
  const result = await db.pacIntervention.updateMany({
    where: { id: { in: [...ids] }, orgId: null, archivedAt: null, verification: 'UNVERIFIED' },
    data: { verification: 'VERIFIED', verifiedAt: new Date(), verifiedBy: who.userId },
  });
  return { verified: result.count };
}
