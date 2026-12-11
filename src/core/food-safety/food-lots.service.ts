import { Prisma } from '@prisma/client';

import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { parseIsoDate, todayInRome, toIsoDate } from '../compliance/compliance.dates.js';
import { personLabel } from '../sector/sector-records.service.js';

import { LOT_UNIT_LABELS } from './food-safety.catalog.js';
import {
  documentOf,
  FoodSafetyError,
  requireFoodSafety,
  type FoodSafetyActor,
} from './food-safety.service.js';

import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';
import type {
  FoodLotDateKind,
  FoodLotInputKind,
  FoodLotOutputKind,
  FoodLotState,
  FoodLotUnit,
  FoodNcState,
  PrismaClient,
} from '@prisma/client';

/**
 * Fase 7C-3a (AGR-07): the lots produced in a plant, what went into them and where they went.
 * - A lot has a code unique in the company; it is never deleted, only blocked, released or closed,
 *   and every change is in its history with the reason.
 * - What went in (a raw material from a supplier, written as name and VAT until Odoo, or another
 *   lot of the company) and what went out (a customer, or the direct sale as one aggregate) never
 *   change: a wrong row is voided once with its reason and stays visible.
 * - The traceability is «one step back, one step forward» (Reg. CE 178/2002, art. 18), followed
 *   through the lots of the company; from a lot of a supplier it finds our lots and their customers.
 * - The checks never block: more out than produced, an expired lot still active, a lot without
 *   inputs, an open non-conformity (which proposes blocking the lot, never does it by itself).
 * Lots and their movements are written by who manages HACCP (or a delegation with UPDATE); a member
 * sees the list of lots, to record a reading on one, not their suppliers and customers.
 */

export const LOT_CODE_MAX = 60;
const MAX_LOTS = 2000;
const MAX_TRACE_DEPTH = 10;
const MAX_LIST = 500;

// --- helpers (shared with the withdrawals and recalls of 7C-3b-1) ---------------------------------

export function textOf(value: string | null | undefined, label: string, max = 300): string | null {
  const clean = (value ?? '').trim();
  if (clean.length > max) throw new FoodSafetyError(`${label}: al massimo ${max} caratteri`);
  return clean || null;
}

export function requiredText(value: string | null | undefined, label: string, max = 300): string {
  const clean = textOf(value, label, max);
  if (!clean) throw new FoodSafetyError(`${label}: obbligatorio`);
  return clean;
}

export function reasonOf(value: string | null | undefined, label = 'Motivo'): string {
  const clean = textOf(value, label, 2000);
  if (!clean || clean.length < 2) throw new FoodSafetyError(`${label}: obbligatorio`);
  return clean;
}

export function dayOf(value: string | null | undefined, label: string, required: true): Date;
export function dayOf(
  value: string | null | undefined,
  label: string,
  required?: false,
): Date | null;
export function dayOf(
  value: string | null | undefined,
  label: string,
  required = false,
): Date | null {
  if (value === null || value === undefined || value === '') {
    if (required) throw new FoodSafetyError(`${label}: obbligatoria`);
    return null;
  }
  const day = parseIsoDate(value);
  if (!day) throw new FoodSafetyError(`${label}: data non valida`);
  return day;
}

/** A quantity above zero, with up to three decimals («12,5» or «12.5»). */
function quantityOf(
  value: string | number | null | undefined,
  label: string,
  required: boolean,
): Prisma.Decimal | null {
  if (value === null || value === undefined || value === '') {
    if (required) throw new FoodSafetyError(`${label}: obbligatoria`);
    return null;
  }
  const text = String(value).trim().replace(',', '.');
  if (!/^\d{1,9}(\.\d{1,3})?$/.test(text) || Number(text) <= 0) {
    throw new FoodSafetyError(`${label}: un numero maggiore di zero, al massimo tre decimali`);
  }
  return new Prisma.Decimal(text);
}

/** A VAT number or tax code as written, without spaces, upper case; letters and digits only. */
export function vatOf(value: string | null | undefined): string | null {
  const clean = (value ?? '').replace(/\s+/g, '').toUpperCase();
  if (!clean) return null;
  if (!/^[A-Z0-9]{8,16}$/.test(clean)) {
    throw new FoodSafetyError('Partita IVA o codice fiscale: da 8 a 16 lettere o cifre');
  }
  return clean;
}

const iso = (d: Date | null) => (d ? toIsoDate(d) : null);
const qty = (d: Prisma.Decimal | null) => (d === null ? null : d.toString());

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
      'Lotti, ingressi e uscite li registra chi gestisce l’HACCP dell’azienda',
      403,
      'FOOD_SAFETY_FORBIDDEN',
    );
  }
}

function requireAll(actor: FoodSafetyActor): void {
  if (!actor.seesAll) {
    throw new FoodSafetyError(
      'Fornitori, clienti e tracciabilità dei lotti li vede chi vede tutto l’HACCP dell’azienda',
      403,
      'FOOD_SAFETY_FORBIDDEN',
    );
  }
}

