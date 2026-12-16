import { Prisma } from '@prisma/client';

import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { sectorFeatureApplies } from '../../modules/sector-features.js';
import { parseIsoDate, todayInRome, toIsoDate } from '../compliance/compliance.dates.js';

import { normalizePlate, vehicleEligibility } from './excise-engine.js';
import { ExciseError, isQuarter, quarterBounds, quarterOf } from './excise-rates.js';

import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';
import type {
  ExciseEligibility,
  ExciseMeterUnit,
  ExciseVehicleKind,
  ExciseVehicleStatus,
  PrismaClient,
} from '@prisma/client';

/**
 * Fase ART-A1-2b (ART-32): the vehicles of a haulier and their km, for the refund of the excise on
 * commercial diesel.
 *
 * - A vehicle has its plate (normalized, unique in the company), kind, Euro class, maximum mass and
 *   the periods it was the company's. Whether it counts is computed as the engine does (Euro 5 and
 *   above, at least 7.5 t), unless the office decided otherwise, with its reason. A person confirms
 *   the data of the vehicle; changing them takes the confirmation away. Archived, never deleted.
 * - The km of a quarter are the start and end reading of the odometer (hours for a special
 *   vehicle). Splitting them by quadro and confirming that comes with the declaration (ART-A4).
 *
 * The company works here with `excise_refund.manage`; an association with a delegation that covers
 * «Rimborso accise» (UPDATE to change), and every use goes to the activity log of both.
 */

export const EXCISE_FEATURE = 'excise_refund';

export type ExciseActor = {
  orgId: string;
  userId: string;
  /** The organization a delegate acts from: its people are not shown to the company and back. */
  actorOrgId?: string;
};

export const VEHICLE_KIND_LABELS: Record<ExciseVehicleKind, string> = {
  TRACTOR: 'Trattore stradale',
  TRUCK: 'Motrice',
  SPECIAL_TRAILER: 'Semirimorchio o rimorchio speciale',
  OTHER: 'Altro',
};

export const VEHICLE_STATUS_LABELS: Record<ExciseVehicleStatus, string> = {
  TO_CONFIRM: 'Da confermare',
  CONFIRMED: 'Confermato',
};

export const METER_UNIT_LABELS: Record<ExciseMeterUnit, string> = {
  KM: 'km',
  HOURS: 'ore',
};

const MAX_VEHICLES = 500;
const MAX_PERIODS = 20;

// --- helpers ---------------------------------------------------------------------------------------

export function textOf(value: string | null | undefined, label: string, max = 300): string | null {
  const clean = (value ?? '').trim();
  if (clean.length > max)
    throw new ExciseError(`${label}: al massimo ${max} caratteri`, 'EXCISE_INVALID');
  return clean || null;
}

export function dayOf(value: string, label: string): Date {
  const day = parseIsoDate(value ?? '');
  if (!day) throw new ExciseError(`${label}: data non valida`, 'EXCISE_INVALID');
  return day;
}

function intOf(
  value: number | string | null | undefined,
  label: string,
  min: number,
  max: number,
): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).trim().replace(/\./g, ''));
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ExciseError(`${label}: numero intero tra ${min} e ${max}`, 'EXCISE_INVALID');
  }
  return n;
}

/** «120.500», «138.300,5», «138300.5» or a number: dots are thousands only with a comma or in groups of three. */
function readingOf(value: number | string, label: string): Prisma.Decimal {
  let text = String(value ?? '')
    .trim()
    .replace(/\s/g, '');
  if (text.includes(',')) text = text.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(text)) text = text.replace(/\./g, '');
  if (!/^\d{1,10}(\.\d)?$/.test(text)) {
    throw new ExciseError(`${label}: numero con al massimo un decimale`, 'EXCISE_INVALID');
  }
  return new Prisma.Decimal(text);
}

const iso = (d: Date | null) => (d ? toIsoDate(d) : null);

export async function audit(
  tx: PrismaLike,
  actor: ExciseActor,
  eventType: string,
  payload: object,
) {
  await new AuditService(tx).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType,
    payload: actor.actorOrgId ? { ...payload, actorOrgId: actor.actorOrgId } : payload,
  });
}

