/**
 * Upload links: a link (and its QR) for one practice or one entry of a register, for people
 * outside the organization. Whoever holds the link sends files without an account; the files land
 * in the archive in «Da smistare», with the target proposed, and a person of the organization
 * confirms where they go. Nothing sent through a link enters a practice or a register by itself.
 *
 * Only the SHA-256 of the token is kept. A link stops at its expiry, when revoked, when its files
 * are used up, or when the person who made it no longer may upload to the archive: the files are
 * kept with that person's rights, never with more.
 */
import { createHash, randomBytes } from 'node:crypto';

import { AuditService } from '../../data/services/audit.service.js';
import {
  authorize,
  type Principal,
  type PrincipalResolver,
} from '../authz/authorization.service.js';
import { authorizeSector } from '../sector/sector-records.service.js';

import type { CompanyDocumentService } from '../documents/company-document.service.js';
import type { EmailSender } from '../email/email.sender.js';
import type { Prisma, PrismaClient } from '@prisma/client';

export const LINK_DAYS_DEFAULT = 7;
export const LINK_DAYS_MAX = 30;
export const LINK_FILES_DEFAULT = 10;
export const LINK_FILES_MAX = 20;
const LABEL_MAX = 80;
const MESSAGE_MAX = 500;
/** A new email to the maker only after this long without files: one per batch, not per file. */
const NOTICE_QUIET_MS = 30 * 60 * 1000;

export type LinkTarget =
  { kind: 'practice'; practiceId: string } | { kind: 'record'; feature: string; recordId: string };

export type UploadLinkState = 'active' | 'expired' | 'revoked' | 'used';

export type UploadLinkView = {
  id: string;
  label: string;
  message: string | null;
  target: LinkTarget & { title: string };
  expiresAt: string;
  maxFiles: number;
  filesReceived: number;
  lastUsedAt: string | null;
  revokedAt: string | null;
  state: UploadLinkState;
  createdBy: { id: string; label: string } | null;
  mine: boolean;
  createdAt: string;
};

/** What the external person sees: the organization and the message, nothing of the target. */
export type UploadLinkPublic = {
  organization: string;
  label: string;
  message: string | null;
  expiresAt: string;
  remaining: number;
};

export class UploadLinkError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404 | 409 = 400,
    readonly code = 'UPLOAD_LINK_INVALID',
  ) {
    super(message);
    this.name = 'UploadLinkError';
  }
}

