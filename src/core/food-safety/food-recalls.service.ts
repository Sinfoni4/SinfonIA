import { OutboxRepository } from '../../data/repositories/outbox.repository.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { todayInRome, toIsoDate } from '../compliance/compliance.dates.js';

import {
  blockLotInTx,
  dayOf,
  LOT_CODE_MAX,
  peopleOf,
  reasonOf,
  requiredText,
  textOf,
  vatOf,
  visibleDocs,
} from './food-lots.service.js';
import { RECALL_DESTINATION_LABELS, RECALL_KIND_LABELS } from './food-safety.catalog.js';
import {
  documentOf,
  FoodSafetyError,
  requireFoodSafety,
  type FoodSafetyActor,
} from './food-safety.service.js';

import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';
import type {
  ComplianceDeadlineStatus,
  DeadlineCertainty,
  FoodLotState,
  FoodLotUnit,
  FoodRecallChannel,
  FoodRecallDestination,
  FoodRecallKind,
  FoodRecallNoticeKind,
  FoodRecallState,
  PrismaClient,
} from '@prisma/client';

/**
 * Fase 7C-3b-1 (AGR-07): withdrawals («ritiro»: the product has not reached the consumer) and
 * recalls («richiamo»: it has) of lots of the company.
 * - The person chooses the kind; a withdrawal can become a recall, with the reason, never back.
 * - The lots are those chosen; SinfonIA proposes the lots they went into (the traceability forward)
 *   and the person confirms them one by one. The active lots are offered to be blocked: the person
 *   confirms it, SinfonIA never blocks by itself.
 * - The customers to tell come from the outputs of the lots (by name and VAT); for each the person
 *   writes «avvisato il … da …»; the direct sale is a notice to the public, «esposto il … da …».
 * - What went to the authority is recorded by a person: SinfonIA suggests no authority nor address
 *   and sends nothing. The term is not invented: a reminder «da verificare» waits in Scadenze until
 *   a person writes the term and its source; it is closed when the communication is recorded.
 * - Closing needs the outcome and where the product went; what is missing is a warning, not a block.
 * Nothing is deleted: rows are voided once with a reason and every step stays in the history.
 */

export const FOOD_RECALL_OPENED = 'FOOD_RECALL_OPENED';
export const FOOD_RECALL_CLOSED = 'FOOD_RECALL_CLOSED';
export type FoodRecallPayload = { recallId: string; userId: string };

const MAX_LOTS = 50;
const MAX_FORWARD_DEPTH = 10;
const MAX_RECALLS = 200;

// --- helpers ---------------------------------------------------------------------------------------

const iso = (d: Date | null) => (d ? toIsoDate(d) : null);

/** «R 3/2026». */
export const recallNumber = (r: { year: number; number: number }) => `R ${r.number}/${r.year}`;

const recallName = (r: { kind: FoodRecallKind; year: number; number: number }) =>
  `${RECALL_KIND_LABELS[r.kind]} ${recallNumber(r)}`;

async function audit(tx: PrismaLike, actor: FoodSafetyActor, eventType: string, payload: object) {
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
      'Ritiri e richiami li gestisce chi gestisce l’HACCP dell’azienda',
      403,
      'FOOD_SAFETY_FORBIDDEN',
    );
  }
}

function requireAll(actor: FoodSafetyActor): void {
  if (!actor.seesAll) {
    throw new FoodSafetyError(
      'Ritiri e richiami li vede chi vede tutto l’HACCP dell’azienda',
      403,
      'FOOD_SAFETY_FORBIDDEN',
    );
  }
}

/** A day not after today (Rome). */
function pastDayOf(value: string | null | undefined, label: string, now: Date): Date {
  const day = dayOf(value, label, true);
  if (toIsoDate(day) > todayInRome(now)) throw new FoodSafetyError(`${label}: non nel futuro`);
  return day;
}

async function recallOf(tx: PrismaLike, actor: FoodSafetyActor, id: string) {
  const recall = await tx.foodRecall.findFirst({ where: { id, orgId: actor.orgId } });
  if (!recall)
    throw new FoodSafetyError('Ritiro o richiamo non trovato', 404, 'FOOD_SAFETY_NOT_FOUND');
  return recall;
}

type RecallRow = Awaited<ReturnType<typeof recallOf>>;

function stillOpen(recall: RecallRow): void {
  if (recall.state !== 'OPEN') throw new FoodSafetyError('Il ritiro o richiamo è chiuso', 409);
}

async function logEvent(
  tx: PrismaTx,
  actor: FoodSafetyActor,
  recall: { id: string; kind: FoodRecallKind; state: FoodRecallState },
  eventType: string,
  note: string | null,
) {
  await tx.foodRecallEvent.create({
    data: {
      orgId: actor.orgId,
      recallId: recall.id,
      eventType,
      kind: recall.kind,
      state: recall.state,
      note,
      userId: actor.userId,
      actorOrgId: actor.actorOrgId ?? null,
    },
  });
}

async function nextNumber(tx: PrismaTx, orgId: string, year: number): Promise<number> {
  const last = await tx.foodRecall.findFirst({
    where: { orgId, year },
    orderBy: { number: 'desc' },
    select: { number: true },
  });
  return (last?.number ?? 0) + 1;
}

