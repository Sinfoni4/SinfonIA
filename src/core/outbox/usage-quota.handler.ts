import { formatQuotaNotice, USAGE_QUOTA_REACHED } from '../usage/usage-quotas.js';

import { chatDeliveriesTo } from './outbox.recipients.js';

import type { OutboxChannels, OutboxDelivery, OutboxEventHandler } from './outbox.delivery.js';
import type { ClaimedOutboxMessage } from '../../data/repositories/outbox.repository.js';
import type { PrismaLike } from '../../data/types/prisma.js';
import type { UsageQuotaPayload } from '../usage/usage-quotas.js';

/** Fase 2E-2: the administrators hear in chat that a monthly quota is at 80% or 100%. */
export class UsageQuotaHandler implements OutboxEventHandler {
  readonly eventType = USAGE_QUOTA_REACHED;

  constructor(
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    /** The usage page of the dashboard, when known. */
    private readonly usageUrl?: string,
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const text = formatQuotaNotice(message.payload as UsageQuotaPayload, this.usageUrl);
    return chatDeliveriesTo(
      this.prisma,
      message.tenantId,
      this.channels,
      (notifier, chatId) => notifier.sendMessage(chatId, text),
      { roles: ['ADMIN'], reads: 'audit.read' },
    );
  }
}
