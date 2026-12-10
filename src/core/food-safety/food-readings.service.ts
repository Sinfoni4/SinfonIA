import { Prisma } from '@prisma/client';

import { OutboxRepository } from '../../data/repositories/outbox.repository.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { parseIsoDate, todayInRome } from '../compliance/compliance.dates.js';
import { romeTimeOn } from '../notifications/quiet-hours.js';
import { personLabel } from '../sector/sector-records.service.js';

import { lotForReading } from './food-lots.service.js';
import { shiftDay } from './food-periods.js';
import { photosOfReadings, type ReadingPhoto } from './food-reading-photos.service.js';
import { NC_STATE_LABELS, PRODUCT_DECISION_LABELS } from './food-safety.catalog.js';
import { FoodSafetyError, requireFoodSafety, type FoodSafetyActor } from './food-safety.service.js';

import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';
import type { FoodLotState, FoodNcState, FoodProductDecision, PrismaClient } from '@prisma/client';

/**
 * Fase 7C-2 (AGR-07): the readings of the control points and the non-conformities.
 *
 * - A reading is recorded by who manages HACCP or by the person the point is given to; through a
 *   delegation with «Modificare» too. It may be measured up to 7 days back: recorded on a later
 *   day it is marked «registrata in ritardo». It never changes (trigger): a mistake is voided with
 *   a reason and recorded again.
 * - The limits are those of the version of the point in force when it was measured, copied on the
 *   reading: changing a point later does not rewrite the past.
 * - A value out of the limits, or a check «non conforme», opens a non-conformity «da valutare» by
 *   itself; one can also be opened by hand (a complaint, something seen during a check). It is
 *   closed with the action taken and the decision about the product; every step is kept.
 *
 * SinfonIA records what the company measured and decided: it does not judge whether the plan or
 * the decisions are right.
 */

export const FOOD_NC_OPENED = 'FOOD_NC_OPENED';
export const FOOD_NC_CLOSED = 'FOOD_NC_CLOSED';
export const FOOD_READINGS_MISSED = 'FOOD_READINGS_MISSED';
export { NC_STATE_LABELS, PRODUCT_DECISION_LABELS };

export type FoodNcPayload = { ncId: string; userId: string };
export type FoodReadingsMissedPayload = { missedIds: string[] };

/** How far back a reading may be measured (days, Rome). */
export const LATE_DAYS = 7;
const FUTURE_TOLERANCE_MS = 5 * 60_000;
const MAX_LIST = 1000;

// --- helpers ---------------------------------------------------------------------------------------

function textOf(value: string | null | undefined, label: string, max = 2000): string | null {
  const clean = (value ?? '').trim();
  if (clean.length > max) throw new FoodSafetyError(`${label}: al massimo ${max} caratteri`);
  return clean || null;
}

function requiredText(value: string | null | undefined, label: string, max = 2000): string {
  const clean = textOf(value, label, max);
  if (!clean || clean.length < 2) throw new FoodSafetyError(`${label}: obbligatorio`);
  return clean;
}

function numberOf(value: string | number | null | undefined): Prisma.Decimal | null {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value).trim().replace(',', '.');
  if (!/^-?\d{1,6}(\.\d{1,2})?$/.test(text)) {
    throw new FoodSafetyError('Valore: numero non valido (al massimo due decimali)');
  }
  return new Prisma.Decimal(text);
}

const decimalOf = (v: unknown): Prisma.Decimal | null =>
  typeof v === 'string' || typeof v === 'number' ? (v === '' ? null : new Prisma.Decimal(v)) : null;
const text = (d: Prisma.Decimal | null) => (d === null ? null : d.toString());

async function audit(tx: PrismaTx, actor: FoodSafetyActor, eventType: string, payload: object) {
  await new AuditService(tx).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType,
    payload: actor.actorOrgId ? { ...payload, actorOrgId: actor.actorOrgId } : payload,
  });
}