function kindOf(value: unknown): FoodRecallKind {
  if (value !== 'WITHDRAWAL' && value !== 'RECALL') {
    throw new FoodSafetyError('Scegli se è un ritiro o un richiamo');
  }
  return value;
}

export type RecallLotChoice = { lotId: string; viaLotId?: string | null };

/** The lots chosen, once each, of the company; at most 50. */
async function lotsChosen(tx: PrismaLike, actor: FoodSafetyActor, lots: RecallLotChoice[]) {
  const unique = new Map<string, string | null>();
  for (const l of lots ?? []) {
    if (l?.lotId && !unique.has(l.lotId)) unique.set(l.lotId, l.viaLotId ?? null);
  }
  if (unique.size > MAX_LOTS) throw new FoodSafetyError(`Al massimo ${MAX_LOTS} lotti alla volta`);
  const rows = await tx.foodLot.findMany({
    where: { id: { in: [...unique.keys()] }, orgId: actor.orgId },
    select: { id: true, code: true },
  });
  if (rows.length !== unique.size) {
    throw new FoodSafetyError('Lotto non trovato', 404, 'FOOD_SAFETY_NOT_FOUND');
  }
  return rows.map((r) => ({ ...r, viaLotId: unique.get(r.id) ?? null }));
}

async function addLots(
  tx: PrismaTx,
  actor: FoodSafetyActor,
  recall: RecallRow,
  lots: RecallLotChoice[],
  blockLotIds: string[] | undefined,
): Promise<{ added: number; blocked: number }> {
  const chosen = await lotsChosen(tx, actor, lots);
  const present = new Set(
    (
      await tx.foodRecallLot.findMany({
        where: { recallId: recall.id, voidedAt: null },
        select: { lotId: true },
      })
    ).map((r) => r.lotId),
  );
  const toBlock = new Set(blockLotIds ?? []);
  let added = 0;
  let blocked = 0;
  for (const lot of chosen) {
    if (!present.has(lot.id)) {
      await tx.foodRecallLot.create({
        data: {
          orgId: actor.orgId,
          recallId: recall.id,
          lotId: lot.id,
          viaLotId: lot.viaLotId && lot.viaLotId !== lot.id ? lot.viaLotId : null,
          createdBy: actor.userId,
          actorOrgId: actor.actorOrgId ?? null,
        },
      });
      await logEvent(tx, actor, recall, 'LOT_ADDED', `Lotto ${lot.code}`);
      present.add(lot.id);
      added += 1;
    }
    if (toBlock.has(lot.id)) {
      const reason = `${recallName(recall)}: ${recall.reason}`.slice(0, 2000);
      if (await blockLotInTx(tx, actor, lot.id, reason)) {
        await logEvent(tx, actor, recall, 'LOT_BLOCKED', `Lotto ${lot.code} bloccato`);
        blocked += 1;
      }
    }
  }
  return { added, blocked };
}

const DEADLINE_TO_VERIFY_NOTES =
  'Promemoria interno: SinfonIA non conosce il termine per la comunicazione all’autorità. Scrivi nel richiamo la data e la sua fonte; si chiude quando la comunicazione è registrata.';

const deadlineTitle = (r: { kind: FoodRecallKind; year: number; number: number }) =>
  `${recallName(r)}: comunicazione all’autorità`.slice(0, 200);

// --- opening ---------------------------------------------------------------------------------------

export type OpenRecallInput = {
  kind: FoodRecallKind;
  reason: string;
  lots: RecallLotChoice[];
  /** The lots the person confirmed to block (only active ones are blocked). */
  blockLotIds?: string[];
  /** When it starts from a lot of a supplier. */
  supplierLot?: string | null;
  supplierVat?: string | null;
};

export async function openRecall(
  db: PrismaClient,
  actor: FoodSafetyActor,
  input: OpenRecallInput,
  now = new Date(),
): Promise<{ id: string; year: number; number: number; blocked: number }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  const kind = kindOf(input.kind);
  const reason = reasonOf(input.reason, 'Motivo');
  if (!input.lots?.length) throw new FoodSafetyError('Scegli almeno un lotto');
  const supplierLot = textOf(input.supplierLot, 'Lotto del fornitore', LOT_CODE_MAX);
  const supplierVat = supplierLot ? vatOf(input.supplierVat) : null;
  return withTransaction(db, async (tx) => {
    const year = Number(todayInRome(now).slice(0, 4));
    const number = await nextNumber(tx, actor.orgId, year);
    const recall = await tx.foodRecall.create({
      data: {
        orgId: actor.orgId,
        year,
        number,
        kind,
        reason,
        supplierLot,
        supplierVat,
        openedAt: now,
        openedBy: actor.userId,
        actorOrgId: actor.actorOrgId ?? null,
      },
    });
    await logEvent(
      tx,
      actor,
      recall,
      'OPENED',
      supplierLot ? `Dal lotto del fornitore ${supplierLot}` : null,
    );
    const { blocked } = await addLots(tx, actor, recall, input.lots, input.blockLotIds);
    await tx.complianceDeadline.create({
      data: {
        tenantId: actor.orgId,
        createdBy: actor.userId,
        foodRecallId: recall.id,
        category: 'HACCP',
        title: deadlineTitle(recall),
        dueDate: dayOf(todayInRome(now), 'Data', true),
        notes: DEADLINE_TO_VERIFY_NOTES,
        certainty: 'TO_VERIFY',
      },
    });
    await new OutboxRepository(tx).createMessage({
      tenantId: actor.orgId,
      eventType: FOOD_RECALL_OPENED,
      payload: { recallId: recall.id, userId: actor.userId } satisfies FoodRecallPayload,
    });
    await audit(tx, actor, 'food_safety.recall.opened', { recallId: recall.id, kind, blocked });
    return { id: recall.id, year, number, blocked };
  });
}

