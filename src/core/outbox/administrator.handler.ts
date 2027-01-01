import {
  ADMINISTRATOR_NAMED,
  administratorsToTell,
  type AdministratorNamedPayload,
} from '../identity/administrator-notice.js';

import { chatDeliveriesTo, heldForInactiveOrganization } from './outbox.recipients.js';

import type { OutboxChannels, OutboxDelivery, OutboxEventHandler } from './outbox.delivery.js';
import type { ClaimedOutboxMessage } from '../../data/repositories/outbox.repository.js';
import type { PrismaLike } from '../../data/types/prisma.js';
import type { EmailSender } from '../email/email.sender.js';

const PLACEHOLDER_EMAIL = /@local\.invalid$/i;

/**
 * A3-3: every administrator of a company hears, by email and in chat, that the platform console
 * invited another one, and that this person entered. The person named is never among them.
 */
export class AdministratorNamedHandler implements OutboxEventHandler {
  readonly eventType = ADMINISTRATOR_NAMED;

  constructor(
    private readonly prisma: PrismaLike,
    private readonly channels: OutboxChannels,
    /** The page of the people of the company, when known. */
    private readonly peopleUrl?: string,
    /** Absent without email login: then only the chats. */
    private readonly email?: EmailSender,
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const { invitationId, step } = message.payload as AdministratorNamedPayload;
    const invitation = await this.prisma.invitation.findFirst({
      where: { id: invitationId, orgId: message.tenantId },
      select: { email: true, acceptedBy: true, org: { select: { name: true } } },
    });
    if (!invitation) return [];
    const held = await heldForInactiveOrganization(this.prisma, message.tenantId);
    if (held) return held;
    const people = await administratorsToTell(this.prisma, message.tenantId, invitation.acceptedBy);
    const company = `«${invitation.org.name}»`;
    const where = `«Persone»${this.peopleUrl ? `: ${this.peopleUrl}` : ''}`;
    const text =
      step === 'entered'
        ? `${invitation.email} è ora amministratore di ${company}, su invito del gestore di SinfonIA.\n` +
          `Se non te lo aspettavi, togli l’accesso da ${where}`
        : `Il gestore di SinfonIA ha invitato ${invitation.email} come amministratore di ${company}.\n` +
          `Se non te lo aspettavi, revoca l’invito da ${where}`;
    const subject =
      step === 'entered'
        ? `Nuovo amministratore di ${invitation.org.name} su SinfonIA`
        : `Invito a un nuovo amministratore di ${invitation.org.name} su SinfonIA`;
    const email = this.email;
    return [
      ...(await chatDeliveriesTo(
        this.prisma,
        message.tenantId,
        this.channels,
        (notifier, chatId) => notifier.sendMessage(chatId, text),
        { userIds: people.map((p) => p.id) },
      )),
      ...(email
        ? people
            .filter((p) => !PLACEHOLDER_EMAIL.test(p.email))
            .map((p) => ({
              target: `email:${p.id}`,
              send: () => email.send({ to: p.email, subject, text }),
            }))
        : []),
    ];
  }
}
