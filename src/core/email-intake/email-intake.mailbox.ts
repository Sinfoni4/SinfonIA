/**
 * Upload by email: the mailbox read every few minutes. The IMAP connection is behind a small
 * interface, so the tests use a mailbox in memory and nothing reaches a real server.
 */
import { ImapFlow } from 'imapflow';

import type { EmailIntakeService, IntakeOutcome } from './email-intake.service.js';
import type { EmailSender } from '../email/email.sender.js';

/** Emails larger than this are refused without reading them (the files are 10 MB each at most). */
export const MAX_EMAIL_BYTES = 40 * 1024 * 1024;
/** Emails read per round: the rest wait for the next one. */
const MAX_PER_ROUND = 25;

export type MailboxMessage = { uid: number; size: number };

export interface Mailbox {
  /** Opens the inbox and runs `fn`; the connection is closed afterwards, whatever happens. */
  session<T>(fn: (box: OpenMailbox) => Promise<T>): Promise<T>;
}

export interface OpenMailbox {
  /** The emails not read yet, oldest first. */
  unseen(): Promise<MailboxMessage[]>;
  download(uid: number): Promise<Buffer>;
  markSeen(uid: number): Promise<void>;
  remove(uid: number): Promise<void>;
}

export type ImapSettings = { host: string; port: number; user: string; password: string };

export class ImapMailbox implements Mailbox {
  constructor(private readonly settings: ImapSettings) {}

  async session<T>(fn: (box: OpenMailbox) => Promise<T>): Promise<T> {
    const client = new ImapFlow({
      host: this.settings.host,
      port: this.settings.port,
      secure: true,
      logger: false,
      auth: { user: this.settings.user, pass: this.settings.password },
    });
    await client.connect();
    try {
      const lock = await client.getMailboxLock('INBOX');
      try {
        return await fn({
          unseen: async () => {
            const uids = (await client.search({ seen: false }, { uid: true })) || [];
            const out: MailboxMessage[] = [];
            if (uids.length === 0) return out;
            for await (const m of client.fetch(
              uids.slice(0, MAX_PER_ROUND),
              { size: true },
              { uid: true },
            )) {
              out.push({ uid: m.uid, size: m.size ?? 0 });
            }
            return out.sort((a, b) => a.uid - b.uid);
          },
          download: async (uid) => {
            const message = await client.fetchOne(String(uid), { source: true }, { uid: true });
            if (!message || !message.source) throw new Error('Email non trovata nella casella');
            return message.source;
          },
          markSeen: async (uid) => {
            await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
          },
          remove: async (uid) => {
            await client.messageDelete(String(uid), { uid: true });
          },
        });
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => undefined);
    }
  }
}

export type IntakeRound = {
  read: number;
  imported: number;
  pending: number;
  rejected: number;
  failed: number;
};

/**
 * One round: every unseen email is read, answered when that is right, and deleted (or left, when
 * it is not for the upload address). An email that fails to be read stays unseen for the next
 * round, and is never deleted without being read.
 */
export async function readMailbox(
  mailbox: Mailbox,
  intake: Pick<EmailIntakeService, 'receive'>,
  sender: EmailSender,
  log?: { warn: (obj: object, msg: string) => void },
): Promise<IntakeRound> {
  const round: IntakeRound = { read: 0, imported: 0, pending: 0, rejected: 0, failed: 0 };
  await mailbox.session(async (box) => {
    for (const message of await box.unseen()) {
      let outcome: IntakeOutcome;
      try {
        outcome =
          message.size > MAX_EMAIL_BYTES
            ? { action: 'delete', status: 'rejected', reason: 'troppo grande' }
            : await intake.receive(await box.download(message.uid));
      } catch (err: unknown) {
        round.failed += 1;
        log?.warn(
          { uid: message.uid, error: err instanceof Error ? err.name : 'unknown' },
          'Email intake: an email could not be read',
        );
        continue;
      }
      round.read += 1;
      if (outcome.status === 'imported') round.imported += 1;
      if (outcome.status === 'pending') round.pending += 1;
      if (outcome.status === 'rejected') round.rejected += 1;
      if (outcome.reply) {
        await sender.send(outcome.reply).catch((err: unknown) => {
          log?.warn(
            { error: err instanceof Error ? err.name : 'unknown' },
            'Email intake: the answer could not be sent',
          );
        });
      }
      if (outcome.action === 'delete') await box.remove(message.uid);
      else await box.markSeen(message.uid);
    }
  });
  return round;
}
