import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { sectorFeatureApplies } from '../../modules/registry.js';
import { parseIsoDate, todayInRome, toIsoDate } from '../compliance/compliance.dates.js';
import { syncTenureDeadline } from '../compliance/linked-deadlines.js';

import { parcelKey, parcelLabel } from './land-label.js';
import { formatHectares } from './land-units.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { Prisma, PrismaClient, TenureKind } from '@prisma/client';

/**
 * Fase 3A (PAC-04, QD-01): the land of a company.
 *
 * - A parcel is cadastral (Comune, foglio, particella, subalterno, area); a plot is agronomic (a
 *   name, the parts of parcels it is made of). Neither is the area eligible for the CAP.
 * - The link between a plot and a parcel has an area and a period: changing it closes the link and
 *   opens a new one, so the history stays as it was. Parcels and plots are archived, never deleted.
 * - Problems are shown «da verificare», never blocked: the same parcel twice, a parcel used for
 *   more than its area, a plot without parcels, a parcel in no plot.
 *
 * The network, a consultant or the CAA see it only through a delegation with «Terreni».
 */

export const LAND_FEATURE = 'land';
const MAX_TEXT = 120;
const MAX_NOTES = 1000;

export class LandError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 409 = 400,
    readonly code = 'LAND_INVALID',
  ) {
    super(message);
    this.name = 'LandError';
  }
}

/** «Terreni» must be on for the organization (from the console), in an agricultural sector. */
export async function requireLand(db: PrismaLike, orgId: string): Promise<void> {
  const org = await db.tenant.findUnique({
    where: { id: orgId },
    select: { module: true, enabledFeatures: true },
  });
  if (!org) throw new NotFoundError('Organization not found');
  if (
    !org.enabledFeatures.includes(LAND_FEATURE) ||
    !sectorFeatureApplies(LAND_FEATURE, org.module ?? '')
  ) {
    throw new LandError('La funzione «Terreni» non è attiva per questa azienda', 403, 'LAND_OFF');
  }
}

function text(value: string | null | undefined, label: string, max = MAX_TEXT): string {
  const clean = (value ?? '').trim().replace(/\s+/g, ' ');
  if (!clean) throw new LandError(`${label}: obbligatorio`);
  if (clean.length > max) throw new LandError(`${label}: al massimo ${max} caratteri`);
  return clean;
}

function optional(value: string | null | undefined, label: string, max = MAX_TEXT) {
  const clean = (value ?? '').trim().replace(/\s+/g, ' ');
  if (clean.length > max) throw new LandError(`${label}: al massimo ${max} caratteri`);
  return clean || null;
}

/** Fase 5F-1: a point in WGS84 degrees, e.g. read from a map (45.95, 13.47). */
export type PlotReference = { lat: number; lon: number };

/** The columns of a reference point: undefined leaves it as it is, null removes it. */
function referenceOf(
  value: PlotReference | null | undefined,
): { refLat: number | null; refLon: number | null } | undefined {
  if (value === undefined) return undefined;
  if (value === null) return { refLat: null, refLon: null };
  const { lat, lon } = value;
  if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180) {
    throw new LandError(
      'Punto di riferimento: latitudine tra -90 e 90, longitudine tra -180 e 180',
    );
  }
  if (lat === 0 && lon === 0) throw new LandError('Punto di riferimento: coordinate non valide');
  return { refLat: Math.round(lat * 1e7) / 1e7, refLon: Math.round(lon * 1e7) / 1e7 };
}

function notesOf(value: string | null | undefined): string | null {
  const clean = (value ?? '').trim();
  if (clean.length > MAX_NOTES) throw new LandError(`Note: al massimo ${MAX_NOTES} caratteri`);
  return clean || null;
}

/** Foglio and particella: letters and digits; leading zeros dropped, so «012» is «12». */
function cadastral(value: string | null | undefined, label: string): string {
  const clean = text(value, label, 20).toUpperCase().replace(/\s/g, '');
  if (!/^[0-9A-Z/-]+$/.test(clean)) throw new LandError(`${label}: solo lettere e cifre`);
  return clean.replace(/^0+(?=\w)/, '');
}

export { parcelKey, parcelLabel };

export type ParcelInput = {
  municipality: string;
  municipalityCode?: string | null;
  sheet: string;
  number: string;
  sub?: string | null;
  /** Square metres. */
  cadastralArea?: number | null;
  notes?: string | null;
};