export async function peopleOf(db: PrismaLike, actor: FoodSafetyActor, ids: Array<string | null>) {
  if (actor.actorOrgId) return new Map<string, string>();
  const wanted = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (wanted.length === 0) return new Map<string, string>();
  const users = await db.user.findMany({
    where: { id: { in: wanted } },
    select: { id: true, email: true },
  });
  return new Map(users.map((u) => [u.id, personLabel(u)]));
}

async function lotOf(tx: PrismaLike, actor: FoodSafetyActor, id: string) {
  const lot = await tx.foodLot.findFirst({ where: { id, orgId: actor.orgId } });
  if (!lot) throw new FoodSafetyError('Lotto non trovato', 404, 'FOOD_SAFETY_NOT_FOUND');
  return lot;
}

type LotRow = Awaited<ReturnType<typeof lotOf>>;

function snapshotOf(lot: LotRow): Prisma.InputJsonObject {
  return {
    code: lot.code,
    product: lot.product,
    producedOn: iso(lot.producedOn),
    quantity: lot.quantity.toString(),
    unit: lot.unit,
    bestBefore: iso(lot.bestBefore),
    bestBeforeKind: lot.bestBeforeKind,
    notes: lot.notes,
  };
}

async function logEvent(
  tx: PrismaTx,
  actor: FoodSafetyActor,
  lot: LotRow,
  eventType: 'CREATED' | 'UPDATED' | 'BLOCKED' | 'RELEASED' | 'CLOSED',
  reason: string | null,
) {
  await tx.foodLotEvent.create({
    data: {
      orgId: actor.orgId,
      lotId: lot.id,
      eventType,
      state: lot.state,
      snapshot: snapshotOf(lot),
      reason,
      userId: actor.userId,
      actorOrgId: actor.actorOrgId ?? null,
    },
  });
}

// --- lots ------------------------------------------------------------------------------------------

export type LotInput = {
  establishmentId: string;
  code: string;
  product: string;
  producedOn: string;
  quantity: string | number;
  unit: FoodLotUnit;
  bestBefore?: string | null;
  bestBeforeKind?: FoodLotDateKind | null;
  notes?: string | null;
};

function lotData(input: Omit<LotInput, 'establishmentId'>, now: Date) {
  const code = requiredText(input.code, 'Codice del lotto', LOT_CODE_MAX);
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ./_-]*$/u.test(code)) {
    throw new FoodSafetyError('Codice del lotto: lettere, cifre, spazi e . / _ - soltanto');
  }
  const producedOn = dayOf(input.producedOn, 'Data di produzione', true);
  if (toIsoDate(producedOn) > todayInRome(now)) {
    throw new FoodSafetyError('La data di produzione non può essere nel futuro');
  }
  const bestBefore = dayOf(input.bestBefore, 'Data sull’etichetta');
  const bestBeforeKind = bestBefore ? (input.bestBeforeKind ?? null) : null;
  if (bestBefore && !bestBeforeKind) {
    throw new FoodSafetyError('Indica se la data sull’etichetta è una scadenza o un TMC');
  }
  if (bestBefore && bestBefore < producedOn) {
    throw new FoodSafetyError('La data sull’etichetta viene prima della produzione');
  }
  return {
    code,
    product: requiredText(input.product, 'Prodotto', 200),
    producedOn,
    quantity: quantityOf(input.quantity, 'Quantità prodotta', true)!,
    unit: input.unit,
    bestBefore,
    bestBeforeKind,
    notes: textOf(input.notes, 'Note', 2000),
  };
}

export async function createLot(
  db: PrismaClient,
  actor: FoodSafetyActor,
  input: LotInput,
  now = new Date(),
): Promise<{ id: string; code: string }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  const data = lotData(input, now);
  return withTransaction(db, (tx) => insertLot(tx, actor, input.establishmentId, data));
}

/**
 * Fase 7D-2b: a lot created inside another transaction (the bottling of the cellar), with the same
 * checks: HACCP on, a manager, an establishment not archived, a code not taken.
 */
export async function createLotIn(
  tx: PrismaTx,
  actor: FoodSafetyActor,
  input: LotInput,
  now = new Date(),
): Promise<{ id: string; code: string }> {
  await requireFoodSafety(tx, actor.orgId);
  requireManager(actor);
  return insertLot(tx, actor, input.establishmentId, lotData(input, now));
}

async function insertLot(
  tx: PrismaTx,
  actor: FoodSafetyActor,
  establishmentId: string,
  data: ReturnType<typeof lotData>,
): Promise<{ id: string; code: string }> {
  const est = await tx.foodEstablishment.findFirst({
    where: { id: establishmentId, orgId: actor.orgId },
    select: { id: true, archivedAt: true },
  });
  if (!est) throw new FoodSafetyError('Stabilimento non trovato', 404, 'FOOD_SAFETY_NOT_FOUND');
  if (est.archivedAt) throw new FoodSafetyError('Lo stabilimento è archiviato', 409);
  if ((await tx.foodLot.count({ where: { orgId: actor.orgId } })) >= MAX_LOTS) {
    throw new FoodSafetyError(`Al massimo ${MAX_LOTS} lotti per azienda`, 409);
  }
  const taken = await tx.foodLot.findFirst({
    where: { orgId: actor.orgId, code: { equals: data.code, mode: 'insensitive' } },
    select: { id: true },
  });
  if (taken) {
    throw new FoodSafetyError(
      `C’è già un lotto con il codice «${data.code}»`,
      409,
      'FOOD_LOT_CODE_TAKEN',
    );
  }
  const lot = await tx.foodLot.create({
    data: {
      ...data,
      orgId: actor.orgId,
      establishmentId: est.id,
      createdBy: actor.userId,
      actorOrgId: actor.actorOrgId ?? null,
    },
  });
  await logEvent(tx, actor, lot, 'CREATED', null);
  await audit(tx, actor, 'food_safety.lot.created', { lotId: lot.id, code: lot.code });
  return { id: lot.id, code: lot.code };
}

