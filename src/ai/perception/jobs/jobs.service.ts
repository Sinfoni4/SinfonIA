import { createHash } from 'node:crypto';

import { OutboxRepository } from '../../../data/repositories/outbox.repository.js';
import { AuditService } from '../../../data/services/audit.service.js';
import { withTransaction } from '../../../data/transactions/transaction.js';
import { readVoice, type VoiceDeps, type VoiceRead } from '../audio/voice.js';
import { PerceptionError } from '../errors.js';
import { detectMedia, type DetectedMedia } from '../intake/detect.js';
import { checkPhoto } from '../intake/photo-check.js';
import { DEFAULT_SCHEMA_ID, findSchema } from '../schemas/index.js';
import { canMoveDraft, canMoveJob } from '../states.js';
import { qualityView, type PhotoQuality } from '../vision/quality.js';

import { PERCEPTION_JOB_QUEUED, type PerceptionJobPayload } from './events.js';

import type { StorageService } from '../../../data/storage/storage.service.js';
import type { PrismaLike, PrismaTx } from '../../../data/types/prisma.js';
import type { CopyDeps } from '../extract/copied-fields.js';
import type { PhotoReader } from '../vision/photo-reader.js';
import type {
  PerceptionChannel,
  PerceptionDraftStatus,
  PerceptionJobStatus,
  PerceptionMode,
  PrismaClient,
} from '@prisma/client';

/**
 * SPE F1b: perception jobs, from the files that arrive to the draft waiting for a person.
 * F2a: a new job is queued in the outbox in the same transaction, and read by
 * src/ai/perception/jobs/job-processor.ts. The service checks the files (kind from the
 * content, SHA-256, limits), keeps them in the storage of the organization, records the job once
 * per `Idempotency-Key`, and moves jobs and drafts only along src/ai/perception/states.ts, with an
 * audit event for each passage. Logs and audit carry ids, codes and counts, never file contents.
 */

export type PerceptionActor = {
  orgId: string;
  userId: string;
  /** Through a delegation: the organization of the person (F2). */
  actorOrgId?: string;
  /** May see every job of the organization; otherwise only the own ones. */
  readAll: boolean;
  /** The person as authenticated, for the schemas that ask the right of their module (F5b). */
  principal?: unknown;
};

export type IntakeLimits = { maxFiles: number; maxPages: number; maxFileBytes: number };

export type IntakeDeps = {
  storage: StorageService;
  /** The pages of a PDF, counted in the worker thread (never parsed on the request thread). */
  countPdfPages: (content: Buffer) => Promise<number>;
  /** SPE F6a: how well a photo can be read, measured in the worker thread. */
  photos: Pick<PhotoReader, 'measure'>;
  mode: PerceptionMode;
  /** SPE F5b: without them a voice message is not read. */
  voice?: VoiceDeps;
  copy?: CopyDeps;
  now?: () => Date;
};

export type IntakeFile = { fileName: string; content: Buffer };

export type JobInput = {
  channel: PerceptionChannel;
  schemaId?: string;
  capturedAt?: Date;
  screenHints?: Record<string, string>;
  role?: string;
  idempotencyKey?: string;
  files: IntakeFile[];
};

const DEFAULT_RETENTION_DAYS = 30;
const lower = <T extends string>(v: T) => v.toLowerCase();
const sha256 = (content: Buffer) => createHash('sha256').update(content).digest('hex');
const isUniqueViolation = (err: unknown) => (err as { code?: string }).code === 'P2002';

type CheckedFile = IntakeFile &
  DetectedMedia & {
    /** SHA-256 of the file as it was sent. */
    hash: string;
    pages: number | null;
    /** What is kept: of a photo, the copy without position and other metadata (F6a). */
    kept: Buffer;
    quality: PhotoQuality | null;
  };

