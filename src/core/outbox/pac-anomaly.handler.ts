import { resolveDelegatedAccess } from '../delegation/delegation.service.js';
import {
  PAC_ANOMALY_KIND_LABELS,
  PAC_CASE_ASSIGNED_NOTICE,
  PAC_CASE_CLOSED_NOTICE,
  PAC_CASE_OPENED_NOTICE,
  PAC_CASE_REOPENED_NOTICE,
  type PacCaseOpenedPayload,
  type PacCasePersonPayload,
} from '../pac/pac-anomaly.service.js';

import { chatDeliveriesTo } from './outbox.recipients.js';

import type { OutboxChannels, OutboxDelivery, OutboxEventHandler } from './outbox.delivery.js';
import type { ClaimedOutboxMessage } from '../../data/repositories/outbox.repository.js';
import type { PrismaLike } from '../../data/types/prisma.js';
import type { PacAnomalyKind } from '@prisma/client';

/**
 * Fase 5F-2B: what people hear in chat about the anomaly cases of a CAP campaign.
 *
 * - The administrators of the company: a case the delegate opened.
 * - The person who follows a case: that it was given to them (not when they chose themselves).
 * - Who opened a case: that the company closed or reopened it, in their own organization (through
 *   the delegation only while it still lets them read the campaigns).
 *
 * The notices say the kind, the source, the year and the deadline; never the description nor the
 * outcome, which stay in SinfonIA.
 */

const shortDay = (date: Date) => date.toISOString().slice(0, 10).split('-').reverse().join('/');

type CaseLine = {
  kind: PacAnomalyKind;
  source: string;
  dueDate: Date | null;
  dueDocumentId: string | null;
  campaign: { year: number };
};

/** «Segnalazione AMS da app AGEA», the deadline with its certainty. */
function caseLine(c: CaseLine): string[] {
  return [
    `${PAC_ANOMALY_KIND_LABELS[c.kind]} da ${c.source}.`,
    ...(c.dueDate
      ? [
          `Scadenza ${shortDay(c.dueDate)} (${
            c.dueDocumentId ? 'confermata dal documento ufficiale' : 'da verificare'
          }).`,
        ]
      : []),
  ];
}

const caseSelect = {
  id: true,
  kind: true,
  source: true,
  dueDate: true,
  dueDocumentId: true,
  state: true,
  assigneeId: true,
  openedBy: true,
  openerOrgId: true,
  byDelegation: true,
  grantId: true,
  orgId: true,
  campaignId: true,
  campaign: { select: { year: true } },
} as const;

async function orgName(prisma: PrismaLike, id: string): Promise<string | null> {
  return (await prisma.tenant.findUnique({ where: { id }, select: { name: true } }))?.name ?? null;
}

export function formatCaseOpened(input: CaseLine & { from: string | null; url?: string }): string {
  return [
    `⚠️ ${input.from ?? 'Chi ha la delega'} ha aperto un’anomalia sulla campagna PAC ${input.campaign.year}:`,
    ...caseLine(input),
    input.url
      ? `Guardala in SinfonIA: ${input.url}`
      : 'Guardala in SinfonIA, alla pagina «Campagne PAC».',
  ].join('\n');
}

export function formatCaseAssigned(input: CaseLine & { url?: string }): string {
  return [
    `📌 Segui tu un’anomalia della campagna PAC ${input.campaign.year}:`,
    ...caseLine(input),
    input.url
      ? `Guardala in SinfonIA: ${input.url}`
      : 'Guardala in SinfonIA, alla pagina «Campagne PAC».',
  ].join('\n');
}

export function formatCaseClosed(
  input: CaseLine & { company: string | null; reopened: boolean; url?: string },
): string {
  const who = input.company ?? 'L’azienda';
  return [
    input.reopened
      ? `↩️ ${who} ha riaperto un’anomalia della campagna PAC ${input.campaign.year}:`
      : `✅ ${who} ha chiuso un’anomalia della campagna PAC ${input.campaign.year}, con l’esito:`,
    `${PAC_ANOMALY_KIND_LABELS[input.kind]} da ${input.source}.`,
    input.url ? input.url : 'Guardala in SinfonIA, alla pagina «Campagne PAC».',
  ].join('\n');
}