// --- lots ------------------------------------------------------------------------------------------

export type RecallCandidate = {
  lot: { id: string; code: string; product: string; state: FoodLotState; unit: FoodLotUnit };
  /** The lot it was made with (already chosen, or proposed before it). */
  via: { id: string; code: string };
};

/** The lots the chosen ones went into, step by step forward: proposed, never added by themselves. */
async function forwardOf(
  db: PrismaLike,
  orgId: string,
  from: string[],
): Promise<RecallCandidate[]> {
  const seen = new Set(from);
  const found: RecallCandidate[] = [];
  let frontier = from;
  for (let depth = 0; depth < MAX_FORWARD_DEPTH && frontier.length > 0; depth++) {
    const inputs = await db.foodLotInput.findMany({
      where: { orgId, kind: 'LOT', sourceLotId: { in: frontier }, voidedAt: null },
      select: {
        sourceLot: { select: { id: true, code: true } },
        lot: { select: { id: true, code: true, product: true, state: true, unit: true } },
      },
      orderBy: { receivedOn: 'asc' },
    });
    const next: string[] = [];
    for (const i of inputs) {
      if (!i.sourceLot || seen.has(i.lot.id)) continue;
      seen.add(i.lot.id);
      found.push({ lot: i.lot, via: i.sourceLot });
      next.push(i.lot.id);
    }
    frontier = next;
  }
  return found;
}

/** Before opening: the lots the chosen ones went into, to confirm one by one. */
export async function recallCandidates(
  db: PrismaLike,
  actor: FoodSafetyActor,
  lotIds: string[],
): Promise<RecallCandidate[]> {
  await requireFoodSafety(db, actor.orgId);
  requireAll(actor);
  const chosen = await lotsChosen(
    db,
    actor,
    (lotIds ?? []).map((lotId) => ({ lotId })),
  );
  return forwardOf(
    db,
    actor.orgId,
    chosen.map((l) => l.id),
  );
}

export async function addRecallLots(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  input: { lots: RecallLotChoice[]; blockLotIds?: string[] },
): Promise<{ added: number; blocked: number }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  if (!input.lots?.length) throw new FoodSafetyError('Scegli almeno un lotto');
  return withTransaction(db, async (tx) => {
    const recall = await recallOf(tx, actor, id);
    stillOpen(recall);
    const done = await addLots(tx, actor, recall, input.lots, input.blockLotIds);
    await audit(tx, actor, 'food_safety.recall.lots_added', { recallId: recall.id, ...done });
    return done;
  });
}

/** Blocks lots of the recall the person chose, still active (with the reason of the recall). */
export async function blockRecallLots(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  lotIds: string[],
): Promise<{ blocked: number }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  return withTransaction(db, async (tx) => {
    const recall = await recallOf(tx, actor, id);
    stillOpen(recall);
    const inRecall = await tx.foodRecallLot.findMany({
      where: { recallId: recall.id, voidedAt: null, lotId: { in: lotIds ?? [] } },
      select: { lotId: true },
    });
    if (inRecall.length === 0) throw new FoodSafetyError('Scegli lotti di questo richiamo');
    const { blocked } = await addLots(
      tx,
      actor,
      recall,
      inRecall.map((r) => ({ lotId: r.lotId })),
      inRecall.map((r) => r.lotId),
    );
    return { blocked };
  });
}

// --- kind, term, notices, authority ----------------------------------------------------------------

/** A withdrawal becomes a recall (the product reached the consumer), with the reason; never back. */
export async function escalateRecall(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  reasonText: string,
): Promise<{ id: string; kind: FoodRecallKind }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  const reason = reasonOf(reasonText);
  return withTransaction(db, async (tx) => {
    const recall = await recallOf(tx, actor, id);
    stillOpen(recall);
    if (recall.kind === 'RECALL') throw new FoodSafetyError('È già un richiamo', 409);
    const updated = await tx.foodRecall.update({
      where: { id: recall.id },
      data: { kind: 'RECALL' },
    });
    await logEvent(tx, actor, updated, 'ESCALATED', reason);
    await tx.complianceDeadline.updateMany({
      where: { foodRecallId: recall.id },
      data: { title: deadlineTitle(updated) },
    });
    await audit(tx, actor, 'food_safety.recall.escalated', { recallId: recall.id, reason });
    return { id: recall.id, kind: updated.kind };
  });
}

/**
 * The term of the communication to the authority, written by a person with its source (a rule, a
 * request of the authority…): the reminder in Scadenze takes this date and becomes confirmed.
 */