function requireManager(actor: FoodSafetyActor): void {
  if (!actor.canManage) {
    throw new FoodSafetyError(
      'Solo chi gestisce l’HACCP dell’azienda può farlo',
      403,
      'FOOD_SAFETY_FORBIDDEN',
    );
  }
}

/** The limits of the version of a point in force at an instant (from its history). */
async function limitsAt(tx: PrismaLike, pointId: string, at: Date) {
  const event = await tx.foodControlPointEvent.findFirst({
    where: { pointId, createdAt: { lte: at }, eventType: { in: ['CREATED', 'UPDATED'] } },
    orderBy: { version: 'desc' },
    select: { version: true, snapshot: true },
  });
  if (!event) return null;
  const s = (event.snapshot ?? {}) as { minValue?: unknown; maxValue?: unknown; unit?: unknown };
  return {
    version: event.version,
    minValue: decimalOf(s.minValue),
    maxValue: decimalOf(s.maxValue),
    unit: typeof s.unit === 'string' && s.unit ? s.unit : null,
  };
}

/** «6,8»: the decimal comma, as people write it. */
const itNumber = (d: Prisma.Decimal) => d.toString().replace('.', ',');

const limitWords = (
  min: Prisma.Decimal | null,
  max: Prisma.Decimal | null,
  unit: string | null,
) => {
  const u = unit ? ` ${unit}` : '';
  if (min !== null && max !== null) return `${itNumber(min)}–${itNumber(max)}${u}`;
  if (max !== null) return `≤ ${itNumber(max)}${u}`;
  if (min !== null) return `≥ ${itNumber(min)}${u}`;
  return '';
};

async function nextNcNumber(tx: PrismaTx, orgId: string, year: number): Promise<number> {
  const last = await tx.foodNonConformity.findFirst({
    where: { orgId, year },
    orderBy: { number: 'desc' },
    select: { number: true },
  });
  return (last?.number ?? 0) + 1;
}

async function openNc(
  tx: PrismaTx,
  actor: FoodSafetyActor,
  input: {
    establishmentId: string;
    pointId: string | null;
    readingId: string | null;
    lotId?: string | null;
    description: string;
  },
  now: Date,
): Promise<{ id: string; year: number; number: number }> {
  const year = Number(todayInRome(now).slice(0, 4));
  const number = await nextNcNumber(tx, actor.orgId, year);
  const nc = await tx.foodNonConformity.create({
    data: {
      orgId: actor.orgId,
      establishmentId: input.establishmentId,
      pointId: input.pointId,
      readingId: input.readingId,
      lotId: input.lotId ?? null,
      year,
      number,
      description: input.description,
      openedAt: now,
      openedBy: actor.userId,
      actorOrgId: actor.actorOrgId ?? null,
    },
    select: { id: true, year: true, number: true },
  });
  await tx.foodNcEvent.create({
    data: {
      orgId: actor.orgId,
      ncId: nc.id,
      eventType: 'OPENED',
      state: 'OPEN',
      note: input.readingId ? 'Aperta dalla rilevazione.' : null,
      userId: actor.userId,
      actorOrgId: actor.actorOrgId ?? null,
    },
  });
  await new OutboxRepository(tx).createMessage({
    tenantId: actor.orgId,
    eventType: FOOD_NC_OPENED,
    payload: { ncId: nc.id, userId: actor.userId } satisfies FoodNcPayload,
  });
  return nc;
}

// --- readings --------------------------------------------------------------------------------------

export type ReadingInput = {
  pointId: string;
  /** ISO date-time; now when missing. */
  measuredAt?: string | null;
  value?: string | number | null;
  /** For a point without limits: the check went well or not. */
  conform?: boolean | null;
  notes?: string | null;
  /** Fase 7C-3a: the lot, required for a point checked «a ogni lotto», refused for the others. */
  lotId?: string | null;
};