/** The values of a parcel as stored: checked and in a single form (also for the import). */
export function cleanParcel(input: ParcelInput) {
  const code = optional(input.municipalityCode, 'Codice del Comune', 4)?.toUpperCase() ?? null;
  if (code && !/^[A-Z]\d{3}$/.test(code)) {
    throw new LandError('Codice del Comune: una lettera e tre cifre (es. D014)');
  }
  const area = input.cadastralArea ?? null;
  if (area !== null && (!Number.isInteger(area) || area < 1)) {
    throw new LandError('Superficie catastale: un numero intero di m² maggiore di zero');
  }
  return {
    municipality: text(input.municipality, 'Comune'),
    municipalityCode: code,
    sheet: cadastral(input.sheet, 'Foglio'),
    number: cadastral(input.number, 'Particella'),
    sub: input.sub ? cadastral(input.sub, 'Subalterno') : null,
    cadastralArea: area,
    notes: notesOf(input.notes),
  };
}

export const today = (now = new Date()) => parseIsoDate(todayInRome(now))!;

/** An ISO day (YYYY-MM-DD) or today. */
function dayOf(value: string | undefined, label: string): Date {
  if (!value) return today();
  const d = parseIsoDate(value);
  if (!d) throw new LandError(`${label}: data non valida`);
  return d;
}

// --- views ---------------------------------------------------------------------------------------

export type ParcelView = {
  id: string;
  municipality: string;
  municipalityCode: string | null;
  sheet: string;
  number: string;
  sub: string | null;
  label: string;
  cadastralArea: number | null;
  /** Square metres of the parcel in plots today. */
  usedArea: number;
  plots: Array<{ id: string; name: string; area: number }>;
  /** Fase 3B: the conduct titles in force today. */
  tenures: Array<{ id: string; kind: TenureKind; validTo: string | null; share: number | null }>;
  notes: string | null;
  archivedAt: Date | null;
};

export type LinkView = {
  id: string;
  parcelId: string;
  parcelLabel: string;
  area: number;
  validFrom: string;
  validTo: string | null;
};

export type PlotView = {
  id: string;
  name: string;
  notes: string | null;
  /** Fase 5F-1: the reference point that tells photos taken far from the plot. */
  reference: PlotReference | null;
  /** Square metres today: the sum of its open links. */
  area: number;
  links: LinkView[];
  archivedAt: Date | null;
};

/** A link is in force on `day` when it started and did not end before it. */
function activeOn(day: Date): Prisma.PlotParcelLinkWhereInput {
  return { validFrom: { lte: day }, OR: [{ validTo: null }, { validTo: { gt: day } }] };
}

/** A conduct title is in force on `day` from its first to its last day («al» included). */
export function tenureActiveOn(day: Date): Prisma.LandTenureWhereInput {
  return { validFrom: { lte: day }, OR: [{ validTo: null }, { validTo: { gte: day } }] };
}

export async function listParcels(
  db: PrismaLike,
  orgId: string,
  query: { archived?: boolean } = {},
): Promise<ParcelView[]> {
  const day = today();
  const rows = await db.landParcel.findMany({
    where: { orgId, archivedAt: query.archived ? { not: null } : null },
    orderBy: [{ municipality: 'asc' }, { sheet: 'asc' }, { number: 'asc' }],
    include: {
      links: {
        where: activeOn(day),
        select: { area: true, plot: { select: { id: true, name: true } } },
      },
      tenures: {
        where: { archivedAt: null, ...tenureActiveOn(day) },
        orderBy: { validFrom: 'asc' },
        select: { id: true, kind: true, validTo: true, share: true },
      },
    },
  });
  return rows.map((p) => ({
    id: p.id,
    municipality: p.municipality,
    municipalityCode: p.municipalityCode,
    sheet: p.sheet,
    number: p.number,
    sub: p.sub,
    label: parcelLabel(p),
    cadastralArea: p.cadastralArea,
    usedArea: p.links.reduce((n, l) => n + l.area, 0),
    plots: p.links.map((l) => ({ id: l.plot.id, name: l.plot.name, area: l.area })),
    tenures: p.tenures.map((t) => ({
      id: t.id,
      kind: t.kind,
      validTo: t.validTo ? toIsoDate(t.validTo) : null,
      share: t.share,
    })),
    notes: p.notes,
    archivedAt: p.archivedAt,
  }));
}

