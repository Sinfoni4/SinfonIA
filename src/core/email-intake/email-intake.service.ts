/**
 * Upload by email (documenti@): a registered person sends files from Outlook or a scanner, and they
 * land in the archive of their organization, in «Da smistare», to be put where they belong.
 *
 * - Only the email of a registered person, verified by our provider (SPF, DKIM or DMARC); unknown
 *   or unverified senders get no answer, so no mail is sent back to a forged address.
 * - Automatic emails (auto-replies, lists, bounces) are never answered.
 * - A person in one organization: the files go there. In several: they are kept aside until the
 *   person chooses the organization from the dashboard (7 days at most).
 * - The same checks as the dashboard upload (types, size); at most 10 files per email.
 * - The email is deleted from the mailbox once read; only sender, short subject, date and a hash of
 *   the Message-ID stay.
 */
import { createHash } from 'node:crypto';

import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser';

import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { authorize } from '../authz/authorization.service.js';

import { authVerdict, domainOf, isAutomatic, sentTo, shortSubject } from './email-intake.checks.js';

import type { AuthSource } from './email-intake.checks.js';
import type { StorageService } from '../../data/storage/storage.service.js';
import type { Principal, PrincipalResolver } from '../authz/authorization.service.js';
import type { CompanyDocumentService } from '../documents/company-document.service.js';
import type { EmailMessage } from '../email/email.sender.js';
import type { Prisma, PrismaClient } from '@prisma/client';

export const MAX_FILES_PER_EMAIL = 10;
export const PENDING_DAYS = 7;
/** Where the files of an email waiting for an organization are kept. */
export const PENDING_FOLDER = 'email-intake';
const PLACEHOLDER_EMAIL = /@local\.invalid$/i;

export type IntakeSettings = {
  /** The upload address, e.g. documenti@synfonia.it. */
  address: string;
  /** The authserv-id our provider writes, and where it writes it. */
  authservId: string;
  authSource: AuthSource;
  /** The dashboard, for the link in the answer. */
  appUrl?: string;
};

/** What to do with the email in the mailbox once read. */
export type IntakeOutcome = {
  action: 'delete' | 'keep';
  status: 'imported' | 'pending' | 'rejected' | 'ignored' | 'seen';
  reason?: string;
  reply?: EmailMessage;
};

type FileOut = { name: string; reason: string };
type Pending = { name: string; path: string; size: number };

export class EmailIntakeError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 404 | 409 = 400,
    readonly code = 'EMAIL_INTAKE_INVALID',
  ) {
    super(message);
    this.name = 'EmailIntakeError';
  }
}

const it = (d: Date) => d.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' });

function addressesOf(value: AddressObject | AddressObject[] | undefined): string[] {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list.flatMap((a) => a.value.map((v) => v.address ?? '')).filter(Boolean);
}

function headerText(mail: ParsedMail, name: string): string | undefined {
  const value = mail.headers.get(name);
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(String).join(', ');
  if (typeof value === 'object' && 'text' in value)
    return String((value as { text: unknown }).text);
  if (typeof value === 'object' && 'value' in value)
    return String((value as { value: unknown }).value);
  // Structured headers (e.g. List-*): present is enough for the checks.
  return 'present';
}

/** Every value of a header that may repeat, in order (the most recent first). */
function headerLines(mail: ParsedMail, name: string): string[] {
  const wanted = `${name.toLowerCase()}:`;
  return mail.headerLines
    .filter((l) => l.key === name.toLowerCase() || l.line.toLowerCase().startsWith(wanted))
    .map((l) => l.line.slice(l.line.indexOf(':') + 1).trim());
}

/** The files of an email: real attachments, not the small images of a signature. */
function filesOf(mail: ParsedMail) {
  return mail.attachments.filter(
    (a) => a.contentDisposition === 'attachment' || (!a.related && !a.contentId),
  );
}

function errorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return 'non accettato';
}