async function checkFiles(
  files: IntakeFile[],
  limits: IntakeLimits,
  deps: IntakeDeps,
): Promise<CheckedFile[]> {
  if (files.length === 0) {
    throw new PerceptionError('Nessun file da leggere', 'PERCEPTION_NO_FILES');
  }
  if (files.length > limits.maxFiles) {
    throw new PerceptionError(
      `Al massimo ${limits.maxFiles} file per volta`,
      'PERCEPTION_TOO_MANY_FILES',
      413,
    );
  }
  const seen = new Set<string>();
  const checked: CheckedFile[] = [];
  let pages = 0;
  for (const file of files) {
    if (file.content.length === 0 || file.content.length > limits.maxFileBytes) {
      throw new PerceptionError('Un file è vuoto o troppo grande', 'PERCEPTION_FILE_SIZE', 413);
    }
    const media = detectMedia(file.content);
    if (!media) {
      throw new PerceptionError(
        'Tipo di file non accettato: PDF, XML, foto (JPEG, PNG, WebP) o audio',
        'PERCEPTION_UNSUPPORTED_FILE',
        415,
      );
    }
    const hash = sha256(file.content);
    if (seen.has(hash)) {
      throw new PerceptionError(
        'Lo stesso file è stato inviato due volte',
        'PERCEPTION_DUPLICATE_FILE',
      );
    }
    seen.add(hash);
    let filePages: number | null = null;
    if (media.kind === 'PDF') {
      filePages = await deps.countPdfPages(file.content).catch(() => {
        throw new PerceptionError('Il PDF non si apre', 'PERCEPTION_UNREADABLE_PDF', 422);
      });
      pages += filePages;
    } else if (media.kind === 'IMAGE') {
      pages += 1;
    }
    if (pages > limits.maxPages) {
      throw new PerceptionError(
        `Al massimo ${limits.maxPages} pagine per volta`,
        'PERCEPTION_TOO_MANY_PAGES',
        413,
      );
    }
    const photo =
      media.kind === 'IMAGE' ? await checkPhoto(file.content, media.mimeType, deps.photos) : null;
    checked.push({
      ...file,
      ...media,
      hash,
      pages: filePages,
      kept: photo?.clean ?? file.content,
      quality: photo?.quality ?? null,
    });
  }
  return checked;
}

const jobInclude = {
  media: { orderBy: { createdAt: 'asc' as const } },
  drafts: { select: { id: true }, orderBy: { documentIndex: 'asc' as const } },
};

type JobRow = NonNullable<Awaited<ReturnType<typeof findJob>>>;

function findJob(
  db: PrismaLike,
  where: { id: string; orgId: string } | { orgId: string; idempotencyKey: string },
) {
  return db.perceptionJob.findFirst({ where, include: jobInclude });
}

export function jobView(job: JobRow) {
  return {
    id: job.id,
    status: lower(job.status),
    channel: lower(job.channel),
    mode: lower(job.mode),
    schemaId: job.schemaId,
    capturedAt: job.capturedAt.toISOString(),
    createdAt: job.createdAt.toISOString(),
    errorCode: job.errorCode,
    /** The first draft; `draftIds` has one per document found in the files (SPE F2b). */
    draftId: job.drafts[0]?.id ?? null,
    draftIds: job.drafts.map((d) => d.id),
    media: job.media.map((m) => ({
      id: m.id,
      kind: lower(m.kind),
      role: m.role,
      mimeType: m.mimeType,
      fileName: m.fileName,
      byteSize: m.byteSize,
      contentHash: m.contentHash,
      pages: m.pages,
      /** SPE F6a: what to tell the person about a photo, at once; null for the other files. */
      quality: m.quality ? qualityView(m.quality as PhotoQuality) : null,
    })),
  };
}

export type JobView = ReturnType<typeof jobView>;