export async function setRecallDeadline(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  input: { deadlineOn: string; source: string },
  now = new Date(),
): Promise<{ id: string; deadlineOn: string }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  const deadlineOn = dayOf(input.deadlineOn, 'Termine', true);
  const source = requiredText(input.source, 'Fonte del termine', 500);
  return withTransaction(db, async (tx) => {
    const recall = await recallOf(tx, actor, id);
    stillOpen(recall);
    await tx.foodRecall.update({
      where: { id: recall.id },
      data: { deadlineOn, deadlineSource: source },
    });
    await logEvent(
      tx,
      actor,
      recall,
      'DEADLINE',
      `Termine ${toIsoDate(deadlineOn)} — fonte: ${source}`,
    );
    await tx.complianceDeadline.updateMany({
      where: { foodRecallId: recall.id },
      data: {
        dueDate: deadlineOn,
        certainty: 'CONFIRMED',
        verifiedAt: now,
        verifiedBy: actor.userId,
        notes: `Termine scritto nel richiamo; fonte: ${source}`.slice(0, 2000),
      },
    });
    await audit(tx, actor, 'food_safety.recall.deadline', {
      recallId: recall.id,
      deadlineOn: toIsoDate(deadlineOn),
    });
    return { id: recall.id, deadlineOn: toIsoDate(deadlineOn) };
  });
}

export type RecallNoticeInput = {
  kind: FoodRecallNoticeKind;
  customerName?: string | null;
  customerVat?: string | null;
  notifiedOn: string;
  notifiedBy: string;
  channel?: FoodRecallChannel | null;
  documentId?: string | null;
  notes?: string | null;
};

const CHANNELS: FoodRecallChannel[] = ['PHONE', 'EMAIL', 'PEC', 'IN_PERSON', 'OTHER'];

/** «Avvisato il … da …» for a customer, or «esposto il … da …» for the notice to the public. */
export async function addRecallNotice(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  input: RecallNoticeInput,
  now = new Date(),
): Promise<{ id: string }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  if (input.kind !== 'CUSTOMER' && input.kind !== 'PUBLIC') {
    throw new FoodSafetyError('Scegli se è un cliente o l’avviso al pubblico');
  }
  const customer = input.kind === 'CUSTOMER';
  const customerName = customer ? requiredText(input.customerName, 'Cliente', 200) : null;
  const customerVat = customer ? vatOf(input.customerVat) : null;
  const notifiedOn = pastDayOf(input.notifiedOn, customer ? 'Avvisato il' : 'Esposto il', now);
  const notifiedBy = requiredText(input.notifiedBy, customer ? 'Avvisato da' : 'Esposto da', 200);
  const channel = customer ? (input.channel ?? null) : null;
  if (customer && (!channel || !CHANNELS.includes(channel))) {
    throw new FoodSafetyError('Scegli come è stato avvisato il cliente');
  }
  const notes = textOf(input.notes, 'Note', 2000);
  return withTransaction(db, async (tx) => {
    const recall = await recallOf(tx, actor, id);
    stillOpen(recall);
    const documentId = await documentOf(tx, actor, input.documentId);
    const row = await tx.foodRecallNotice.create({
      data: {
        orgId: actor.orgId,
        recallId: recall.id,
        kind: input.kind,
        customerName,
        customerVat,
        notifiedOn,
        notifiedBy,
        channel,
        documentId,
        notes,
        createdBy: actor.userId,
        actorOrgId: actor.actorOrgId ?? null,
      },
      select: { id: true },
    });
    await logEvent(
      tx,
      actor,
      recall,
      'NOTICE',
      customer
        ? `${customerName} avvisato il ${toIsoDate(notifiedOn)} da ${notifiedBy}`
        : `Avviso al pubblico esposto il ${toIsoDate(notifiedOn)} da ${notifiedBy}`,
    );
    await audit(tx, actor, 'food_safety.recall.notice', { recallId: recall.id, noticeId: row.id });
    return row;
  });
}

export type RecallAuthorityInput = {
  authority: string;
  sentOn: string;
  sentBy: string;
  documentId?: string | null;
  notes?: string | null;
};

/** What was sent to the authority, as a person recorded it; it closes the reminder in Scadenze. */
export async function addRecallAuthority(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  input: RecallAuthorityInput,
  now = new Date(),
): Promise<{ id: string }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  const authority = requiredText(input.authority, 'Autorità', 300);
  const sentOn = pastDayOf(input.sentOn, 'Inviata il', now);
  const sentBy = requiredText(input.sentBy, 'Inviata da', 200);
  const notes = textOf(input.notes, 'Note', 2000);
  return withTransaction(db, async (tx) => {
    const recall = await recallOf(tx, actor, id);
    stillOpen(recall);
    const documentId = await documentOf(tx, actor, input.documentId);
    const row = await tx.foodRecallAuthority.create({
      data: {
        orgId: actor.orgId,
        recallId: recall.id,
        authority,
        sentOn,
        sentBy,
        documentId,
        notes,
        createdBy: actor.userId,
        actorOrgId: actor.actorOrgId ?? null,
      },
      select: { id: true },
    });
    await logEvent(
      tx,
      actor,
      recall,
      'AUTHORITY',
      `Comunicazione a ${authority} inviata il ${toIsoDate(sentOn)} da ${sentBy}`,
    );
    await tx.complianceDeadline.updateMany({
      where: { foodRecallId: recall.id, status: 'OPEN' },
      data: {
        status: 'CLOSED',
        closedAt: now,
        notes: `Chiusa: comunicazione all’autorità registrata (inviata il ${toIsoDate(sentOn)}).`,
      },
    });
    await audit(tx, actor, 'food_safety.recall.authority', {
      recallId: recall.id,
      authorityId: row.id,
    });
    return row;
  });
}

