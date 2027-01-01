import { OutboxRepository } from '../../data/repositories/outbox.repository.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { noticeRoleWhere } from '../authz/notice-audience.js';
import { todayInRome } from '../compliance/compliance.dates.js';
import { previousPeriod } from '../food-safety/food-periods.js';
import {
  FOOD_NC_CLOSED,
  FOOD_NC_OPENED,
  FOOD_READINGS_MISSED,
  PRODUCT_DECISION_LABELS,
  type FoodNcPayload,
  type FoodReadingsMissedPayload,
} from '../food-safety/food-readings.service.js';
import {
  FOOD_RECALL_CLOSED,
  FOOD_RECALL_OPENED,
  recallNumber,
  type FoodRecallPayload,
} from '../food-safety/food-recalls.service.js';
import {
  RECALL_DESTINATION_LABELS,
  RECALL_KIND_LABELS,
} from '../food-safety/food-safety.catalog.js';
import { FOOD_SAFETY_FEATURE, requireFoodSafety } from '../food-safety/food-safety.service.js';

import { chatDeliveriesTo } from './outbox.recipients.js';

import type {
  ChatNotifier,
  OutboxChannels,
  OutboxDelivery,
  OutboxEventHandler,
} from './outbox.delivery.js';
import type { ClaimedOutboxMessage } from '../../data/repositories/outbox.repository.js';
import type { PrismaLike } from '../../data/types/prisma.js';
import type { SchedulerTaskContext, SchedulerTaskHandler } from '../scheduler/scheduler.tasks.js';
import type { PrismaClient } from '@prisma/client';

/**
 * Fase 7C-2 (AGR-07): what people hear in chat about HACCP. Only notices: readings are recorded
 * in the page or in the Mini App, never from words in the chat.
 *
 * - A non-conformity opened (a reading out of limits or «non conforme», or by hand) and closed:
 *   the administrators and the person the point is given to.
 * - The daily check from 8:00: a point of a plant with an approved plan that had no reading in the
 *   period just closed (yesterday, last week, last month; never «a ogni lotto»), once per period:
 *   the administrators hear all of them, the person in charge their own.
 */

const pointName = (p: { code: string | null; name: string }) =>
  `${p.code ? `${p.code} · ` : ''}${p.name}`;

async function functionOn(prisma: PrismaLike, tenantId: string): Promise<boolean> {
  try {
    await requireFoodSafety(prisma, tenantId);
    return true;
  } catch {
    return false;
  }
}

/** The administrators who hear everything about HACCP already, as administrators. */
async function adminIds(prisma: PrismaLike, tenantId: string): Promise<Set<string>> {
  const rows = await prisma.membership.findMany({
    where: { orgId: tenantId, status: 'ACTIVE', ...noticeRoleWhere('ADMIN', 'food_safety.read') },
    select: { userId: true },
  });
  return new Set(rows.map((r) => r.userId));
}

export function formatNcOpened(input: {
  year: number;
  number: number;
  establishment: string;
  description: string;
  correctiveAction: string | null;
  url?: string;
}): string {
  return [
    `⚠️ Non conformità ${input.number}/${input.year} da valutare — ${input.establishment}`,
    input.description,
    ...(input.correctiveAction
      ? [`Azione correttiva prevista dal piano: ${input.correctiveAction}`]
      : []),
    input.url
      ? `Valutala in SinfonIA: ${input.url}`
      : 'Valutala in SinfonIA, alla pagina «HACCP e autocontrollo».',
  ].join('\n');
}

export function formatNcClosed(input: {
  year: number;
  number: number;
  establishment: string;
  actionTaken: string | null;
  decision: string | null;
  url?: string;
}): string {
  return [
    `✅ Non conformità ${input.number}/${input.year} chiusa — ${input.establishment}`,
    ...(input.actionTaken ? [`Azione fatta: ${input.actionTaken}`] : []),
    ...(input.decision ? [`Prodotto: ${input.decision}`] : []),
    ...(input.url ? [input.url] : []),
  ].join('\n');
}

export function formatReadingsMissed(
  lines: Array<{ establishment: string; point: string; period: string }>,
  url?: string,
): string {
  return [
    `📋 Rilevazioni HACCP mancanti (${lines.length}):`,
    ...lines.map((l) => `• ${l.establishment} — ${l.point}: nessuna rilevazione per ${l.period}`),
    'Se il controllo è stato fatto, registralo (fino a 7 giorni indietro); altrimenti valuta una non conformità.',
    ...(url ? [url] : []),
  ].join('\n');
}