export async function listPlots(
  db: PrismaLike,
  orgId: string,
  query: { archived?: boolean; history?: boolean } = {},
): Promise<PlotView[]> {
  const day = today();
  const rows = await db.fieldPlot.findMany({
    where: { orgId, archivedAt: query.archived ? { not: null } : null },
    orderBy: { name: 'asc' },
    include: {
      links: {
        where: query.history ? {} : activeOn(day),
        orderBy: [{ validFrom: 'asc' }, { createdAt: 'asc' }],
        include: {
          parcel: { select: { municipality: true, sheet: true, number: true, sub: true } },
        },
      },
    },
  });
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    notes: p.notes,
    reference: p.refLat !== null && p.refLon !== null ? { lat: p.refLat, lon: p.refLon } : null,
    area: p.links
      .filter((l) => l.validFrom <= day && (!l.validTo || l.validTo > day))
      .reduce((n, l) => n + l.area, 0),
    links: p.links.map((l) => ({
      id: l.id,
      parcelId: l.parcelId,
      parcelLabel: parcelLabel(l.parcel),
      area: l.area,
      validFrom: toIsoDate(l.validFrom),
      validTo: l.validTo ? toIsoDate(l.validTo) : null,
    })),
    archivedAt: p.archivedAt,
  }));
}

// --- changes -------------------------------------------------------------------------------------

export type Actor = {
  orgId: string;
  userId: string;
  /** Through a delegation: who acts. */ actorOrgId?: string;
};

async function log(db: PrismaLike, actor: Actor, eventType: string, payload: object) {
  await new AuditService(db).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType,
    payload: { ...payload, ...(actor.actorOrgId ? { byDelegation: true } : {}) },
  });
}

export async function createParcel(
  prisma: PrismaClient,
  actor: Actor,
  input: ParcelInput,
): Promise<{ id: string }> {
  const data = cleanParcel(input);
  return withTransaction(prisma, async (tx) => {
    const created = await tx.landParcel.create({
      data: { orgId: actor.orgId, createdBy: actor.userId, ...data },
      select: { id: true },
    });
    await log(tx, actor, 'LAND_PARCEL_CREATED', { parcelId: created.id, name: parcelLabel(data) });
    return created;
  });
}

export async function updateParcel(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
  input: ParcelInput,
): Promise<{ id: string }> {
  const data = cleanParcel(input);
  return withTransaction(prisma, async (tx) => {
    const updated = await tx.landParcel.updateMany({
      where: { id, orgId: actor.orgId, archivedAt: null },
      data,
    });
    if (updated.count === 0) throw new NotFoundError('Parcel not found');
    await log(tx, actor, 'LAND_PARCEL_UPDATED', { parcelId: id, name: parcelLabel(data) });
    return { id };
  });
}

/** Archives a parcel; its links still open end today (the history stays). */
export async function archiveParcel(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
): Promise<{ closedLinks: number }> {
  return withTransaction(prisma, async (tx) => {
    const parcel = await tx.landParcel.findFirst({
      where: { id, orgId: actor.orgId, archivedAt: null },
      select: { municipality: true, sheet: true, number: true, sub: true },
    });
    if (!parcel) throw new NotFoundError('Parcel not found');
    const day = today();
    const closed = await tx.plotParcelLink.updateMany({
      where: {
        parcelId: id,
        orgId: actor.orgId,
        OR: [{ validTo: null }, { validTo: { gt: day } }],
      },
      data: { validTo: day, closedBy: actor.userId },
    });
    await tx.landParcel.update({
      where: { id },
      data: { archivedAt: new Date(), archivedBy: actor.userId },
    });
    // The ends of its conduct titles are no longer reminded.
    const tenures = await tx.landTenure.findMany({
      where: { parcelId: id, orgId: actor.orgId },
      select: { id: true },
    });
    for (const t of tenures) {
      await syncTenureDeadline(tx, {
        orgId: actor.orgId,
        tenureId: t.id,
        actorUserId: actor.userId,
      });
    }
    await log(tx, actor, 'LAND_PARCEL_ARCHIVED', {
      parcelId: id,
      name: parcelLabel(parcel),
      rows: closed.count,
    });
    return { closedLinks: closed.count };
  });
}