function sameFiles(job: JobRow, files: CheckedFile[] | IntakeFile[]): boolean {
  const stored = job.media.map((m) => m.contentHash).sort();
  const sent = files.map((f) => ('hash' in f ? f.hash : sha256(f.content))).sort();
  return stored.length === sent.length && stored.every((h, i) => h === sent[i]);
}

/** The same key again: the same job, if the files are the same; otherwise a conflict. */
function replay(
  job: JobRow,
  files: CheckedFile[] | IntakeFile[],
): { job: JobView; replayed: true } {
  if (!sameFiles(job, files)) {
    throw new PerceptionError(
      'Questa chiave di idempotenza è già stata usata con altri file',
      'PERCEPTION_IDEMPOTENCY_CONFLICT',
      409,
    );
  }
  return { job: jobView(job), replayed: true };
}

export async function createJob(
  db: PrismaClient,
  actor: PerceptionActor,
  input: JobInput,
  limits: IntakeLimits,
  deps: IntakeDeps,
): Promise<{ job: JobView; replayed: boolean }> {
  const key = input.idempotencyKey;
  if (key) {
    const existing = await findJob(db, { orgId: actor.orgId, idempotencyKey: key });
    if (existing) return replay(existing, input.files);
  }
  if (input.schemaId && !findSchema(input.schemaId)) {
    throw new PerceptionError('Schema non conosciuto', 'PERCEPTION_UNKNOWN_SCHEMA');
  }
  const options = findSchema(input.schemaId ?? DEFAULT_SCHEMA_ID)?.options;
  await options?.authorize?.(db, actor.principal, input.channel);
  const files = await checkFiles(input.files, limits, deps);
  if (files.filter((f) => f.kind === 'AUDIO').length > 1) {
    throw new PerceptionError('Un solo messaggio vocale per volta', 'PERCEPTION_ONE_VOICE');
  }
  const now = (deps.now ?? (() => new Date()))();
  const settings = await db.perceptionSettings.findUnique({
    where: { orgId: actor.orgId },
    select: { retentionDays: true, asr: true, llm: true },
  });
  const expiresAt = new Date(
    now.getTime() + (settings?.retentionDays ?? DEFAULT_RETENTION_DAYS) * 86_400_000,
  );

  // SPE F5b: the voice message is read now, in memory: it is never stored.
  const voices = new Map<string, VoiceRead>();
  for (const file of files) {
    if (file.kind !== 'AUDIO') continue;
    voices.set(
      file.hash,
      await readVoice(
        db,
        { orgId: actor.orgId, userId: actor.userId, file, copy: options?.voice },
        { mode: deps.mode, settings },
        deps,
      ),
    );
  }

  // The files first: a job never points to a file that is not there.
  const stored: string[] = [];
  const keys = new Map<string, string>();
  const removeStored = () =>
    Promise.allSettled(stored.map((path) => deps.storage.delete(actor.orgId, path)));
  try {
    for (const file of files) {
      if (file.kind === 'AUDIO') continue;
      const saved = await deps.storage.save(actor.orgId, file.fileName, file.kept, file.mimeType);
      stored.push(saved.storagePath);
      keys.set(file.hash, saved.storagePath);
    }
    const jobId = await withTransaction(db, async (tx) => {
      const job = await tx.perceptionJob.create({
        data: {
          orgId: actor.orgId,
          createdBy: actor.userId,
          actorOrgId: actor.actorOrgId ?? null,
          channel: input.channel,
          schemaId: input.schemaId ?? null,
          mode: deps.mode,
          idempotencyKey: key ?? null,
          capturedAt: input.capturedAt ?? now,
          ...(input.screenHints ? { screenHints: input.screenHints } : {}),
          media: {
            // The organization comes from the job (the relation is on job_id and org_id).
            create: files.map((file, i) => {
              const voice = voices.get(file.hash);
              return {
                kind: file.kind,
                role: input.role ?? null,
                mimeType: file.mimeType,
                fileName: file.fileName.slice(0, 200),
                byteSize: file.content.length,
                contentHash: file.hash,
                pages: file.pages,
                storageKey: keys.get(file.hash) ?? null,
                ...(file.quality ? { quality: file.quality } : {}),
                // One after the other: the files are read back in the order they were sent.
                createdAt: new Date(now.getTime() + i),
                ...(voice
                  ? {
                      ...(voice.said ? { said: voice.said } : {}),
                      ...(voice.seconds !== null
                        ? { durationMs: Math.round(voice.seconds * 1000) }
                        : {}),
                    }
                  : { expiresAt }),
              };
            }),
          },
        },
        select: { id: true, media: { select: { id: true, contentHash: true } } },
      });
      const reads = job.media.flatMap((m) => {
        const voice = voices.get(m.contentHash);
        return voice ? [{ mediaId: m.id, voice }] : [];
      });
      if (reads.length) {
        await tx.perceptionRead.createMany({
          data: reads.map(({ mediaId, voice }) => ({
            jobId: job.id,
            mediaId,
            orgId: actor.orgId,
            path: 'audio',
            readBy: voice.readBy,
            reason: voice.reason,
            pages: 0,
            durationMs: voice.durationMs,
            model: voice.model,
          })),
        });
      }
      await new AuditService(tx).logEvent({
        tenantId: actor.orgId,
        userId: actor.userId,
        eventType: 'perception.job.created',
        payload: {
          jobId: job.id,
          channel: input.channel,
          schemaId: input.schemaId ?? null,
          files: files.length,
          kinds: [...new Set(files.map((f) => f.kind))],
          ...(actor.actorOrgId ? { actorOrgId: actor.actorOrgId } : {}),
        },
      });
      await new OutboxRepository(tx).createMessage(
        {
          tenantId: actor.orgId,
          eventType: PERCEPTION_JOB_QUEUED,
          payload: { jobId: job.id } satisfies PerceptionJobPayload,
        },
        tx,
      );
      return job.id;
    });
    const job = await findJob(db, { id: jobId, orgId: actor.orgId });
    return { job: jobView(job!), replayed: false };
  } catch (err: unknown) {
    await removeStored();
    // Two requests with the same key at the same time: the second one finds the first.
    if (key && isUniqueViolation(err)) {
      const existing = await findJob(db, { orgId: actor.orgId, idempotencyKey: key });
      if (existing) return replay(existing, files);
    }
    throw err;
  }
}