export type ReadingResult = {
  id: string;
  conform: boolean;
  late: boolean;
  nonConformity: { id: string; year: number; number: number } | null;
  lot: { id: string; code: string; state: FoodLotState } | null;
  /** A non-conformity opened on an active lot: the person is asked whether to block it. */
  proposeBlock: boolean;
};

export async function recordReading(
  db: PrismaClient,
  actor: FoodSafetyActor,
  input: ReadingInput,
  now = new Date(),
): Promise<ReadingResult> {
  await requireFoodSafety(db, actor.orgId);
  const measuredAt = input.measuredAt ? new Date(input.measuredAt) : now;
  if (Number.isNaN(measuredAt.getTime())) throw new FoodSafetyError('Data e ora non valide');
  if (measuredAt.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) {
    throw new FoodSafetyError('Una rilevazione non può essere nel futuro');
  }
  const today = todayInRome(now);
  const earliest = romeTimeOn(shiftDay(today, -LATE_DAYS), 0);
  if (measuredAt.getTime() < earliest.getTime()) {
    throw new FoodSafetyError(
      `Si registrano rilevazioni fino a ${LATE_DAYS} giorni indietro: per quelle più vecchie scrivi una non conformità o una nota`,
    );
  }
  const notes = textOf(input.notes, 'Note');
  return withTransaction(db, async (tx) => {
    const point = await tx.foodControlPoint.findFirst({
      where: { id: input.pointId, orgId: actor.orgId },
      include: { establishment: { select: { archivedAt: true } } },
    });
    if (!point) {
      throw new FoodSafetyError('Punto di controllo non trovato', 404, 'FOOD_SAFETY_NOT_FOUND');
    }
    if (point.archivedAt || point.establishment.archivedAt) {
      throw new FoodSafetyError('Il punto di controllo è archiviato', 409);
    }
    if (!actor.canManage && point.assigneeId !== actor.userId) {
      throw new FoodSafetyError(
        'Registrano le rilevazioni chi gestisce l’HACCP e la persona incaricata del punto',
        403,
        'FOOD_SAFETY_FORBIDDEN',
      );
    }
    let lot: ReadingResult['lot'] = null;
    if (point.frequency === 'BATCH') {
      if (!input.lotId)
        throw new FoodSafetyError('Questo punto si controlla a ogni lotto: scegli il lotto');
      lot = await lotForReading(tx, actor.orgId, point.establishmentId, input.lotId);
    } else if (input.lotId) {
      throw new FoodSafetyError('Il lotto si indica solo per i punti controllati a ogni lotto');
    }
    const limits = await limitsAt(tx, point.id, measuredAt);
    if (!limits) throw new FoodSafetyError('A quell’ora il punto di controllo non esisteva ancora');
    const hasLimits = limits.minValue !== null || limits.maxValue !== null;
    let value: Prisma.Decimal | null = null;
    let conform: boolean;
    if (hasLimits) {
      value = numberOf(input.value);
      if (value === null) throw new FoodSafetyError('Scrivi il valore misurato');
      conform =
        (limits.minValue === null || value.gte(limits.minValue)) &&
        (limits.maxValue === null || value.lte(limits.maxValue));
    } else {
      if (input.value !== null && input.value !== undefined && input.value !== '') {
        throw new FoodSafetyError('Questo punto non ha limiti: indica solo se è conforme');
      }
      if (typeof input.conform !== 'boolean') {
        throw new FoodSafetyError('Indica se il controllo è conforme o non conforme');
      }
      conform = input.conform;
    }
    const late = todayInRome(measuredAt) !== today;
    const reading = await tx.foodReading.create({
      data: {
        orgId: actor.orgId,
        establishmentId: point.establishmentId,
        pointId: point.id,
        pointVersion: limits.version,
        measuredAt,
        value,
        minValue: limits.minValue,
        maxValue: limits.maxValue,
        unit: hasLimits ? limits.unit : null,
        conform,
        lotId: lot?.id ?? null,
        late,
        notes,
        recordedBy: actor.userId,
        actorOrgId: actor.actorOrgId ?? null,
        createdAt: now,
      },
      select: { id: true },
    });
    let nonConformity: ReadingResult['nonConformity'] = null;
    if (!conform) {
      const name = `${point.code ? `${point.code} · ` : ''}${point.name}${lot ? ` (lotto ${lot.code})` : ''}`;
      const description = hasLimits
        ? `${name}: valore ${itNumber(value as Prisma.Decimal)}${
            limits.unit ? ` ${limits.unit}` : ''
          } fuori dai limiti (${limitWords(limits.minValue, limits.maxValue, limits.unit)}).`
        : `${name}: controllo non conforme.`;
      nonConformity = await openNc(
        tx,
        actor,
        {
          establishmentId: point.establishmentId,
          pointId: point.id,
          readingId: reading.id,
          lotId: lot?.id ?? null,
          description: notes ? `${description} ${notes}` : description,
        },
        now,
      );
    }
    await audit(tx, actor, 'food_safety.reading.recorded', {
      pointId: point.id,
      readingId: reading.id,
      conform,
      late,
      ncId: nonConformity?.id ?? null,
    });
    return {
      id: reading.id,
      conform,
      late,
      nonConformity,
      lot,
      proposeBlock: Boolean(nonConformity && lot?.state === 'ACTIVE'),
    };
  });
}

