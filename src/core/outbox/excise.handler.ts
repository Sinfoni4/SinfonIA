import { exciseDelegates } from '../delegation/delegation.service.js';
import {
  EXCISE_INVOICES_TO_REVIEW,
  EXCISE_KM_REQUEST,
  missingForQuarter,
  type ExciseKmPayload,
} from '../excise/excise-notices.js';
import { quarterLabel } from '../excise/excise-refund.service.js';
import { EXCISE_FEATURE } from '../excise/excise-vehicles.service.js';

import { chatDeliveriesTo, peopleChatDeliveries } from './outbox.recipients.js';

import type {
  ChatMessageOptions,
  ChatNotifier,
  OutboxChannels,
  OutboxDelivery,
  OutboxEventHandler,
} from './outbox.delivery.js';
import type { ClaimedOutboxMessage } from '../../data/repositories/outbox.repository.js';
import type { PrismaLike } from '../../data/types/prisma.js';

/**
 * Fase ART-A5 (ART-32): the notices of the excise refund in chat.
 *
 * - «3 fatture da rivedere per Rossi Srl»: to the administrators of the company and to the people
 *   of the association with the delegation on the refund. The number is read when it is sent:
 *   nothing goes if no invoice is left to review.
 * - The km and vehicles of a quarter: to the administrators of the company, only for what is still
 *   missing when it is sent. Nothing goes once the declaration of the quarter is sent.
 *
 * On Telegram the people of the company get the button of the Mini App screen, when the platform
 * turned it on for them; everyone gets the address of the dashboard.
 */

export type ExciseNoticeUrls = {
  /** The dashboard, e.g. https://…/app. */
  appUrl?: string;
  /** The Telegram Mini App, e.g. https://…/app/tg. */
  miniAppUrl?: string;
};

const send =
  (text: string, options?: ChatMessageOptions) => (notifier: ChatNotifier, chatId: string) =>
    notifier.sendMessage(chatId, text, options);

async function companyOf(prisma: PrismaLike, orgId: string) {
  return prisma.tenant.findUnique({
    where: { id: orgId },
    select: { name: true, enabledFeatures: true, miniAppFeatures: true },
  });
}

function miniAppButton(
  org: { miniAppFeatures: string[] },
  urls: ExciseNoticeUrls,
): ChatMessageOptions | undefined {
  if (!urls.miniAppUrl || !org.miniAppFeatures.includes(EXCISE_FEATURE)) return undefined;
  return {
    miniApp: {
      label: 'Apri il rimborso accise',
      url: `${urls.miniAppUrl}/settore/${EXCISE_FEATURE}`,
    },
  };
}

const plates = (list: string[]) =>
  list.length <= 8 ? list.join(', ') : `${list.slice(0, 8).join(', ')} e altri ${list.length - 8}`;

export function formatInvoicesToReview(count: number, company: string, url?: string): string {
  return [
    `🧾 ${count === 1 ? '1 fattura' : `${count} fatture`} del gasolio da rivedere per ${company}`,
    'Si rivedono accanto al PDF; quelle in ordine si validano anche dal telefono.',
    ...(url ? [url] : []),
  ].join('\n');
}

export function formatKmRequest(
  payload: Pick<ExciseKmPayload, 'quarter' | 'missingKm' | 'toConfirm'>,
  url?: string,
): string {
  return [
    `🚛 Rimborso accise del ${quarterLabel(payload.quarter)}: servono i tuoi dati`,
    ...(payload.missingKm.length > 0
      ? [`• Km di inizio e fine trimestre: ${plates(payload.missingKm)}`]
      : []),
    ...(payload.toConfirm.length > 0
      ? [`• Mezzi da confermare (classe Euro e massa): ${plates(payload.toConfirm)}`]
      : []),
    'Senza questi dati la dichiarazione non si può approvare.',
    ...(url ? [url] : []),
  ].join('\n');
}

export class ExciseInvoicesToReviewHandler implements OutboxEventHandler {
  readonly eventType = EXCISE_INVOICES_TO_REVIEW;

  constructor(
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    private readonly urls: ExciseNoticeUrls = {},
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const org = await companyOf(this.prisma, message.tenantId);
    if (!org?.enabledFeatures.includes(EXCISE_FEATURE)) return [];
    const count = await this.prisma.exciseInvoice.count({
      where: { orgId: message.tenantId, state: 'TO_REVIEW' },
    });
    if (count === 0) return [];
    const own = await chatDeliveriesTo(
      this.prisma,
      message.tenantId,
      this.channels,
      send(
        formatInvoicesToReview(
          count,
          org.name,
          this.urls.appUrl && `${this.urls.appUrl}/rimborso-accise`,
        ),
        miniAppButton(org, this.urls),
      ),
      { roles: ['ADMIN'], reads: 'excise_refund.read' },
    );
    const { delegates } = await exciseDelegates(this.prisma, message.tenantId);
    const delegated = await peopleChatDeliveries(
      this.prisma,
      message.tenantId,
      delegates.map((d) => d.userId),
      this.channels,
      send(
        formatInvoicesToReview(count, org.name, this.urls.appUrl && `${this.urls.appUrl}/deleghe`),
      ),
    );
    const taken = new Set(own.map((d) => d.target));
    return [...own, ...delegated.filter((d) => !taken.has(d.target))];
  }
}

export class ExciseKmRequestHandler implements OutboxEventHandler {
  readonly eventType = EXCISE_KM_REQUEST;

  constructor(
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    private readonly urls: ExciseNoticeUrls = {},
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const org = await companyOf(this.prisma, message.tenantId);
    if (!org?.enabledFeatures.includes(EXCISE_FEATURE)) return [];
    const payload = message.payload as ExciseKmPayload;
    const sent = await this.prisma.exciseDeclaration.findFirst({
      where: {
        orgId: message.tenantId,
        quarter: payload.quarter,
        supersededAt: null,
        sentAt: { not: null },
      },
      select: { id: true },
    });
    if (sent) return [];
    // What is still missing now: a km written in the meantime is not asked again.
    const missing = await missingForQuarter(this.prisma, message.tenantId, payload.quarter);
    if (missing.missingKm.length + missing.toConfirm.length === 0) return [];
    return chatDeliveriesTo(
      this.prisma,
      message.tenantId,
      this.channels,
      send(
        formatKmRequest(
          { quarter: payload.quarter, ...missing },
          this.urls.appUrl && `${this.urls.appUrl}/rimborso-accise`,
        ),
        miniAppButton(org, this.urls),
      ),
      { roles: ['ADMIN'], reads: 'excise_refund.read' },
    );
  }
}