export const notFound = (what: string) =>
  new PerceptionError(`${what} non trovato`, 'PERCEPTION_NOT_FOUND', 404);

/** A job of the organization; a person who may not see all of them sees only the own ones. */
export async function getJob(db: PrismaLike, actor: PerceptionActor, id: string): Promise<JobView> {
  const job = await findJob(db, { id, orgId: actor.orgId });
  if (!job || (!actor.readAll && job.createdBy !== actor.userId)) throw notFound('Lavoro');
  return jobView(job);
}

export async function getDraft(db: PrismaLike, actor: PerceptionActor, id: string) {
  const draft = await db.perceptionDraft.findFirst({
    where: { id, orgId: actor.orgId },
    include: {
      job: {
        select: {
          createdBy: true,
          reads: { orderBy: { createdAt: 'asc' } },
          media: {
            where: { kind: 'IMAGE' },
            orderBy: { createdAt: 'asc' },
            select: { id: true, deletedAt: true },
          },
        },
      },
      checks: { orderBy: { createdAt: 'asc' } },
    },
  });
  if (!draft || (!actor.readAll && draft.job.createdBy !== actor.userId)) {
    throw notFound('Bozza');
  }
  return {
    id: draft.id,
    jobId: draft.jobId,
    documentIndex: draft.documentIndex,
    orgId: draft.orgId,
    schemaId: draft.schemaId,
    schemaVersion: draft.schemaVersion,
    reads: draft.job.reads.map((r) => ({
      mediaId: r.mediaId,
      path: r.path,
      readBy: r.readBy,
      reason: r.reason,
      pages: r.pages,
      durationMs: r.durationMs,
      ...(r.costEur !== null ? { costEur: r.costEur.toString() } : {}),
      ...(r.model ? { model: r.model } : {}),
    })),
    data: draft.data as Record<string, unknown>,
    checks: draft.checks.map((c) => ({
      code: c.code,
      severity: c.severity,
      message: c.message,
      ref: c.ref,
      acceptable: c.acceptable,
      accepted: c.acceptedReason ? { reason: c.acceptedReason } : null,
    })),
    clarifications: draft.clarifications as unknown[],
    conflicts: draft.conflicts as unknown[],
    reviewPolicy: lower(draft.reviewPolicy),
    status: lower(draft.status),
    version: draft.version,
    photos: draft.job.media.map((m) => ({ id: m.id, available: m.deletedAt === null })),
    target:
      draft.targetType && draft.targetId ? { type: draft.targetType, id: draft.targetId } : null,
  };
}