/** A mistake is voided, never changed: once, with the reason. The non-conformity it opened stays. */
export async function voidReading(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  reason: string,
  now = new Date(),
): Promise<{ id: string }> {
  await requireFoodSafety(db, actor.orgId);
  const why = requiredText(reason, 'Motivo dell’annullamento');
  return withTransaction(db, async (tx) => {
    const reading = await tx.foodReading.findFirst({
      where: { id, orgId: actor.orgId },
      include: { nonConformity: { select: { id: true, state: true } } },
    });
    if (!reading) {
      throw new FoodSafetyError('Rilevazione non trovata', 404, 'FOOD_SAFETY_NOT_FOUND');
    }
    const own = reading.recordedBy === actor.userId && !reading.actorOrgId && !actor.actorOrgId;
    if (!actor.canManage && !own) {
      throw new FoodSafetyError(
        'Annullano una rilevazione chi l’ha registrata e chi gestisce l’HACCP',
        403,
        'FOOD_SAFETY_FORBIDDEN',
      );
    }
    const voided = await tx.foodReading.updateMany({
      where: { id, voidedAt: null },
      data: { voidedAt: now, voidedBy: actor.userId, voidReason: why },
    });
    if (voided.count === 0) throw new FoodSafetyError('La rilevazione è già annullata', 409);
    const nc = reading.nonConformity;
    if (nc && nc.state !== 'CLOSED') {
      await tx.foodNcEvent.create({
        data: {
          orgId: actor.orgId,
          ncId: nc.id,
          eventType: 'NOTE',
          state: nc.state,
          note: `La rilevazione che l’ha aperta è stata annullata: ${why}`,
          userId: actor.userId,
          actorOrgId: actor.actorOrgId ?? null,
        },
      });
    }
    await audit(tx, actor, 'food_safety.reading.voided', { readingId: id });
    return { id };
  });
}

export type ReadingView = {
  id: string;
  establishmentId: string;
  point: { id: string; code: string | null; name: string };
  pointVersion: number;
  measuredAt: Date;
  value: string | null;
  minValue: string | null;
  maxValue: string | null;
  unit: string | null;
  conform: boolean;
  late: boolean;
  notes: string | null;
  /** Who recorded it; null for a delegate. */
  by: string | null;
  viaDelegation: boolean;
  /** Recorded by the person asking (who may void it even without managing HACCP). */
  mine: boolean;
  createdAt: Date;
  voided: { at: Date; reason: string | null } | null;
  nonConformity: { id: string; year: number; number: number; state: FoodNcState } | null;
  /** Fase 7C-3a: the lot of a point checked «a ogni lotto». */
  lot: { id: string; code: string } | null;
  /** Fase 7C-3b-2: the photos (or PDFs) attached, only added. */
  photos: ReadingPhoto[];
};