/** The administrators of the company hear a case the delegate opened. */
export class PacCaseOpenedHandler implements OutboxEventHandler {
  readonly eventType = PAC_CASE_OPENED_NOTICE;

  constructor(
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    /** The page «Campagne PAC» of the dashboard, when known. */
    private readonly pacUrl?: string,
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const payload = message.payload as PacCaseOpenedPayload;
    const c = await this.prisma.pacAnomalyCase.findFirst({
      where: { id: payload.caseId, orgId: message.tenantId, state: { not: 'CLOSED' } },
      select: caseSelect,
    });
    if (!c) return [];
    const text = formatCaseOpened({
      ...c,
      from: c.byDelegation ? await orgName(this.prisma, c.openerOrgId) : null,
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

/** The person who follows a case hears it was given to them. */
export class PacCaseAssignedHandler implements OutboxEventHandler {
  readonly eventType = PAC_CASE_ASSIGNED_NOTICE;

  constructor(
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    private readonly pacUrl?: string,
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const payload = message.payload as PacCasePersonPayload;
    // Still theirs and still open: a change of mind in between says nothing.
    const c = await this.prisma.pacAnomalyCase.findFirst({
      where: {
        id: payload.caseId,
        orgId: message.tenantId,
        assigneeId: payload.userId,
        state: { not: 'CLOSED' },
      },
      select: caseSelect,
    });
    if (!c) return [];
    const text = formatCaseAssigned({ ...c, url: this.pacUrl });
    return chatDeliveriesTo(
      this.prisma,
      message.tenantId,
      this.channels,
      (notifier, chatId) => notifier.sendMessage(chatId, text),
      { userIds: [payload.userId] },
    );
  }
}

/** Who opened a case hears that the company closed it, or reopened it. */
export class PacCaseClosedHandler implements OutboxEventHandler {
  readonly eventType: typeof PAC_CASE_CLOSED_NOTICE | typeof PAC_CASE_REOPENED_NOTICE;

  constructor(
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    /** Base address of the dashboard (`…/app`), when known. */
    private readonly dashboardUrl?: string,
    reopened = false,
  ) {
    this.eventType = reopened ? PAC_CASE_REOPENED_NOTICE : PAC_CASE_CLOSED_NOTICE;
  }

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const payload = message.payload as PacCasePersonPayload;
    const reopened = this.eventType === PAC_CASE_REOPENED_NOTICE;
    const c = await this.prisma.pacAnomalyCase.findFirst({
      where: {
        id: payload.caseId,
        openerOrgId: message.tenantId,
        openedBy: payload.userId,
        state: reopened ? { not: 'CLOSED' } : 'CLOSED',
      },
      select: caseSelect,
    });
    if (!c) return [];
    if (c.byDelegation) {
      if (!c.grantId) return [];
      try {
        const access = await resolveDelegatedAccess(this.prisma, {
          grantId: c.grantId,
          userId: payload.userId,
          currentOrgId: message.tenantId,
          operation: 'READ',
        });
        if (!access.pac) return [];
      } catch {
        return [];
      }
    }
    const path = c.byDelegation
      ? `/deleghe/${c.grantId}/campagne-pac?campagna=${c.campaignId}`
      : '/campagne-pac';
    const text = formatCaseClosed({
      ...c,
      company: c.byDelegation ? await orgName(this.prisma, c.orgId) : null,
      reopened,
      url: this.dashboardUrl ? `${this.dashboardUrl}${path}` : undefined,
    });
    return chatDeliveriesTo(
      this.prisma,
      message.tenantId,
      this.channels,
      (notifier, chatId) => notifier.sendMessage(chatId, text),
      { userIds: [payload.userId] },
    );
  }
}
