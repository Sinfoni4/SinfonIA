import { Prisma, type PrismaClient } from '@prisma/client';

import { AuditService } from '../../../data/services/audit.service.js';
import { withTransaction } from '../../../data/transactions/transaction.js';
import { PerceptionError } from '../errors.js';
import {
  changed,
  getDraft,
  moveDraftIn,
  notFound,
  type DraftView,
  type PerceptionActor,
} from '../jobs/jobs.service.js';
import { findSchema, type FieldResult, type SchemaDefinition } from '../schemas/index.js';
import { isoDay, isValidItalianVat, normalizeVat, parseAmount } from '../shared/normalize/index.js';

import { check } from './build.js';

import type { CheckResult, Clarification } from './contracts.js';
import type { StorageService } from '../../../data/storage/storage.service.js';
import type { PrismaLike, PrismaTx } from '../../../data/types/prisma.js';

/**
 * SPE F8a: a person reviews a draft: answers its questions, corrects a field, accepts a warning with
 * a reason, gives it up. Every value changed is recorded with the one proposed
 * (perception_correction); the activity log has the names of the fields, never their values.
 * `version` is the draft the person was looking at: if it changed meanwhile nothing is written.
 */

const MAX_VALUE = 500;
const OPEN = ['NEEDS_CLARIFICATION', 'READY_FOR_REVIEW'] as const;
type SchemaField = SchemaDefinition['fields'][number];
type Data = Record<string, FieldResult>;

const json = (v: unknown) => v as Prisma.InputJsonValue;

export function closedError(status: string): PerceptionError {
  return status === 'COMPLETED'
    ? new PerceptionError(
        'Questa lettura è già stata registrata',
        'PERCEPTION_DRAFT_REGISTERED',
        409,
      )
    : new PerceptionError(
        'Questa lettura è chiusa: fanne un’altra',
        'PERCEPTION_DRAFT_CLOSED',
        409,
      );
}

/** The draft, for who sent it or sees them all, and may use the module it is for. */
async function openDraft(db: PrismaLike, actor: PerceptionActor, id: string) {
  const draft = await db.perceptionDraft.findFirst({
    where: { id, orgId: actor.orgId },
    include: { job: { select: { createdBy: true, channel: true, capturedAt: true } } },
  });
  if (!draft || (!actor.readAll && draft.job.createdBy !== actor.userId)) throw notFound('Bozza');
  const registered = findSchema(draft.schemaId);
  await registered?.options.authorize?.(db, actor.principal, draft.job.channel);
  return { draft, registered };
}

/** The draft as `getDraft` shows it, once the person may use its module. */
export async function reviewDraft(
  db: PrismaLike,
  actor: PerceptionActor,
  id: string,
): Promise<DraftView> {
  await openDraft(db, actor, id);
  return getDraft(db, actor, id);
}