class FoodNcHandler implements OutboxEventHandler {
  constructor(
    readonly eventType: typeof FOOD_NC_OPENED | typeof FOOD_NC_CLOSED,
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    /** The page «HACCP e autocontrollo» of the dashboard, when known. */
    private readonly url?: string,
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    if (!(await functionOn(this.prisma, message.tenantId))) return [];
    const payload = message.payload as FoodNcPayload;
    const nc = await this.prisma.foodNonConformity.findFirst({
      where: { id: payload.ncId, orgId: message.tenantId },
      include: {
        establishment: { select: { name: true } },
        point: { select: { assigneeId: true, correctiveAction: true } },
      },
    });
    if (!nc) return [];
    const opened = this.eventType === FOOD_NC_OPENED;
    // A notice of opening that arrives after the closing says nothing new.
    if (opened && nc.state === 'CLOSED') return [];
    const text = opened
      ? formatNcOpened({
          year: nc.year,
          number: nc.number,
          establishment: nc.establishment.name,
          description: nc.description,
          correctiveAction: nc.point?.correctiveAction ?? null,
          url: this.url,
        })
      : formatNcClosed({
          year: nc.year,
          number: nc.number,
          establishment: nc.establishment.name,
          actionTaken: nc.actionTaken,
          decision: nc.productDecision
            ? `${PRODUCT_DECISION_LABELS[nc.productDecision]}${
                nc.productNotes ? ` (${nc.productNotes})` : ''
              }`
            : null,
          url: this.url,
        });
    const assignee = nc.point?.assigneeId;
    return chatDeliveriesTo(
      this.prisma,
      message.tenantId,
      this.channels,
      (notifier, chatId) => notifier.sendMessage(chatId, text),
      { roles: ['ADMIN'], reads: 'food_safety.read', userIds: assignee ? [assignee] : [] },
    );
  }
}

export class FoodNcOpenedHandler extends FoodNcHandler {
  constructor(prisma: PrismaLike, channels: OutboxChannels, url?: string) {
    super(FOOD_NC_OPENED, prisma, channels, url);
  }
}

export class FoodNcClosedHandler extends FoodNcHandler {
  constructor(prisma: PrismaLike, channels: OutboxChannels, url?: string) {
    super(FOOD_NC_CLOSED, prisma, channels, url);
  }
}

export function formatRecallOpened(input: {
  kind: keyof typeof RECALL_KIND_LABELS;
  year: number;
  number: number;
  reason: string;
  lots: string[];
  url?: string;
}): string {
  return [
    `🚨 ${RECALL_KIND_LABELS[input.kind]} ${recallNumber(input)} aperto`,
    `Motivo: ${input.reason}`,
    `Lotti: ${input.lots.join(', ') || '—'}`,
    'SinfonIA non avvisa clienti né autorità: registra chi hai avvisato e la comunicazione inviata.',
    input.url
      ? `Seguilo in SinfonIA: ${input.url}`
      : 'Seguilo in SinfonIA, alla pagina «HACCP e autocontrollo».',
  ].join('\n');
}

export function formatRecallClosed(input: {
  kind: keyof typeof RECALL_KIND_LABELS;
  year: number;
  number: number;
  outcome: string | null;
  destination: string | null;
  url?: string;
}): string {
  return [
    `✅ ${RECALL_KIND_LABELS[input.kind]} ${recallNumber(input)} chiuso`,
    ...(input.outcome ? [`Esito: ${input.outcome}`] : []),
    ...(input.destination ? [`Prodotto: ${input.destination}`] : []),
    ...(input.url ? [input.url] : []),
  ].join('\n');
}

/** Fase 7C-3b-1: a withdrawal or recall opened or closed, to the administrators only. */
class FoodRecallHandler implements OutboxEventHandler {
  constructor(
    readonly eventType: typeof FOOD_RECALL_OPENED | typeof FOOD_RECALL_CLOSED,
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    private readonly url?: string,
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    if (!(await functionOn(this.prisma, message.tenantId))) return [];
    const payload = message.payload as FoodRecallPayload;
    const recall = await this.prisma.foodRecall.findFirst({
      where: { id: payload.recallId, orgId: message.tenantId },
      include: {
        lots: { where: { voidedAt: null }, include: { lot: { select: { code: true } } } },
      },
    });
    if (!recall) return [];
    const opened = this.eventType === FOOD_RECALL_OPENED;
    if (opened && recall.state === 'CLOSED') return [];
    const text = opened
      ? formatRecallOpened({
          kind: recall.kind,
          year: recall.year,
          number: recall.number,
          reason: recall.reason,
          lots: recall.lots.map((l) => l.lot.code),
          url: this.url,
        })
      : formatRecallClosed({
          kind: recall.kind,
          year: recall.year,
          number: recall.number,
          outcome: recall.outcome,
          destination: recall.destination
            ? `${RECALL_DESTINATION_LABELS[recall.destination]}${
                recall.destinationNotes ? ` (${recall.destinationNotes})` : ''
              }`
            : null,
          url: this.url,
        });
    return chatDeliveriesTo(
      this.prisma,
      message.tenantId,
      this.channels,
      (notifier, chatId) => notifier.sendMessage(chatId, text),
      { roles: ['ADMIN'], reads: 'food_safety.read', userIds: [] },
    );
  }
}

