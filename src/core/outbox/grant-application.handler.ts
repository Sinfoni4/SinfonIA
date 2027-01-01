import {
  formatApplicationNotice,
  GRANT_APPLICATION_STATE_NOTICE,
  type GrantApplicationStatePayload,
} from '../calls/grant-application.service.js';

import { chatDeliveriesTo } from './outbox.recipients.js';

import type { OutboxChannels, OutboxDelivery, OutboxEventHandler } from './outbox.delivery.js';
import type { ClaimedOutboxMessage } from '../../data/repositories/outbox.repository.js';
import type { PrismaLike } from '../../data/types/prisma.js';

/**
 * Fase 7A-2a (AGR-11): the administrators of a company hear in chat that an application for a
 * grant changed state, when someone else than one of them changed it (a delegate, or a person of
 * the company who is not an administrator). Only the call and the new state: no amount, no document.
 */
export class GrantApplicationStateHandler implements OutboxEventHandler {
  readonly eventType = GRANT_APPLICATION_STATE_NOTICE;

  constructor(
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    /** The page «Bandi e contributi» of the dashboard, when known. */
    private readonly callsUrl?: string,
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const payload = message.payload as GrantApplicationStatePayload;
    const application = await this.prisma.grantApplication.findFirst({
      where: { id: payload.applicationId, orgId: message.tenantId },
      select: { id: true, version: { select: { title: true } } },
    });
    if (!application) return [];
    const last = await this.prisma.grantApplicationEvent.findFirst({
      where: { applicationId: application.id, kind: 'STATE', toValue: payload.to },
      orderBy: { createdAt: 'desc' },
      select: { byDelegation: true },
    });
    const text = formatApplicationNotice({
      title: application.version.title,
      to: payload.to,
      by: last?.byDelegation ? 'La delega' : null,
      url: this.callsUrl ? `${this.callsUrl}/domande/${application.id}` : undefined,
    });
    return chatDeliveriesTo(
      this.prisma,
      message.tenantId,
      this.channels,
      (notifier, chatId) => notifier.sendMessage(chatId, text),
      { roles: ['ADMIN'], reads: 'grants.read' },
    );
  }
}