/** A photo of the draft: never at a public address, and gone once its days are over. */
export async function draftPhoto(
  db: PrismaLike,
  storage: Pick<StorageService, 'read'>,
  actor: PerceptionActor,
  input: { draftId: string; mediaId: string },
): Promise<{ mimeType: string; content: Buffer }> {
  const { draft } = await openDraft(db, actor, input.draftId);
  const media = await db.perceptionMedia.findFirst({
    where: { id: input.mediaId, jobId: draft.jobId, orgId: actor.orgId, kind: 'IMAGE' },
    select: { mimeType: true, storageKey: true, deletedAt: true },
  });
  if (!media?.storageKey) throw notFound('File');
  if (media.deletedAt) {
    throw new PerceptionError(
      'La foto è stata cancellata alla scadenza',
      'PERCEPTION_FILE_GONE',
      410,
    );
  }
  return {
    mimeType: media.mimeType,
    content: await storage.read(actor.orgId, media.storageKey),
  };
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;

/** What a person wrote, in the form of the type of the field; null when it is not of that type. */
function normalized(field: SchemaField, text: string): string | null {
  switch (field.type) {
    case 'date': {
      const iso = ISO.exec(text);
      const day = DAY.exec(text);
      return iso ? isoDay(iso[3], iso[2], iso[1]) : day ? isoDay(day[1], day[2], day[3]) : null;
    }
    case 'amount':
      return parseAmount(text);
    case 'vat_number': {
      const vat = normalizeVat(text);
      return isValidItalianVat(vat) ? vat : null;
    }
    case 'enum':
      return field.values!.includes(text) ? text : null;
    default:
      return text;
  }
}

export type Correction = {
  field: string;
  /** Null: there is none, or the person does not know it. */
  value: string | null;
  /** The row chosen in a list (a product), checked by the module. */
  ref?: string;
  /** The version of the draft the person was looking at. */
  version: number;
};

const sameValue = (a: FieldResult, b: FieldResult) =>
  a.value === b.value && a.resolution?.ref === b.resolution?.ref;

export async function recordCorrections(
  tx: PrismaTx,
  who: { orgId: string; userId: string; draftId: string; reason?: string },
  before: Data,
  after: Data,
  fields: readonly string[],
): Promise<void> {
  if (fields.length === 0) return;
  await tx.perceptionCorrection.createMany({
    data: fields.map((field) => ({
      draftId: who.draftId,
      orgId: who.orgId,
      field,
      proposed: before[field]?.value ?? Prisma.DbNull,
      final: after[field].value ?? Prisma.DbNull,
      source: before[field]?.source ?? 'user',
      authorId: who.userId,
      reason: who.reason ?? null,
    })),
  });
  await new AuditService(tx).logEvent({
    tenantId: who.orgId,
    userId: who.userId,
    eventType: 'perception.draft.corrected',
    payload: { draftId: who.draftId, fields: [...fields] },
  });
}

/**
 * A person writes the value of a field, which also answers the question on it. What follows from it
 * (a registration number names a product) comes from the module. With no question left the draft is
 * ready for review.
 */
export async function correctDraft(
  db: PrismaClient,
  actor: PerceptionActor,
  id: string,
  input: Correction,
): Promise<DraftView> {
  const { draft, registered } = await openDraft(db, actor, id);
  if (!OPEN.some((s) => s === draft.status)) throw closedError(draft.status);
  if (draft.version !== input.version) throw changed();
  const field = registered?.schema.fields.find((f) => f.name === input.field);
  if (!registered || !field) {
    throw new PerceptionError('Campo non conosciuto', 'PERCEPTION_UNKNOWN_FIELD');
  }
  const text = (input.value ?? '').trim().replace(/\s+/g, ' ');
  const value = text === '' ? null : text.length > MAX_VALUE ? null : normalized(field, text);
  if (text !== '' && value === null) {
    throw new PerceptionError(`${field.label}: valore non valido`, 'PERCEPTION_INVALID_VALUE');
  }

  const before = draft.data as unknown as Data;
  const evidence = before[field.name]?.evidence ?? [];
  const after: Data = {
    ...before,
    [field.name]: { value, confidence: null, source: 'user', evidence },
  };
  const settled =
    value === null
      ? null
      : await registered.options.settle?.(db, {
          orgId: actor.orgId,
          given: { field: field.name, value, ...(input.ref ? { ref: input.ref } : {}) },
          data: before,
          capturedAt: draft.job.capturedAt,
        });
  const known = new Set(registered.schema.fields.map((f) => f.name));
  for (const [name, more] of Object.entries(settled?.data ?? {})) {
    if (!known.has(name)) continue;
    const seen = before[name]?.evidence.length ? before[name].evidence : evidence;
    // A value of the catalog needs something read that leads to it: otherwise it is the person's.
    const source = more.resolution?.status === 'matched' && seen.length ? 'catalog' : 'user';
    after[name] = { ...more, confidence: null, source, evidence: seen };
  }
  const touched = [
    ...new Set([field.name, ...Object.keys(settled?.data ?? {}).filter((n) => known.has(n))]),
  ];
  const different = touched.filter((n) => !before[n] || !sameValue(before[n], after[n]));

  const now = new Date();
  const clarifications = (draft.clarifications as unknown as Clarification[]).map((c) =>
    c.answeredAt === null &&
    (c.field === field.name || (touched.includes(c.field) && after[c.field].value !== null))
      ? { ...c, answeredAt: now.toISOString() }
      : c,
  );
  const missing = registered.schema.fields.filter(
    (f) =>
      touched.includes(f.name) &&
      f.required &&
      after[f.name].value === null &&
      !clarifications.some((c) => c.field === f.name && c.answeredAt === null),
  );
  const checks: CheckResult[] = [
    ...missing.map((f) => check('FIELD_MISSING', 'BLOCKING', `${f.label}: non letto`, f.name)),
    ...(settled?.checks ?? []),
  ];

  await withTransaction(db, async (tx) => {
    const { count } = await tx.perceptionDraft.updateMany({
      where: { id, orgId: actor.orgId, version: input.version, status: draft.status },
      data: {
        data: json(after),
        clarifications: json(clarifications),
        version: { increment: 1 },
      },
    });
    if (count !== 1) throw changed();
    await recordCorrections(
      tx,
      { orgId: actor.orgId, userId: actor.userId, draftId: id },
      before,
      after,
      different,
    );
    await tx.perceptionCheck.deleteMany({
      where: {
        draftId: id,
        orgId: actor.orgId,
        OR: [
          { code: 'FIELD_MISSING', ref: { in: touched } },
          ...(settled ? [{ code: { in: [...settled.codes] } }] : []),
        ],
      },
    });
    if (checks.length) {
      await tx.perceptionCheck.createMany({
        data: checks.map((c) => ({
          draftId: id,
          orgId: actor.orgId,
          code: c.code,
          severity: c.severity,
          message: c.message,
          ref: c.ref,
          acceptable: c.acceptable,
        })),
      });
    }
    if (
      draft.status === 'NEEDS_CLARIFICATION' &&
      clarifications.every((c) => c.answeredAt !== null)
    ) {
      const move = { orgId: actor.orgId, id, userId: actor.userId };
      await moveDraftIn(tx, { ...move, to: 'VALIDATING' });
      await moveDraftIn(tx, { ...move, to: 'READY_FOR_REVIEW' });
    }
  });
  return getDraft(db, actor, id);
}

function reasonOf(text: string): string {
  const reason = text.trim().replace(/\s+/g, ' ');
  if (reason.length < 3 || reason.length > MAX_VALUE) {
    throw new PerceptionError(
      `Indica il motivo (da 3 a ${MAX_VALUE} caratteri)`,
      'PERCEPTION_REASON_REQUIRED',
    );
  }
  return reason;
}

/** A person accepts a check that may be accepted, saying why. */
export async function acceptCheck(
  db: PrismaClient,
  actor: PerceptionActor,
  id: string,
  input: { code: string; ref: string | null; reason: string },
): Promise<DraftView> {
  const { draft } = await openDraft(db, actor, id);
  if (!OPEN.some((s) => s === draft.status)) throw closedError(draft.status);
  const reason = reasonOf(input.reason);
  await withTransaction(db, async (tx) => {
    const { count } = await tx.perceptionCheck.updateMany({
      where: {
        draftId: id,
        orgId: actor.orgId,
        code: input.code,
        ref: input.ref,
        acceptable: true,
        acceptedAt: null,
      },
      data: { acceptedReason: reason, acceptedBy: actor.userId, acceptedAt: new Date() },
    });
    if (count === 0) {
      throw new PerceptionError(
        'Questo controllo non si può accettare',
        'PERCEPTION_CHECK_NOT_ACCEPTABLE',
        409,
      );
    }
    await new AuditService(tx).logEvent({
      tenantId: actor.orgId,
      userId: actor.userId,
      eventType: 'perception.check.accepted',
      payload: { draftId: id, code: input.code },
    });
  });
  return getDraft(db, actor, id);
}

/** A person gives the draft up, saying why; its files stay until they expire. */
export async function rejectDraft(
  db: PrismaClient,
  actor: PerceptionActor,
  id: string,
  reasonText: string,
): Promise<DraftView> {
  const { draft } = await openDraft(db, actor, id);
  if (!OPEN.some((s) => s === draft.status)) throw closedError(draft.status);
  const reason = reasonOf(reasonText);
  await withTransaction(db, async (tx) => {
    await moveDraftIn(tx, { orgId: actor.orgId, id, to: 'REJECTED', userId: actor.userId });
    await tx.perceptionDraft.updateMany({
      where: { id, orgId: actor.orgId },
      data: { rejectReason: reason, closedBy: actor.userId, closedAt: new Date() },
    });
  });
  return getDraft(db, actor, id);
}