export async function createPlot(
  prisma: PrismaClient,
  actor: Actor,
  input: { name: string; notes?: string | null; reference?: PlotReference | null },
): Promise<{ id: string }> {
  const name = text(input.name, 'Nome');
  const reference = referenceOf(input.reference);
  return withTransaction(prisma, async (tx) => {
    const same = await tx.fieldPlot.findFirst({
      where: { orgId: actor.orgId, archivedAt: null, name: { equals: name, mode: 'insensitive' } },
      select: { id: true },
    });
    if (same) throw new LandError(`C'è già un appezzamento «${name}»`, 409, 'PLOT_EXISTS');
    const created = await tx.fieldPlot.create({
      data: {
        orgId: actor.orgId,
        name,
        notes: notesOf(input.notes),
        ...reference,
        createdBy: actor.userId,
      },
      select: { id: true },
    });
    await log(tx, actor, 'FIELD_PLOT_CREATED', {
      plotId: created.id,
      name,
      ...(reference?.refLat != null ? { reference: true } : {}),
    });
    return created;
  });
}

export async function updatePlot(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
  input: { name: string; notes?: string | null; reference?: PlotReference | null },
): Promise<{ id: string }> {
  const name = text(input.name, 'Nome');
  const reference = referenceOf(input.reference);
  return withTransaction(prisma, async (tx) => {
    const same = await tx.fieldPlot.findFirst({
      where: {
        orgId: actor.orgId,
        archivedAt: null,
        id: { not: id },
        name: { equals: name, mode: 'insensitive' },
      },
      select: { id: true },
    });
    if (same) throw new LandError(`C'è già un appezzamento «${name}»`, 409, 'PLOT_EXISTS');
    const updated = await tx.fieldPlot.updateMany({
      where: { id, orgId: actor.orgId, archivedAt: null },
      data: { name, notes: notesOf(input.notes), ...reference },
    });
    if (updated.count === 0) throw new NotFoundError('Plot not found');
    // The point itself stays out of the log: only whether it was set or removed.
    await log(tx, actor, 'FIELD_PLOT_UPDATED', {
      plotId: id,
      name,
      ...(reference ? { reference: reference.refLat !== null } : {}),
    });
    return { id };
  });
}

/** Fase 5F-1: the distance (metres) beyond which a photo is «lontana dall'appezzamento». */
export const PHOTO_DISTANCE_MIN = 20;
export const PHOTO_DISTANCE_MAX = 20_000;

export async function getPhotoDistance(db: PrismaLike, orgId: string): Promise<{ metres: number }> {
  const tenant = await db.tenant.findUnique({
    where: { id: orgId },
    select: { photoDistanceM: true },
  });
  if (!tenant) throw new NotFoundError('Organization not found');
  return { metres: tenant.photoDistanceM };
}

export async function setPhotoDistance(
  prisma: PrismaClient,
  actor: Actor,
  metres: number,
): Promise<{ metres: number }> {
  if (!Number.isInteger(metres) || metres < PHOTO_DISTANCE_MIN || metres > PHOTO_DISTANCE_MAX) {
    throw new LandError(
      `Distanza: un numero intero di metri tra ${PHOTO_DISTANCE_MIN} e ${PHOTO_DISTANCE_MAX}`,
    );
  }
  return withTransaction(prisma, async (tx) => {
    const before = await getPhotoDistance(tx, actor.orgId);
    await tx.tenant.update({ where: { id: actor.orgId }, data: { photoDistanceM: metres } });
    await log(tx, actor, 'PHOTO_DISTANCE_UPDATED', { from: before.metres, to: metres });
    return { metres };
  });
}

export async function archivePlot(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
): Promise<{ closedLinks: number }> {
  return withTransaction(prisma, async (tx) => {
    const plot = await tx.fieldPlot.findFirst({
      where: { id, orgId: actor.orgId, archivedAt: null },
      select: { name: true },
    });
    if (!plot) throw new NotFoundError('Plot not found');
    const day = today();
    const closed = await tx.plotParcelLink.updateMany({
      where: { plotId: id, orgId: actor.orgId, OR: [{ validTo: null }, { validTo: { gt: day } }] },
      data: { validTo: day, closedBy: actor.userId },
    });
    await tx.fieldPlot.update({
      where: { id },
      data: { archivedAt: new Date(), archivedBy: actor.userId },
    });
    await log(tx, actor, 'FIELD_PLOT_ARCHIVED', {
      plotId: id,
      name: plot.name,
      rows: closed.count,
    });
    return { closedLinks: closed.count };
  });
}

