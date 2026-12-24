import { Prisma } from '@prisma/client';

import { recordUsage } from '../../../core/usage/usage.service.js';
import { AuditService } from '../../../data/services/audit.service.js';
import { withTransaction } from '../../../data/transactions/transaction.js';
import { copyBlocked } from '../audio/voice.js';
import { readMedia, type MediaRead, type RouterReaders } from '../documents/router.js';
import { copyFields, type CopiedValue, type CopyDeps } from '../extract/copied-fields.js';
import {
  checksOf,
  DEFAULT_SCHEMA_ID,
  findSchema,
  suppliersOf,
  type DocumentText,
  type FieldResult,
  type LabelCopy,
} from '../schemas/index.js';
import { canMoveDraft, canMoveJob, DRAFT_INITIAL } from '../states.js';
import { PHOTO_ADVICE, type PhotoQuality } from '../vision/quality.js';

import { moveJob } from './jobs.service.js';

import type { PerceptionJobPayload } from './events.js';
import type { StorageService } from '../../../data/storage/storage.service.js';
import type { PrismaTx } from '../../../data/types/prisma.js';
import type { CheckResult } from '../drafts/contracts.js';
import type { PerceptionDraftStatus, PrismaClient } from '@prisma/client';

/**
 * SPE F2a: a queued job becomes a draft (ADR-004: through the outbox, never on the thread of the
 * HTTP request). The job goes QUEUED → PROCESSING; each file is read by the router (src/ai/
 * perception/documents/router.ts); then, in one transaction, the reads, the pages billed by the
 * cloud OCR (OCR_PAGES, ADR-010), the draft with its evidence and checks, and READ. The draft
 * goes on to READY_FOR_REVIEW: in F2 every draft waits for a person (ADR-009).
 * A failure goes back to QUEUED and is retried by the outbox; after the last attempt the job is
 * FAILED with a code. Logs, audit and codes never carry the content of a file.
 */

export type ProcessorDeps = {
  storage: Pick<StorageService, 'read'>;
  readers: RouterReaders;
  /** SPE F5b: the model that copies the fields of a label; without it only the fixed rules. */
  copy?: CopyDeps;
  /** Attempts in the background, at most the outbox's own limit. */
  maxAttempts: number;
};

/** A failure with a code that may be stored on the job. */
export class JobReadError extends Error {
  constructor(readonly code: string) {
    super(`Perception job failed: ${code}`);
    this.name = 'JobReadError';
  }
}

const MAX_LABEL_TEXT = 4_000;

const errorCode = (err: unknown) => (err instanceof JobReadError ? err.code : 'read_failed');

const READ_NOT_AVAILABLE: Record<string, string> = {
  xml: 'Il file non è una fattura elettronica che si può leggere: controllalo o inserisci i dati a mano',
  audio: 'La lettura dei messaggi vocali non è attiva: scrivi i dati',
};

type Read = {
  mediaId: string;
  read: MediaRead;
  /** SPE F5b: a voice message, read and recorded when it arrived: the pieces kept from it. */
  voice?: CopiedValue[];
  /** SPE F6a: how well a photo can be read, measured when it arrived. */
  quality?: PhotoQuality;
};

/** The voice message of a job: read on arrival (audio/voice.ts), here only what was kept of it. */
function voiceOf(
  media: { said: Prisma.JsonValue | null },
  readBy: string | undefined,
): Omit<Read, 'mediaId'> {
  const available = readBy === 'voxtral';
  return {
    read: {
      path: 'audio',
      readBy: available ? 'voxtral' : 'none',
      reason: 'audio_read_on_arrival',
      pages: 0,
      durationMs: 0,
      model: null,
      pageTexts: [],
      available,
      cloudPages: 0,
    },
    voice: Array.isArray(media.said) ? (media.said as unknown as CopiedValue[]) : [],
  };
}

