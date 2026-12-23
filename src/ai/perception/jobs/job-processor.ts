import { recordUsage } from '../../../core/usage/usage.service.js';
import { AuditService } from '../../../data/services/audit.service.js';
import { withTransaction } from '../../../data/transactions/transaction.js';
import { readMedia, type MediaRead, type RouterReaders } from '../documents/router.js';
import {
  checksOf,
  DEFAULT_SCHEMA_ID,
  findSchema,
  suppliersOf,
  type DocumentText,
  type FieldResult,
} from '../schemas/index.js';
import { canMoveDraft, canMoveJob, DRAFT_INITIAL } from '../states.js';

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

const errorCode = (err: unknown) => (err instanceof JobReadError ? err.code : 'read_failed');

const READ_NOT_AVAILABLE: Record<string, string> = {
  xml: 'Il file non è una fattura elettronica che si può leggere: controllalo o inserisci i dati a mano',
  audio: 'La lettura dei messaggi vocali arriva in una fase successiva',
};

function readChecks(reads: Array<{ mediaId: string; read: MediaRead }>): CheckResult[] {
  const checks: CheckResult[] = [];
  for (const { mediaId, read } of reads) {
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
  const text = reads.some((r) => r.read.pageTexts.some((p) => p.trim() !== ''));
  if (reads.some((r) => r.read.available) && !text) {
    checks.push({
      code: 'NO_TEXT',
      severity: 'BLOCKING',
      message: 'Nessun testo letto: il documento è vuoto o illeggibile',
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

export async function processJob(
  db: PrismaClient,
  message: { tenantId: string; payload: unknown; attempts: number },
  deps: ProcessorDeps,
): Promise<void> {
  const orgId = message.tenantId;
  const { jobId } = message.payload as PerceptionJobPayload;
  const job = await db.perceptionJob.findFirst({
    where: { id: jobId, orgId },
    include: { media: { orderBy: { createdAt: 'asc' } } },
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
      select: { ocr: true },
    });
    const ctx = { mode: job.mode, orgCloudOcr: settings?.ocr ?? true };

    const reads: Array<{ mediaId: string; read: MediaRead }> = [];
    for (const media of job.media) {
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
      });
    }

    const docs: DocumentText[] = reads
      .filter((r) => r.read.available)
      .map((r) => ({
        mediaId: r.mediaId,
        readBy: r.read.readBy,
        pages: r.read.pageTexts,
        ...(r.read.invoices ? { invoices: r.read.invoices } : {}),
      }));
    const { schema, extract } = registered;
    // The suppliers of the domain catalogs among the VAT numbers of the text (SPE F2b).
    const vatNumbers = [
      ...new Set(
        docs.flatMap((d) =>
          [...d.pages.join('\n').matchAll(/\b(?:IT)?(\d{11})\b/gi)].map((m) => m[1]),
        ),
      ),
    ];
    const suppliers = await suppliersOf(db, vatNumbers);
    const documents = extract(docs, schema, { suppliers });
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
        data: reads.map(({ mediaId, read }) => ({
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
        await stepDraft(tx, draft, DRAFT_INITIAL, 'VALIDATING');
        await stepDraft(tx, draft, 'VALIDATING', 'READY_FOR_REVIEW');
      }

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
  }
}