/** A correction of the data of a lot (not closed), with its reason; the history keeps both. */
export async function updateLot(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  input: Omit<LotInput, 'establishmentId'> & { reason: string },
  now = new Date(),
): Promise<{ id: string }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  const data = lotData(input, now);
  const reason = reasonOf(input.reason, 'Motivo della correzione');
  return withTransaction(db, async (tx) => {
    const lot = await lotOf(tx, actor, id);
    if (lot.state === 'CLOSED') throw new FoodSafetyError('Il lotto è chiuso', 409);
    if (data.code.toLowerCase() !== lot.code.toLowerCase()) {
      const taken = await tx.foodLot.findFirst({
        where: {
          orgId: actor.orgId,
          code: { equals: data.code, mode: 'insensitive' },
          id: { not: lot.id },
        },
        select: { id: true },
      });
      if (taken) {
        throw new FoodSafetyError(
          `C’è già un lotto con il codice «${data.code}»`,
          409,
          'FOOD_LOT_CODE_TAKEN',
        );
      }
    }
    const updated = await tx.foodLot.update({ where: { id: lot.id }, data });
    await logEvent(tx, actor, updated, 'UPDATED', reason);
    await audit(tx, actor, 'food_safety.lot.updated', { lotId: lot.id, reason });
    return { id: lot.id };
  });
}

const STATE_MOVES: Record<
  'block' | 'release' | 'close',
  { from: FoodLotState[]; to: FoodLotState; event: 'BLOCKED' | 'RELEASED' | 'CLOSED' }
> = {
  block: { from: ['ACTIVE'], to: 'BLOCKED', event: 'BLOCKED' },
  release: { from: ['BLOCKED'], to: 'ACTIVE', event: 'RELEASED' },
  close: { from: ['ACTIVE', 'BLOCKED'], to: 'CLOSED', event: 'CLOSED' },
};

/** Block (it must not leave), release or close a lot, always with the reason. */
export async function moveLot(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  move: 'block' | 'release' | 'close',
  reasonText: string,
): Promise<{ id: string; state: FoodLotState }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  const reason = reasonOf(reasonText);
  const rule = STATE_MOVES[move];
  return withTransaction(db, async (tx) => {
    const lot = await lotOf(tx, actor, id);
    if (!rule.from.includes(lot.state)) {
      throw new FoodSafetyError(
        move === 'release'
          ? 'Si sblocca solo un lotto bloccato'
          : move === 'block'
            ? 'Si blocca solo un lotto attivo'
            : 'Il lotto è già chiuso',
        409,
      );
    }
    const updated = await tx.foodLot.update({ where: { id: lot.id }, data: { state: rule.to } });
    await logEvent(tx, actor, updated, rule.event, reason);
    await audit(tx, actor, `food_safety.lot.${rule.event.toLowerCase()}`, {
      lotId: lot.id,
      reason,
    });
    return { id: lot.id, state: rule.to };
  });
}

/**
 * Fase 7C-3b-1: blocks an active lot inside the transaction of a withdrawal or recall, after the
 * person confirmed it; a lot already blocked or closed is left as it is. True when it was blocked.
 */
export async function blockLotInTx(
  tx: PrismaTx,
  actor: FoodSafetyActor,
  lotId: string,
  reason: string,
): Promise<boolean> {
  const lot = await lotOf(tx, actor, lotId);
  if (lot.state !== 'ACTIVE') return false;
  const updated = await tx.foodLot.update({ where: { id: lot.id }, data: { state: 'BLOCKED' } });
  await logEvent(tx, actor, updated, 'BLOCKED', reason);
  await audit(tx, actor, 'food_safety.lot.blocked', { lotId: lot.id, reason });
  return true;
}

// --- inputs and outputs ----------------------------------------------------------------------------

export type LotInputRow = {
  kind: FoodLotInputKind;
  supplierName?: string | null;
  supplierVat?: string | null;
  supplierLot?: string | null;
  sourceLotId?: string | null;
  receivedOn: string;
  quantity?: string | number | null;
  unit?: FoodLotUnit | null;
  documentId?: string | null;
  notes?: string | null;
};

