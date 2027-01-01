import {
  formatCallNotice,
  GRANT_CALL_PUBLISHED,
  type GrantCallNoticePayload,
} from '../calls/call-company.service.js';

import { chatDeliveriesTo } from './outbox.recipients.js';

import type { OutboxChannels, OutboxDelivery, OutboxEventHandler } from './outbox.delivery.js';
import type { ClaimedOutboxMessage } from '../../data/repositories/outbox.repository.js';
import type { PrismaLike } from '../../data/types/prisma.js';

/**
 * Fase 7A-1 (AGR-11): the administrators of a company hear in chat of a call that may suit it,
 * once per call. Only the title, the closing date and where to look: no requirement, no data.
 */
export class GrantCallPublishedHandler implements OutboxEventHandler {
  readonly eventType = GRANT_CALL_PUBLISHED;

  constructor(
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    /** The page «Bandi e contributi» of the dashboard, when known. */
    private readonly callsUrl?: string,
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const text = formatCallNotice(message.payload as GrantCallNoticePayload, this.callsUrl);
    return chatDeliveriesTo(
      this.prisma,
      message.tenantId,
      this.channels,
      (notifier, chatId) => notifier.sendMessage(chatId, text),
      { roles: ['ADMIN'], reads: 'grants.read' },
    );
  }
}
