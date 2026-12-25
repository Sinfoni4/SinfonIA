import { z } from 'zod';

/**
 * SPE F1a: the contracts of the perception engine (prompt SPE v2 §5, ARCHITECTURE.md). Jobs, media,
 * reads, fields with their evidence, checks and drafts, as Zod schemas shared by the HTTP API v1
 * and the in-process facade. Not used by any route yet: F1b adds the tables and the API.
 *
 * Rules carried by the types:
 * - a field not said, not visible or not readable is `null`, never invented;
 * - every value says where it comes from (`source`) and shows its evidence;
 * - amounts and quantities are decimal strings, never floats; dates are ISO.
 */

const IsoDateTime = z.iso.datetime({ offset: true });

export const PERCEPTION_CHANNELS = [
  'web',
  'tma',
  'telegram_bot',
  'whatsapp',
  'email',
  'api',
] as const;
export const PerceptionChannel = z.enum(PERCEPTION_CHANNELS);

/** ADR-008: `local_only` on staging until the agreement with Mistral is in force. */
export const PERCEPTION_MODES = ['local_only', 'cloud_eu', 'self_hosted'] as const;
export const PerceptionMode = z.enum(PERCEPTION_MODES);

export const MEDIA_KINDS = ['pdf', 'xml', 'image', 'audio'] as const;
export const MediaKind = z.enum(MEDIA_KINDS);

export const MEDIA_ROLES = [
  'invoice',
  'document',
  'product_label',
  'machine_plate',
  'receipt',
  'environment',
  'site',
  'dictation',
] as const;
export const MediaRole = z.enum(MEDIA_ROLES);

export const Sha256 = z.string().regex(/^[0-9a-f]{64}$/, 'SHA-256 in esadecimale');

export const MediaRef = z
  .object({
    id: z.string().min(1),
    kind: MediaKind,
    role: MediaRole.optional(),
    contentHash: Sha256,
    pages: z.number().int().positive().optional(),
    /** Audio: seconds, as given by the channel or measured. */
    seconds: z.number().nonnegative().optional(),
    /** Null for a voice message: the audio is never stored (SPE F5b). */
    storageKey: z.string().min(1).nullable(),
  })
  .strict()
  .refine((m) => (m.kind === 'audio') === (m.storageKey === null), {
    message: 'Solo un vocale non ha il file salvato',
    path: ['storageKey'],
  });
export type MediaRef = z.infer<typeof MediaRef>;

/** Generalizes `format` / `readBy` of the excise invoices (ADR-007: the reason is always kept). */
export const READ_PATHS = ['xml', 'pdf_text', 'pdf_image', 'photo', 'audio'] as const;
export const READ_ENGINES = [
  'xml',
  'text',
  'mistral_ocr',
  'tesseract',
  'sidecar_ocr',
  'voxtral',
  'sidecar_asr',
  'vlm',
] as const;
export const ReadTrace = z
  .object({
    mediaId: z.string().min(1),
    path: z.enum(READ_PATHS),
    readBy: z.enum(READ_ENGINES),
    /** Why this path: e.g. `text_layer_chars=37<200`, `cloud_ocr_disabled_org`. */
    reason: z.string().min(1).max(200),
    pages: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative(),
    costEur: z
      .string()
      .regex(/^\d+(\.\d+)?$/)
      .optional(),
    model: z.string().min(1).optional(),
  })
  .strict();
export type ReadTrace = z.infer<typeof ReadTrace>;

/** Where a value was seen: a page and line of a document, a box on a photo, a stretch of audio. */
export const Evidence = z
  .object({
    mediaId: z.string().min(1),
    page: z.number().int().positive().optional(),
    line: z.number().int().positive().optional(),
    /** Box on the page or photo, as fractions of its width and height (0–1). */
    box: z
      .object({
        x: z.number().min(0).max(1),
        y: z.number().min(0).max(1),
        width: z.number().min(0).max(1),
        height: z.number().min(0).max(1),
      })
      .strict()
      .optional(),
    audio: z
      .object({ fromMs: z.number().int().nonnegative(), toMs: z.number().int().nonnegative() })
      .strict()
      .refine((a) => a.toMs >= a.fromMs, 'Intervallo audio rovesciato')
      .optional(),
    /** The text the value was read from, as on the source; at most 300 characters (as today). */
    text: z.string().max(300).optional(),
  })
  .strict();
export type Evidence = z.infer<typeof Evidence>;

export const FIELD_SOURCES = [
  'xml',
  'layout_rule',
  'ocr_rule',
  'llm_copy',
  'catalog',
  'barcode',
  'audio',
  'captured_at',
  'user',
] as const;

