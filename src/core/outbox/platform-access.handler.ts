import { platformOwnerEmail } from '../platform/platform-staff.service.js';
import {
  ACCESS_PARTS,
  administratorsWhoAnswer,
  PLATFORM_ACCESS,
  type PlatformAccessPayload,
} from '../platform-access/platform-access.service.js';

import { chatDeliveriesTo, heldForInactiveOrganization } from './outbox.recipients.js';

import type { OutboxChannels, OutboxDelivery, OutboxEventHandler } from './outbox.delivery.js';
import type { ClaimedOutboxMessage } from '../../data/repositories/outbox.repository.js';
import type { EmailSender } from '../email/email.sender.js';
import type { PrismaClient } from '@prisma/client';

const PLACEHOLDER_EMAIL = /@local\.invalid$/i;

const WHEN = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  dateStyle: 'short',
  timeStyle: 'short',
});

/**
 * A3-4: the administrators who may answer hear, by email and in chat, that someone of SinfonIA
 * asks to read the company, and the others that one of them accepted. Who asked hears the answer
 * by email, and the owner of the platform that an access of a technician began.
 */
export class PlatformAccessHandler implements OutboxEventHandler {
  readonly eventType = PLATFORM_ACCESS;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly channels: OutboxChannels,
    /** The page of the company where to answer and to close, when known. */
    private readonly pageUrl?: string,
    private readonly email?: EmailSender,
  ) {}

  async resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const { accessId, step } = message.payload as PlatformAccessPayload;
    const orgId = message.tenantId;
    const access = await this.prisma.platformAccess.findFirst({
      where: { id: accessId, orgId },
      include: {
        org: { select: { name: true } },
        requester: { select: { email: true } },
        decider: { select: { email: true } },
      },
    });
    if (!access) return [];
    const held = await heldForInactiveOrganization(this.prisma, orgId);
    if (held) return held;
    const company = `«${access.org.name}»`;
    const who = access.requester.email;
    const until = access.validUntil ? WHEN.format(access.validUntil) : '';
    const parts = (ids: string[]) =>
      ids.map((p) => (ACCESS_PARTS[p]?.label ?? p).toLowerCase()).join(', ');
    const page = `«Accesso di SinfonIA»${this.pageUrl ? `: ${this.pageUrl}` : ' nella dashboard'}`;

    const toCompany = async (subject: string, text: string, except: string[]) => {
      const people = await administratorsWhoAnswer(this.prisma, orgId, except);
      return [
        ...(await chatDeliveriesTo(
          this.prisma,
          orgId,
          this.channels,
          (notifier, chatId) => notifier.sendMessage(chatId, text),
          { userIds: people.map((p) => p.id) },
        )),
        ...people.flatMap((p) => this.mail(p.id, p.email, subject, text)),
      ];
    };

    if (step === 'requested') {
      return toCompany(
        `SinfonIA chiede di consultare ${access.org.name}`,
        `${who}, che lavora su SinfonIA, chiede di consultare ${company} in sola lettura.\n` +
          `Motivo: ${access.reason}\n` +
          `Parti: ${parts(access.requestedParts)}. Durata: ${access.requestedHours} ore.\n` +
          `Senza una risposta entro il ${WHEN.format(access.answerBy)} la richiesta decade. ` +
          `Accetti, riduci o rifiuti da ${page}`,
        [access.requestedBy],
      );
    }
    if (step === 'refused') {
      return this.mail(
        access.requestedBy,
        who,
        `Accesso a ${access.org.name} rifiutato`,
        `${company} ha rifiutato la tua richiesta di accesso.`,
      );
    }
    // Who works on the platform: in the log of the notices without the address of the owner.
    const owner = await platformOwnerEmail(this.prisma);
    return [
      ...(await toCompany(
        `Accesso di SinfonIA a ${access.org.name} aperto`,
        `${access.decider?.email ?? 'Un amministratore'} ha permesso a ${who} di consultare ${company} ` +
          `in sola lettura fino al ${until}.\nParti: ${parts(access.grantedParts)}.\n` +
          `Lo chiudi quando vuoi, e vedi che cosa viene letto, da ${page}`,
        [access.requestedBy, ...(access.decidedBy ? [access.decidedBy] : [])],
      )),
      ...this.mail(
        access.requestedBy,
        who,
        `Accesso a ${access.org.name} aperto`,
        `${company} ha accettato: puoi consultarla dalla console fino al ${until}.\n` +
          `Parti: ${parts(access.grantedParts)}.`,
      ),
      ...(owner && owner !== who
        ? this.mail(
            'titolare',
            owner,
            'Un Tecnico consulta i dati di un’organizzazione',
            `${who} può consultare ${company} in sola lettura fino al ${until}.\n` +
              `Motivo: ${access.reason}\nParti: ${parts(access.grantedParts)}.`,
          )
        : []),
    ];
  }

  private mail(target: string, to: string, subject: string, text: string): OutboxDelivery[] {
    const { email } = this;
    if (!email || PLACEHOLDER_EMAIL.test(to)) return [];
    return [{ target: `email:${target}`, send: () => email.send({ to, subject, text }) }];
  }
}
