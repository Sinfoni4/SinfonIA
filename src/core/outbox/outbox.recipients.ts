import { AuditService } from '../../data/services/audit.service.js';
import {
  chatRecipientsOf,
  peopleChatIds,
  scheduledExportRecipients,
} from '../identity/membership.service.js';

import { DeliveryError } from './outbox.delivery.js';

import type {
  ChatNotifier,
  OutboxChannels,
  OutboxDelivery,
  TelegramNotifier,
  WebhookNotifier,
} from './outbox.delivery.js';
import type { ClaimedOutboxMessage } from '../../data/repositories/outbox.repository.js';
import type { PrismaLike } from '../../data/types/prisma.js';
import type { ChatAudience } from '../identity/membership.service.js';

/**
 * Telegram chats of the tenant ADMINs plus the given extra users (e.g. the member a deadline
 * refers to), each chat once, as stable `telegram:<chatId>` targets.
 */
export async function telegramDeliveries(
  prisma: PrismaLike,
  tenantId: string,
  telegram: TelegramNotifier | undefined,
  send: (telegram: TelegramNotifier, chatId: string) => Promise<void>,
  extraUserIds: string[] = [],
  audience: ChatAudience = { roles: ['ADMIN'], userIds: extraUserIds },
): Promise<OutboxDelivery[]> {
  // Active ADMINs (and extra users) with an active Telegram link, checked at delivery time.
  const chatIds = await chatRecipientsOf(prisma, tenantId, 'TELEGRAM', audience);

  return chatIds.map((chatId) => ({
    target: `telegram:${chatId}`,
    send: telegram
      ? () => send(telegram, chatId)
      : // Bot not configured in this process (e.g. token missing during a deploy): keep the
        // recipients and retry, instead of dead-lettering the message as having none.
        () =>
          Promise.reject(
            new DeliveryError('Bot Telegram non configurato (TELEGRAM_BOT_TOKEN)', {
              permanent: false,
            }),
          ),
  }));
}

/** Deliveries through a chat channel; when the channel is not configured they are retried. */
function chatTargets(
  prefix: string,
  ids: string[],
  notifier: ChatNotifier | undefined,
  send: (notifier: ChatNotifier, chatId: string) => Promise<void>,
  missing: string,
): OutboxDelivery[] {
  return [...new Set(ids)].map((chatId) => ({
    target: `${prefix}:${chatId}`,
    send: notifier
      ? () => send(notifier, chatId)
      : () => Promise.reject(new DeliveryError(missing, { permanent: false })),
  }));
}

/**
 * WhatsApp numbers of the tenant ADMINs plus the given extra users, as `whatsapp:<phone>` targets.
 */
export async function whatsappDeliveries(
  prisma: PrismaLike,
  tenantId: string,
  whatsapp: ChatNotifier | undefined,
  send: (notifier: ChatNotifier, phone: string) => Promise<void>,
  extraUserIds: string[] = [],
  audience: ChatAudience = { roles: ['ADMIN'], userIds: extraUserIds },
): Promise<OutboxDelivery[]> {
  const phones = await chatRecipientsOf(prisma, tenantId, 'WHATSAPP', audience);
  return chatTargets(
    'whatsapp',
    phones,
    whatsapp,
    send,
    'WhatsApp non configurato (WHATSAPP_ACCESS_TOKEN)',
  );
}

/**
 * Fase 6A-2: Telegram and WhatsApp deliveries to the given people, who need not be members of the
 * organization the message belongs to (its delegates). Held like the others while that
 * organization is not active.
 */
export async function peopleChatDeliveries(
  prisma: PrismaLike,
  tenantId: string,
  userIds: readonly string[],
  channels: OutboxChannels,
  send: (notifier: ChatNotifier, chatId: string) => Promise<void>,
): Promise<OutboxDelivery[]> {
  if (userIds.length === 0) return [];
  const held = await heldForInactiveOrganization(prisma, tenantId);
  if (held) return held;
  return [
    ...chatTargets(
      'telegram',
      await peopleChatIds(prisma, userIds, 'TELEGRAM'),
      channels.telegram,
      send,
      'Bot Telegram non configurato (TELEGRAM_BOT_TOKEN)',
    ),
    ...chatTargets(
      'whatsapp',
      await peopleChatIds(prisma, userIds, 'WHATSAPP'),
      channels.whatsapp,
      send,
      'WhatsApp non configurato (WHATSAPP_ACCESS_TOKEN)',
    ),
  ];
}

/** Telegram and WhatsApp deliveries of the same content to the same recipients. */
/**
 * Messages of a suspended or deactivated organization are held (retried later) instead of being
 * delivered or dropped: if it is reactivated in time they go out (MF5).
 */