/** The fields of a label: the fixed rules first, then the model where it may be used. */
async function labelFields(
  text: string,
  label: LabelCopy,
  who: { tenantId: string; userId: string },
  copy: CopyDeps | null,
): Promise<CopiedValue[]> {
  const values = new Map((label.read?.(text) ?? []).map((v) => [v.field, v]));
  if (copy && text.trim()) {
    const copied = await copyFields(copy, {
      ...who,
      fields: label.fields,
      text: text.trim().slice(0, MAX_LABEL_TEXT),
      what: label.what,
      ...(label.rule ? { rule: label.rule } : {}),
      action: 'perception_label',
    });
    for (const v of copied?.values ?? []) if (!values.has(v.field)) values.set(v.field, v);
  }
  return [...values.values()];
}

function readChecks(reads: Read[]): CheckResult[] {
  const checks: CheckResult[] = [];
  for (const { mediaId, read, quality } of reads) {
    if (quality?.issues.length) {
      checks.push({
        code: 'PHOTO_QUALITY',
        severity: 'WARNING',
        message: quality.issues.map((issue) => PHOTO_ADVICE[issue]).join('. '),
        ref: `media:${mediaId}`,
        acceptable: true,
        accepted: null,
      });
    }
    if (!read.available) {
      checks.push({
        code: 'READ_NOT_AVAILABLE',
        severity: 'BLOCKING',
        message: READ_NOT_AVAILABLE[read.path] ?? 'Questo file non si può ancora leggere',
        ref: `media:${mediaId}`,
        acceptable: false,
        accepted: null,
      });
    }
  }
  const text = reads.some(
    (r) => r.read.pageTexts.some((p) => p.trim() !== '') || (r.voice?.length ?? 0) > 0,
  );
  if (reads.some((r) => r.read.available) && !text) {
    checks.push({
      code: 'NO_TEXT',
      severity: 'BLOCKING',
      message: reads.some((r) => r.voice)
        ? 'Nel messaggio vocale non ho riconosciuto nessun dato'
        : 'Nessun testo letto: il documento è vuoto o illeggibile',
      ref: null,
      acceptable: false,
      accepted: null,
    });
  }
  return checks;
}

/** Moves the draft one step inside the transaction (the trigger checks it too). */
async function stepDraft(
  tx: PrismaTx,
  draft: { id: string; orgId: string },
  from: PerceptionDraftStatus,
  to: PerceptionDraftStatus,
) {
  if (!canMoveDraft(from, to)) throw new JobReadError('draft_transition');
  const { count } = await tx.perceptionDraft.updateMany({
    where: { id: draft.id, orgId: draft.orgId, status: from },
    data: { status: to },
  });
  if (count !== 1) throw new JobReadError('draft_changed');
  await new AuditService(tx).logEvent({
    tenantId: draft.orgId,
    userId: null,
    eventType: 'perception.draft.status',
    payload: { draftId: draft.id, from, to },
  });
}

async function forgetSaid(db: PrismaTx | PrismaClient, orgId: string, jobId: string) {
  await db.perceptionMedia.updateMany({
    where: { jobId, orgId, kind: 'AUDIO' },
    data: { said: Prisma.DbNull },
  });
}