/**
 * Puts part of a parcel in a plot from a day. If the same parcel is already in the plot on that
 * day, that link ends there and the new one takes over (a change of area keeps the history).
 */
export async function linkParcel(
  prisma: PrismaClient,
  actor: Actor,
  input: { plotId: string; parcelId: string; area: number; from?: string },
): Promise<{ id: string; replaced: number }> {
  if (!Number.isInteger(input.area) || input.area < 1) {
    throw new LandError('Superficie: un numero intero di m² maggiore di zero');
  }
  const from = dayOf(input.from, 'Dal');
  return withTransaction(prisma, async (tx) => {
    const [plot, parcel] = await Promise.all([
      tx.fieldPlot.findFirst({
        where: { id: input.plotId, orgId: actor.orgId, archivedAt: null },
        select: { name: true },
      }),
      tx.landParcel.findFirst({
        where: { id: input.parcelId, orgId: actor.orgId, archivedAt: null },
        select: { municipality: true, sheet: true, number: true, sub: true },
      }),
    ]);
    if (!plot) throw new NotFoundError('Plot not found');
    if (!parcel) throw new NotFoundError('Parcel not found');
    const later = await tx.plotParcelLink.findFirst({
      where: { plotId: input.plotId, parcelId: input.parcelId, validFrom: { gt: from } },
      select: { id: true },
    });
    if (later) {
      throw new LandError(
        'La particella ha già un collegamento che inizia dopo questa data: scegli una data successiva',
        409,
        'LINK_LATER',
      );
    }
    const replaced = await tx.plotParcelLink.updateMany({
      where: {
        plotId: input.plotId,
        parcelId: input.parcelId,
        validFrom: { lte: from },
        OR: [{ validTo: null }, { validTo: { gt: from } }],
      },
      data: { validTo: from, closedBy: actor.userId },
    });
    const created = await tx.plotParcelLink.create({
      data: {
        orgId: actor.orgId,
        plotId: input.plotId,
        parcelId: input.parcelId,
        area: input.area,
        validFrom: from,
        createdBy: actor.userId,
      },
      select: { id: true },
    });
    await log(tx, actor, 'FIELD_PLOT_LINKED', {
      plotId: input.plotId,
      name: plot.name,
      parcel: parcelLabel(parcel),
      area: formatHectares(input.area),
      dueDate: toIsoDate(from),
    });
    return { id: created.id, replaced: replaced.count };
  });
}

/** Ends a link on a day (today by default): the parcel leaves the plot from then. */
export async function closeLink(
  prisma: PrismaClient,
  actor: Actor,
  input: { linkId: string; to?: string },
): Promise<{ validTo: string }> {
  const to = dayOf(input.to, 'Al');
  return withTransaction(prisma, async (tx) => {
    const link = await tx.plotParcelLink.findFirst({
      where: { id: input.linkId, orgId: actor.orgId },
      select: {
        validFrom: true,
        validTo: true,
        plot: { select: { name: true } },
        parcel: { select: { municipality: true, sheet: true, number: true, sub: true } },
      },
    });
    if (!link) throw new NotFoundError('Link not found');
    if (link.validTo && link.validTo <= to) {
      throw new LandError('Il collegamento è già chiuso', 409, 'LINK_CLOSED');
    }
    if (to <= link.validFrom) {
      throw new LandError('La data di fine deve essere dopo l’inizio del collegamento');
    }
    await tx.plotParcelLink.update({
      where: { id: input.linkId },
      data: { validTo: to, closedBy: actor.userId },
    });
    await log(tx, actor, 'FIELD_PLOT_UNLINKED', {
      name: link.plot.name,
      parcel: parcelLabel(link.parcel),
      dueDate: toIsoDate(to),
    });
    return { validTo: toIsoDate(to) };
  });
}

// --- problems ------------------------------------------------------------------------------------

