import {
  formatDelegateReminderMessage,
  formatExciseDelegateReminderMessage,
  formatReminderMessage,
} from '../compliance/compliance.messages.js';
import { COMPLIANCE_DEADLINE_REMINDER } from '../compliance/compliance.service.js';
import { exciseDelegates, overdueReminderDelegates } from '../delegation/delegation.service.js';

import { chatDeliveriesTo, peopleChatDeliveries, webhookDeliveries } from './outbox.recipients.js';

import type { OutboxChannels, OutboxDelivery, OutboxEventHandler } from './outbox.delivery.js';
import type { ClaimedOutboxMessage } from '../../data/repositories/outbox.repository.js';
import type { PrismaLike } from '../../data/types/prisma.js';
import type { ComplianceReminderPayload } from '../compliance/compliance.service.js';

/**
 * Deadline reminders go on Telegram to the tenant ADMINs and to the member the deadline refers
 * to, and to the tenant webhook if one is configured. Fase 2C-2: a «sollecito» also goes to the
 * OPERATORs when the organization chose so (read at delivery time). Fase 6A-2: a «sollecito» of a
 * CAP deadline also goes to the delegates the company chose in its delegations (a CAA), with the
 * name of the company; a person who gets it as a member of the company gets it once. ART-A5:
 * every reminder of an excise deadline goes to the delegates of the excise refund too.
 */
export class ComplianceReminderHandler implements OutboxEventHandler {
  readonly eventType = COMPLIANCE_DEADLINE_REMINDER;

  constructor(
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const payload = message.payload as ComplianceReminderPayload;
    const text = formatReminderMessage(payload);

    const operatorsToo =
      payload.thresholdDays < 0 &&
      (
        await this.prisma.tenant.findUnique({
          where: { id: message.tenantId },
          select: { remindOperators: true },
        })
      )?.remindOperators === true;

    const own = await chatDeliveriesTo(
      this.prisma,
      message.tenantId,
      this.channels,
      (telegram, chatId) => telegram.sendMessage(chatId, text),
      {
        roles: operatorsToo ? ['ADMIN', 'OPERATOR'] : ['ADMIN'],
        reads: 'compliance.read',
        userIds: payload.userId ? [payload.userId] : [],
      },
    );
    const delegated =
      payload.thresholdDays < 0 && payload.category === 'PAC'
        ? await this.delegateDeliveries(message, payload)
        : payload.category === 'ACCISE'
          ? await this.exciseDelegateDeliveries(message, payload)
          : [];
    const taken = new Set(own.map((d) => d.target));
    return [
      ...own,
      ...delegated.filter((d) => !taken.has(d.target)),
      ...(await webhookDeliveries(this.prisma, message, this.channels.webhook, payload)),
    ];
  }

  /** ART-A5: every reminder of an excise deadline also goes to the delegates of the refund. */
  private async exciseDelegateDeliveries(
    message: ClaimedOutboxMessage,
    payload: ComplianceReminderPayload,
  ): Promise<OutboxDelivery[]> {
    const { grantorName, delegates } = await exciseDelegates(this.prisma, message.tenantId);
    const deliveries: OutboxDelivery[] = [];
    for (const d of delegates) {
      const text = formatExciseDelegateReminderMessage(payload, grantorName, d.validUntil);
      deliveries.push(
        ...(await peopleChatDeliveries(
          this.prisma,
          message.tenantId,
          [d.userId],
          this.channels,
          (n, chatId) => n.sendMessage(chatId, text),
        )),
      );
    }
    return deliveries;
  }

  private async delegateDeliveries(
    message: ClaimedOutboxMessage,
    payload: ComplianceReminderPayload,
  ): Promise<OutboxDelivery[]> {
    const { grantorName, userIds } = await overdueReminderDelegates(this.prisma, message.tenantId);
    if (userIds.length === 0) return [];
    const text = formatDelegateReminderMessage(payload, grantorName);
    return peopleChatDeliveries(
      this.prisma,
      message.tenantId,
      userIds,
      this.channels,
      (n, chatId) => n.sendMessage(chatId, text),
    );
  }
}
