import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { requireDatabase } from '../../runtime/runtime.guard.js';
import { personLabel } from '../sector/sector-records.service.js';

import type { PrismaClient } from '@prisma/client';

/**
 * Fase 2B: comments on a practice. A comment is read by whoever reaches the practice; an internal
 * note only by administrators, operators and who works through a delegation. A comment is never
 * edited: its author (or who manages the notes) withdraws it, and the withdrawal stays visible.
 * The text never goes into the activity log, which only says that a comment was written.
 */

export const COMMENT_MAX_LENGTH = 2000;

export class PracticeCommentError extends Error {
  readonly statusCode = 400;
  constructor(
    readonly code: 'COMMENT_EMPTY' | 'COMMENT_TOO_LONG' | 'COMMENT_WITHDRAWN',
    message: string,
  ) {
    super(message);
    this.name = 'PracticeCommentError';
  }
}

/** Who reads or writes: the reach on the practice is checked by the caller. */
export type CommentActor = {
  tenantId: string;
  userId: string;
  /** May read and write internal notes (`practice.note`, or a delegation on the practices). */
  notes: boolean;
  /** The organization acting through a delegation, if any. */
  actorOrgId?: string;
};

export type PracticeCommentView = {
  id: string;
  /** Null once withdrawn: the text is not shown any more. */
  body: string | null;
  internal: boolean;
  author: { id: string; label: string } | null;
  /** Written through a delegation. */
  delegated: boolean;
  mine: boolean;
  createdAt: Date;
  withdrawnAt: Date | null;
};

type CommentRow = {
  id: string;
  body: string;
  internal: boolean;
  authorId: string | null;
  actorOrgId: string | null;
  createdAt: Date;
  withdrawnAt: Date | null;
  author: { id: string; email: string } | null;
};

function toView(row: CommentRow, actor: CommentActor): PracticeCommentView {
  const mine = row.authorId === actor.userId;
  return {
    id: row.id,
    body: row.withdrawnAt ? null : row.body,
    internal: row.internal,
    // A delegate sees who wrote only their own comments (like the archive, Fase 2A).
    author:
      row.author && (!actor.actorOrgId || mine)
        ? { id: row.author.id, label: personLabel(row.author) }
        : null,
    delegated: row.actorOrgId !== null,
    mine,
    createdAt: row.createdAt,
    withdrawnAt: row.withdrawnAt,
  };
}

const SELECT = {
  id: true,
  body: true,
  internal: true,
  authorId: true,
  actorOrgId: true,
  createdAt: true,
  withdrawnAt: true,
  author: { select: { id: true, email: true } },
} as const;

/** The comments of a practice, oldest first; internal notes only for who may read them. */
export async function listPracticeComments(
  prisma: PrismaClient,
  actor: CommentActor,
  practiceId: string,
): Promise<PracticeCommentView[]> {
  requireDatabase();
  const rows = await prisma.practiceComment.findMany({
    where: {
      tenantId: actor.tenantId,
      practiceId,
      ...(actor.notes ? {} : { internal: false }),
    },
    orderBy: { createdAt: 'asc' },
    select: SELECT,
  });
  return rows.map((r) => toView(r, actor));
}

export async function addPracticeComment(
  prisma: PrismaClient,
  actor: CommentActor,
  input: { practiceId: string; body: string; internal: boolean; channel: string },
): Promise<PracticeCommentView> {
  requireDatabase();
  const body = input.body.trim();
  if (!body) throw new PracticeCommentError('COMMENT_EMPTY', 'The comment is empty');
  if (body.length > COMMENT_MAX_LENGTH) {
    throw new PracticeCommentError(
      'COMMENT_TOO_LONG',
      `A comment is at most ${COMMENT_MAX_LENGTH} characters`,
    );
  }
  return withTransaction(prisma, async (tx) => {
    const practice = await tx.practice.findFirst({
      where: { tenantId: actor.tenantId, id: input.practiceId },
      select: { id: true },
    });
    if (!practice) throw new NotFoundError('Practice not found');
    const row = await tx.practiceComment.create({
      data: {
        tenantId: actor.tenantId,
        practiceId: input.practiceId,
        authorId: actor.userId,
        actorOrgId: actor.actorOrgId ?? null,
        internal: input.internal,
        body,
      },
      select: SELECT,
    });
    await new AuditService(tx).logEvent({
      tenantId: actor.tenantId,
      userId: actor.userId,
      eventType: input.internal ? 'PRACTICE_NOTE_ADDED' : 'PRACTICE_COMMENT_ADDED',
      payload: {
        practiceId: input.practiceId,
        commentId: row.id,
        channel: input.channel,
        ...(actor.actorOrgId ? { actorOrgId: actor.actorOrgId } : {}),
      },
    });
    return toView(row, actor);
  });
}

/**
 * Withdraws a comment: its author, or (for anyone's comment) who manages the notes. An internal
 * note is reached only by who may read the notes.
 */
export async function withdrawPracticeComment(
  prisma: PrismaClient,
  actor: CommentActor,
  input: { practiceId: string; commentId: string },
): Promise<PracticeCommentView> {
  requireDatabase();
  return withTransaction(prisma, async (tx) => {
    const row = await tx.practiceComment.findFirst({
      where: {
        tenantId: actor.tenantId,
        practiceId: input.practiceId,
        id: input.commentId,
        ...(actor.notes ? {} : { internal: false, authorId: actor.userId }),
      },
      select: SELECT,
    });
    if (!row) throw new NotFoundError('Comment not found');
    // A delegate withdraws only what they wrote.
    if (actor.actorOrgId && row.authorId !== actor.userId) {
      throw new NotFoundError('Comment not found');
    }
    if (row.withdrawnAt) {
      throw new PracticeCommentError('COMMENT_WITHDRAWN', 'The comment was already withdrawn');
    }
    const updated = await tx.practiceComment.update({
      where: { id: row.id },
      data: { withdrawnAt: new Date(), withdrawnBy: actor.userId },
      select: SELECT,
    });
    await new AuditService(tx).logEvent({
      tenantId: actor.tenantId,
      userId: actor.userId,
      eventType: 'PRACTICE_COMMENT_WITHDRAWN',
      payload: {
        practiceId: input.practiceId,
        commentId: row.id,
        internal: row.internal,
        ...(actor.actorOrgId ? { actorOrgId: actor.actorOrgId } : {}),
      },
    });
    return toView(updated, actor);
  });
}