/** Whether `ancestor` is already among what went into `lotId`, through the lots (no loops). */
async function goesInto(tx: PrismaLike, lotId: string, ancestor: string): Promise<boolean> {
  let frontier = [lotId];
  const seen = new Set<string>(frontier);
  for (let depth = 0; depth < 50 && frontier.length > 0; depth++) {
    const rows = await tx.foodLotInput.findMany({
      where: { lotId: { in: frontier }, kind: 'LOT', voidedAt: null },
      select: { sourceLotId: true },
    });
    const next: string[] = [];
    for (const r of rows) {
      if (!r.sourceLotId) continue;
      if (r.sourceLotId === ancestor) return true;
      if (!seen.has(r.sourceLotId)) {
        seen.add(r.sourceLotId);
        next.push(r.sourceLotId);
      }
    }
    frontier = next;
  }
  return false;
}

export async function addLotInput(
  db: PrismaClient,
  actor: FoodSafetyActor,
  lotId: string,
  input: LotInputRow,
  now = new Date(),
): Promise<{ id: string; warnings: string[] }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  const receivedOn = dayOf(input.receivedOn, 'Data', true);
  if (toIsoDate(receivedOn) > todayInRome(now)) {
    throw new FoodSafetyError('La data non può essere nel futuro');
  }
  const notes = textOf(input.notes, 'Note', 2000);
  return withTransaction(db, async (tx) => {
    const lot = await lotOf(tx, actor, lotId);
    if (lot.state === 'CLOSED') throw new FoodSafetyError('Il lotto è chiuso', 409);
    const documentId = await documentOf(tx, actor, input.documentId);
    let data: Prisma.FoodLotInputUncheckedCreateInput;
    if (input.kind === 'LOT') {
      if (!input.sourceLotId) throw new FoodSafetyError('Scegli il lotto che è entrato');
      const source = await lotOf(tx, actor, input.sourceLotId);
      if (source.id === lot.id) throw new FoodSafetyError('Un lotto non entra in se stesso');
      if (await goesInto(tx, source.id, lot.id)) {
        throw new FoodSafetyError(
          `Il lotto ${source.code} contiene già il lotto ${lot.code}: sarebbe un giro chiuso`,
        );
      }
      data = {
        orgId: actor.orgId,
        lotId: lot.id,
        kind: 'LOT',
        sourceLotId: source.id,
        receivedOn,
        quantity: quantityOf(input.quantity, 'Quantità', true),
        unit: source.unit,
        documentId,
        notes,
      };
    } else {
      const quantity = quantityOf(input.quantity, 'Quantità', false);
      if (quantity && !input.unit) throw new FoodSafetyError('Indica l’unità della quantità');
      data = {
        orgId: actor.orgId,
        lotId: lot.id,
        kind: 'SUPPLIER',
        supplierName: requiredText(input.supplierName, 'Fornitore', 200),
        supplierVat: vatOf(input.supplierVat),
        supplierLot: textOf(input.supplierLot, 'Lotto del fornitore', LOT_CODE_MAX),
        receivedOn,
        quantity,
        unit: quantity ? (input.unit ?? null) : null,
        documentId,
        notes,
      };
    }
    const row = await tx.foodLotInput.create({
      data: { ...data, createdBy: actor.userId, actorOrgId: actor.actorOrgId ?? null },
      select: { id: true },
    });
    await audit(tx, actor, 'food_safety.lot.input_added', { lotId: lot.id, inputId: row.id });
    const warnings =
      input.kind === 'LOT' && data.sourceLotId
        ? (await balanceOf(tx, data.sourceLotId)).warnings
        : [];
    return { id: row.id, warnings };
  });
}

export type LotOutputRow = {
  kind: FoodLotOutputKind;
  customerName?: string | null;
  customerVat?: string | null;
  shippedOn: string;
  quantity: string | number;
  documentId?: string | null;
  notes?: string | null;
};

export async function addLotOutput(
  db: PrismaClient,
  actor: FoodSafetyActor,
  lotId: string,
  input: LotOutputRow,
  now = new Date(),
): Promise<{ id: string; warnings: string[] }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  const shippedOn = dayOf(input.shippedOn, 'Data', true);
  if (toIsoDate(shippedOn) > todayInRome(now)) {
    throw new FoodSafetyError('La data non può essere nel futuro');
  }
  const quantity = quantityOf(input.quantity, 'Quantità', true)!;
  const notes = textOf(input.notes, 'Note', 2000);
  return withTransaction(db, async (tx) => {
    const lot = await lotOf(tx, actor, lotId);
    if (lot.state === 'BLOCKED') {
      throw new FoodSafetyError(
        'Il lotto è bloccato: non può uscire finché non viene sbloccato',
        409,
        'FOOD_LOT_BLOCKED',
      );
    }
    if (lot.state === 'CLOSED') throw new FoodSafetyError('Il lotto è chiuso', 409);
    if (shippedOn < lot.producedOn) {
      throw new FoodSafetyError('La data di uscita viene prima della produzione del lotto');
    }
    const documentId = await documentOf(tx, actor, input.documentId);
    const customer =
      input.kind === 'CUSTOMER'
        ? {
            customerName: requiredText(input.customerName, 'Cliente', 200),
            customerVat: vatOf(input.customerVat),
          }
        : { customerName: null, customerVat: null };
    const row = await tx.foodLotOutput.create({
      data: {
        orgId: actor.orgId,
        lotId: lot.id,
        kind: input.kind,
        ...customer,
        shippedOn,
        quantity,
        documentId,
        notes,
        createdBy: actor.userId,
        actorOrgId: actor.actorOrgId ?? null,
      },
      select: { id: true },
    });
    await audit(tx, actor, 'food_safety.lot.output_added', { lotId: lot.id, outputId: row.id });
    return { id: row.id, warnings: (await balanceOf(tx, lot.id)).warnings };
  });
}