/** Voids a lot, a notice or a communication of an open recall, once, with the reason. */
export async function voidRecallRow(
  db: PrismaClient,
  actor: FoodSafetyActor,
  kind: 'lot' | 'notice' | 'authority',
  rowId: string,
  reasonText: string,
): Promise<{ id: string }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  const reason = reasonOf(reasonText, 'Motivo dell’annullamento');
  return withTransaction(db, async (tx) => {
    const where = { id: rowId, orgId: actor.orgId };
    const row =
      kind === 'lot'
        ? await tx.foodRecallLot.findFirst({ where, include: { lot: { select: { code: true } } } })
        : kind === 'notice'
          ? await tx.foodRecallNotice.findFirst({ where })
          : await tx.foodRecallAuthority.findFirst({ where });
    if (!row) throw new FoodSafetyError('Riga non trovata', 404, 'FOOD_SAFETY_NOT_FOUND');
    if (row.voidedAt) throw new FoodSafetyError('La riga è già annullata', 409);
    const recall = await recallOf(tx, actor, row.recallId);
    stillOpen(recall);
    const data = { voidedAt: new Date(), voidedBy: actor.userId, voidReason: reason };
    if (kind === 'lot') {
      const left = await tx.foodRecallLot.count({
        where: { recallId: recall.id, voidedAt: null, id: { not: rowId } },
      });
      if (left === 0) throw new FoodSafetyError('Un ritiro o richiamo ha almeno un lotto', 409);
      await tx.foodRecallLot.update({ where: { id: rowId }, data });
    } else if (kind === 'notice') {
      await tx.foodRecallNotice.update({ where: { id: rowId }, data });
    } else {
      await tx.foodRecallAuthority.update({ where: { id: rowId }, data });
      const left = await tx.foodRecallAuthority.count({
        where: { recallId: recall.id, voidedAt: null },
      });
      // No communication left: the reminder in Scadenze is open again.
      if (left === 0) {
        await tx.complianceDeadline.updateMany({
          where: { foodRecallId: recall.id, status: 'CLOSED' },
          data: {
            status: 'OPEN',
            closedAt: null,
            notes: recall.deadlineSource
              ? `Termine scritto nel richiamo; fonte: ${recall.deadlineSource}`.slice(0, 2000)
              : DEADLINE_TO_VERIFY_NOTES,
          },
        });
      }
    }
    const what =
      kind === 'lot' && 'lot' in row
        ? `Lotto ${row.lot.code}`
        : kind === 'notice'
          ? 'Avviso'
          : 'Comunicazione all’autorità';
    await logEvent(
      tx,
      actor,
      recall,
      `${kind.toUpperCase()}_VOIDED`,
      `${what} annullato: ${reason}`,
    );
    await audit(tx, actor, `food_safety.recall.${kind}_voided`, {
      recallId: recall.id,
      rowId,
      reason,
    });
    return { id: rowId };
  });
}

// --- who has to be told ----------------------------------------------------------------------------

export type RecallRecipient = {
  /** «vat:…», «name:…» or «public». */
  key: string;
  kind: FoodRecallNoticeKind;
  customerName: string | null;
  customerVat: string | null;
  shipments: Array<{
    lotCode: string;
    shippedOn: string;
    quantity: string;
    unit: FoodLotUnit;
  }>;
  /** The notices recorded (not voided); none: still to tell. */
  noticeIds: string[];
};

const keyOf = (kind: 'CUSTOMER' | 'PUBLIC', name: string | null, vat: string | null) =>
  kind === 'PUBLIC' ? 'public' : vat ? `vat:${vat}` : `name:${(name ?? '').trim().toLowerCase()}`;

async function recipientsOf(db: PrismaLike, recallId: string): Promise<RecallRecipient[]> {
  const lots = await db.foodRecallLot.findMany({
    where: { recallId, voidedAt: null },
    select: { lotId: true },
  });
  const [outputs, notices] = await Promise.all([
    db.foodLotOutput.findMany({
      where: { lotId: { in: lots.map((l) => l.lotId) }, voidedAt: null },
      include: { lot: { select: { code: true, unit: true } } },
      orderBy: { shippedOn: 'asc' },
    }),
    db.foodRecallNotice.findMany({
      where: { recallId, voidedAt: null },
      select: { id: true, kind: true, customerName: true, customerVat: true },
    }),
  ]);
  const groups = new Map<string, RecallRecipient>();
  for (const o of outputs) {
    const kind = o.kind === 'DIRECT_SALE' ? 'PUBLIC' : 'CUSTOMER';
    const key = keyOf(kind, o.customerName, o.customerVat);
    const group = groups.get(key) ?? {
      key,
      kind,
      customerName: kind === 'PUBLIC' ? null : o.customerName,
      customerVat: kind === 'PUBLIC' ? null : o.customerVat,
      shipments: [],
      noticeIds: [],
    };
    group.shipments.push({
      lotCode: o.lot.code,
      shippedOn: toIsoDate(o.shippedOn),
      quantity: o.quantity.toString(),
      unit: o.lot.unit,
    });
    groups.set(key, group);
  }
  for (const n of notices) {
    const byVat = n.customerVat ? groups.get(keyOf(n.kind, null, n.customerVat)) : undefined;
    const group = byVat ?? groups.get(keyOf(n.kind, n.customerName, null));
    group?.noticeIds.push(n.id);
  }
  return [...groups.values()].sort((a, b) =>
    a.kind === b.kind
      ? (a.customerName ?? '').localeCompare(b.customerName ?? '', 'it')
      : a.kind === 'CUSTOMER'
        ? -1
        : 1,
  );
}