export type LandAnomaly =
  | { kind: 'DUPLICATE_PARCEL'; label: string; parcelIds: string[] }
  | {
      kind: 'PARCEL_OVERUSED';
      label: string;
      parcelId: string;
      usedArea: number;
      cadastralArea: number;
    }
  | { kind: 'PLOT_WITHOUT_PARCELS'; label: string; plotId: string }
  | { kind: 'PARCEL_WITHOUT_PLOT'; label: string; parcelId: string }
  /** Fase 3B: in a plot today, and no conduct title ever. */
  | { kind: 'PARCEL_WITHOUT_TENURE'; label: string; parcelId: string }
  /** Fase 3B: in a plot today, and its titles ended (the last on `validTo`). */
  | { kind: 'TENURE_EXPIRED'; label: string; parcelId: string; validTo: string }
  /** Fase 3B: titles in force together whose shares are more than the whole, from `day`. */
  | { kind: 'TENURE_OVER_SHARE'; label: string; parcelId: string; day: string; share: number };

/** The whole, in hundredths of a percent. */
export const WHOLE_SHARE = 10_000;

/**
 * The first day on which titles in force together hold more than the whole (a title without a
 * share holds all of it), and how much; null when they never do. Checked where a title starts,
 * where the sum can only grow.
 */
export function overShare(
  tenures: Array<{ validFrom: Date; validTo: Date | null; share: number | null }>,
): { day: string; share: number } | null {
  const starts = [...new Set(tenures.map((t) => t.validFrom.getTime()))].sort((a, b) => a - b);
  for (const start of starts) {
    const share = tenures
      .filter((t) => t.validFrom.getTime() <= start && (!t.validTo || t.validTo.getTime() >= start))
      .reduce((n, t) => n + (t.share ?? WHOLE_SHARE), 0);
    if (share > WHOLE_SHARE) return { day: toIsoDate(new Date(start)), share };
  }
  return null;
}

/** What to check today: shown, never blocked. */
export async function landAnomalies(db: PrismaLike, orgId: string): Promise<LandAnomaly[]> {
  const [parcels, plots, tenures] = await Promise.all([
    listParcels(db, orgId),
    listPlots(db, orgId),
    db.landTenure.findMany({
      where: { orgId, archivedAt: null, parcel: { archivedAt: null } },
      select: { parcelId: true, validFrom: true, validTo: true, share: true },
    }),
  ]);
  const tenuresOf = new Map<string, typeof tenures>();
  for (const t of tenures) tenuresOf.set(t.parcelId, [...(tenuresOf.get(t.parcelId) ?? []), t]);
  const out: LandAnomaly[] = [];
  const byKey = new Map<string, ParcelView[]>();
  for (const p of parcels) {
    const key = parcelKey(p);
    byKey.set(key, [...(byKey.get(key) ?? []), p]);
  }
  for (const same of byKey.values()) {
    if (same.length > 1) {
      out.push({
        kind: 'DUPLICATE_PARCEL',
        label: same[0].label,
        parcelIds: same.map((p) => p.id),
      });
    }
  }
  for (const p of parcels) {
    if (p.cadastralArea !== null && p.usedArea > p.cadastralArea) {
      out.push({
        kind: 'PARCEL_OVERUSED',
        label: p.label,
        parcelId: p.id,
        usedArea: p.usedArea,
        cadastralArea: p.cadastralArea,
      });
    }
    if (p.plots.length === 0) {
      out.push({ kind: 'PARCEL_WITHOUT_PLOT', label: p.label, parcelId: p.id });
    }
    const all = tenuresOf.get(p.id) ?? [];
    if (p.plots.length > 0 && p.tenures.length === 0) {
      const ended = all
        .filter((t) => t.validTo !== null && t.validTo < today())
        .map((t) => t.validTo!)
        .sort((a, b) => b.getTime() - a.getTime());
      out.push(
        ended.length > 0
          ? { kind: 'TENURE_EXPIRED', label: p.label, parcelId: p.id, validTo: toIsoDate(ended[0]) }
          : { kind: 'PARCEL_WITHOUT_TENURE', label: p.label, parcelId: p.id },
      );
    }
    const over = overShare(all);
    if (over) out.push({ kind: 'TENURE_OVER_SHARE', label: p.label, parcelId: p.id, ...over });
  }
  for (const plot of plots) {
    if (plot.links.length === 0) {
      out.push({ kind: 'PLOT_WITHOUT_PARCELS', label: plot.name, plotId: plot.id });
    }
  }
  return out;
}