export type ReadingQuery = {
  establishmentId?: string;
  pointId?: string;
  /** YYYY-MM-DD (Rome), both included; the last 30 days when missing. */
  from?: string;
  to?: string;
};

export function rangeOf(query: { from?: string; to?: string }, now: Date, maxDays = 366) {
  const today = todayInRome(now);
  const to = query.to ?? today;
  const from = query.from ?? shiftDay(to, -29);
  if (!parseIsoDate(from) || !parseIsoDate(to)) throw new FoodSafetyError('Periodo non valido');
  if (from > to) throw new FoodSafetyError('Il periodo finisce prima di cominciare');
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (days >= maxDays) throw new FoodSafetyError(`Al massimo ${maxDays} giorni per volta`);
  return { from, to, start: romeTimeOn(from, 0), end: romeTimeOn(shiftDay(to, 1), 0) };
}

async function peopleOf(db: PrismaLike, actor: FoodSafetyActor, ids: Array<string | null>) {
  if (actor.actorOrgId) return new Map<string, string>();
  const wanted = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (wanted.length === 0) return new Map<string, string>();
  const users = await db.user.findMany({
    where: { id: { in: wanted } },
    select: { id: true, email: true },
  });
  return new Map(users.map((u) => [u.id, personLabel(u)]));
}

export async function listReadings(
  db: PrismaLike,
  actor: FoodSafetyActor,
  query: ReadingQuery,
  now = new Date(),
): Promise<ReadingView[]> {
  await requireFoodSafety(db, actor.orgId);
  const range = rangeOf(query, now);
  const rows = await db.foodReading.findMany({
    where: {
      orgId: actor.orgId,
      ...(query.establishmentId ? { establishmentId: query.establishmentId } : {}),
      ...(query.pointId ? { pointId: query.pointId } : {}),
      ...(actor.seesAll ? {} : { point: { assigneeId: actor.userId } }),
      measuredAt: { gte: range.start, lt: range.end },
    },
    orderBy: [{ measuredAt: 'desc' }, { createdAt: 'desc' }],
    take: MAX_LIST,
    include: {
      point: { select: { id: true, code: true, name: true } },
      nonConformity: { select: { id: true, year: true, number: true, state: true } },
      lot: { select: { id: true, code: true } },
    },
  });
  const [who, photos] = await Promise.all([
    peopleOf(
      db,
      actor,
      rows.map((r) => r.recordedBy),
    ),
    photosOfReadings(
      db,
      actor,
      rows.map((r) => r.id),
    ),
  ]);
  return rows.map((r) => ({
    id: r.id,
    establishmentId: r.establishmentId,
    point: r.point,
    pointVersion: r.pointVersion,
    measuredAt: r.measuredAt,
    value: text(r.value),
    minValue: text(r.minValue),
    maxValue: text(r.maxValue),
    unit: r.unit,
    conform: r.conform,
    late: r.late,
    notes: r.notes,
    by: r.actorOrgId ? null : r.recordedBy ? (who.get(r.recordedBy) ?? null) : null,
    viaDelegation: Boolean(r.actorOrgId),
    mine: r.recordedBy === actor.userId && !r.actorOrgId && !actor.actorOrgId,
    createdAt: r.createdAt,
    voided: r.voidedAt ? { at: r.voidedAt, reason: r.voidReason } : null,
    nonConformity: r.nonConformity,
    lot: r.lot,
    photos: photos.get(r.id) ?? [],
  }));
}

// --- non-conformities ------------------------------------------------------------------------------

export type NcInput = {
  establishmentId: string;
  pointId?: string | null;
  /** Fase 7C-3a: the lot concerned, of the same plant. */
  lotId?: string | null;
  description: string;
};