function warningsOf(
  recall: { deadlineOn: Date | null },
  recipients: RecallRecipient[],
  authorities: number,
): string[] {
  const warnings: string[] = [];
  const customers = recipients.filter((r) => r.kind === 'CUSTOMER' && r.noticeIds.length === 0);
  if (customers.length > 0) {
    warnings.push(
      customers.length === 1
        ? '1 cliente ancora da avvisare'
        : `${customers.length} clienti ancora da avvisare`,
    );
  }
  if (recipients.some((r) => r.kind === 'PUBLIC' && r.noticeIds.length === 0)) {
    warnings.push('Avviso al pubblico per la vendita diretta non ancora registrato');
  }
  if (authorities === 0) warnings.push('Nessuna comunicazione all’autorità registrata');
  if (!recall.deadlineOn && authorities === 0) {
    warnings.push('Termine della comunicazione all’autorità da verificare e scrivere con la fonte');
  }
  return warnings;
}

// --- closing ---------------------------------------------------------------------------------------

const DESTINATIONS = Object.keys(RECALL_DESTINATION_LABELS) as FoodRecallDestination[];

export async function closeRecall(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  input: {
    outcome: string;
    destination: FoodRecallDestination;
    destinationNotes?: string | null;
  },
  now = new Date(),
): Promise<{ id: string; warnings: string[] }> {
  await requireFoodSafety(db, actor.orgId);
  requireManager(actor);
  const outcome = reasonOf(input.outcome, 'Esito');
  if (!DESTINATIONS.includes(input.destination)) {
    throw new FoodSafetyError('Scegli dove è andato il prodotto rientrato');
  }
  const destinationNotes = textOf(input.destinationNotes, 'Note sulla destinazione', 2000);
  if (input.destination === 'OTHER' && !destinationNotes) {
    throw new FoodSafetyError('Descrivi nelle note dove è andato il prodotto');
  }
  return withTransaction(db, async (tx) => {
    const recall = await recallOf(tx, actor, id);
    stillOpen(recall);
    const [recipients, authorities] = await Promise.all([
      recipientsOf(tx, recall.id),
      tx.foodRecallAuthority.count({ where: { recallId: recall.id, voidedAt: null } }),
    ]);
    const warnings = warningsOf(recall, recipients, authorities);
    const closed = await tx.foodRecall.update({
      where: { id: recall.id },
      data: {
        state: 'CLOSED',
        outcome,
        destination: input.destination,
        destinationNotes,
        closedAt: now,
        closedBy: actor.userId,
      },
    });
    await logEvent(
      tx,
      actor,
      closed,
      'CLOSED',
      [
        `Esito: ${outcome}`,
        `Prodotto: ${RECALL_DESTINATION_LABELS[input.destination]}${destinationNotes ? ` (${destinationNotes})` : ''}`,
        ...(warnings.length ? [`Chiuso con: ${warnings.join('; ')}`] : []),
      ].join('\n'),
    );
    await tx.complianceDeadline.updateMany({
      where: { foodRecallId: recall.id, status: 'OPEN' },
      data: {
        status: 'CLOSED',
        closedAt: now,
        notes:
          authorities > 0
            ? 'Chiusa con il richiamo.'
            : 'Chiusa con il richiamo, senza una comunicazione all’autorità registrata.',
      },
    });
    await new OutboxRepository(tx).createMessage({
      tenantId: actor.orgId,
      eventType: FOOD_RECALL_CLOSED,
      payload: { recallId: recall.id, userId: actor.userId } satisfies FoodRecallPayload,
    });
    await audit(tx, actor, 'food_safety.recall.closed', {
      recallId: recall.id,
      destination: input.destination,
      warnings: warnings.length,
    });
    return { id: recall.id, warnings };
  });
}

// --- views -----------------------------------------------------------------------------------------

export type RecallSummary = {
  id: string;
  year: number;
  number: number;
  kind: FoodRecallKind;
  state: FoodRecallState;
  reason: string;
  supplierLot: string | null;
  openedAt: string;
  closedAt: string | null;
  deadlineOn: string | null;
  lots: Array<{ id: string; code: string }>;
  /** Customers (and the notice to the public) still to tell. */
  toNotify: number;
  authoritySent: boolean;
};