/** The function must be on, and of the sector of the company. */
export async function requireExcise(db: PrismaLike, orgId: string): Promise<void> {
  const org = await db.tenant.findUnique({
    where: { id: orgId },
    select: { module: true, enabledFeatures: true },
  });
  if (!org) throw new ExciseError('Organizzazione non trovata', 'EXCISE_NOT_FOUND', 404);
  if (
    !org.enabledFeatures.includes(EXCISE_FEATURE) ||
    !sectorFeatureApplies(EXCISE_FEATURE, org.module ?? '')
  ) {
    throw new ExciseError(
      'La funzione «Rimborso accise gasolio» non è attiva per questa organizzazione',
      'EXCISE_FEATURE_OFF',
      403,
    );
  }
}

async function vehicleOf(tx: PrismaLike, actor: ExciseActor, id: string) {
  const found = await tx.exciseVehicle.findFirst({ where: { id, orgId: actor.orgId } });
  if (!found) throw new ExciseError('Mezzo non trovato', 'EXCISE_NOT_FOUND', 404);
  return found;
}

/** Serializes the changes to one vehicle (periods, readings, confirmation). */
async function lockVehicle(tx: PrismaTx, actor: ExciseActor, id: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM excise_vehicle WHERE id = ${id}::uuid AND org_id = ${actor.orgId}::uuid FOR UPDATE`;
  if (rows.length === 0) throw new ExciseError('Mezzo non trovato', 'EXCISE_NOT_FOUND', 404);
  return vehicleOf(tx, actor, id);
}

// --- views -----------------------------------------------------------------------------------------

export type VehicleView = {
  id: string;
  plate: string;
  kind: ExciseVehicleKind;
  kindLabel: string;
  euroClass: number | null;
  maxMassKg: number | null;
  special: boolean;
  unit: ExciseMeterUnit;
  eligibility: ExciseEligibility | null;
  eligibilityReason: string | null;
  /** What the engine will say: «ammesso», «escluso: …» or «da verificare: …». */
  eligibilityText: string;
  eligibilityState: 'OK' | 'EXCLUDED' | 'TO_CHECK';
  status: ExciseVehicleStatus;
  statusLabel: string;
  confirmedAt: string | null;
  notes: string | null;
  archived: boolean;
  possession: Array<{ id: string; from: string; to: string | null; basis: string | null }>;
};

export type KmReadingView = {
  id: string;
  vehicleId: string;
  plate: string;
  quarter: string;
  start: string;
  end: string;
  total: string;
  unit: ExciseMeterUnit;
  unitLabel: string;
  source: string | null;
  /** Whether the vehicle was the company's for the whole quarter: otherwise the reading is partial. */
  partial: boolean;
  updatedAt: string;
};

export type ExciseOverview = {
  quarter: string;
  quarterStart: string;
  quarterEnd: string;
  vehicles: VehicleView[];
  readings: KmReadingView[];
  /** Vehicles active in the quarter with no reading yet. */
  missingReadings: string[];
  canManage: boolean;
};

type VehicleRow = Prisma.ExciseVehicleGetPayload<{ include: { possession: true } }>;

function eligibilityOf(v: VehicleRow): Pick<VehicleView, 'eligibilityText' | 'eligibilityState'> {
  const check = vehicleEligibility({
    plate: v.plate,
    euroClass: v.euroClass,
    maxMassKg: v.maxMassKg,
    special: v.special,
    eligibility: v.eligibility,
  });
  if (check.excluded)
    return { eligibilityState: 'EXCLUDED', eligibilityText: `Escluso: ${check.excluded}` };
  if (check.toConfirm) {
    return { eligibilityState: 'TO_CHECK', eligibilityText: `Da verificare: ${check.toConfirm}` };
  }
  return {
    eligibilityState: 'OK',
    eligibilityText: v.eligibility === 'ELIGIBLE' ? 'Ammesso dall’ufficio.' : 'Ammesso.',
  };
}

function vehicleView(v: VehicleRow): VehicleView {
  return {
    id: v.id,
    plate: v.plate,
    kind: v.kind,
    kindLabel: VEHICLE_KIND_LABELS[v.kind],
    euroClass: v.euroClass,
    maxMassKg: v.maxMassKg,
    special: v.special,
    unit: v.special ? 'HOURS' : 'KM',
    eligibility: v.eligibility,
    eligibilityReason: v.eligibilityReason,
    ...eligibilityOf(v),
    status: v.status,
    statusLabel: VEHICLE_STATUS_LABELS[v.status],
    confirmedAt: v.confirmedAt?.toISOString() ?? null,
    notes: v.notes,
    archived: v.archivedAt !== null,
    possession: [...v.possession]
      .sort((a, b) => a.fromDate.getTime() - b.fromDate.getTime())
      .map((p) => ({ id: p.id, from: toIsoDate(p.fromDate), to: iso(p.toDate), basis: p.basis })),
  };
}

/** The periods inside the quarter; none at all = the vehicle has no period yet (whole quarter). */
function activeIn(v: VehicleView, start: string, end: string): 'ALL' | 'PART' | 'NONE' {
  if (v.possession.length === 0) return 'ALL';
  const inside = v.possession.filter((p) => p.from <= end && (p.to === null || p.to >= start));
  if (inside.length === 0) return 'NONE';
  return inside.some((p) => p.from <= start && (p.to === null || p.to >= end)) ? 'ALL' : 'PART';
}

export async function getExciseOverview(
  db: PrismaLike,
  actor: ExciseActor & { canManage: boolean },
  options: { quarter?: string; archived?: boolean } = {},
): Promise<ExciseOverview> {
  await requireExcise(db, actor.orgId);
  const quarter = options.quarter ?? quarterOf(todayInRome());
  if (!isQuarter(quarter)) throw new ExciseError('Trimestre come «2026-Q3»', 'EXCISE_INVALID');
  const { start, end } = quarterBounds(quarter);
  const rows = await db.exciseVehicle.findMany({
    where: { orgId: actor.orgId, ...(options.archived ? {} : { archivedAt: null }) },
    include: { possession: true },
    orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { plate: 'asc' }],
    take: MAX_VEHICLES,
  });
  const vehicles = rows.map(vehicleView);
  const byId = new Map(vehicles.map((v) => [v.id, v]));
  const readings = await db.exciseKmReading.findMany({
    where: { orgId: actor.orgId, quarter },
    orderBy: { createdAt: 'asc' },
  });
  const readingViews: KmReadingView[] = readings.flatMap((r) => {
    const v = byId.get(r.vehicleId);
    if (!v) return [];
    return [
      {
        id: r.id,
        vehicleId: r.vehicleId,
        plate: v.plate,
        quarter: r.quarter,
        start: r.startReading.toFixed(1),
        end: r.endReading.toFixed(1),
        total: r.endReading.minus(r.startReading).toFixed(1),
        unit: r.unit,
        unitLabel: METER_UNIT_LABELS[r.unit],
        source: r.source,
        partial: activeIn(v, start, end) === 'PART',
        updatedAt: r.updatedAt.toISOString(),
      },
    ];
  });
  const withReading = new Set(readings.map((r) => r.vehicleId));
  return {
    quarter,
    quarterStart: start,
    quarterEnd: end,
    vehicles,
    readings: readingViews.sort((a, b) => a.plate.localeCompare(b.plate)),
    missingReadings: vehicles
      .filter(
        (v) =>
          !v.archived &&
          v.eligibilityState !== 'EXCLUDED' &&
          activeIn(v, start, end) !== 'NONE' &&
          !withReading.has(v.id),
      )
      .map((v) => v.plate),
    canManage: actor.canManage,
  };
}

// --- vehicles --------------------------------------------------------------------------------------

export type VehicleInput = {
  plate: string;
  kind: ExciseVehicleKind;
  euroClass?: number | string | null;
  maxMassKg?: number | string | null;
  special?: boolean;
  notes?: string | null;
};

function vehicleData(input: VehicleInput) {
  const plate = normalizePlate(input.plate);
  if (!/^[A-Z0-9]{4,12}$/.test(plate)) {
    throw new ExciseError('Targa non valida: lettere e numeri, da 4 a 12', 'EXCISE_INVALID');
  }
  return {
    plate,
    kind: input.kind,
    euroClass: intOf(input.euroClass, 'Classe Euro', 0, 7),
    maxMassKg: intOf(input.maxMassKg, 'Massa complessiva (kg)', 500, 100000),
    special: input.special === true || input.kind === 'SPECIAL_TRAILER',
    notes: textOf(input.notes, 'Note', 2000),
  };
}

const duplicatePlate = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
    ? new ExciseError('Esiste già un mezzo con questa targa', 'EXCISE_DUPLICATE', 409)
    : err;

export async function createVehicle(
  db: PrismaClient,
  actor: ExciseActor,
  input: VehicleInput,
): Promise<VehicleView> {
  await requireExcise(db, actor.orgId);
  const data = vehicleData(input);
  try {
    return await withTransaction(db, async (tx) => {
      const count = await tx.exciseVehicle.count({ where: { orgId: actor.orgId } });
      if (count >= MAX_VEHICLES) {
        throw new ExciseError(`Al massimo ${MAX_VEHICLES} mezzi`, 'EXCISE_INVALID');
      }
      const created = await tx.exciseVehicle.create({
        data: { ...data, orgId: actor.orgId, createdBy: actor.userId },
        include: { possession: true },
      });
      await audit(tx, actor, 'excise.vehicle.created', {
        vehicleId: created.id,
        plate: created.plate,
      });
      return vehicleView(created);
    });
  } catch (err: unknown) {
    throw duplicatePlate(err);
  }
}

/** Changing what decides the eligibility takes the confirmation away. */
export async function updateVehicle(
  db: PrismaClient,
  actor: ExciseActor,
  id: string,
  input: VehicleInput,
): Promise<VehicleView> {
  await requireExcise(db, actor.orgId);
  const data = vehicleData(input);
  try {
    return await withTransaction(db, async (tx) => {
      const before = await lockVehicle(tx, actor, id);
      if (before.archivedAt) {
        throw new ExciseError(
          'Il mezzo è archiviato: ripristinalo per modificarlo',
          'EXCISE_ARCHIVED',
          409,
        );
      }
      const changed =
        before.plate !== data.plate ||
        before.kind !== data.kind ||
        before.euroClass !== data.euroClass ||
        before.maxMassKg !== data.maxMassKg ||
        before.special !== data.special;
      const updated = await tx.exciseVehicle.update({
        where: { id },
        data: {
          ...data,
          ...(changed && before.status === 'CONFIRMED'
            ? { status: 'TO_CONFIRM', confirmedBy: null, confirmedAt: null }
            : {}),
        },
        include: { possession: true },
      });
      await audit(tx, actor, 'excise.vehicle.updated', {
        vehicleId: id,
        plate: updated.plate,
        unconfirmed: changed && before.status === 'CONFIRMED',
      });
      return vehicleView(updated);
    });
  } catch (err: unknown) {
    throw duplicatePlate(err);
  }
}

/** The office decides whether the vehicle counts, with its reason; null goes back to the check. */
export async function setVehicleEligibility(
  db: PrismaClient,
  actor: ExciseActor,
  id: string,
  input: { eligibility: ExciseEligibility | null; reason?: string | null },
): Promise<VehicleView> {
  await requireExcise(db, actor.orgId);
  const reason = textOf(input.reason, 'Motivo', 1000);
  if (input.eligibility && (!reason || reason.length < 3)) {
    throw new ExciseError('Scrivi il motivo della decisione', 'EXCISE_INVALID');
  }
  return withTransaction(db, async (tx) => {
    await lockVehicle(tx, actor, id);
    const updated = await tx.exciseVehicle.update({
      where: { id },
      data: {
        eligibility: input.eligibility,
        eligibilityReason: input.eligibility ? reason : null,
      },
      include: { possession: true },
    });
    await audit(tx, actor, 'excise.vehicle.eligibility', {
      vehicleId: id,
      eligibility: input.eligibility,
      reason: input.eligibility ? reason : null,
    });
    return vehicleView(updated);
  });
}

/** A person confirms the data of the vehicle as they are now. */
export async function confirmVehicle(
  db: PrismaClient,
  actor: ExciseActor,
  id: string,
): Promise<VehicleView> {
  await requireExcise(db, actor.orgId);
  return withTransaction(db, async (tx) => {
    const v = await lockVehicle(tx, actor, id);
    if (v.archivedAt) throw new ExciseError('Il mezzo è archiviato', 'EXCISE_ARCHIVED', 409);
    if (v.euroClass === null || v.maxMassKg === null) {
      throw new ExciseError(
        'Per confermare il mezzo servono classe Euro e massa complessiva',
        'EXCISE_INVALID',
      );
    }
    const updated = await tx.exciseVehicle.update({
      where: { id },
      data: { status: 'CONFIRMED', confirmedBy: actor.userId, confirmedAt: new Date() },
      include: { possession: true },
    });
    await audit(tx, actor, 'excise.vehicle.confirmed', { vehicleId: id, plate: v.plate });
    return vehicleView(updated);
  });
}

export async function setVehicleArchived(
  db: PrismaClient,
  actor: ExciseActor,
  id: string,
  archived: boolean,
): Promise<VehicleView> {
  await requireExcise(db, actor.orgId);
  return withTransaction(db, async (tx) => {
    const v = await lockVehicle(tx, actor, id);
    const updated = await tx.exciseVehicle.update({
      where: { id },
      data: { archivedAt: archived ? (v.archivedAt ?? new Date()) : null },
      include: { possession: true },
    });
    await audit(tx, actor, archived ? 'excise.vehicle.archived' : 'excise.vehicle.restored', {
      vehicleId: id,
      plate: v.plate,
    });
    return vehicleView(updated);
  });
}

// --- possession ------------------------------------------------------------------------------------

/** A period the vehicle was the company's; periods of one vehicle never overlap. */
export async function addPossession(
  db: PrismaClient,
  actor: ExciseActor,
  vehicleId: string,
  input: { from: string; to?: string | null; basis?: string | null },
): Promise<VehicleView> {
  await requireExcise(db, actor.orgId);
  const from = dayOf(input.from, 'Dal');
  const to = input.to ? dayOf(input.to, 'Al') : null;
  if (to && to < from) throw new ExciseError('«Al» viene prima di «Dal»', 'EXCISE_INVALID');
  const basis = textOf(input.basis, 'Titolo', 120);
  return withTransaction(db, async (tx) => {
    const v = await lockVehicle(tx, actor, vehicleId);
    if (v.archivedAt) throw new ExciseError('Il mezzo è archiviato', 'EXCISE_ARCHIVED', 409);
    const periods = await tx.exciseVehiclePossession.findMany({ where: { vehicleId } });
    if (periods.length >= MAX_PERIODS) {
      throw new ExciseError(`Al massimo ${MAX_PERIODS} periodi per mezzo`, 'EXCISE_INVALID');
    }
    const far = new Date('9999-12-31');
    const overlap = periods.find((p) => p.fromDate <= (to ?? far) && (p.toDate ?? far) >= from);
    if (overlap) {
      throw new ExciseError(
        `Il periodo si sovrappone a quello dal ${toIsoDate(overlap.fromDate)}`,
        'EXCISE_OVERLAP',
        409,
      );
    }
    await tx.exciseVehiclePossession.create({
      data: { vehicleId, fromDate: from, toDate: to, basis, createdBy: actor.userId },
    });
    await audit(tx, actor, 'excise.vehicle.possession_added', {
      vehicleId,
      from: toIsoDate(from),
      to: iso(to),
    });
    const updated = await tx.exciseVehicle.findUniqueOrThrow({
      where: { id: vehicleId },
      include: { possession: true },
    });
    return vehicleView(updated);
  });
}

/** A period entered by mistake is removed; the activity log keeps it. */
export async function removePossession(
  db: PrismaClient,
  actor: ExciseActor,
  vehicleId: string,
  periodId: string,
): Promise<VehicleView> {
  await requireExcise(db, actor.orgId);
  return withTransaction(db, async (tx) => {
    const v = await lockVehicle(tx, actor, vehicleId);
    if (v.archivedAt) throw new ExciseError('Il mezzo è archiviato', 'EXCISE_ARCHIVED', 409);
    const period = await tx.exciseVehiclePossession.findFirst({
      where: { id: periodId, vehicleId },
    });
    if (!period) throw new ExciseError('Periodo non trovato', 'EXCISE_NOT_FOUND', 404);
    await tx.exciseVehiclePossession.delete({ where: { id: periodId } });
    await audit(tx, actor, 'excise.vehicle.possession_removed', {
      vehicleId,
      from: toIsoDate(period.fromDate),
      to: iso(period.toDate),
    });
    const updated = await tx.exciseVehicle.findUniqueOrThrow({
      where: { id: vehicleId },
      include: { possession: true },
    });
    return vehicleView(updated);
  });
}

// --- km --------------------------------------------------------------------------------------------

/** The readings of one vehicle in one quarter: entered again, they replace the previous ones. */
export async function saveKmReading(
  db: PrismaClient,
  actor: ExciseActor,
  input: {
    vehicleId: string;
    quarter: string;
    start: number | string;
    end: number | string;
    source?: string | null;
  },
): Promise<{ id: string; total: string }> {
  await requireExcise(db, actor.orgId);
  if (!isQuarter(input.quarter))
    throw new ExciseError('Trimestre come «2026-Q3»', 'EXCISE_INVALID');
  const start = readingOf(input.start, 'Lettura iniziale');
  const end = readingOf(input.end, 'Lettura finale');
  if (end.lessThan(start)) {
    throw new ExciseError('La lettura finale è più bassa di quella iniziale', 'EXCISE_INVALID');
  }
  const source = textOf(input.source, 'Da dove vengono', 300);
  return withTransaction(db, async (tx) => {
    const v = await lockVehicle(tx, actor, input.vehicleId);
    if (v.archivedAt) throw new ExciseError('Il mezzo è archiviato', 'EXCISE_ARCHIVED', 409);
    const unit: ExciseMeterUnit = v.special ? 'HOURS' : 'KM';
    const saved = await tx.exciseKmReading.upsert({
      where: { vehicleId_quarter: { vehicleId: v.id, quarter: input.quarter } },
      create: {
        orgId: actor.orgId,
        vehicleId: v.id,
        quarter: input.quarter,
        startReading: start,
        endReading: end,
        unit,
        source,
        enteredBy: actor.userId,
      },
      update: { startReading: start, endReading: end, unit, source, enteredBy: actor.userId },
    });
    const total = end.minus(start).toFixed(1);
    await audit(tx, actor, 'excise.km.saved', {
      vehicleId: v.id,
      plate: v.plate,
      quarter: input.quarter,
      start: start.toFixed(1),
      end: end.toFixed(1),
      total,
    });
    return { id: saved.id, total };
  });
}

export async function deleteKmReading(
  db: PrismaClient,
  actor: ExciseActor,
  id: string,
): Promise<{ id: string }> {
  await requireExcise(db, actor.orgId);
  return withTransaction(db, async (tx) => {
    const r = await tx.exciseKmReading.findFirst({ where: { id, orgId: actor.orgId } });
    if (!r) throw new ExciseError('Lettura non trovata', 'EXCISE_NOT_FOUND', 404);
    await tx.exciseKmReading.delete({ where: { id } });
    await audit(tx, actor, 'excise.km.deleted', {
      vehicleId: r.vehicleId,
      quarter: r.quarter,
      start: r.startReading.toFixed(1),
      end: r.endReading.toFixed(1),
    });
    return { id };
  });
}
