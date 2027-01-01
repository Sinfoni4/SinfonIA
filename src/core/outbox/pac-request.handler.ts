import { OutboxRepository } from '../../data/repositories/outbox.repository.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { resolveDelegatedAccess } from '../delegation/delegation.service.js';
import {
  PAC_REQUEST_ANSWERED,
  PAC_REQUEST_DUE,
  PAC_REQUEST_OPENED,
  type PacRequestAnsweredPayload,
  type PacRequestDuePayload,
  type PacRequestOpenedPayload,
} from '../pac/pac-request.service.js';
import { italianToday } from '../practice/request-reminders.js';

import { chatDeliveriesTo } from './outbox.recipients.js';

import type { OutboxChannels, OutboxDelivery, OutboxEventHandler } from './outbox.delivery.js';
import type { ClaimedOutboxMessage } from '../../data/repositories/outbox.repository.js';
import type { PrismaLike } from '../../data/types/prisma.js';
import type { SchedulerTaskContext, SchedulerTaskHandler } from '../scheduler/scheduler.tasks.js';
import type { PrismaClient } from '@prisma/client';

/**
 * Fase 5E-2: what people hear in chat about the requests on a CAP campaign.
 *
 * - The administrators of the company: a request of the delegate, and its date the day before and
 *   on the day while nobody answered.
 * - Who opened a request: that the company answered, in their own organization (through the
 *   delegation only while it still lets them read the campaigns).
 */

const DAY_MS = 24 * 60 * 60_000;

const shortDay = (date: Date) => date.toISOString().slice(0, 10).split('-').reverse().join('/');

/** The request, still waiting for the company, with what the notices say. */
async function waitingRequest(prisma: PrismaLike, tenantId: string, requestId: string) {
  return prisma.pacCampaignRequest.findFirst({
    where: {
      id: requestId,
      orgId: tenantId,
      state: 'OPEN',
      campaign: { state: { not: 'CLOSED' } },
    },
    select: {
      message: true,
      dueDate: true,
      byDelegation: true,
      openerOrgId: true,
      campaign: { select: { year: true } },
      item: { select: { rule: { select: { code: true } } } },
    },
  });
}

async function orgName(prisma: PrismaLike, id: string): Promise<string | null> {
  return (await prisma.tenant.findUnique({ where: { id }, select: { name: true } }))?.name ?? null;
}

export function formatRequestOpened(input: {
  year: number;
  from: string | null;
  ruleCode: string | null;
  message: string;
  dueDate: Date | null;
  url?: string;
}): string {
  return [
    `📨 ${input.from ?? 'Chi ha la delega'} chiede qualcosa per la campagna PAC ${input.year}${
      input.ruleCode ? ` (${input.ruleCode})` : ''
    }:`,
    `«${input.message}»`,
    ...(input.dueDate ? [`Entro il ${shortDay(input.dueDate)}.`] : []),
    input.url
      ? `Rispondi in SinfonIA: ${input.url}`
      : 'Rispondi in SinfonIA, alla pagina «Campagne PAC».',
  ].join('\n');
}

export function formatRequestDue(input: {
  year: number;
  from: string | null;
  message: string;
  dueDate: Date;
  today: Date;
  url?: string;
}): string {
  const days = Math.round((input.dueDate.getTime() - input.today.getTime()) / DAY_MS);
  const when =
    days >= 1
      ? `entro domani, ${shortDay(input.dueDate)}`
      : days === 0
        ? 'entro oggi'
        : `entro il ${shortDay(input.dueDate)}: la data è passata`;
  return [
    `⏰ Promemoria: per la campagna PAC ${input.year} ${
      input.from ? `${input.from} aspetta` : 'si aspetta'
    } una risposta, ${when}.`,
    `«${input.message}»`,
    input.url
      ? `Rispondi in SinfonIA: ${input.url}`
      : 'Rispondi in SinfonIA, alla pagina «Campagne PAC».',
  ].join('\n');
}

/** The administrators of the company hear a request of the delegate. */
export class PacRequestOpenedHandler implements OutboxEventHandler {
  readonly eventType = PAC_REQUEST_OPENED;

  constructor(
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    /** The page «Campagne PAC» of the dashboard, when known. */
    private readonly pacUrl?: string,
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const payload = message.payload as PacRequestOpenedPayload;
    const request = await waitingRequest(this.prisma, message.tenantId, payload.requestId);
    if (!request) return [];
    const text = formatRequestOpened({
      year: request.campaign.year,
      from: request.byDelegation ? await orgName(this.prisma, request.openerOrgId) : null,
      ruleCode: request.item?.rule.code ?? null,
      message: request.message,
      dueDate: request.dueDate,
      url: this.pacUrl,
    });
    return chatDeliveriesTo(
      this.prisma,
      message.tenantId,
      this.channels,
      (notifier, chatId) => notifier.sendMessage(chatId, text),
      { roles: ['ADMIN'], reads: 'pac_campaign.read' },
    );
  }
}