export type DraftView = Awaited<ReturnType<typeof getDraft>>;

// --- passages of state -----------------------------------------------------------------------------

type Move<S extends string> = { orgId: string; id: string; to: S; userId: string | null };

const invalid = (what: string, from: string, to: string) =>
  new PerceptionError(
    `${what}: da ${lower(from)} a ${lower(to)} non è ammesso`,
    'PERCEPTION_INVALID_TRANSITION',
    409,
  );
export const changed = () =>
  new PerceptionError(
    'Lo stato è cambiato nel frattempo: riprova',
    'PERCEPTION_STATE_CHANGED',
    409,
  );

async function audit(tx: PrismaTx, m: Move<string>, eventType: string, payload: object) {
  await new AuditService(tx).logEvent({ tenantId: m.orgId, userId: m.userId, eventType, payload });
}

/** Moves a job one step (only from the state it is in now), with an audit event. */
export async function moveJob(
  db: PrismaClient,
  m: Move<PerceptionJobStatus> & { errorCode?: string | null },
): Promise<void> {
  await withTransaction(db, async (tx) => {
    const job = await tx.perceptionJob.findFirst({
      where: { id: m.id, orgId: m.orgId },
      select: { status: true },
    });
    if (!job) throw notFound('Lavoro');
    if (!canMoveJob(job.status, m.to)) throw invalid('Lavoro', job.status, m.to);
    const { count } = await tx.perceptionJob.updateMany({
      where: { id: m.id, orgId: m.orgId, status: job.status },
      data: {
        status: m.to,
        ...(m.errorCode !== undefined ? { errorCode: m.errorCode } : {}),
      },
    });
    if (count !== 1) throw changed();
    await audit(tx, m, 'perception.job.status', { jobId: m.id, from: job.status, to: m.to });
  });
}

/** Moves a draft one step (only from the state it is in now), with an audit event. */
export async function moveDraft(db: PrismaClient, m: Move<PerceptionDraftStatus>): Promise<void> {
  await withTransaction(db, (tx) => moveDraftIn(tx, m));
}

/** The same, inside a transaction that does more (SPE F8a). */
export async function moveDraftIn(tx: PrismaTx, m: Move<PerceptionDraftStatus>): Promise<void> {
  const draft = await tx.perceptionDraft.findFirst({
    where: { id: m.id, orgId: m.orgId },
    select: { status: true },
  });
  if (!draft) throw notFound('Bozza');
  if (!canMoveDraft(draft.status, m.to)) throw invalid('Bozza', draft.status, m.to);
  const { count } = await tx.perceptionDraft.updateMany({
    where: { id: m.id, orgId: m.orgId, status: draft.status },
    data: { status: m.to },
  });
  if (count !== 1) throw changed();
  await audit(tx, m, 'perception.draft.status', { draftId: m.id, from: draft.status, to: m.to });
}
