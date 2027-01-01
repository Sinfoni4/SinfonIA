import {
  COMMUNICATION_REPLIED,
  COMMUNICATION_SENT,
} from '../communications/communication.service.js';

import { chatDeliveriesTo } from './outbox.recipients.js';

import type { OutboxChannels, OutboxDelivery, OutboxEventHandler } from './outbox.delivery.js';
import type { ClaimedOutboxMessage } from '../../data/repositories/outbox.repository.js';
import type { PrismaLike } from '../../data/types/prisma.js';
import type {
  CommunicationRepliedPayload,
  CommunicationSentPayload,
} from '../communications/communication.service.js';
import type { CommunicationKind } from '@prisma/client';

/** Telegram accepts 4096 characters: the rest of a long text is read in the app. */
const MAX_CHAT_BODY = 3000;

const KIND_LABELS: Record<CommunicationKind, string> = {
  SERVICE: 'di servizio',
  INFO: 'informativa',
};

/** The chat text of a communication; a confidential one carries its title only. */
export function formatCommunicationNotice(input: {
  network: string;
  kind: CommunicationKind;
  title: string;
  body: string;
  confidential: boolean;
  shortId: string;
  link?: string;
}): string {
  if (input.confidential) {
    return [
      `📣 Comunicazione riservata di ${input.network}`,
      `📌 ${input.title}`,
      '',
      input.link
        ? `Leggila nell'app: ${input.link}`
        : "Leggila nell'app, nella pagina Comunicazioni.",
    ].join('\n');
  }
  const long = input.body.length > MAX_CHAT_BODY;
  return [
    `📣 Comunicazione ${KIND_LABELS[input.kind]} di ${input.network}`,
    `📌 ${input.title}`,
    '',
    long ? `${input.body.slice(0, MAX_CHAT_BODY)}… (continua nell'app)` : input.body,
    '',
    `Per segnarla come letta scrivi: letto ${input.shortId}`,
    ...(input.link ? [`Nell'app: ${input.link}`] : []),
  ].join('\n');
}

/**
 * Fase 2D: a communication of a network reaches the administrators of each company in chat (one
 * outbox message per company, so its quiet hours and its own state apply). Nothing goes out once
 * the network withdrew it, or if the company no longer receives it.
 */
export class CommunicationSentHandler implements OutboxEventHandler {
  readonly eventType = COMMUNICATION_SENT;

  constructor(
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    /** Base address of the dashboard (`…/app`), when known. */
    private readonly dashboardUrl?: string,
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const payload = message.payload as CommunicationSentPayload;
    if (payload.orgId !== message.tenantId) return [];
    const row = await this.prisma.communicationRecipient.findFirst({
      where: { communicationId: payload.communicationId, orgId: message.tenantId },
      select: {
        communication: {
          select: {
            id: true,
            kind: true,
            title: true,
            body: true,
            confidential: true,
            withdrawnAt: true,
            sender: { select: { name: true } },
          },
        },
      },
    });
    const c = row?.communication;
    if (!c || c.withdrawnAt) return [];
    const text = formatCommunicationNotice({
      network: c.sender.name,
      kind: c.kind,
      title: c.title,
      body: c.body,
      confidential: c.confidential,
      shortId: c.id.slice(0, 8),
      ...(this.dashboardUrl ? { link: `${this.dashboardUrl}/comunicazioni/${c.id}` } : {}),
    });
    return chatDeliveriesTo(
      this.prisma,
      message.tenantId,
      this.channels,
      (notifier, chatId) => notifier.sendMessage(chatId, text),
      { roles: ['ADMIN'], reads: 'communications.read' },
    );
  }
}

/**
 * Fase 2D: an answer of a company reaches who wrote the communication and the administrators of
 * the network; the chat says who answered, the text is read in the app.
 */
export class CommunicationRepliedHandler implements OutboxEventHandler {
  readonly eventType = COMMUNICATION_REPLIED;

  constructor(
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    private readonly dashboardUrl?: string,
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const payload = message.payload as CommunicationRepliedPayload;
    const reply = await this.prisma.communicationReply.findFirst({
      where: {
        id: payload.replyId,
        communicationId: payload.communicationId,
        communication: { senderOrgId: message.tenantId },
      },
      select: {
        org: { select: { name: true } },
        communication: { select: { id: true, title: true, createdBy: true } },
      },
    });
    if (!reply) return [];
    const link = this.dashboardUrl
      ? `${this.dashboardUrl}/comunicazioni/inviate/${reply.communication.id}`
      : null;
    const text = [
      `💬 ${reply.org.name} ha risposto alla comunicazione «${reply.communication.title}»`,
      link ? `Leggi la risposta: ${link}` : 'Leggi la risposta nella pagina Comunicazioni.',
    ].join('\n');
    return chatDeliveriesTo(
      this.prisma,
      message.tenantId,
      this.channels,
      (notifier, chatId) => notifier.sendMessage(chatId, text),
      {
        roles: ['ADMIN'],
        reads: 'communications.send',
        userIds: reply.communication.createdBy ? [reply.communication.createdBy] : [],
      },
    );
  }
}