export async function listRecalls(
  db: PrismaLike,
  actor: FoodSafetyActor,
  query: { state?: FoodRecallState | null } = {},
): Promise<RecallSummary[]> {
  await requireFoodSafety(db, actor.orgId);
  requireAll(actor);
  const rows = await db.foodRecall.findMany({
    where: { orgId: actor.orgId, ...(query.state ? { state: query.state } : {}) },
    orderBy: [{ state: 'asc' }, { openedAt: 'desc' }],
    take: MAX_RECALLS,
    include: {
      lots: { where: { voidedAt: null }, include: { lot: { select: { id: true, code: true } } } },
      _count: { select: { authorities: { where: { voidedAt: null } } } },
    },
  });
  const out: RecallSummary[] = [];
  for (const r of rows) {
    const recipients = await recipientsOf(db, r.id);
    out.push({
      id: r.id,
      year: r.year,
      number: r.number,
      kind: r.kind,
      state: r.state,
      reason: r.reason,
      supplierLot: r.supplierLot,
      openedAt: r.openedAt.toISOString(),
      closedAt: r.closedAt?.toISOString() ?? null,
      deadlineOn: iso(r.deadlineOn),
      lots: r.lots.map((l) => l.lot),
      toNotify: recipients.filter((x) => x.noticeIds.length === 0).length,
      authoritySent: r._count.authorities > 0,
    });
  }
  return out;
}

type Who = {
  by: string | null;
  voidedAt: string | null;
  voidedBy: string | null;
  voidReason: string | null;
};

export type RecallDetail = RecallSummary & {
  supplierVat: string | null;
  deadlineSource: string | null;
  outcome: string | null;
  destination: FoodRecallDestination | null;
  destinationNotes: string | null;
  openedBy: string | null;
  closedBy: string | null;
  lotRows: Array<
    Who & {
      id: string;
      lot: { id: string; code: string; product: string; state: FoodLotState; unit: FoodLotUnit };
      via: { id: string; code: string } | null;
      createdAt: string;
    }
  >;
  /** Lots the recall's lots went into and not in it yet: to confirm one by one (open only). */
  proposed: RecallCandidate[];
  recipients: RecallRecipient[];
  notices: Array<
    Who & {
      id: string;
      kind: FoodRecallNoticeKind;
      customerName: string | null;
      customerVat: string | null;
      notifiedOn: string;
      notifiedBy: string;
      channel: FoodRecallChannel | null;
      document: { id: string; title: string | null } | null;
      notes: string | null;
    }
  >;
  authorities: Array<
    Who & {
      id: string;
      authority: string;
      sentOn: string;
      sentBy: string;
      document: { id: string; title: string | null } | null;
      notes: string | null;
    }
  >;
  deadline: {
    id: string;
    dueDate: string;
    status: ComplianceDeadlineStatus;
    certainty: DeadlineCertainty;
  } | null;
  events: Array<{
    id: string;
    eventType: string;
    kind: FoodRecallKind;
    state: FoodRecallState;
    note: string | null;
    by: string | null;
    createdAt: string;
  }>;
  warnings: string[];
};