/** A wrong input or output is voided once, with its reason; it stays visible. */
export async function voidLotMovement(
  db: PrismaClient,
  actor: FoodSafetyActor,
  kind: 'input' | 'output',
  id: string,
  reasonText: string,
): Promise<{ id: string }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  const reason = reasonOf(reasonText, 'Motivo dell’annullamento');
  return withTransaction(db, async (tx) => {
    const data = { voidedAt: new Date(), voidedBy: actor.userId, voidReason: reason };
    const where = { id, orgId: actor.orgId, voidedAt: null };
    const done =
      kind === 'input'
        ? await tx.foodLotInput.updateMany({ where, data })
        : await tx.foodLotOutput.updateMany({ where, data });
    if (done.count === 0) {
      const exists =
        kind === 'input'
          ? await tx.foodLotInput.findFirst({ where: { id, orgId: actor.orgId } })
          : await tx.foodLotOutput.findFirst({ where: { id, orgId: actor.orgId } });
      if (!exists) throw new FoodSafetyError('Riga non trovata', 404, 'FOOD_SAFETY_NOT_FOUND');
      throw new FoodSafetyError('La riga è già annullata', 409);
    }
    await audit(tx, actor, `food_safety.lot.${kind}_voided`, { id, reason });
    return { id };
  });
}

// --- balance and checks ----------------------------------------------------------------------------

type Balance = {
  produced: Prisma.Decimal;
  shipped: Prisma.Decimal;
  usedInLots: Prisma.Decimal;
  left: Prisma.Decimal;
  warnings: string[];
};

async function balanceOf(tx: PrismaLike, lotId: string, now = new Date()): Promise<Balance> {
  const lot = await tx.foodLot.findUniqueOrThrow({ where: { id: lotId } });
  const [out, used, inputs, openNc] = await Promise.all([
    tx.foodLotOutput.aggregate({ where: { lotId, voidedAt: null }, _sum: { quantity: true } }),
    tx.foodLotInput.aggregate({
      where: { sourceLotId: lotId, voidedAt: null },
      _sum: { quantity: true },
    }),
    tx.foodLotInput.count({ where: { lotId, voidedAt: null } }),
    tx.foodNonConformity.count({ where: { lotId, state: { not: 'CLOSED' } } }),
  ]);
  const shipped = out._sum.quantity ?? new Prisma.Decimal(0);
  const usedInLots = used._sum.quantity ?? new Prisma.Decimal(0);
  const left = lot.quantity.minus(shipped).minus(usedInLots);
  const unit = LOT_UNIT_LABELS[lot.unit];
  const warnings: string[] = [];
  if (left.isNegative()) {
    warnings.push(
      `Uscito più del prodotto: ${shipped.plus(usedInLots).toString()} ${unit} su ${lot.quantity.toString()} ${unit}`,
    );
  }
  if (
    lot.state === 'ACTIVE' &&
    lot.bestBeforeKind === 'EXPIRY' &&
    lot.bestBefore &&
    toIsoDate(lot.bestBefore) < todayInRome(now)
  ) {
    warnings.push(
      `Scaduto il ${toIsoDate(lot.bestBefore).split('-').reverse().join('/')} ma ancora attivo`,
    );
  }
  if (inputs === 0) warnings.push('Nessun ingresso registrato: da dove viene?');
  if (openNc > 0 && lot.state === 'ACTIVE') {
    warnings.push('Una non conformità aperta riguarda questo lotto: valuta se bloccarlo');
  }
  return { produced: lot.quantity, shipped, usedInLots, left, warnings };
}

// --- reading ---------------------------------------------------------------------------------------

export type LotSummary = {
  id: string;
  establishmentId: string;
  code: string;
  product: string;
  producedOn: string;
  quantity: string;
  unit: FoodLotUnit;
  bestBefore: string | null;
  bestBeforeKind: FoodLotDateKind | null;
  state: FoodLotState;
  left: string | null;
  warnings: string[];
};

export type LotQuery = {
  establishmentId?: string;
  state?: FoodLotState;
  q?: string;
};

