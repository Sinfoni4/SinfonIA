import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { parseIsoDate, toIsoDate } from '../compliance/compliance.dates.js';
import { syncTenureDeadline, TENURE_KIND_LABELS } from '../compliance/linked-deadlines.js';

import { parcelLabel } from './land-label.js';
import { MAX_AREA_M2 } from './land-units.js';
import { LandError, today, WHOLE_SHARE, type Actor } from './land.service.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { Prisma, PrismaClient, TenureKind } from '@prisma/client';

/**
 * Fase 3B (PAC-04): the conduct titles of a parcel: ownership, lease, loan for use and so on, with
 * their period, share of co-ownership, area held, who grants it and the contract in the archive.
 *
 * - A title is corrected while in use and withdrawn (archived) when it was wrong or no longer
 *   applies: it stays in the history, never deleted.
 * - Its end («al»), when it is not ownership, is a deadline linked to it (as the documents of
 *   Fase 2C): a new date reopens it, a title withdrawn closes it.
 * - The contract is a document of the archive of the same company, chosen only among those the
 *   person can see; who cannot see it reads that there is one, not its title.
 */

export const TENURE_KINDS: readonly TenureKind[] = [
  'PROPRIETA',
  'AFFITTO',
  'COMODATO',
  'USUFRUTTO',
  'ENFITEUSI',
  'ALTRO',
];

const MAX_GRANTOR = 120;
const MAX_NOTES = 1000;

/**
 * Which archive documents a person reaches: none, those for the whole organization, or also those
 * for administrators only.
 */
export type DocumentReach = 'none' | 'organization' | 'all';

export type TenureInput = {
  kind: TenureKind;
  /** ISO days; «al» is the last day of the title, included. */
  from: string;
  to?: string | null;
  /** Hundredths of a percent (5000 = 50%); null = the whole. */
  share?: number | null;
  /** Square metres; null = the whole parcel. */
  area?: number | null;
  grantor?: string | null;
  /** undefined keeps the document already linked (one the person may not see). */
  documentId?: string | null;
  notes?: string | null;
};

export type TenureView = {
  id: string;
  parcelId: string;
  kind: TenureKind;
  validFrom: string;
  validTo: string | null;
  share: number | null;
  area: number | null;
  grantor: string | null;
  /** The contract: its title when the person can see it, otherwise only that there is one. */
  document: { id: string; title: string } | { hidden: true } | null;
  notes: string | null;
  /** In force today, ended, or not yet started. */
  state: 'CURRENT' | 'ENDED' | 'FUTURE';
  archivedAt: Date | null;
};

export function documentWhere(reach: DocumentReach): Prisma.CompanyDocumentWhereInput | null {
  if (reach === 'none') return null;
  return reach === 'all' ? {} : { visibility: 'ORGANIZATION' };
}

function dayOf(value: string | null | undefined, label: string): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const d = parseIsoDate(value);
  if (!d) throw new LandError(`${label}: data non valida`);
  return d;
}

/** The values of a title as stored, checked against its parcel. */
function cleanTenure(input: TenureInput, cadastralArea: number | null) {
  if (!TENURE_KINDS.includes(input.kind)) throw new LandError('Tipo di titolo non valido');
  const validFrom = dayOf(input.from, 'Dal');
  if (!validFrom) throw new LandError('Dal: obbligatorio');
  const validTo = dayOf(input.to, 'Al');
  if (validTo && validTo < validFrom) {
    throw new LandError('La data di fine non può essere prima dell’inizio');
  }
  const share = input.share ?? null;
  if (share !== null && (!Number.isInteger(share) || share < 1 || share > WHOLE_SHARE)) {
    throw new LandError('Quota: da 0,01% a 100%');
  }
  const area = input.area ?? null;
  if (area !== null && (!Number.isInteger(area) || area < 1 || area > MAX_AREA_M2)) {
    throw new LandError('Superficie condotta: un numero intero di m² maggiore di zero');
  }
  if (area !== null && cadastralArea !== null && area > cadastralArea) {
    throw new LandError('La superficie condotta supera la superficie catastale della particella');
  }
  const grantor = (input.grantor ?? '').trim().replace(/\s+/g, ' ');
  if (grantor.length > MAX_GRANTOR) {
    throw new LandError(`Concedente: al massimo ${MAX_GRANTOR} caratteri`);
  }
  const notes = (input.notes ?? '').trim();
  if (notes.length > MAX_NOTES) throw new LandError(`Note: al massimo ${MAX_NOTES} caratteri`);
  return {
    kind: input.kind,
    validFrom,
    validTo,
    share,
    area,
    // Who grants the parcel matters only when it is not the company's own.
    grantor: input.kind === 'PROPRIETA' ? null : grantor || null,
    notes: notes || null,
  };
}

/** The document chosen for a title: of the company, not archived, one the person can see. */
async function checkDocument(
  db: PrismaLike,
  orgId: string,
  documentId: string,
  reach: DocumentReach,
): Promise<void> {
  const where = documentWhere(reach);
  const doc = where
    ? await db.companyDocument.findFirst({
        where: { ...where, id: documentId, orgId, archivedAt: null },
        select: { id: true },
      })
    : null;
  if (!doc) throw new LandError('Documento non trovato nell’archivio');
}

