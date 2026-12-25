import { PerceptionError } from '../errors.js';
import { changed, moveDraftIn, notFound } from '../jobs/jobs.service.js';
import { findSchema, type FieldResult } from '../schemas/index.js';

import { closedError, recordCorrections } from './review.js';

import type { Clarification } from './contracts.js';
import type { StorageService } from '../../../data/storage/storage.service.js';
import type { PrismaLike, PrismaTx } from '../../../data/types/prisma.js';

/**
 * SPE F8a (F8.md, decision 1a): a draft fills in the form of a module, and the save of that form
 * writes the entry and closes the draft in the same transaction. The rules of the entry are those
 * of the module; here: the draft is of the person (or they see them all), it is of a kind the form
 * takes, no question is open, and it is registered once. What the person changed in the form is
 * recorded as a correction. Anything refused leaves neither the entry nor the draft half done.
 */

export type HandoffActor = {
  orgId: string;
  userId: string;
  /** Sees every draft of the organization, not only the own ones. */
  readAll: boolean;
};

export const HANDOFF_TARGETS = ['sector_record', 'field_equipment', 'plant_product'] as const;
export type HandoffTarget = (typeof HANDOFF_TARGETS)[number];

/**
 * Checks on what was not read: they do not stop a form, where the person has written it by hand
 * and the module has asked for what it needs.
 */
const NOT_READ = ['FIELD_MISSING', 'NO_TEXT', 'READ_NOT_AVAILABLE'];

type Input = { draftId: string; schemaIds: readonly string[] };

/** The draft a form names, ready to be registered; throws otherwise. */
export async function draftForHandoff(db: PrismaLike, actor: HandoffActor, input: Input) {
  const draft = await db.perceptionDraft.findFirst({
    where: { id: input.draftId, orgId: actor.orgId },
    include: {
      job: { select: { createdBy: true } },
      checks: { select: { code: true, severity: true, message: true, acceptedAt: true } },
    },
  });
  if (!draft || (!actor.readAll && draft.job.createdBy !== actor.userId)) throw notFound('Bozza');
  if (!input.schemaIds.includes(draft.schemaId)) {
    throw new PerceptionError(
      'Questa lettura è di un altro tipo: non si può usare qui',
      'PERCEPTION_WRONG_SCHEMA',
    );
  }
  const questions = (draft.clarifications as unknown as Clarification[]).some(
    (c) => c.answeredAt === null,
  );
  if (draft.status === 'NEEDS_CLARIFICATION' || questions) {
    throw new PerceptionError(
      'Prima rispondi alle domande sulla lettura',
      'PERCEPTION_QUESTIONS_OPEN',
      409,
    );
  }
  if (draft.status !== 'READY_FOR_REVIEW') throw closedError(draft.status);
  const blocking = draft.checks.find(
    (c) => c.severity === 'BLOCKING' && !c.acceptedAt && !NOT_READ.includes(c.code),
  );
  if (blocking) {
    throw new PerceptionError(blocking.message, 'PERCEPTION_CHECKS_OPEN', 409);
  }
  return draft;
}

export type DraftFile = { fileName: string; mimeType: string; content: Buffer };

/** The photos of a draft, to attach to the entry; the copies of SPE are deleted at their expiry. */
export async function photosForHandoff(
  db: PrismaLike,
  storage: Pick<StorageService, 'read'>,
  draft: { jobId: string; orgId: string },
  max: number,
): Promise<DraftFile[]> {
  const media = await db.perceptionMedia.findMany({
    where: { jobId: draft.jobId, orgId: draft.orgId, kind: 'IMAGE', deletedAt: null },
    orderBy: { createdAt: 'asc' },
    take: max,
    select: { fileName: true, mimeType: true, storageKey: true },
  });
  return Promise.all(
    media.map(async (m) => ({
      fileName: m.fileName,
      mimeType: m.mimeType,
      content: await storage.read(draft.orgId, m.storageKey!).catch(() => {
        throw new PerceptionError(
          'La foto non si apre più: salva senza la lettura',
          'PERCEPTION_FILE_GONE',
          409,
        );
      }),
    })),
  );
}

type Final = Record<string, string | number | null | undefined>;

/**
 * Closes the draft with what the module registered, inside the transaction that registers it.
 * `final` has the values of the form, under the names of the schema; the others are left alone.
 */
export async function completeDraft(
  tx: PrismaTx,
  actor: HandoffActor,
  input: Input & { target: { type: HandoffTarget; id: string }; final: Final },
): Promise<void> {
  const draft = await draftForHandoff(tx, actor, input);
  const before = draft.data as unknown as Record<string, FieldResult>;
  const after = { ...before };
  const different: string[] = [];
  for (const field of findSchema(draft.schemaId)?.schema.fields ?? []) {
    const raw = input.final[field.name];
    if (raw === undefined) continue;
    const value = raw === null || String(raw).trim() === '' ? null : String(raw).trim();
    const old = before[field.name]?.value ?? null;
    const same =
      value === old ||
      (field.type === 'amount' && value !== null && old !== null && Number(value) === Number(old));
    if (same) continue;
    different.push(field.name);
    after[field.name] = {
      value,
      confidence: null,
      source: 'user',
      evidence: before[field.name]?.evidence ?? [],
    };
  }

  const move = { orgId: actor.orgId, id: draft.id, userId: actor.userId };
  // The first step takes the row: of two saves at the same time the second finds it changed.
  await moveDraftIn(tx, { ...move, to: 'APPROVED' });
  await recordCorrections(
    tx,
    { orgId: actor.orgId, userId: actor.userId, draftId: draft.id },
    before,
    after,
    different,
  );
  const { count } = await tx.perceptionDraft.updateMany({
    where: { id: draft.id, orgId: actor.orgId, version: draft.version },
    data: {
      data: after,
      version: { increment: 1 },
      targetType: input.target.type,
      targetId: input.target.id,
      closedBy: actor.userId,
      closedAt: new Date(),
    },
  });
  if (count !== 1) throw changed();
  await moveDraftIn(tx, { ...move, to: 'HANDOFF_SENT' });
  await moveDraftIn(tx, { ...move, to: 'COMPLETED' });
}