/** A non-conformity opened by hand: a complaint, something seen during a check. */
export async function createNonConformity(
  db: PrismaClient,
  actor: FoodSafetyActor,
  input: NcInput,
  now = new Date(),
): Promise<{ id: string; year: number; number: number }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  const description = requiredText(input.description, 'Descrizione');
  return withTransaction(db, async (tx) => {
    const est = await tx.foodEstablishment.findFirst({
      where: { id: input.establishmentId, orgId: actor.orgId },
      select: { id: true, archivedAt: true },
    });
    if (!est) throw new FoodSafetyError('Stabilimento non trovato', 404, 'FOOD_SAFETY_NOT_FOUND');
    if (est.archivedAt) throw new FoodSafetyError('Lo stabilimento è archiviato', 409);
    if (input.pointId) {
      const point = await tx.foodControlPoint.findFirst({
        where: { id: input.pointId, orgId: actor.orgId, establishmentId: est.id },
        select: { id: true },
      });
      if (!point) throw new FoodSafetyError('Il punto non è di questo stabilimento');
    }
    const lot = await lotForReading(tx, actor.orgId, est.id, input.lotId);
    const nc = await openNc(
      tx,
      actor,
      {
        establishmentId: est.id,
        pointId: input.pointId ?? null,
        readingId: null,
        lotId: lot?.id ?? null,
        description,
      },
      now,
    );
    await audit(tx, actor, 'food_safety.nc.opened', { ncId: nc.id, manual: true });
    return nc;
  });
}

async function ncOf(tx: PrismaTx, actor: FoodSafetyActor, id: string) {
  const nc = await tx.foodNonConformity.findFirst({ where: { id, orgId: actor.orgId } });
  if (!nc) throw new FoodSafetyError('Non conformità non trovata', 404, 'FOOD_SAFETY_NOT_FOUND');
  if (nc.state === 'CLOSED') throw new FoodSafetyError('La non conformità è chiusa', 409);
  return nc;
}

/** «Azione in corso»: what is being done, in words. Also a further note while it is open. */
export async function progressNonConformity(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  note: string,
): Promise<{ id: string; state: FoodNcState }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  const what = requiredText(note, 'Cosa si sta facendo');
  return withTransaction(db, async (tx) => {
    const nc = await ncOf(tx, actor, id);
    const first = nc.state === 'OPEN';
    if (first) {
      await tx.foodNonConformity.update({ where: { id }, data: { state: 'IN_PROGRESS' } });
    }
    await tx.foodNcEvent.create({
      data: {
        orgId: actor.orgId,
        ncId: id,
        eventType: first ? 'IN_PROGRESS' : 'NOTE',
        state: 'IN_PROGRESS',
        note: what,
        userId: actor.userId,
        actorOrgId: actor.actorOrgId ?? null,
      },
    });
    await audit(tx, actor, 'food_safety.nc.progress', { ncId: id });
    return { id, state: 'IN_PROGRESS' };
  });
}

export type NcCloseInput = {
  actionTaken: string;
  productDecision: FoodProductDecision;
  productNotes?: string | null;
};