export async function processJob(
  db: PrismaClient,
  message: { tenantId: string; payload: unknown; attempts: number },
  deps: ProcessorDeps,
): Promise<void> {
  const orgId = message.tenantId;
  const { jobId } = message.payload as PerceptionJobPayload;
  const job = await db.perceptionJob.findFirst({
    where: { id: jobId, orgId },
    include: {
      media: { orderBy: { createdAt: 'asc' }, include: { reads: { select: { readBy: true } } } },
    },
  });
  // Done already, or never there: a repeated delivery does nothing twice. PROCESSING is a read cut
  // short (a restart): nothing of it was written, so it is read again.
  if (!job || (job.status !== 'QUEUED' && job.status !== 'PROCESSING')) return;
  if (job.status === 'QUEUED') {
    await moveJob(db, { orgId, id: jobId, to: 'PROCESSING', userId: null });
  }

  try {
    const registered = findSchema(job.schemaId ?? DEFAULT_SCHEMA_ID);
    if (!registered) throw new JobReadError('schema_unknown');
    const settings = await db.perceptionSettings.findUnique({
      where: { orgId },
      select: { ocr: true, llm: true },
    });
    const ctx = { mode: job.mode, orgCloudOcr: settings?.ocr ?? true };

    const reads: Read[] = [];
    for (const media of job.media) {
      if (media.kind === 'AUDIO') {
        reads.push({ mediaId: media.id, ...voiceOf(media, media.reads[0]?.readBy) });
        continue;
      }
      if (!media.storageKey) throw new JobReadError('media_missing');
      const content = await deps.storage.read(orgId, media.storageKey).catch(() => {
        throw new JobReadError('media_missing');
      });
      reads.push({
        mediaId: media.id,
        read: await readMedia(
          { kind: media.kind, mimeType: media.mimeType, content },
          ctx,
          deps.readers,
        ),
        ...(media.quality ? { quality: media.quality as PhotoQuality } : {}),
      });
    }

    const docs: DocumentText[] = reads
      .filter((r) => r.read.available)
      .map((r) => ({
        mediaId: r.mediaId,
        readBy: r.read.readBy,
        pages: r.read.pageTexts,
        ...(r.read.invoices ? { invoices: r.read.invoices } : {}),
        ...(r.read.codes ? { codes: r.read.codes } : {}),
        ...(r.voice ? { copied: { from: 'voice' as const, values: r.voice } } : {}),
      }));
    const { schema, extract, options } = registered;
    const photos = new Set(reads.filter((r) => r.read.path === 'photo').map((r) => r.mediaId));
    if (options.label && docs.some((d) => photos.has(d.mediaId))) {
      const ctx = { mode: job.mode, llm: settings?.llm ?? false };
      const blocked = await copyBlocked(db, orgId, ctx, deps.copy);
      for (const doc of docs) {
        if (!photos.has(doc.mediaId)) continue;
        const values = await labelFields(
          doc.pages.join('\n'),
          options.label,
          { tenantId: orgId, userId: job.createdBy ?? '' },
          blocked || !job.createdBy ? null : deps.copy!,
        );
        doc.copied = { from: 'label', values };
      }
    }
    // The suppliers of the domain catalogs among the VAT numbers of the text (SPE F2b).
    const vatNumbers = [
      ...new Set(
        docs.flatMap((d) =>
          [...d.pages.join('\n').matchAll(/\b(?:IT)?(\d{11})\b/gi)].map((m) => m[1]),
        ),
      ),
    ];
    const suppliers = await suppliersOf(db, vatNumbers);
    const domain = await options.load?.(db, { orgId, docs });
    const documents = extract(docs, schema, { suppliers, capturedAt: job.capturedAt, domain });
    if (documents.length === 0) throw new JobReadError('no_document');
    const fileChecks = readChecks(reads);
    const drafts = documents.map((doc, documentIndex) => ({
      doc,
      documentIndex,
      checks: [
        ...fileChecks,
        ...doc.checks,
        ...checksOf(schema.id).flatMap((domain) => domain(doc)),
      ],
    }));

    await withTransaction(db, async (tx) => {
      await tx.perceptionRead.createMany({
        // A voice message has its read since it arrived.
        data: reads
          .filter((r) => !r.voice)
          .map(({ mediaId, read }) => ({
            jobId,
            mediaId,
            orgId,
            path: read.path,
            readBy: read.readBy,
            reason: read.reason.slice(0, 200),
            pages: read.pages,
            durationMs: read.durationMs,
            model: read.model,
          })),
      });
      await recordUsage(
        tx,
        reads.map(({ mediaId, read }) => ({
          key: `perception.ocr.pages:${mediaId}`,
          tenantId: orgId,
          kind: 'OCR_PAGES' as const,
          quantity: read.cloudPages,
          actorOrgId: job.actorOrgId,
          userId: job.createdBy,
        })),
      );
      for (const { doc, documentIndex, checks } of drafts) {
        const draft = await tx.perceptionDraft.create({
          data: {
            jobId,
            orgId,
            documentIndex,
            schemaId: schema.id,
            schemaVersion: schema.version,
            data: doc.lines ? { ...doc.data, lines: doc.lines } : doc.data,
            ...(doc.conflicts?.length ? { conflicts: doc.conflicts as Prisma.InputJsonValue } : {}),
            ...(doc.clarifications?.length ? { clarifications: doc.clarifications } : {}),
            reviewPolicy: schema.reviewPolicy === 'on_issues' ? 'ON_ISSUES' : 'ALWAYS',
            status: DRAFT_INITIAL,
          },
          select: { id: true, orgId: true },
        });
        const fields: Array<[string, FieldResult]> = [
          ...Object.entries(doc.data),
          ...(doc.lines ?? []).flatMap((line, i) =>
            Object.entries(line).map(([name, value]): [string, FieldResult] => [
              `lines.${i + 1}.${name}`,
              value,
            ]),
          ),
        ];
        const evidence = fields.flatMap(([field, value]) =>
          value.evidence.map((e) => ({
            draftId: draft.id,
            orgId,
            field,
            mediaId: e.mediaId,
            page: e.page ?? null,
            line: e.line ?? null,
            ...(e.box ? { box: e.box } : {}),
            text: e.text ?? null,
          })),
        );
        if (evidence.length) await tx.perceptionEvidence.createMany({ data: evidence });
        if (checks.length) {
          await tx.perceptionCheck.createMany({
            data: checks.map((c) => ({
              draftId: draft.id,
              orgId,
              code: c.code,
              severity: c.severity,
              message: c.message,
              ref: c.ref,
              acceptable: c.acceptable,
            })),
          });
        }
        await new AuditService(tx).logEvent({
          tenantId: orgId,
          userId: null,
          eventType: 'perception.draft.created',
          payload: {
            jobId,
            draftId: draft.id,
            documentIndex,
            documents: drafts.length,
            schemaId: schema.id,
            ...(doc.meta ? { layoutId: doc.meta.layoutId } : {}),
            lines: doc.lines?.length ?? 0,
            checks: checks.length,
            blocking: checks.filter((c) => c.severity === 'BLOCKING').length,
          },
        });
        if (doc.clarifications?.length) {
          // Something to ask before a person can review it (SPE F5b).
          await stepDraft(tx, draft, DRAFT_INITIAL, 'NEEDS_CLARIFICATION');
        } else {
          await stepDraft(tx, draft, DRAFT_INITIAL, 'VALIDATING');
          await stepDraft(tx, draft, 'VALIDATING', 'READY_FOR_REVIEW');
        }
      }
      // What was said stays only as evidence of the fields that used it.
      await forgetSaid(tx, orgId, jobId);

      if (!canMoveJob('PROCESSING', 'READ')) throw new JobReadError('job_transition');
      const { count } = await tx.perceptionJob.updateMany({
        where: { id: jobId, orgId, status: 'PROCESSING' },
        data: { status: 'READ', errorCode: null },
      });
      if (count !== 1) throw new JobReadError('job_changed');
      await new AuditService(tx).logEvent({
        tenantId: orgId,
        userId: null,
        eventType: 'perception.job.status',
        payload: {
          jobId,
          from: 'PROCESSING',
          to: 'READ',
          reads: reads.map((r) => ({ path: r.read.path, readBy: r.read.readBy })),
        },
      });
    });
  } catch (err: unknown) {
    const last = message.attempts >= deps.maxAttempts;
    await moveJob(db, {
      orgId,
      id: jobId,
      to: last ? 'FAILED' : 'QUEUED',
      userId: null,
      errorCode: last ? errorCode(err) : null,
    });
    if (!last) throw err;
    await forgetSaid(db, orgId, jobId);
  }
}