async function log(db: PrismaLike, actor: Actor, eventType: string, payload: object) {
  await new AuditService(db).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType,
    payload: { ...payload, ...(actor.actorOrgId ? { byDelegation: true } : {}) },
  });
}

/** The titles of a parcel, the withdrawn ones too, the most recent first. */
export async function listTenures(
  db: PrismaLike,
  orgId: string,
  parcelId: string,
  reach: DocumentReach,
): Promise<TenureView[]> {
  const parcel = await db.landParcel.findFirst({
    where: { id: parcelId, orgId },
    select: { id: true },
  });
  if (!parcel) throw new NotFoundError('Parcel not found');
  const rows = await db.landTenure.findMany({
    where: { parcelId, orgId },
    orderBy: [{ validFrom: 'desc' }, { createdAt: 'desc' }],
    include: {
      companyDocument: { select: { id: true, title: true, visibility: true, archivedAt: true } },
    },
  });
  const day = today();
  return rows.map((t) => {
    const doc = t.companyDocument;
    const visible =
      doc !== null &&
      reach !== 'none' &&
      (reach === 'all' || doc.visibility === 'ORGANIZATION') &&
      doc.archivedAt === null;
    return {
      id: t.id,
      parcelId: t.parcelId,
      kind: t.kind,
      validFrom: toIsoDate(t.validFrom),
      validTo: t.validTo ? toIsoDate(t.validTo) : null,
      share: t.share,
      area: t.area,
      grantor: t.grantor,
      document: doc ? (visible ? { id: doc.id, title: doc.title } : { hidden: true }) : null,
      notes: t.notes,
      state: t.validFrom > day ? 'FUTURE' : t.validTo && t.validTo < day ? 'ENDED' : 'CURRENT',
      archivedAt: t.archivedAt,
    };
  });
}

export async function createTenure(
  prisma: PrismaClient,
  actor: Actor,
  parcelId: string,
  input: TenureInput,
  reach: DocumentReach,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const parcel = await tx.landParcel.findFirst({
      where: { id: parcelId, orgId: actor.orgId, archivedAt: null },
      select: { municipality: true, sheet: true, number: true, sub: true, cadastralArea: true },
    });
    if (!parcel) throw new NotFoundError('Parcel not found');
    const data = cleanTenure(input, parcel.cadastralArea);
    if (input.documentId) await checkDocument(tx, actor.orgId, input.documentId, reach);
    const created = await tx.landTenure.create({
      data: {
        orgId: actor.orgId,
        parcelId,
        ...data,
        companyDocumentId: input.documentId ?? null,
        createdBy: actor.userId,
      },
      select: { id: true },
    });
    await log(tx, actor, 'LAND_TENURE_CREATED', {
      tenureId: created.id,
      name: `${TENURE_KIND_LABELS[data.kind]}, ${parcelLabel(parcel)}`,
    });
    await syncTenureDeadline(tx, {
      orgId: actor.orgId,
      tenureId: created.id,
      actorUserId: actor.userId,
    });
    return created;
  });
}

export async function updateTenure(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
  input: TenureInput,
  reach: DocumentReach,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const tenure = await tx.landTenure.findFirst({
      where: { id, orgId: actor.orgId, archivedAt: null, parcel: { archivedAt: null } },
      select: {
        companyDocumentId: true,
        parcel: {
          select: { municipality: true, sheet: true, number: true, sub: true, cadastralArea: true },
        },
      },
    });
    if (!tenure) throw new NotFoundError('Tenure not found');
    const data = cleanTenure(input, tenure.parcel.cadastralArea);
    if (input.documentId && input.documentId !== tenure.companyDocumentId) {
      await checkDocument(tx, actor.orgId, input.documentId, reach);
    }
    await tx.landTenure.update({
      where: { id },
      data: {
        ...data,
        ...(input.documentId === undefined ? {} : { companyDocumentId: input.documentId }),
      },
    });
    await log(tx, actor, 'LAND_TENURE_UPDATED', {
      tenureId: id,
      name: `${TENURE_KIND_LABELS[data.kind]}, ${parcelLabel(tenure.parcel)}`,
    });
    await syncTenureDeadline(tx, { orgId: actor.orgId, tenureId: id, actorUserId: actor.userId });
    return { id };
  });
}

/** Withdraws a title: it stays in the history and its end is no longer reminded. */
export async function archiveTenure(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const tenure = await tx.landTenure.findFirst({
      where: { id, orgId: actor.orgId, archivedAt: null },
      select: {
        kind: true,
        parcel: { select: { municipality: true, sheet: true, number: true, sub: true } },
      },
    });
    if (!tenure) throw new NotFoundError('Tenure not found');
    await tx.landTenure.update({
      where: { id },
      data: { archivedAt: new Date(), archivedBy: actor.userId },
    });
    await log(tx, actor, 'LAND_TENURE_ARCHIVED', {
      tenureId: id,
      name: `${TENURE_KIND_LABELS[tenure.kind]}, ${parcelLabel(tenure.parcel)}`,
    });
    await syncTenureDeadline(tx, { orgId: actor.orgId, tenureId: id, actorUserId: actor.userId });
    return { id };
  });
}