export async function heldForInactiveOrganization(
  prisma: PrismaLike,
  tenantId: string,
): Promise<OutboxDelivery[] | null> {
  const org = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { status: true } });
  if (!org || org.status === 'ACTIVE') return null;
  return [
    {
      target: 'organization',
      send: () =>
        Promise.reject(
          new DeliveryError(`Organizzazione non attiva (${org.status})`, { permanent: false }),
        ),
    },
  ];
}

export async function chatDeliveries(
  prisma: PrismaLike,
  tenantId: string,
  channels: OutboxChannels,
  send: (notifier: ChatNotifier, chatId: string) => Promise<void>,
  extraUserIds: string[] = [],
): Promise<OutboxDelivery[]> {
  return chatDeliveriesTo(prisma, tenantId, channels, send, {
    roles: ['ADMIN'],
    userIds: extraUserIds,
  });
}

/** Telegram and WhatsApp deliveries to the chosen members only (e.g. the owner of a practice). */
export async function chatDeliveriesTo(
  prisma: PrismaLike,
  tenantId: string,
  channels: OutboxChannels,
  send: (notifier: ChatNotifier, chatId: string) => Promise<void>,
  audience: ChatAudience,
): Promise<OutboxDelivery[]> {
  const held = await heldForInactiveOrganization(prisma, tenantId);
  if (held) return held;
  return [
    ...(await telegramDeliveries(prisma, tenantId, channels.telegram, send, [], audience)),
    ...(await whatsappDeliveries(prisma, tenantId, channels.whatsapp, send, [], audience)),
  ];
}

/** The tenant webhook, when one is configured, as the `webhook` target. */
export async function webhookDeliveries(
  prisma: PrismaLike,
  message: ClaimedOutboxMessage,
  webhook: WebhookNotifier | undefined,
  data: unknown,
): Promise<OutboxDelivery[]> {
  const held = await heldForInactiveOrganization(prisma, message.tenantId);
  if (held) return held;
  const tenant = await prisma.tenant.findUnique({
    where: { id: message.tenantId },
    select: { webhookUrl: true },
  });
  const webhookUrl = tenant?.webhookUrl?.trim();
  if (!webhookUrl) return [];

  return [
    {
      target: 'webhook',
      send: webhook
        ? () =>
            webhook.post(webhookUrl, {
              id: message.id,
              eventType: message.eventType,
              tenantId: message.tenantId,
              createdAt: message.createdAt.toISOString(),
              data,
            })
        : // A configured endpoint must not be skipped silently: dead-letter until the secret is set.
          () =>
            Promise.reject(
              new DeliveryError('Webhook non configurato: manca OUTBOX_WEBHOOK_SECRET', {
                permanent: true,
              }),
            ),
    },
  ];
}

/**
 * Records a completed delivery of an export (D5, D5b): who received it, through which channel,
 * which outbox message, how many rows; never the content. A failure to record does not fail the
 * delivery, which would send the file again: the outbox keeps the delivered target anyway.
 */
export async function auditExportDelivery(
  prisma: PrismaLike,
  message: ClaimedOutboxMessage,
  delivery: { channel: string; recipientUserId?: string; rows: number },
): Promise<void> {
  try {
    await new AuditService(prisma).logEvent({
      tenantId: message.tenantId,
      userId: null,
      eventType: 'EXPORT_DELIVERED',
      payload: {
        channel: delivery.channel,
        ...(delivery.recipientUserId ? { recipientUserId: delivery.recipientUserId } : {}),
        outboxMessageId: message.id,
        rows: delivery.rows,
      },
    });
  } catch {
    // See above: the outbox record of the delivered target remains.
  }
}

/** Telegram and WhatsApp deliveries of the scheduled export to the ADMINs who chose it. */
export async function scheduledExportDeliveries(
  prisma: PrismaLike,
  message: ClaimedOutboxMessage,
  channels: OutboxChannels,
  send: (notifier: ChatNotifier, chatId: string) => Promise<void>,
  rows: number,
): Promise<OutboxDelivery[]> {
  const held = await heldForInactiveOrganization(prisma, message.tenantId);
  if (held) return held;
  const deliveries: OutboxDelivery[] = [];
  for (const [prefix, channel, notifier, missing] of [
    [
      'telegram',
      'TELEGRAM',
      channels.telegram,
      'Bot Telegram non configurato (TELEGRAM_BOT_TOKEN)',
    ],
    ['whatsapp', 'WHATSAPP', channels.whatsapp, 'WhatsApp non configurato (WHATSAPP_ACCESS_TOKEN)'],
  ] as const) {
    for (const r of await scheduledExportRecipients(prisma, message.tenantId, channel)) {
      deliveries.push({
        target: `${prefix}:${r.externalId}`,
        send: notifier
          ? async () => {
              await send(notifier, r.externalId);
              await auditExportDelivery(prisma, message, {
                channel: prefix,
                recipientUserId: r.userId,
                rows,
              });
            }
          : () => Promise.reject(new DeliveryError(missing, { permanent: false })),
      });
    }
  }
  return deliveries;
}