export async function getRecall(
  db: PrismaLike,
  actor: FoodSafetyActor,
  id: string,
): Promise<RecallDetail> {
  await requireFoodSafety(db, actor.orgId);
  requireAll(actor);
  const recall = await recallOf(db, actor, id);
  const [lotRows, notices, authorities, events, deadline, recipients] = await Promise.all([
    db.foodRecallLot.findMany({
      where: { recallId: recall.id },
      orderBy: { createdAt: 'asc' },
      include: {
        lot: { select: { id: true, code: true, product: true, state: true, unit: true } },
      },
    }),
    db.foodRecallNotice.findMany({
      where: { recallId: recall.id },
      orderBy: [{ notifiedOn: 'asc' }, { createdAt: 'asc' }],
      include: { document: { select: { id: true, title: true } } },
    }),
    db.foodRecallAuthority.findMany({
      where: { recallId: recall.id },
      orderBy: [{ sentOn: 'asc' }, { createdAt: 'asc' }],
      include: { document: { select: { id: true, title: true } } },
    }),
    db.foodRecallEvent.findMany({
      where: { recallId: recall.id },
      orderBy: { createdAt: 'asc' },
    }),
    db.complianceDeadline.findUnique({
      where: { foodRecallId: recall.id },
      select: { id: true, dueDate: true, status: true, certainty: true },
    }),
    recipientsOf(db, recall.id),
  ]);
  const active = lotRows.filter((l) => !l.voidedAt);
  const activeIds = new Set(active.map((l) => l.lotId));
  const vias = await db.foodLot.findMany({
    where: { id: { in: lotRows.map((l) => l.viaLotId).filter((x): x is string => Boolean(x)) } },
    select: { id: true, code: true },
  });
  const viaOf = new Map(vias.map((v) => [v.id, v]));
  const proposed =
    recall.state === 'OPEN'
      ? (await forwardOf(db, actor.orgId, [...activeIds])).filter((c) => !activeIds.has(c.lot.id))
      : [];
  const people = await peopleOf(db, actor, [
    recall.openedBy,
    recall.closedBy,
    ...lotRows.flatMap((r) => [r.createdBy, r.voidedBy]),
    ...notices.flatMap((r) => [r.createdBy, r.voidedBy]),
    ...authorities.flatMap((r) => [r.createdBy, r.voidedBy]),
    ...events.map((e) => e.userId),
  ]);
  const docs = await visibleDocs(db, actor, [
    ...notices.map((n) => n.documentId),
    ...authorities.map((a) => a.documentId),
  ]);
  const person = (id: string | null) => (id ? (people.get(id) ?? null) : null);
  const docOf = (d: { id: string; title: string | null } | null) =>
    d ? (docs.has(d.id) ? d : { id: d.id, title: null }) : null;
  const who = (r: {
    createdBy: string | null;
    voidedAt: Date | null;
    voidedBy: string | null;
    voidReason: string | null;
  }): Who => ({
    by: person(r.createdBy),
    voidedAt: r.voidedAt?.toISOString() ?? null,
    voidedBy: person(r.voidedBy),
    voidReason: r.voidReason,
  });
  const authoritiesActive = authorities.filter((a) => !a.voidedAt).length;
  await audit(db, actor, 'food_safety.recall.viewed', { recallId: recall.id });
  return {
    id: recall.id,
    year: recall.year,
    number: recall.number,
    kind: recall.kind,
    state: recall.state,
    reason: recall.reason,
    supplierLot: recall.supplierLot,
    supplierVat: recall.supplierVat,
    openedAt: recall.openedAt.toISOString(),
    openedBy: person(recall.openedBy),
    closedAt: recall.closedAt?.toISOString() ?? null,
    closedBy: person(recall.closedBy),
    deadlineOn: iso(recall.deadlineOn),
    deadlineSource: recall.deadlineSource,
    outcome: recall.outcome,
    destination: recall.destination,
    destinationNotes: recall.destinationNotes,
    lots: active.map((l) => ({ id: l.lot.id, code: l.lot.code })),
    toNotify: recipients.filter((x) => x.noticeIds.length === 0).length,
    authoritySent: authoritiesActive > 0,
    lotRows: lotRows.map((l) => ({
      ...who(l),
      id: l.id,
      lot: l.lot,
      via: l.viaLotId ? (viaOf.get(l.viaLotId) ?? null) : null,
      createdAt: l.createdAt.toISOString(),
    })),
    proposed,
    recipients,
    notices: notices.map((n) => ({
      ...who(n),
      id: n.id,
      kind: n.kind,
      customerName: n.customerName,
      customerVat: n.customerVat,
      notifiedOn: toIsoDate(n.notifiedOn),
      notifiedBy: n.notifiedBy,
      channel: n.channel,
      document: docOf(n.document),
      notes: n.notes,
    })),
    authorities: authorities.map((a) => ({
      ...who(a),
      id: a.id,
      authority: a.authority,
      sentOn: toIsoDate(a.sentOn),
      sentBy: a.sentBy,
      document: docOf(a.document),
      notes: a.notes,
    })),
    deadline: deadline
      ? {
          id: deadline.id,
          dueDate: toIsoDate(deadline.dueDate),
          status: deadline.status,
          certainty: deadline.certainty,
        }
      : null,
    events: events.map((e) => ({
      id: e.id,
      eventType: e.eventType,
      kind: e.kind,
      state: e.state,
      note: e.note,
      by: person(e.userId),
      createdAt: e.createdAt.toISOString(),
    })),
    warnings: recall.state === 'OPEN' ? warningsOf(recall, recipients, authoritiesActive) : [],
  };
}

/**
 * For the Mini App: the open withdrawals and recalls with the customers still to tell, to read
 * only (they are recorded in the dashboard).
 */
export async function openRecallsToNotify(
  db: PrismaLike,
  actor: FoodSafetyActor,
): Promise<
  Array<{
    id: string;
    year: number;
    number: number;
    kind: FoodRecallKind;
    reason: string;
    lots: string[];
    toNotify: Array<{ kind: FoodRecallNoticeKind; customerName: string | null }>;
  }>
> {
  await requireFoodSafety(db, actor.orgId);
  requireAll(actor);
  const rows = await db.foodRecall.findMany({
    where: { orgId: actor.orgId, state: 'OPEN' },
    orderBy: { openedAt: 'desc' },
    take: 20,
    include: { lots: { where: { voidedAt: null }, include: { lot: { select: { code: true } } } } },
  });
  const out = [];
  for (const r of rows) {
    const recipients = await recipientsOf(db, r.id);
    out.push({
      id: r.id,
      year: r.year,
      number: r.number,
      kind: r.kind,
      reason: r.reason,
      lots: r.lots.map((l) => l.lot.code),
      toNotify: recipients
        .filter((x) => x.noticeIds.length === 0)
        .map((x) => ({ kind: x.kind, customerName: x.customerName })),
    });
  }
  return out;
}

/** Fase 7C-3b-1: the open recalls a lot is in, for the detail of the lot. */
export async function recallsOfLot(
  db: PrismaLike,
  orgId: string,
  lotId: string,
): Promise<
  Array<{ id: string; year: number; number: number; kind: FoodRecallKind; state: FoodRecallState }>
> {
  const rows = await db.foodRecallLot.findMany({
    where: { orgId, lotId, voidedAt: null },
    include: {
      recall: { select: { id: true, year: true, number: true, kind: true, state: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
  return rows.map((r) => r.recall);
}