/** The lots, newest first. A member gets them without balance and checks. */
export async function listLots(
  db: PrismaLike,
  actor: FoodSafetyActor,
  query: LotQuery,
  now = new Date(),
): Promise<LotSummary[]> {
  await requireFoodSafety(db, actor.orgId);
  const q = (query.q ?? '').trim();
  const lots = await db.foodLot.findMany({
    where: {
      orgId: actor.orgId,
      ...(query.establishmentId ? { establishmentId: query.establishmentId } : {}),
      ...(query.state ? { state: query.state } : {}),
      ...(q
        ? {
            OR: [
              { code: { contains: q, mode: 'insensitive' as const } },
              { product: { contains: q, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    },
    orderBy: [{ producedOn: 'desc' }, { createdAt: 'desc' }],
    take: MAX_LIST,
  });
  const out: LotSummary[] = [];
  for (const lot of lots) {
    const balance = actor.seesAll ? await balanceOf(db, lot.id, now) : null;
    out.push({
      id: lot.id,
      establishmentId: lot.establishmentId,
      code: lot.code,
      product: lot.product,
      producedOn: toIsoDate(lot.producedOn),
      quantity: lot.quantity.toString(),
      unit: lot.unit,
      bestBefore: iso(lot.bestBefore),
      bestBeforeKind: lot.bestBeforeKind,
      state: lot.state,
      left: balance ? balance.left.toString() : null,
      warnings: balance?.warnings ?? [],
    });
  }
  return out;
}

type Who = { by: string | null; viaDelegation: boolean };
type Voided = { at: Date; reason: string | null } | null;

export type LotInputView = Who & {
  id: string;
  kind: FoodLotInputKind;
  supplierName: string | null;
  supplierVat: string | null;
  supplierLot: string | null;
  sourceLot: { id: string; code: string; product: string } | null;
  receivedOn: string;
  quantity: string | null;
  unit: FoodLotUnit | null;
  document: { id: string; title: string } | null;
  notes: string | null;
  createdAt: Date;
  voided: Voided;
};

export type LotOutputView = Who & {
  id: string;
  kind: FoodLotOutputKind;
  customerName: string | null;
  customerVat: string | null;
  shippedOn: string;
  quantity: string;
  document: { id: string; title: string } | null;
  notes: string | null;
  createdAt: Date;
  voided: Voided;
};

export type LotDetail = LotSummary & {
  notes: string | null;
  establishment: { id: string; name: string };
  produced: string;
  shipped: string;
  usedInLots: string;
  inputs: LotInputView[];
  outputs: LotOutputView[];
  usedIn: Array<{
    inputId: string;
    lot: { id: string; code: string; product: string };
    quantity: string | null;
    receivedOn: string;
  }>;
  readings: Array<{
    id: string;
    point: string;
    measuredAt: Date;
    value: string | null;
    unit: string | null;
    conform: boolean;
    voided: boolean;
  }>;
  nonConformities: Array<{ id: string; year: number; number: number; state: FoodNcState }>;
  events: Array<
    Who & {
      eventType: string;
      state: FoodLotState;
      reason: string | null;
      createdAt: Date;
    }
  >;
};

/** A lot with what went in, where it went, its readings, non-conformities and history. */
export async function getLot(
  db: PrismaLike,
  actor: FoodSafetyActor,
  id: string,
  now = new Date(),
): Promise<LotDetail> {
  await requireFoodSafety(db, actor.orgId);
  requireAll(actor);
  const lot = await db.foodLot.findFirst({
    where: { id, orgId: actor.orgId },
    include: {
      establishment: { select: { id: true, name: true } },
      inputs: {
        orderBy: { receivedOn: 'asc' },
        include: {
          sourceLot: { select: { id: true, code: true, product: true } },
          document: { select: { id: true, title: true } },
        },
      },
      outputs: {
        orderBy: { shippedOn: 'asc' },
        include: { document: { select: { id: true, title: true } } },
      },
      usedIn: {
        where: { voidedAt: null },
        include: { lot: { select: { id: true, code: true, product: true } } },
      },
      readings: {
        orderBy: { measuredAt: 'asc' },
        include: { point: { select: { code: true, name: true } } },
      },
      nonConformities: { select: { id: true, year: true, number: true, state: true } },
      events: { orderBy: { createdAt: 'asc' } },
    },
  });
  if (!lot) throw new FoodSafetyError('Lotto non trovato', 404, 'FOOD_SAFETY_NOT_FOUND');
  const balance = await balanceOf(db, lot.id, now);
  const people = await peopleOf(db, actor, [
    ...lot.inputs.map((r) => r.createdBy),
    ...lot.outputs.map((r) => r.createdBy),
    ...lot.events.map((e) => e.userId),
  ]);
  const who = (userId: string | null, actorOrgId: string | null): Who => ({
    by: actorOrgId || !userId ? null : (people.get(userId) ?? null),
    viaDelegation: Boolean(actorOrgId),
  });
  const voided = (r: { voidedAt: Date | null; voidReason: string | null }): Voided =>
    r.voidedAt ? { at: r.voidedAt, reason: r.voidReason } : null;
  // The documents are shown only to whom reaches them; the row says only that there is one.
  const docs = await visibleDocs(db, actor, [
    ...lot.inputs.map((r) => r.documentId),
    ...lot.outputs.map((r) => r.documentId),
  ]);
  const doc = (d: { id: string; title: string } | null) =>
    d ? (docs.has(d.id) ? d : { id: d.id, title: 'documento riservato' }) : null;
  return {
    id: lot.id,
    establishmentId: lot.establishmentId,
    establishment: lot.establishment,
    code: lot.code,
    product: lot.product,
    producedOn: toIsoDate(lot.producedOn),
    quantity: lot.quantity.toString(),
    unit: lot.unit,
    bestBefore: iso(lot.bestBefore),
    bestBeforeKind: lot.bestBeforeKind,
    state: lot.state,
    notes: lot.notes,
    left: balance.left.toString(),
    produced: balance.produced.toString(),
    shipped: balance.shipped.toString(),
    usedInLots: balance.usedInLots.toString(),
    warnings: balance.warnings,
    inputs: lot.inputs.map((r) => ({
      ...who(r.createdBy, r.actorOrgId),
      id: r.id,
      kind: r.kind,
      supplierName: r.supplierName,
      supplierVat: r.supplierVat,
      supplierLot: r.supplierLot,
      sourceLot: r.sourceLot,
      receivedOn: toIsoDate(r.receivedOn),
      quantity: qty(r.quantity),
      unit: r.unit,
      document: doc(r.document),
      notes: r.notes,
      createdAt: r.createdAt,
      voided: voided(r),
    })),
    outputs: lot.outputs.map((r) => ({
      ...who(r.createdBy, r.actorOrgId),
      id: r.id,
      kind: r.kind,
      customerName: r.customerName,
      customerVat: r.customerVat,
      shippedOn: toIsoDate(r.shippedOn),
      quantity: r.quantity.toString(),
      document: doc(r.document),
      notes: r.notes,
      createdAt: r.createdAt,
      voided: voided(r),
    })),
    usedIn: lot.usedIn.map((u) => ({
      inputId: u.id,
      lot: u.lot,
      quantity: qty(u.quantity),
      receivedOn: toIsoDate(u.receivedOn),
    })),
    readings: lot.readings.map((r) => ({
      id: r.id,
      point: `${r.point.code ? `${r.point.code} · ` : ''}${r.point.name}`,
      measuredAt: r.measuredAt,
      value: qty(r.value),
      unit: r.unit,
      conform: r.conform,
      voided: r.voidedAt !== null,
    })),
    nonConformities: lot.nonConformities,
    events: lot.events.map((e) => ({
      ...who(e.userId, e.actorOrgId),
      eventType: e.eventType,
      state: e.state,
      reason: e.reason,
      createdAt: e.createdAt,
    })),
  };
}

export async function visibleDocs(
  db: PrismaLike,
  actor: FoodSafetyActor,
  ids: Array<string | null>,
) {
  const wanted = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  const seen = new Set<string>();
  for (const id of wanted) {
    try {
      await documentOf(db, actor, id);
      seen.add(id);
    } catch {
      // not reachable by this person: only «documento riservato»
    }
  }
  return seen;
}

// --- traceability ----------------------------------------------------------------------------------

export type TraceNode = {
  lot: {
    id: string;
    code: string;
    product: string;
    state: FoodLotState;
    producedOn: string;
    /** The unit of the quantities of this lot (out, and used in other lots). */
    unit: FoodLotUnit;
  };
  /** One step back: suppliers, and the lots of the company that went in (each with its own). */
  from: Array<
    | {
        kind: 'SUPPLIER';
        supplierName: string | null;
        supplierVat: string | null;
        supplierLot: string | null;
        receivedOn: string;
        quantity: string | null;
        unit: FoodLotUnit | null;
      }
    | { kind: 'LOT'; quantity: string | null; node: TraceNode }
  >;
  /** One step forward: customers, the direct sale, and the lots it went into (each with its own). */
  to: Array<
    | {
        kind: 'CUSTOMER' | 'DIRECT_SALE';
        customerName: string | null;
        customerVat: string | null;
        shippedOn: string;
        quantity: string;
      }
    | { kind: 'LOT'; quantity: string | null; node: TraceNode }
  >;
  /** The chain went deeper than shown. */
  truncated?: boolean;
};

async function traceOf(
  db: PrismaLike,
  lotId: string,
  direction: 'back' | 'forward' | 'both',
  depth: number,
  seen: Set<string>,
): Promise<TraceNode> {
  const lot = await db.foodLot.findUniqueOrThrow({
    where: { id: lotId },
    select: { id: true, code: true, product: true, state: true, producedOn: true, unit: true },
  });
  const node: TraceNode = {
    lot: { ...lot, producedOn: toIsoDate(lot.producedOn) },
    from: [],
    to: [],
  };
  if (depth >= MAX_TRACE_DEPTH) return { ...node, truncated: true };
  seen.add(lotId);
  if (direction !== 'forward') {
    const inputs = await db.foodLotInput.findMany({
      where: { lotId, voidedAt: null },
      orderBy: { receivedOn: 'asc' },
    });
    for (const i of inputs) {
      if (i.kind === 'LOT' && i.sourceLotId) {
        if (seen.has(i.sourceLotId)) continue;
        node.from.push({
          kind: 'LOT',
          quantity: qty(i.quantity),
          node: await traceOf(db, i.sourceLotId, 'back', depth + 1, seen),
        });
      } else {
        node.from.push({
          kind: 'SUPPLIER',
          supplierName: i.supplierName,
          supplierVat: i.supplierVat,
          supplierLot: i.supplierLot,
          receivedOn: toIsoDate(i.receivedOn),
          quantity: qty(i.quantity),
          unit: i.unit,
        });
      }
    }
  }
  if (direction !== 'back') {
    const [outputs, usedIn] = await Promise.all([
      db.foodLotOutput.findMany({
        where: { lotId, voidedAt: null },
        orderBy: { shippedOn: 'asc' },
      }),
      db.foodLotInput.findMany({
        where: { sourceLotId: lotId, voidedAt: null },
        orderBy: { receivedOn: 'asc' },
      }),
    ]);
    for (const o of outputs) {
      node.to.push({
        kind: o.kind,
        customerName: o.customerName,
        customerVat: o.customerVat,
        shippedOn: toIsoDate(o.shippedOn),
        quantity: o.quantity.toString(),
      });
    }
    for (const u of usedIn) {
      if (seen.has(u.lotId)) continue;
      node.to.push({
        kind: 'LOT',
        quantity: qty(u.quantity),
        node: await traceOf(db, u.lotId, 'forward', depth + 1, seen),
      });
    }
  }
  return node;
}

/** Where a lot comes from and where it went, through the lots of the company. */
export async function traceLot(
  db: PrismaLike,
  actor: FoodSafetyActor,
  id: string,
): Promise<TraceNode> {
  await requireFoodSafety(db, actor.orgId);
  requireAll(actor);
  const lot = await lotOf(db, actor, id);
  const trace = await traceOf(db, lot.id, 'both', 0, new Set());
  await audit(db, actor, 'food_safety.lot.traced', { lotId: lot.id });
  return trace;
}

export type SupplierTrace = {
  supplierLot: string;
  matches: Array<{
    supplierName: string | null;
    supplierVat: string | null;
    supplierLot: string | null;
    receivedOn: string;
    node: TraceNode;
  }>;
};

/** From a lot of a supplier: which lots of the company it went into, and where they went. */
export async function traceSupplierLot(
  db: PrismaLike,
  actor: FoodSafetyActor,
  query: { supplierLot: string; supplierVat?: string | null },
): Promise<SupplierTrace> {
  await requireFoodSafety(db, actor.orgId);
  requireAll(actor);
  const supplierLot = requiredText(query.supplierLot, 'Lotto del fornitore', LOT_CODE_MAX);
  const vat = vatOf(query.supplierVat);
  const inputs = await db.foodLotInput.findMany({
    where: {
      orgId: actor.orgId,
      kind: 'SUPPLIER',
      voidedAt: null,
      supplierLot: { equals: supplierLot, mode: 'insensitive' },
      ...(vat ? { supplierVat: vat } : {}),
    },
    orderBy: { receivedOn: 'asc' },
    take: 50,
  });
  const matches: SupplierTrace['matches'] = [];
  for (const i of inputs) {
    matches.push({
      supplierName: i.supplierName,
      supplierVat: i.supplierVat,
      supplierLot: i.supplierLot,
      receivedOn: toIsoDate(i.receivedOn),
      node: await traceOf(db, i.lotId, 'forward', 0, new Set()),
    });
  }
  return { supplierLot, matches };
}

/** The suppliers and customers already written, to suggest them (name and VAT). */
export async function lotPartners(
  db: PrismaLike,
  actor: FoodSafetyActor,
): Promise<{
  suppliers: Array<{ name: string; vat: string | null }>;
  customers: Array<{ name: string; vat: string | null }>;
}> {
  await requireFoodSafety(db, actor.orgId);
  requireAll(actor);
  const [ins, outs] = await Promise.all([
    db.foodLotInput.findMany({
      where: { orgId: actor.orgId, kind: 'SUPPLIER', voidedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { supplierName: true, supplierVat: true },
      take: 500,
    }),
    db.foodLotOutput.findMany({
      where: { orgId: actor.orgId, kind: 'CUSTOMER', voidedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { customerName: true, customerVat: true },
      take: 500,
    }),
  ]);
  const unique = (rows: Array<{ name: string | null; vat: string | null }>) => {
    const seen = new Map<string, { name: string; vat: string | null }>();
    for (const r of rows) {
      if (!r.name) continue;
      const key = `${r.name.toLowerCase()}|${r.vat ?? ''}`;
      if (!seen.has(key)) seen.set(key, { name: r.name, vat: r.vat });
    }
    return [...seen.values()].slice(0, 100);
  };
  return {
    suppliers: unique(ins.map((r) => ({ name: r.supplierName, vat: r.supplierVat }))),
    customers: unique(outs.map((r) => ({ name: r.customerName, vat: r.customerVat }))),
  };
}

/** Fase 7C-3a: a lot to record a reading on (same plant, not closed), for food-readings. */
export async function lotForReading(
  tx: PrismaLike,
  orgId: string,
  establishmentId: string,
  lotId: string | null | undefined,
): Promise<{ id: string; code: string; state: FoodLotState } | null> {
  if (!lotId) return null;
  const lot = await tx.foodLot.findFirst({
    where: { id: lotId, orgId },
    select: { id: true, code: true, state: true, establishmentId: true },
  });
  if (!lot) throw new FoodSafetyError('Lotto non trovato', 404, 'FOOD_SAFETY_NOT_FOUND');
  if (lot.establishmentId !== establishmentId) {
    throw new FoodSafetyError('Il lotto è di un altro stabilimento');
  }
  if (lot.state === 'CLOSED') throw new FoodSafetyError('Il lotto è chiuso', 409);
  return { id: lot.id, code: lot.code, state: lot.state };
}