/** One answer for a link that is wrong, expired, revoked or used up: nothing to tell them apart. */
function unavailable(): UploadLinkError {
  return new UploadLinkError(
    'Questo link di caricamento non è valido o è scaduto. Chiedi un nuovo link a chi te l’ha mandato.',
    404,
    'UPLOAD_LINK_UNAVAILABLE',
  );
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** A token is 32 random bytes in base64url (43 characters); anything else is never looked up. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

const LINK_INCLUDE = {
  creator: { select: { id: true, email: true } },
  practice: { select: { id: true, payload: true } },
  record: { select: { id: true, title: true, feature: true } },
} satisfies Prisma.UploadLinkInclude;

type LinkRow = Prisma.UploadLinkGetPayload<{ include: typeof LINK_INCLUDE }>;

function practiceName(payload: unknown): string {
  const name = (payload as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name.trim() ? name.trim() : 'Pratica';
}

function stateOf(
  row: Pick<LinkRow, 'revokedAt' | 'expiresAt' | 'filesReceived' | 'maxFiles'>,
  now: Date,
): UploadLinkState {
  if (row.revokedAt) return 'revoked';
  if (row.expiresAt.getTime() <= now.getTime()) return 'expired';
  if (row.filesReceived >= row.maxFiles) return 'used';
  return 'active';
}

function toView(row: LinkRow, viewer: string, now: Date): UploadLinkView {
  const target: UploadLinkView['target'] = row.practiceId
    ? { kind: 'practice', practiceId: row.practiceId, title: practiceName(row.practice?.payload) }
    : {
        kind: 'record',
        feature: row.feature ?? '',
        recordId: row.recordId ?? '',
        title: row.record?.title ?? 'Voce di registro',
      };
  return {
    id: row.id,
    label: row.label,
    message: row.message,
    target,
    expiresAt: row.expiresAt.toISOString(),
    maxFiles: row.maxFiles,
    filesReceived: row.filesReceived,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    state: stateOf(row, now),
    createdBy: row.creator ? { id: row.creator.id, label: row.creator.email } : null,
    mine: row.createdBy === viewer,
    createdAt: row.createdAt.toISOString(),
  };
}

function canManageDocuments(principal: Principal): boolean {
  try {
    return authorize(principal, 'document.manage').scope === 'tenant';
  } catch {
    return false;
  }
}

export type UploadLinkInput = {
  target: LinkTarget;
  label: string;
  message?: string | null;
  days?: number;
  maxFiles?: number;
};

export class UploadLinkService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly deps: {
      documents: CompanyDocumentService;
      principals: PrincipalResolver;
      sender?: EmailSender;
      /** The address of the dashboard (…/app), for the link and the notice. */
      appUrl?: string;
      now?: () => Date;
    },
  ) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  /**
   * Whether the person may make links for this target: staff for any practice or entry of the
   * organization (they sort what arrives), a member only for their own practices.
   */
  private async checkTarget(principal: Principal, target: LinkTarget): Promise<void> {
    authorize(principal, 'document.create');
    if (principal.delegation)
      throw new UploadLinkError('Non disponibile per delega', 403, 'FORBIDDEN');
    const staff = canManageDocuments(principal);
    if (target.kind === 'practice') {
      const practice = await this.prisma.practice.findFirst({
        where: { id: target.practiceId, tenantId: principal.tenantId },
        select: { userId: true },
      });
      if (!practice || (!staff && practice.userId !== principal.userId)) {
        throw new UploadLinkError('Pratica non trovata', 404, 'NOT_FOUND');
      }
      return;
    }
    if (!staff) throw new UploadLinkError('Solo amministratori e operatori', 403, 'FORBIDDEN');
    await authorizeSector(this.prisma, principal, target.feature, 'read', 'dashboard');
    const record = await this.prisma.sectorRecord.findFirst({
      where: { id: target.recordId, orgId: principal.tenantId, feature: target.feature },
      select: { voidedAt: true },
    });
    if (!record) throw new UploadLinkError('Voce non trovata', 404, 'NOT_FOUND');
    if (record.voidedAt) throw new UploadLinkError('La voce è annullata', 409, 'RECORD_VOIDED');
  }

  /** A new link: the token is returned only here, once, to build the address and the QR. */
  async create(
    principal: Principal,
    input: UploadLinkInput,
  ): Promise<{ link: UploadLinkView; token: string }> {
    await this.checkTarget(principal, input.target);
    const label = input.label.replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX);
    if (label.length < 2) throw new UploadLinkError('Scrivi per chi è il link');
    const message = input.message?.trim().slice(0, MESSAGE_MAX) || null;
    const days = Math.min(Math.max(Math.trunc(input.days ?? LINK_DAYS_DEFAULT), 1), LINK_DAYS_MAX);
    const maxFiles = Math.min(
      Math.max(Math.trunc(input.maxFiles ?? LINK_FILES_DEFAULT), 1),
      LINK_FILES_MAX,
    );
    const token = randomBytes(32).toString('base64url');
    const now = this.now();
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.uploadLink.create({
        data: {
          orgId: principal.tenantId,
          tokenHash: hashToken(token),
          label,
          message,
          ...(input.target.kind === 'practice'
            ? { practiceId: input.target.practiceId }
            : { feature: input.target.feature, recordId: input.target.recordId }),
          expiresAt: new Date(now.getTime() + days * 86_400_000),
          maxFiles,
          createdBy: principal.userId,
        },
        include: LINK_INCLUDE,
      });
      await new AuditService(tx).logEvent({
        tenantId: principal.tenantId,
        userId: principal.userId,
        eventType: 'UPLOAD_LINK_CREATED',
        payload: { linkId: created.id, target: input.target.kind, days, maxFiles },
      });
      return created;
    });
    return { link: toView(row, principal.userId, now), token };
  }

  /** The links of a target: all of them for staff, one's own for a member. */
  async list(principal: Principal, target: LinkTarget): Promise<UploadLinkView[]> {
    await this.checkTarget(principal, target);
    const rows = await this.prisma.uploadLink.findMany({
      where: {
        orgId: principal.tenantId,
        ...(target.kind === 'practice'
          ? { practiceId: target.practiceId }
          : { feature: target.feature, recordId: target.recordId }),
        ...(canManageDocuments(principal) ? {} : { createdBy: principal.userId }),
      },
      include: LINK_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    const now = this.now();
    return rows.map((r) => toView(r, principal.userId, now));
  }

  /** Stops a link at once: staff, or the person who made it. */
  async revoke(principal: Principal, id: string): Promise<UploadLinkView> {
    authorize(principal, 'document.create');
    const staff = canManageDocuments(principal);
    const row = await this.prisma.uploadLink.findFirst({
      where: { id, orgId: principal.tenantId, ...(staff ? {} : { createdBy: principal.userId }) },
      select: { id: true },
    });
    if (!row) throw new UploadLinkError('Link non trovato', 404, 'NOT_FOUND');
    const now = this.now();
    const done = await this.prisma.$transaction(async (tx) => {
      const taken = await tx.uploadLink.updateMany({
        where: { id, revokedAt: null },
        data: { revokedAt: now, revokedBy: principal.userId },
      });
      if (taken.count === 0)
        throw new UploadLinkError('Il link è già revocato', 409, 'ALREADY_REVOKED');
      await new AuditService(tx).logEvent({
        tenantId: principal.tenantId,
        userId: principal.userId,
        eventType: 'UPLOAD_LINK_REVOKED',
        payload: { linkId: id },
      });
      return tx.uploadLink.findUniqueOrThrow({ where: { id }, include: LINK_INCLUDE });
    });
    return toView(done, principal.userId, now);
  }

  /** The link in force for a token; the same error for every reason it is not. */
  private async usable(token: string) {
    if (!TOKEN.test(token)) throw unavailable();
    const row = await this.prisma.uploadLink.findUnique({
      where: { tokenHash: hashToken(token) },
      select: {
        id: true,
        orgId: true,
        label: true,
        message: true,
        expiresAt: true,
        maxFiles: true,
        filesReceived: true,
        revokedAt: true,
        createdBy: true,
        lastUsedAt: true,
        org: { select: { name: true, status: true } },
      },
    });
    if (!row || stateOf(row, this.now()) !== 'active' || row.org.status !== 'ACTIVE') {
      throw unavailable();
    }
    return row;
  }

  /** What the page of the link shows. */
  async open(token: string): Promise<UploadLinkPublic> {
    const row = await this.usable(token);
    return {
      organization: row.org.name,
      label: row.label,
      message: row.message,
      expiresAt: row.expiresAt.toISOString(),
      remaining: row.maxFiles - row.filesReceived,
    };
  }

  /** The person who made the link, with their rights today; null when they no longer upload. */
  private async makerOf(row: {
    orgId: string;
    createdBy: string | null;
  }): Promise<Principal | null> {
    if (!row.createdBy) return null;
    const user = await this.prisma.user.findUnique({
      where: { id: row.createdBy },
      select: { authVersion: true, status: true },
    });
    if (!user || user.status !== 'ACTIVE') return null;
    const principal = await this.deps.principals({
      tenantId: row.orgId,
      userId: row.createdBy,
      tokenRole: 'MEMBER',
      authVersion: user.authVersion,
    });
    if (!principal) return null;
    try {
      authorize(principal, 'document.create');
      return principal;
    } catch {
      return null;
    }
  }

  /**
   * One file sent through a link: a place is taken first (so two uploads at once never go past the
   * limit), then the file is kept in the archive as «da smistare»; a refused file gives its place
   * back.
   */
  async receive(
    token: string,
    file: { fileName: string; content: Buffer },
  ): Promise<{ received: true; remaining: number }> {
    const row = await this.usable(token);
    const maker = await this.makerOf(row);
    if (!maker) throw unavailable();
    const now = this.now();
    const taken = await this.prisma.uploadLink.updateMany({
      where: {
        id: row.id,
        revokedAt: null,
        expiresAt: { gt: now },
        filesReceived: { lt: row.maxFiles },
      },
      data: { filesReceived: { increment: 1 }, lastUsedAt: now },
    });
    if (taken.count === 0) throw unavailable();
    let documentId: string;
    try {
      const document = await this.deps.documents.upload(
        { kind: 'member', principal: maker },
        {
          fileName: file.fileName.slice(0, 200) || 'file',
          content: file.content,
          channel: 'link',
          allowDuplicate: true,
        },
      );
      documentId = document.id;
    } catch (err: unknown) {
      await this.prisma.uploadLink.updateMany({
        where: { id: row.id, filesReceived: { gt: 0 } },
        data: { filesReceived: { decrement: 1 } },
      });
      throw err;
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.companyDocument.update({
        where: { id: documentId },
        data: { uploadLinkId: row.id },
      });
      await new AuditService(tx).logEvent({
        tenantId: row.orgId,
        userId: maker.userId,
        eventType: 'UPLOAD_LINK_FILE_RECEIVED',
        payload: { linkId: row.id, documentId },
      });
    });
    const quiet = !row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > NOTICE_QUIET_MS;
    // The external person does not wait for the mail server (seconds on staging): sent apart.
    if (quiet) void this.notify(row, maker.userId).catch(() => undefined);
    const after = await this.prisma.uploadLink.findUniqueOrThrow({
      where: { id: row.id },
      select: { maxFiles: true, filesReceived: true },
    });
    return { received: true, remaining: Math.max(after.maxFiles - after.filesReceived, 0) };
  }

  /** An email to the person who made the link: files arrived, to be sorted. Never fails the upload. */
  private async notify(row: { label: string; org: { name: string } }, userId: string) {
    if (!this.deps.sender) return;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    if (!user?.email || user.email.endsWith('@local.invalid')) return;
    const where = this.deps.appUrl
      ? `\n\nArchivio → Da smistare: ${this.deps.appUrl}/archivio`
      : '';
    await this.deps.sender
      .send({
        to: user.email,
        subject: `SinfonIA: file arrivati dal link «${row.label}»`,
        text:
          `Sono arrivati file dal link di caricamento «${row.label}» (${row.org.name}).\n` +
          `Li trovi nell’archivio, in «Da smistare», con la destinazione già proposta: conferma dove vanno.` +
          where,
      })
      .catch(() => undefined);
  }
}
