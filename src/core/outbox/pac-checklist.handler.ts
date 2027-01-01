import { formatChecklistNotice, PAC_CHECKLIST_CHANGED } from '../pac/pac-checklist.service.js';

import { chatDeliveriesTo } from './outbox.recipients.js';

import type { OutboxChannels, OutboxDelivery, OutboxEventHandler } from './outbox.delivery.js';
import type { ClaimedOutboxMessage } from '../../data/repositories/outbox.repository.js';
import type { PrismaLike } from '../../data/types/prisma.js';
import type { PacChecklistPayload } from '../pac/pac-checklist.service.js';

/**
 * Fase 5C (WF-E, step 4): the administrators of a company hear in chat that the checklist of a CAP
 * campaign changed because the rules changed. Only the year and where to look: no rule, no data.
 */
export class PacChecklistChangedHandler implements OutboxEventHandler {
  readonly eventType = PAC_CHECKLIST_CHANGED;

  constructor(
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    /** The page «Campagne PAC» of the dashboard, when known. */
    private readonly pacUrl?: string,
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const text = formatChecklistNotice(message.payload as PacChecklistPayload, this.pacUrl);
    return chatDeliveriesTo(
      this.prisma,
      message.tenantId,
      this.channels,
      (notifier, chatId) => notifier.sendMessage(chatId, text),
      { roles: ['ADMIN'], reads: 'pac_campaign.read' },
    );
  }
}