export class EmailIntakeService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly deps: {
      documents: Pick<CompanyDocumentService, 'upload'>;
      principals: PrincipalResolver;
      storage: StorageService;
      settings: IntakeSettings;
      now?: () => Date;
    },
  ) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  /** The principal of a person in an organization, as on the other channels; null when none. */
  private async principalOf(userId: string, orgId: string): Promise<Principal | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { authVersion: true },
    });
    if (!user) return null;
    return this.deps.principals({
      tenantId: orgId,
      userId,
      tokenRole: 'MEMBER',
      authVersion: user.authVersion,
    });
  }

  private async record(data: Prisma.EmailIntakeUncheckedCreateInput) {
    return this.prisma.emailIntake.create({ data, select: { id: true } });
  }

  private reply(to: string, subject: string | null, lines: string[]): EmailMessage {
    const link = this.deps.settings.appUrl ? `\n\nSinfonIA: ${this.deps.settings.appUrl}` : '';
    return {
      to,
      subject: `SinfonIA: ${subject ? `«${subject.slice(0, 80)}»` : 'i tuoi file'}`,
      text: `${lines.join('\n')}${link}\n\nQuesto è un messaggio automatico: non rispondere.`,
    };
  }

  /** Reads one email of the mailbox and says what to do with it there. */
  async receive(raw: Buffer): Promise<IntakeOutcome> {
    const mail = await simpleParser(raw, { skipHtmlToText: true, skipTextToHtml: true });
    const recipients = [
      ...addressesOf(mail.to),
      ...addressesOf(mail.cc),
      ...['delivered-to', 'x-original-to'].flatMap((h) => headerLines(mail, h)),
    ];
    // Bounces and other mail for noreply stay where they are: not ours to touch.
    if (!sentTo(recipients, this.deps.settings.address)) return { action: 'keep', status: 'seen' };

    const messageHash = createHash('sha256')
      .update(mail.messageId ? `id:${mail.messageId}` : raw)
      .digest('hex');
    if (
      await this.prisma.emailIntake.findUnique({ where: { messageHash }, select: { id: true } })
    ) {
      return { action: 'delete', status: 'ignored', reason: 'già letta' };
    }
    const subject = shortSubject(mail.subject);
    const receivedAt = mail.date ?? null;
    const reject = async (reason: string, userId: string | null = null) => {
      await this.record({ messageHash, status: 'REJECTED', reason, subject, receivedAt, userId });
      return reason;
    };

    // One sender only: with two, the verdict of one would be used for the other.
    const senders = headerLines(mail, 'from').length === 1 ? addressesOf(mail.from) : [];
    const from = senders.length === 1 ? senders[0] : '';
    if (isAutomatic((name) => headerText(mail, name))) {
      return { action: 'delete', status: 'rejected', reason: await reject('automatica') };
    }
    const verdict = authVerdict(
      {
        authenticationResults: headerLines(mail, 'authentication-results'),
        arcAuthenticationResults: headerLines(mail, 'arc-authentication-results'),
      },
      {
        authservId: this.deps.settings.authservId,
        source: this.deps.settings.authSource,
        intakeDomain: domainOf(this.deps.settings.address),
      },
      from,
    );
    if (!verdict.pass) {
      return {
        action: 'delete',
        status: 'rejected',
        reason: await reject('mittente non verificato'),
      };
    }
    const normalized = from.trim().toLowerCase();
    const users = PLACEHOLDER_EMAIL.test(normalized)
      ? []
      : await this.prisma.user.findMany({
          where: { email: { equals: normalized, mode: 'insensitive' }, status: 'ACTIVE' },
          select: { id: true },
          take: 2,
        });
    // Unknown, or an address shared by several accounts: no answer to who we cannot tell apart.
    if (users.length !== 1) {
      return { action: 'delete', status: 'rejected', reason: await reject('mittente sconosciuto') };
    }
    const userId = users[0].id;
    const orgs = await this.prisma.membership.findMany({
      where: { userId, status: 'ACTIVE', org: { status: 'ACTIVE' } },
      select: { orgId: true, org: { select: { name: true } } },
      orderBy: { org: { name: 'asc' } },
    });
    if (orgs.length === 0) {
      return {
        action: 'delete',
        status: 'rejected',
        reason: await reject('nessuna organizzazione', userId),
        reply: this.reply(normalized, subject, [
          'Non abbiamo messo nessun file in SinfonIA: il tuo account non fa parte di nessuna organizzazione attiva.',
        ]),
      };
    }

    const all = filesOf(mail);
    const refused: FileOut[] = all.slice(MAX_FILES_PER_EMAIL).map((a) => ({
      name: a.filename ?? 'file',
      reason: `oltre i ${MAX_FILES_PER_EMAIL} file per email`,
    }));
    const files = all.slice(0, MAX_FILES_PER_EMAIL).map((a, i) => ({
      name: (a.filename ?? '').trim() || `allegato-${i + 1}`,
      content: a.content,
    }));
    if (files.length === 0) {
      return {
        action: 'delete',
        status: 'rejected',
        reason: await reject('nessun allegato', userId),
        reply: this.reply(normalized, subject, [
          'Nella tua email non c’erano file allegati: non abbiamo messo niente in SinfonIA.',
        ]),
      };
    }

    if (orgs.length === 1) {
      const intake = await this.record({
        messageHash,
        status: 'IMPORTED',
        subject,
        receivedAt,
        userId,
        orgId: orgs[0].orgId,
        decidedAt: this.now(),
      });
      const done = await this.importInto(intake.id, userId, orgs[0].orgId, subject, files, refused);
      return {
        action: 'delete',
        status: 'imported',
        reply: this.reply(normalized, subject, this.summary(orgs[0].org.name, done, refused)),
      };
    }

    // Several organizations: kept aside until the person chooses one.
    const pending: Pending[] = [];
    for (const f of files) {
      const saved = await this.deps.storage.save(PENDING_FOLDER, f.name, f.content);
      pending.push({ name: f.name, path: saved.storagePath, size: f.content.length });
    }
    await this.prisma.emailIntake.create({
      data: {
        messageHash,
        status: 'PENDING_ORG',
        subject,
        receivedAt,
        userId,
        refused: refused,
        pendingFiles: pending,
      },
    });
    const until = new Date(this.now().getTime() + PENDING_DAYS * 86_400_000);
    return {
      action: 'delete',
      status: 'pending',
      reply: this.reply(normalized, subject, [
        `Abbiamo ricevuto ${files.length === 1 ? '1 file' : `${files.length} file`}. Fai parte di più organizzazioni (${orgs.map((o) => o.org.name).join(', ')}):`,
        `entra in SinfonIA, apri l’organizzazione giusta e scegli «Metti qui» in Archivio entro il ${it(until)}. Dopo quella data i file saranno cancellati.`,
        ...this.refusedLines(refused),
      ]),
    };
  }

  private refusedLines(refused: readonly FileOut[]): string[] {
    return refused.length === 0
      ? []
      : ['', 'Non accettati:', ...refused.map((r) => `- ${r.name}: ${r.reason}`)];
  }

  private summary(orgName: string, imported: number, refused: readonly FileOut[]): string[] {
    const head =
      imported === 0
        ? `Non abbiamo messo nessun file nell’archivio di ${orgName}.`
        : `Abbiamo messo ${imported === 1 ? '1 file' : `${imported} file`} nell’archivio di ${orgName}, in «Da smistare».`;
    return [head, ...this.refusedLines(refused)];
  }

  /** The files into the archive of an organization, each with the checks of the dashboard. */
  private async importInto(
    intakeId: string,
    userId: string,
    orgId: string,
    subject: string | null,
    files: ReadonlyArray<{ name: string; content: Buffer }>,
    refused: FileOut[],
  ): Promise<number> {
    const principal = await this.principalOf(userId, orgId);
    let imported = 0;
    for (const f of files) {
      if (!principal) {
        refused.push({
          name: f.name,
          reason: 'non puoi caricare documenti in questa organizzazione',
        });
        continue;
      }
      try {
        const doc = await this.deps.documents.upload(
          { kind: 'member', principal },
          {
            fileName: f.name,
            content: f.content,
            channel: 'email',
            // An email sent again with the same file is kept: the person decides in «Da smistare».
            allowDuplicate: true,
            // The subject names the file only when it is the only one.
            ...(subject && files.length === 1 ? { hint: subject } : {}),
          },
        );
        await this.prisma.companyDocument.update({
          where: { id: doc.id },
          data: { emailIntakeId: intakeId },
        });
        imported += 1;
      } catch (err: unknown) {
        refused.push({ name: f.name, reason: errorText(err) });
      }
    }
    await this.prisma.emailIntake.update({
      where: { id: intakeId },
      data: { imported, refused: refused },
    });
    await new AuditService(this.prisma).logEvent({
      tenantId: orgId,
      userId,
      eventType: 'EMAIL_INTAKE_IMPORTED',
      payload: { intakeId, imported, refused: refused.length },
    });
    return imported;
  }

  // --- the dashboard -----------------------------------------------------------------------------

  /** The emails of the person still waiting for an organization. */
  async pending(principal: Principal) {
    const rows = await this.prisma.emailIntake.findMany({
      where: { userId: principal.userId, status: 'PENDING_ORG' },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return rows.map((r) => ({
      id: r.id,
      subject: r.subject,
      receivedAt: (r.receivedAt ?? r.createdAt).toISOString(),
      files: (r.pendingFiles as unknown as Pending[]).map((f) => ({ name: f.name, size: f.size })),
      expiresOn: new Date(r.createdAt.getTime() + PENDING_DAYS * 86_400_000).toISOString(),
    }));
  }

  private async pendingOf(principal: Principal, id: string) {
    const row = await this.prisma.emailIntake.findFirst({
      where: { id, userId: principal.userId, status: 'PENDING_ORG' },
    });
    if (!row) throw new NotFoundError('Email non trovata');
    return row;
  }

  private async dropFiles(files: readonly Pending[]) {
    for (const f of files) {
      await this.deps.storage.delete(PENDING_FOLDER, f.path).catch(() => undefined);
    }
  }

  /** The files of a waiting email into the organization the person is working in. */
  async claim(principal: Principal, id: string): Promise<{ imported: number; refused: FileOut[] }> {
    const row = await this.pendingOf(principal, id);
    // A1: before anything changes; otherwise the archive would refuse the files and they would be
    // deleted with the email. The email stays, for another organization or for later.
    authorize(principal, 'document.create');
    // Taken once: two clicks at once never import the files twice.
    const taken = await this.prisma.emailIntake.updateMany({
      where: { id, status: 'PENDING_ORG' },
      data: { status: 'IMPORTED', orgId: principal.tenantId, decidedAt: this.now() },
    });
    if (taken.count === 0) throw new EmailIntakeError('Questa email è già stata sistemata', 409);
    const pending = row.pendingFiles as unknown as Pending[];
    const refused = [...(row.refused as unknown as FileOut[])];
    const files: Array<{ name: string; content: Buffer }> = [];
    for (const f of pending) {
      try {
        files.push({ name: f.name, content: await this.deps.storage.read(PENDING_FOLDER, f.path) });
      } catch {
        refused.push({ name: f.name, reason: 'file non più disponibile' });
      }
    }
    const imported = await this.importInto(
      id,
      principal.userId,
      principal.tenantId,
      row.subject,
      files,
      refused,
    );
    await this.dropFiles(pending);
    await this.prisma.emailIntake.update({ where: { id }, data: { pendingFiles: [] } });
    return { imported, refused };
  }

  /** A waiting email the person does not want: its files are deleted. */
  async discard(principal: Principal, id: string): Promise<void> {
    const row = await this.pendingOf(principal, id);
    const taken = await this.prisma.emailIntake.updateMany({
      where: { id, status: 'PENDING_ORG' },
      data: { status: 'DISCARDED', decidedAt: this.now(), pendingFiles: [] },
    });
    if (taken.count === 0) throw new EmailIntakeError('Questa email è già stata sistemata', 409);
    await this.dropFiles(row.pendingFiles as unknown as Pending[]);
  }

  /** Emails waiting for more than 7 days: their files are deleted. */
  async expire(): Promise<number> {
    const limit = new Date(this.now().getTime() - PENDING_DAYS * 86_400_000);
    const rows = await this.prisma.emailIntake.findMany({
      where: { status: 'PENDING_ORG', createdAt: { lt: limit } },
      take: 200,
    });
    let expired = 0;
    for (const row of rows) {
      const taken = await this.prisma.emailIntake.updateMany({
        where: { id: row.id, status: 'PENDING_ORG' },
        data: { status: 'EXPIRED', decidedAt: this.now(), pendingFiles: [] },
      });
      if (taken.count === 0) continue;
      await this.dropFiles(row.pendingFiles as unknown as Pending[]);
      expired += 1;
    }
    return expired;
  }
}