/** Closed with the action taken and the decision about the product («altro» needs its words). */
export async function closeNonConformity(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  input: NcCloseInput,
  now = new Date(),
): Promise<{ id: string; state: FoodNcState }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  const actionTaken = requiredText(input.actionTaken, 'Azione fatta');
  if (!(input.productDecision in PRODUCT_DECISION_LABELS)) {
    throw new FoodSafetyError('Scegli cosa si è deciso del prodotto');
  }
  const productNotes = textOf(input.productNotes, 'Note sul prodotto');
  if (input.productDecision === 'OTHER' && !productNotes) {
    throw new FoodSafetyError('Con «altro» descrivi cosa si è deciso del prodotto');
  }
  return withTransaction(db, async (tx) => {
    await ncOf(tx, actor, id);
    await tx.foodNonConformity.update({
      where: { id },
      data: {
        state: 'CLOSED',
        actionTaken,
        productDecision: input.productDecision,
        productNotes,
        closedAt: now,
        closedBy: actor.userId,
      },
    });
    await tx.foodNcEvent.create({
      data: {
        orgId: actor.orgId,
        ncId: id,
        eventType: 'CLOSED',
        state: 'CLOSED',
        note: `${actionTaken} — ${PRODUCT_DECISION_LABELS[input.productDecision]}${
          productNotes ? `: ${productNotes}` : ''
        }`,
        userId: actor.userId,
        actorOrgId: actor.actorOrgId ?? null,
      },
    });
    await new OutboxRepository(tx).createMessage({
      tenantId: actor.orgId,
      eventType: FOOD_NC_CLOSED,
      payload: { ncId: id, userId: actor.userId } satisfies FoodNcPayload,
    });
    await audit(tx, actor, 'food_safety.nc.closed', { ncId: id });
    return { id, state: 'CLOSED' };
  });
}

export type NcView = {
  id: string;
  year: number;
  number: number;
  establishmentId: string;
  point: {
    id: string;
    code: string | null;
    name: string;
    correctiveAction: string | null;
    ccp: boolean;
  } | null;
  reading: { id: string; measuredAt: Date; voided: boolean } | null;
  /** Fase 7C-3a: the lot concerned. */
  lot: { id: string; code: string; state: FoodLotState } | null;
  description: string;
  state: FoodNcState;
  actionTaken: string | null;
  productDecision: FoodProductDecision | null;
  productNotes: string | null;
  openedAt: Date;
  closedAt: Date | null;
  viaDelegation: boolean;
  events: Array<{
    eventType: string;
    state: FoodNcState;
    note: string | null;
    by: string | null;
    viaDelegation: boolean;
    createdAt: Date;
  }>;
};

export type NcQuery = { establishmentId?: string; state?: FoodNcState; year?: number };

export async function listNonConformities(
  db: PrismaLike,
  actor: FoodSafetyActor,
  query: NcQuery = {},
): Promise<NcView[]> {
  await requireFoodSafety(db, actor.orgId);
  const rows = await db.foodNonConformity.findMany({
    where: {
      orgId: actor.orgId,
      ...(query.establishmentId ? { establishmentId: query.establishmentId } : {}),
      ...(query.state ? { state: query.state } : {}),
      ...(query.year ? { year: query.year } : {}),
      ...(actor.seesAll ? {} : { point: { assigneeId: actor.userId } }),
    },
    orderBy: [{ year: 'desc' }, { number: 'desc' }],
    take: MAX_LIST,
    include: {
      point: { select: { id: true, code: true, name: true, correctiveAction: true, ccp: true } },
      reading: { select: { id: true, measuredAt: true, voidedAt: true } },
      lot: { select: { id: true, code: true, state: true } },
      events: { orderBy: { createdAt: 'asc' } },
    },
  });
  const who = await peopleOf(
    db,
    actor,
    rows.flatMap((r) => r.events.map((e) => e.userId)),
  );
  return rows.map((r) => ({
    id: r.id,
    year: r.year,
    number: r.number,
    establishmentId: r.establishmentId,
    point: r.point,
    reading: r.reading
      ? { id: r.reading.id, measuredAt: r.reading.measuredAt, voided: Boolean(r.reading.voidedAt) }
      : null,
    lot: r.lot,
    description: r.description,
    state: r.state,
    actionTaken: r.actionTaken,
    productDecision: r.productDecision,
    productNotes: r.productNotes,
    openedAt: r.openedAt,
    closedAt: r.closedAt,
    viaDelegation: Boolean(r.actorOrgId),
    events: r.events.map((e) => ({
      eventType: e.eventType,
      state: e.state,
      note: e.note,
      by: e.actorOrgId ? null : e.userId ? (who.get(e.userId) ?? null) : null,
      viaDelegation: Boolean(e.actorOrgId),
      createdAt: e.createdAt,
    })),
  }));
}