export const Resolution = z
  .object({
    status: z.enum(['matched', 'ambiguous', 'not_found']),
    ref: z.string().min(1).optional(),
    candidates: z.array(z.string().min(1)).max(10).optional(),
    catalogVersion: z.string().min(1).optional(),
  })
  .strict();

/** A field of a draft: its value (or null), where it comes from and the evidence for it. */
export function fieldValue<T extends z.ZodType>(value: T) {
  return z
    .object({
      value: value.nullable(),
      confidence: z.number().min(0).max(1).nullable(),
      source: z.enum(FIELD_SOURCES),
      evidence: z.array(Evidence),
      resolution: Resolution.optional(),
    })
    .strict()
    .refine(
      (f: { value?: unknown; source: string; evidence: unknown[] }) =>
        f.value === null || f.value === undefined || f.source === 'user' || f.evidence.length > 0,
      { message: 'Un valore letto deve avere almeno una evidenza', path: ['evidence'] },
    );
}

/** The same ideas as the checks of the excise invoices: a code, blocking or warning, acceptable. */
export const CheckResult = z
  .object({
    code: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
    severity: z.enum(['BLOCKING', 'WARNING']),
    message: z.string().min(1),
    /** The field, line or block it is about; part of the key of an acceptance. */
    ref: z.string().min(1).nullable(),
    acceptable: z.boolean(),
    accepted: z
      .object({ reason: z.string().min(1) })
      .strict()
      .nullable(),
  })
  .strict();
export type CheckResult = z.infer<typeof CheckResult>;

export const Clarification = z
  .object({
    id: z.string().min(1),
    field: z.string().min(1),
    question: z.string().min(1),
    options: z.array(z.string().min(1)).max(5).default([]),
    answeredAt: IsoDateTime.nullable(),
  })
  .strict();
export type Clarification = z.infer<typeof Clarification>;

export const Conflict = z
  .object({
    field: z.string().min(1),
    values: z
      .array(z.object({ value: z.unknown(), source: z.enum(FIELD_SOURCES) }).strict())
      .min(2),
  })
  .strict();
export type Conflict = z.infer<typeof Conflict>;

export const JOB_STATUSES = ['queued', 'processing', 'read', 'failed', 'expired'] as const;
export const JobStatus = z.enum(JOB_STATUSES);

export const DRAFT_STATUSES = [
  'extracted',
  'needs_clarification',
  'validating',
  'ready_for_review',
  'auto_approved',
  'approved',
  'handoff_sent',
  'completed',
  'domain_rejected',
  'rejected',
  'expired',
] as const;
export const DraftStatus = z.enum(DRAFT_STATUSES);

/** ADR-009: `on_issues` only for deterministic sources with no blocking check open. */
export const ReviewPolicy = z.enum(['always', 'on_issues']);

export const PerceptionJob = z
  .object({
    id: z.string().min(1),
    orgId: z.string().min(1),
    createdBy: z.string().min(1),
    channel: PerceptionChannel,
    schemaId: z
      .string()
      .regex(/^[a-z]+(\.[a-z_]+)+\.v\d+$/, 'Schema come «dominio.nome.v1»')
      .optional(),
    draftId: z.string().min(1).optional(),
    media: z.array(MediaRef).min(1),
    capturedAt: IsoDateTime,
    screenHints: z.record(z.string(), z.string().max(200)).optional(),
    status: JobStatus,
    mode: PerceptionMode,
  })
  .strict();
export type PerceptionJob = z.infer<typeof PerceptionJob>;

export const Draft = z
  .object({
    id: z.string().min(1),
    jobId: z.string().min(1),
    /** Which document of the files it is, from 0 (SPE F2b). */
    documentIndex: z.number().int().nonnegative().optional(),
    orgId: z.string().min(1),
    schemaId: z.string().min(1),
    schemaVersion: z.string().min(1),
    reads: z.array(ReadTrace),
    /** As the schema says; each field is a `fieldValue`, checked against the schema of the module. */
    data: z.record(z.string(), z.unknown()),
    checks: z.array(CheckResult),
    clarifications: z.array(Clarification),
    conflicts: z.array(Conflict),
    reviewPolicy: ReviewPolicy,
    status: DraftStatus,
    /** SPE F8a: sent back with every change; another number means someone changed it meanwhile. */
    version: z.number().int().nonnegative().optional(),
    /** SPE F8a: the photos to show beside the fields; `available` is false once deleted. */
    photos: z
      .array(z.object({ id: z.string().min(1), available: z.boolean() }).strict())
      .optional(),
    /** SPE F8a: what the module registered from it. */
    target: z
      .object({ type: z.string().min(1), id: z.string().min(1) })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();
export type Draft = z.infer<typeof Draft>;