export class FoodRecallOpenedHandler extends FoodRecallHandler {
  constructor(prisma: PrismaLike, channels: OutboxChannels, url?: string) {
    super(FOOD_RECALL_OPENED, prisma, channels, url);
  }
}

export class FoodRecallClosedHandler extends FoodRecallHandler {
  constructor(prisma: PrismaLike, channels: OutboxChannels, url?: string) {
    super(FOOD_RECALL_CLOSED, prisma, channels, url);
  }
}

/** The readings missed in the period just closed: all to the administrators, their own to each. */
export class FoodReadingsMissedHandler implements OutboxEventHandler {
  readonly eventType = FOOD_READINGS_MISSED;

  constructor(
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    private readonly url?: string,
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    if (!(await functionOn(this.prisma, message.tenantId))) return [];
    const payload = message.payload as FoodReadingsMissedPayload;
    const rows = await this.prisma.foodMissedReading.findMany({
      where: { id: { in: payload.missedIds ?? [] }, orgId: message.tenantId },
      include: {
        point: {
          select: {
            code: true,
            name: true,
            frequency: true,
            assigneeId: true,
            archivedAt: true,
            establishment: { select: { name: true } },
          },
        },
      },
    });
    const today = todayInRome(message.createdAt);
    const lines = rows
      .filter((r) => !r.point.archivedAt)
      .map((r) => ({
        assigneeId: r.point.assigneeId,
        establishment: r.point.establishment.name,
        point: pointName(r.point),
        period: previousPeriod(r.point.frequency, today)?.label ?? r.period,
      }))
      .sort(
        (a, b) =>
          a.establishment.localeCompare(b.establishment, 'it') ||
          a.point.localeCompare(b.point, 'it'),
      );
    if (lines.length === 0) return [];
    const send = (text: string) => (notifier: ChatNotifier, chatId: string) =>
      notifier.sendMessage(chatId, text);
    const deliveries = await chatDeliveriesTo(
      this.prisma,
      message.tenantId,
      this.channels,
      send(formatReadingsMissed(lines, this.url)),
      { roles: ['ADMIN'], reads: 'food_safety.read' },
    );
    const admins = await adminIds(this.prisma, message.tenantId);
    const byPerson = new Map<string, typeof lines>();
    for (const l of lines) {
      if (!l.assigneeId || admins.has(l.assigneeId)) continue;
      byPerson.set(l.assigneeId, [...(byPerson.get(l.assigneeId) ?? []), l]);
    }
    for (const [userId, own] of byPerson) {
      deliveries.push(
        ...(await chatDeliveriesTo(
          this.prisma,
          message.tenantId,
          this.channels,
          send(formatReadingsMissed(own, this.url)),
          { userIds: [userId] },
        )),
      );
    }
    return deliveries;
  }
}

/**
 * The daily check (from 8:00 in Rome): each active point of a plant with an approved plan, that
 * existed for the whole period just closed and had no valid reading in it, is noticed once.
 */
export class FoodReadingsDueTask implements SchedulerTaskHandler {
  readonly type = 'CHECK_FOOD_READINGS_DUE' as const;

  constructor(private readonly prisma: PrismaClient) {}

  async run({ tenant, now }: SchedulerTaskContext): Promise<Record<string, unknown>> {
    if (!(await functionOn(this.prisma, tenant.id))) return { skipped: FOOD_SAFETY_FEATURE };
    const today = todayInRome(now);
    const points = await this.prisma.foodControlPoint.findMany({
      where: {
        orgId: tenant.id,
        archivedAt: null,
        frequency: { not: 'BATCH' },
        establishment: { archivedAt: null, plans: { some: { state: 'APPROVED' } } },
      },
      select: { id: true, frequency: true, createdAt: true },
    });
    const candidates: Array<{ orgId: string; pointId: string; period: string }> = [];
    for (const p of points) {
      const period = previousPeriod(p.frequency, today);
      if (!period || p.createdAt >= period.from) continue;
      const found = await this.prisma.foodReading.findFirst({
        where: {
          pointId: p.id,
          voidedAt: null,
          measuredAt: { gte: period.from, lt: period.to },
        },
        select: { id: true },
      });
      if (!found) candidates.push({ orgId: tenant.id, pointId: p.id, period: period.key });
    }
    // Each period once (unique point and period), with its notice in the same transaction.
    const missed = await withTransaction(this.prisma, async (tx) => {
      if (candidates.length === 0) return [];
      const created = await tx.foodMissedReading.createManyAndReturn({
        data: candidates,
        skipDuplicates: true,
        select: { id: true },
      });
      if (created.length > 0) {
        await new OutboxRepository(tx).createMessage({
          tenantId: tenant.id,
          eventType: FOOD_READINGS_MISSED,
          payload: { missedIds: created.map((c) => c.id) } satisfies FoodReadingsMissedPayload,
        });
      }
      return created;
    });
    return { checked: points.length, missed: missed.length };
  }
}