/** The administrators of the company are reminded of the date of a request still waiting. */
export class PacRequestDueHandler implements OutboxEventHandler {
  readonly eventType = PAC_REQUEST_DUE;

  constructor(
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    private readonly pacUrl?: string,
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const payload = message.payload as PacRequestDuePayload;
    const request = await waitingRequest(this.prisma, message.tenantId, payload.requestId);
    if (!request?.dueDate) return [];
    const text = formatRequestDue({
      year: request.campaign.year,
      from: request.byDelegation ? await orgName(this.prisma, request.openerOrgId) : null,
      message: request.message,
      dueDate: request.dueDate,
      today: italianToday(new Date()),
      url: this.pacUrl,
    });
    return chatDeliveriesTo(
      this.prisma,
      message.tenantId,
      this.channels,
      (notifier, chatId) => notifier.sendMessage(chatId, text),
      { roles: ['ADMIN'], reads: 'pac_campaign.read' },
    );
  }
}

/** Who opened a request hears that the company answered, in their own organization. */
export class PacRequestAnsweredHandler implements OutboxEventHandler {
  readonly eventType = PAC_REQUEST_ANSWERED;

  constructor(
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    /** Base address of the dashboard (`…/app`), when known. */
    private readonly dashboardUrl?: string,
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const payload = message.payload as PacRequestAnsweredPayload;
    const request = await this.prisma.pacCampaignRequest.findFirst({
      where: {
        id: payload.requestId,
        openerOrgId: message.tenantId,
        openedBy: payload.userId,
        state: 'ANSWERED',
      },
      select: {
        message: true,
        grantId: true,
        byDelegation: true,
        orgId: true,
        campaignId: true,
        campaign: { select: { year: true } },
      },
    });
    if (!request) return [];
    if (request.byDelegation) {
      if (!request.grantId) return [];
      try {
        const access = await resolveDelegatedAccess(this.prisma, {
          grantId: request.grantId,
          userId: payload.userId,
          currentOrgId: message.tenantId,
          operation: 'READ',
        });
        if (!access.pac) return [];
      } catch {
        return [];
      }
    }
    const company = request.byDelegation ? await orgName(this.prisma, request.orgId) : null;
    const path = request.byDelegation
      ? `/deleghe/${request.grantId}/campagne-pac?campagna=${request.campaignId}`
      : '/campagne-pac';
    const text =
      `📥 ${company ? `${company} ha risposto` : 'È arrivata una risposta'} alla richiesta sulla campagna PAC ${request.campaign.year}: «${request.message}».` +
      (this.dashboardUrl ? `\n${this.dashboardUrl}${path}` : '');
    return chatDeliveriesTo(
      this.prisma,
      message.tenantId,
      this.channels,
      (notifier, chatId) => notifier.sendMessage(chatId, text),
      { userIds: [payload.userId] },
    );
  }
}

/**
 * The daily check: a request with a date, still waiting for the company, is reminded the day
 * before and on the day (or the first day the check runs after it), each once. A date set for
 * today gets only the day's reminder.
 */
export class PacRequestDueTask implements SchedulerTaskHandler {
  readonly type = 'CHECK_PAC_REQUESTS_DUE' as const;

  constructor(private readonly prisma: PrismaClient) {}

  async run({ tenant, now }: SchedulerTaskContext): Promise<Record<string, unknown>> {
    const today = italianToday(now);
    const tomorrow = new Date(today.getTime() + DAY_MS);
    const requests = await this.prisma.pacCampaignRequest.findMany({
      where: {
        orgId: tenant.id,
        state: 'OPEN',
        dueDate: { lte: tomorrow },
        remindedDueAt: null,
        campaign: { state: { not: 'CLOSED' } },
      },
      select: { id: true, dueDate: true, remindedBeforeAt: true },
    });
    let enqueued = 0;
    for (const r of requests) {
      if (!r.dueDate) continue;
      const kind = r.dueDate <= today ? 'due' : 'before';
      if (kind === 'before' && r.remindedBeforeAt) continue;
      await withTransaction(this.prisma, async (tx) => {
        // Conditional: two schedulers at once enqueue it only once.
        const marked = await tx.pacCampaignRequest.updateMany({
          where:
            kind === 'due'
              ? { id: r.id, state: 'OPEN', remindedDueAt: null }
              : { id: r.id, state: 'OPEN', remindedBeforeAt: null },
          data:
            kind === 'due'
              ? { remindedDueAt: now, remindedBeforeAt: r.remindedBeforeAt ?? now }
              : { remindedBeforeAt: now },
        });
        if (marked.count === 0) return;
        await new OutboxRepository(tx).createMessage({
          tenantId: tenant.id,
          eventType: PAC_REQUEST_DUE,
          payload: { requestId: r.id, kind } satisfies PacRequestDuePayload,
        });
        enqueued++;
      });
    }
    return { checked: requests.length, enqueued };
  }
}
