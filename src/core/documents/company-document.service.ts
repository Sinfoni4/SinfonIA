import { createHash } from 'node:crypto';

import { defaultDocumentOcrService } from '../../ai/ocr/document-ocr.service.js';
import { detectFileKind, type DetectedFileKind } from '../../ai/ocr/text-extraction.js';
import { detectMedia } from '../../ai/perception/intake/detect.js';
import { NotFoundError } from '../../data/errors/errors.js';
import { OutboxRepository } from '../../data/repositories/outbox.repository.js';
import { personPracticesWhere } from '../../data/repositories/practice.repository.js';
import { AuditService } from '../../data/services/audit.service.js';
import { defaultStorageService } from '../../data/storage/storage.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import {
  documentCategoriesOf,
  documentCategoryLabel,
  SECTOR_FEATURE_IDS,
  sectorFeature,
  hasRegister,
  sectorFeatureApplies,
  suggestDocumentCategory,
  type DocumentCategory,
} from '../../modules/registry.js';
import { csvCell } from '../../shared/csv.js';
import { readImageMeta, type ImageMeta } from '../../shared/exif.js';
import { recordConsultation } from '../audit/consultation.js';
import {
  authorize,
  PermissionDeniedError,
  type Grant,
  type Principal,
} from '../authz/authorization.service.js';
import { daysUntil, parseIsoDate, toIsoDate, todayInRome } from '../compliance/compliance.dates.js';
import { syncDocumentDeadline } from '../compliance/linked-deadlines.js';
import { AttachmentRejectedError } from '../errors/attachment.errors.js';
import {
  checkValidation,
  readValues,
  type FieldValue,
  type ValidatedData,
} from '../practice/attachment-validation.js';
import { readPracticePayload } from '../practice/practice.payload.js';
import { personLabel } from '../sector/sector-records.service.js';
import { attachmentUsage, recordUsage } from '../usage/usage.service.js';

import { photoView, type PhotoPlaces, type PhotoView } from './photo-check.js';

import type { DocumentOcrService } from '../../ai/ocr/document-ocr.service.js';
import type { DocumentOcrResult } from '../../ai/ocr/ocr.types.js';
import type { StorageService } from '../../data/storage/storage.service.js';
import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';
import type { Permission } from '../authz/permissions.js';
import type {
  DocumentVerification,
  DocumentVisibility,
  OcrStatus,
  Prisma,
  PrismaClient,
} from '@prisma/client';

/**
 * Fase 2A: the archive of the documents of a company, with or without a practice.
 *
 * - A file is read on upload (OCR): the reader proposes a category, dates and data; nothing it
 *   reads is official until a person checks the document (`verification`). A failed read is
 *   tried again in the background, as for the files of the practices.
 * - A new file of the same document is a new version; the earlier ones stay downloadable, and the
 *   document goes back to be checked.
 * - A document is archived with its reason, never deleted: retention rules are still to be
 *   decided, so `retainUntil` only informs.
 * - Who sees what: staff the whole archive, members only what they uploaded; a document visible
 *   only to administrators needs `document.confidential` (never members, operators, delegates).
 *   Through a delegation the route checked the operation first; the delegate sees the documents
 *   visible to the organization, never its people.
 * - The audit records who did what and which fields changed, never their values.
 */

export class CompanyDocumentError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404 | 409 = 400,
    readonly code = 'DOCUMENT_INVALID',
  ) {
    super(message);
    this.name = 'CompanyDocumentError';
  }
}

/**
 * The same file is already in the archive or in a practice the person can see. Kept again only
 * after the person confirms (`allowDuplicate`).
 */
export class DuplicateDocumentError extends Error {
  readonly code = 'DUPLICATE_DOCUMENT';
  readonly statusCode = 409;

  constructor(
    readonly duplicate: {
      where: 'archive' | 'practice';
      id: string;
      title: string;
      uploadedAt: Date;
    },
  ) {
    const day = duplicate.uploadedAt.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' });
    super(
      duplicate.where === 'archive'
        ? `Questo file è già nell'archivio dal ${day}: «${duplicate.title}».`
        : `Questo file è già stato caricato il ${day} nella pratica «${duplicate.title}».`,
    );
    this.name = 'DuplicateDocumentError';
  }
}

/** Who works on the archive: a person of the organization, or a delegate through a delegation. */
export type DocumentActor =
  | { kind: 'member'; principal: Principal }
  | {
      kind: 'delegate';
      /** The organization that gave the delegation: whose archive it is. */
      grantorOrgId: string;
      userId: string;
      /** The organization the delegate works for. */
      actorOrgId: string;
    };

export type DocumentPerson = { id: string; label: string };

export type DocumentFileView = {
  version: number;
  fileName: string;
  mimeType: string;
  fileSize: number;
  ocrStatus: OcrStatus;
  /** Mean confidence of the OCR, 0-100; null when not read with OCR. */
  confidence: number | null;
  createdAt: string;
  /** Fase 5F-1: what the metadata of a photo tell; null for other files. */
  photo: PhotoView | null;
};

export type DocumentView = {
  id: string;
  title: string;
  category: string;
  categoryLabel: string;
  documentDate: string | null;
  expiresOn: string | null;
  /** Days to the expiry (negative: past); null without one. */
  daysLeft: number | null;
  source: string;
  /** Who uploaded it; never shown to a delegate (unless it was them). */
  uploadedBy: DocumentPerson | null;
  /** Uploaded by the person asking. */
  mine: boolean;
  verification: DocumentVerification;
  verifiedAt: string | null;
  rejectionReason: string | null;
  visibility: DocumentVisibility;
  retainUntil: string | null;
  practice: { id: string; name: string } | null;
  notes: string | null;
  archived: { at: string; reason: string | null } | null;
  file: DocumentFileView | null;
  /** Upload by email or by link: still in «Da smistare», waiting for a person to sort it. */
  toSort: boolean;
  /** Upload links: the link it came through, and its target proposed for sorting. */
  link: {
    label: string;
    proposal:
      | { kind: 'practice'; practiceId: string; title: string }
      | { kind: 'record'; feature: string; recordId: string; title: string }
      | null;
  } | null;
  createdAt: string;
  updatedAt: string;
};

/** Where a file of «Da smistare» goes: a practice, an entry of a register (a copy), or stays. */
export type SortTarget =
  | { kind: 'practice'; practiceId: string }
  | { kind: 'record'; feature: string; recordId: string }
  | { kind: 'archive' };

export type DocumentDetail = DocumentView & {
  versions: DocumentFileView[];
  /** What the reader found in the current file, as a proposal. */
  read: {
    documentType: string | null;
    fields: Record<string, FieldValue>;
    reviewRequired: boolean;
    warnings: string[];
  } | null;
  /** What a person confirmed for the current file. */
  validated: (ValidatedData & { at: string }) | null;
};

export type DocumentListQuery = {
  category?: string;
  verification?: DocumentVerification;
  state?: 'active' | 'archived' | 'all';
  source?: string;
  /** Only the files of «Da smistare». */
  toSort?: boolean;
  expiringWithinDays?: number;
  search?: string;
  page?: number;
  limit?: number;
};

export type DocumentPage = {
  items: DocumentView[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  categories: DocumentCategory[];
  can: {
    upload: boolean;
    manage: boolean;
    validate: boolean;
    confidential: boolean;
    /** A4-2: the list as a file. */
    export: boolean;
  };
};

export type DocumentPatch = {
  title?: string;
  category?: string;
  documentDate?: string | null;
  expiresOn?: string | null;
  visibility?: DocumentVisibility;
  retainUntil?: string | null;
  practiceId?: string | null;
  notes?: string | null;
};

export type DocumentUpload = {
  fileName: string;
  content: Buffer | Uint8Array;
  /** A title proposed by the sender (e.g. the caption of a chat file). */
  hint?: string;
  /** Where it came from: dashboard, telegram, whatsapp (a delegate is always `delegate`). */
  channel?: string;
  /** SPE F4: the caller read it as an e-invoice (.xml, .xml.p7m), kept as it arrived. */
  eInvoice?: boolean;
  /** The person confirmed keeping a file already there. */
  allowDuplicate?: boolean;
};

/** The background job: read the file of a version again (as ATTACHMENT_OCR for practices). */
export const DOCUMENT_OCR = 'DOCUMENT_OCR';

export type DocumentOcrPayload = {
  versionId: string;
  userId: string | null;
  actorOrgId: string | null;
};

const MIME_BY_KIND: Record<DetectedFileKind, string> = {
  pdf: 'application/pdf',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  text: 'text/plain',
};

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const TITLE_MAX = 200;
const NOTES_MAX = 2000;
const REASON_MIN = 3;
const REASON_MAX = 500;
const SEARCH_MAX = 100;
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const EXPORT_MAX = 5000;
/** The unified view reads at most this many of each source, newest first. */
const OVERVIEW_PER_SOURCE = 300;

const DOCUMENT_INCLUDE = {
  uploader: { select: { id: true, email: true } },
  practice: { select: { id: true, payload: true } },
  versions: { orderBy: { version: 'desc' as const } },
  uploadLink: {
    select: {
      label: true,
      practiceId: true,
      feature: true,
      recordId: true,
      practice: { select: { payload: true } },
      record: { select: { title: true, voidedAt: true } },
    },
  },
} satisfies Prisma.CompanyDocumentInclude;

/** The channels whose files wait in «Da smistare» for a person to sort them. */
export const SORTED_SOURCES = ['email', 'link'] as const;

type DocumentRow = Prisma.CompanyDocumentGetPayload<{ include: typeof DOCUMENT_INCLUDE }>;
type VersionRow = DocumentRow['versions'][number];

/** What the actor may see and do in the archive of `orgId`. */
type Reach = {
  orgId: string;
  userId: string;
  /** Members: only what they uploaded. */
  onlyOwn: boolean;
  confidential: boolean;
  delegate: boolean;
  actorOrgId: string | null;
  grant?: Grant;
};

function canUse(principal: Principal, permission: Permission): Grant | null {
  try {
    return authorize(principal, permission);
  } catch {
    return null;
  }
}

/** The reach of an actor for one permission; throws when it is not granted. */
function reachOf(
  who: DocumentActor,
  permission:
    | 'document.read'
    | 'document.create'
    | 'document.manage'
    | 'document.validate'
    | 'document.export',
): Reach {
  if (who.kind === 'delegate') {
    return {
      orgId: who.grantorOrgId,
      userId: who.userId,
      onlyOwn: false,
      confidential: false,
      delegate: true,
      actorOrgId: who.actorOrgId,
    };
  }
  const grant = authorize(who.principal, permission);
  return {
    orgId: who.principal.tenantId,
    userId: who.principal.userId,
    onlyOwn: grant.scope !== 'tenant',
    confidential: canUse(who.principal, 'document.confidential') !== null,
    delegate: false,
    actorOrgId: null,
    grant,
  };
}

/** What the actor may read, or null without `document.read` (e.g. a restricted custom role). */
function readReach(who: DocumentActor): Reach | null {
  try {
    return reachOf(who, 'document.read');
  } catch {
    return null;
  }
}

/** The documents an actor reaches, by the reach of its permission. */
function visibleWhere(reach: Reach): Prisma.CompanyDocumentWhereInput {
  return {
    orgId: reach.orgId,
    ...(reach.onlyOwn ? { uploadedBy: reach.userId } : {}),
    ...(reach.confidential ? {} : { visibility: 'ORGANIZATION' as const }),
  };
}

function dateOrNull(value: Date | null): string | null {
  return value ? toIsoDate(value) : null;
}

function parseOptionalDate(value: string | null | undefined, name: string): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const date = parseIsoDate(value);
  if (!date) throw new CompanyDocumentError(`${name}: data non valida`);
  return date;
}

function fileView(v: VersionRow, places: PhotoPlaces | null): DocumentFileView {
  return {
    version: v.version,
    fileName: v.fileName,
    mimeType: v.mimeType,
    fileSize: v.fileSize,
    ocrStatus: v.ocrStatus,
    confidence: v.ocrConfidence,
    createdAt: v.createdAt.toISOString(),
    photo: photoView(v.imageMeta, v.createdAt, places),
  };
}

/** Whether some version of the rows is a photo whose metadata were read. */
function hasPhotos(rows: readonly DocumentRow[]): boolean {
  return rows.some((r) => r.versions.some((v) => v.imageMeta !== null));
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toView(
  row: DocumentRow,
  reach: Reach,
  today: string,
  places: PhotoPlaces | null = null,
): DocumentView {
  const current = row.versions.find((v) => v.version === row.currentVersion) ?? row.versions[0];
  const mine = row.uploadedBy === reach.userId;
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    categoryLabel: documentCategoryLabel(row.category),
    documentDate: dateOrNull(row.documentDate),
    expiresOn: dateOrNull(row.expiresOn),
    daysLeft: row.expiresOn ? daysUntil(row.expiresOn, today) : null,
    source: row.source,
    uploadedBy:
      row.uploader && (!reach.delegate || mine)
        ? { id: row.uploader.id, label: personLabel(row.uploader) }
        : null,
    mine,
    verification: row.verification,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    rejectionReason: row.rejectionReason,
    visibility: row.visibility,
    retainUntil: dateOrNull(row.retainUntil),
    practice: row.practice
      ? {
          id: row.practice.id,
          name: readPracticePayload(row.practice.payload).name ?? 'Pratica senza nome',
        }
      : null,
    notes: row.notes,
    archived: row.archivedAt
      ? { at: row.archivedAt.toISOString(), reason: row.archiveReason }
      : null,
    file: current ? fileView(current, places) : null,
    toSort:
      (SORTED_SOURCES as readonly string[]).includes(row.source) &&
      !row.sortedAt &&
      !row.archivedAt,
    link: linkOf(row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The link a file came through, with its target (none when the entry was voided since). */
function linkOf(row: DocumentRow): DocumentView['link'] {
  const link = row.uploadLink;
  if (!link) return null;
  const proposal: NonNullable<DocumentView['link']>['proposal'] = link.practiceId
    ? {
        kind: 'practice',
        practiceId: link.practiceId,
        title: readPracticePayload(link.practice?.payload).name ?? 'Pratica senza nome',
      }
    : link.feature && link.recordId && link.record && !link.record.voidedAt
      ? { kind: 'record', feature: link.feature, recordId: link.recordId, title: link.record.title }
      : null;
  return { label: link.label, proposal };
}

function toDetail(
  row: DocumentRow,
  reach: Reach,
  today: string,
  places: PhotoPlaces | null,
): DocumentDetail {
  const view = toView(row, reach, today, places);
  const current = row.versions.find((v) => v.version === row.currentVersion);
  const result = record(current?.ocrResult);
  const read =
    current?.ocrStatus === 'COMPLETED' && current.ocrResult
      ? {
          ...readValues(current.ocrResult),
          reviewRequired: result.reviewRequired === true,
          warnings: Array.isArray(result.warnings)
            ? result.warnings.filter((w): w is string => typeof w === 'string')
            : [],
        }
      : null;
  // The confirmed fields in the order of the form (the database keeps JSON keys in its own order).
  const confirmed = current?.validatedData as unknown as ValidatedData | null | undefined;
  const ordered = confirmed
    ? readValues({ documentType: confirmed.documentType, ...confirmed.fields })
    : null;
  const validated =
    confirmed && ordered?.documentType && current?.validatedAt
      ? {
          documentType: ordered.documentType,
          fields: ordered.fields,
          at: current.validatedAt.toISOString(),
        }
      : null;
  return { ...view, versions: row.versions.map((v) => fileView(v, places)), read, validated };
}

/** The title, dates and category the reader proposes for a new document. */
function proposalOf(
  ocr: DocumentOcrResult | undefined,
  fileName: string,
  hint: string | undefined,
  moduleId: string,
): { title: string; category: string; documentDate: Date | null; expiresOn: Date | null } {
  const read = record(ocr);
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const date = (v: unknown) => (typeof v === 'string' ? parseIsoDate(v) : null);
  const title =
    text(hint) ?? text(read.title) ?? (fileName.replace(/\.[a-z0-9]{1,5}$/i, '') || 'Documento');
  return {
    title: title.slice(0, TITLE_MAX),
    category: suggestDocumentCategory(ocr ?? null, moduleId),
    documentDate: date(read.date) ?? date(read.issueDate),
    expiresOn: date(read.expiryDate),
  };
}

function checkReason(reason: string | undefined, what: string): string {
  const value = (reason ?? '').trim();
  if (value.length < REASON_MIN || value.length > REASON_MAX) {
    throw new CompanyDocumentError(
      `${what}: scrivi un motivo tra ${REASON_MIN} e ${REASON_MAX} caratteri`,
    );
  }
  return value;
}

function csvLine(values: Array<string | number | null>): string {
  return values.map((v) => csvCell(v === null ? '' : String(v))).join(';');
}

export class CompanyDocumentService {
  private readonly storage: StorageService;
  private readonly ocr: Pick<DocumentOcrService, 'processDocument'>;
  private readonly maxBytes: number;
  private readonly retryFailedOcr: boolean;
  private readonly now: () => Date;

  constructor(
    private readonly prisma: PrismaClient,
    options?: {
      storage?: StorageService;
      ocrService?: Pick<DocumentOcrService, 'processDocument'>;
      maxAttachmentBytes?: number;
      /** A failed read is tried again in the background (default); off: FAILED at once. */
      retryFailedOcr?: boolean;
      now?: () => Date;
    },
  ) {
    this.storage = options?.storage ?? defaultStorageService;
    this.ocr = options?.ocrService ?? defaultDocumentOcrService;
    this.maxBytes = options?.maxAttachmentBytes ?? DEFAULT_MAX_BYTES;
    this.retryFailedOcr = options?.retryFailedOcr ?? true;
    this.now = options?.now ?? (() => new Date());
  }

  getMaxAttachmentBytes(): number {
    return this.maxBytes;
  }

  private async moduleOf(orgId: string): Promise<string> {
    const org = await this.prisma.tenant.findUnique({
      where: { id: orgId },
      select: { module: true },
    });
    if (!org) throw new NotFoundError('Organization not found');
    return org.module;
  }

  /** A document the actor reaches, with its files; 404 otherwise (nothing told about others). */
  private async load(db: PrismaLike, reach: Reach, id: string): Promise<DocumentRow> {
    const row = await db.companyDocument.findFirst({
      where: { id, ...visibleWhere(reach) },
      include: DOCUMENT_INCLUDE,
    });
    if (!row) throw new NotFoundError('Documento non trovato');
    return row;
  }

  // --- reading -----------------------------------------------------------------------------------

  async list(who: DocumentActor, query: DocumentListQuery = {}): Promise<DocumentPage> {
    const reach = reachOf(who, 'document.read');
    const moduleId = await this.moduleOf(reach.orgId);
    const where = await this.listWhere(reach, query);
    const limit = Math.min(Math.max(query.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    const page = Math.max(query.page ?? 1, 1);
    const [total, rows] = await Promise.all([
      this.prisma.companyDocument.count({ where }),
      this.prisma.companyDocument.findMany({
        where,
        include: DOCUMENT_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    const today = todayInRome(this.now());
    const places = await this.placesFor(reach.orgId, rows);
    const principal = who.kind === 'member' ? who.principal : null;
    const can = (permission: Permission) =>
      principal ? canUse(principal, permission) !== null : false;
    return {
      items: rows.map((r) => toView(r, reach, today, places)),
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      categories: documentCategoriesOf(moduleId),
      // A delegate's abilities come from its delegation, which the dashboard already has.
      can: {
        upload: can('document.create'),
        manage: can('document.manage'),
        validate: can('document.validate'),
        confidential: reach.confidential,
        export: can('document.export'),
      },
    };
  }

  private async listWhere(
    reach: Reach,
    query: DocumentListQuery,
  ): Promise<Prisma.CompanyDocumentWhereInput> {
    const and: Prisma.CompanyDocumentWhereInput[] = [visibleWhere(reach)];
    const state = query.state ?? 'active';
    if (state === 'active') and.push({ archivedAt: null });
    if (state === 'archived') and.push({ archivedAt: { not: null } });
    if (query.category) and.push({ category: query.category });
    if (query.verification) and.push({ verification: query.verification });
    if (query.source) and.push({ source: query.source });
    if (query.toSort) {
      and.push({ source: { in: [...SORTED_SOURCES] }, sortedAt: null, archivedAt: null });
    }
    if (query.expiringWithinDays !== undefined) {
      const limit = parseIsoDate(todayInRome(this.now()));
      if (limit) {
        limit.setUTCDate(limit.getUTCDate() + query.expiringWithinDays);
        and.push({ expiresOn: { not: null, lte: limit } });
      }
    }
    const search = query.search?.trim().slice(0, SEARCH_MAX);
    if (search) {
      // Title, notes, file names and the data a person confirmed: never the full text read.
      const byData = await this.prisma.$queryRaw<Array<{ document_id: string }>>`
        SELECT DISTINCT "document_id" FROM "company_document_version"
         WHERE "org_id" = ${reach.orgId}::uuid AND "validated_data" IS NOT NULL
           AND "validated_data"::text ILIKE ${`%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`;
      and.push({
        OR: [
          { title: { contains: search, mode: 'insensitive' } },
          { notes: { contains: search, mode: 'insensitive' } },
          { versions: { some: { fileName: { contains: search, mode: 'insensitive' } } } },
          { id: { in: byData.map((r) => r.document_id) } },
        ],
      });
    }
    return { AND: and };
  }

  /**
   * Fase 5F-1: the plots with a reference point and the distance of the company, read only when
   * some of the rows is a photo.
   */
  private async placesFor(
    orgId: string,
    rows: readonly DocumentRow[],
  ): Promise<PhotoPlaces | null> {
    if (!hasPhotos(rows)) return null;
    const [tenant, plots] = await Promise.all([
      this.prisma.tenant.findUnique({ where: { id: orgId }, select: { photoDistanceM: true } }),
      this.prisma.fieldPlot.findMany({
        where: { orgId, archivedAt: null, refLat: { not: null }, refLon: { not: null } },
        select: { name: true, refLat: true, refLon: true },
      }),
    ]);
    return {
      distance: tenant?.photoDistanceM ?? 300,
      plots: plots.map((p) => ({ name: p.name, lat: p.refLat ?? 0, lon: p.refLon ?? 0 })),
    };
  }

  async get(who: DocumentActor, id: string): Promise<DocumentDetail> {
    const reach = reachOf(who, 'document.read');
    const row = await this.load(this.prisma, reach, id);
    return toDetail(row, reach, todayInRome(this.now()), await this.placesFor(reach.orgId, [row]));
  }

  async download(
    who: DocumentActor,
    id: string,
    version?: number,
  ): Promise<{ fileName: string; mimeType: string; content: Buffer }> {
    const reach = reachOf(who, 'document.read');
    const row = await this.load(this.prisma, reach, id);
    const file = row.versions.find((v) => v.version === (version ?? row.currentVersion));
    if (!file) throw new NotFoundError('File non trovato');
    const content = await this.storage.read(reach.orgId, file.storagePath);
    // Fase 6B: opening a document reserved to the administrators is a sensitive consultation.
    if (row.visibility === 'ADMINS') {
      await recordConsultation(
        this.prisma,
        { tenantId: reach.orgId, userId: reach.userId },
        'DOCUMENT_RESERVED_OPENED',
        { documentId: row.id, version: file.version },
      );
    }
    return { fileName: file.fileName, mimeType: file.mimeType, content };
  }

  /** The list as CSV (metadata only, never the content), with the same filters. */
  async exportCsv(
    who: DocumentActor,
    query: DocumentListQuery = {},
  ): Promise<{ fileName: string; mimeType: string; content: Buffer }> {
    // A4-2: exporting is a permission of its own, and never gives more than what one may read.
    const readable = reachOf(who, 'document.read');
    // Asked before looking at the reach: who reads only their own documents needs it too.
    const exportable = reachOf(who, 'document.export');
    const reach = { ...readable, onlyOwn: readable.onlyOwn || exportable.onlyOwn };
    const where = await this.listWhere(reach, query);
    const rows = await this.prisma.companyDocument.findMany({
      where,
      include: DOCUMENT_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: EXPORT_MAX,
    });
    const today = todayInRome(this.now());
    const verification: Record<DocumentVerification, string> = {
      TO_REVIEW: 'da verificare',
      VERIFIED: 'verificato',
      REJECTED: 'rifiutato',
    };
    const lines = [
      csvLine([
        'Titolo',
        'Categoria',
        'Data documento',
        'Scadenza',
        'Stato',
        'Fonte',
        'File',
        'Versione',
        'Pratica',
        'Conservare fino al',
        'Archiviato il',
        'Caricato il',
      ]),
      ...rows.map((r) => {
        const v = toView(r, reach, today);
        return csvLine([
          v.title,
          v.categoryLabel,
          v.documentDate,
          v.expiresOn,
          verification[v.verification],
          v.source,
          v.file?.fileName ?? null,
          v.file?.version ?? null,
          v.practice?.name ?? null,
          v.retainUntil,
          v.archived?.at.slice(0, 10) ?? null,
          v.createdAt.slice(0, 10),
        ]);
      }),
    ];
    // Fase 6B: the list of the archive leaves SinfonIA (a delegate's use is in DELEGATED_ACCESS).
    if (!reach.delegate) {
      await recordConsultation(
        this.prisma,
        { tenantId: reach.orgId, userId: reach.userId },
        'DOCUMENT_LIST_EXPORTED',
        { rows: rows.length },
      );
    }
    return {
      fileName: `archivio-documenti-${today}.csv`,
      mimeType: 'text/csv; charset=utf-8',
      content: Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8'),
    };
  }

  // --- files -------------------------------------------------------------------------------------

  /** Size and format, from the content (never from what the sender says); the MIME type. */
  private checkFile(content: Buffer | Uint8Array, eInvoice = false): string {
    if (content.length === 0) {
      throw new AttachmentRejectedError('EMPTY_ATTACHMENT', 'Il file è vuoto');
    }
    if (content.length > this.maxBytes) {
      const maxMb = Math.round((this.maxBytes / 1024 / 1024) * 10) / 10;
      throw new AttachmentRejectedError(
        'ATTACHMENT_TOO_LARGE',
        `Il file supera il limite di ${maxMb} MB`,
      );
    }
    if (eInvoice) {
      const media = detectMedia(Buffer.from(content));
      if (media?.kind === 'XML') return media.mimeType;
    }
    const kind = detectFileKind(Buffer.from(content));
    if (!kind) {
      throw new AttachmentRejectedError(
        'UNSUPPORTED_MEDIA_TYPE',
        'Formato non ammesso: carica un PDF, una foto (JPEG, PNG, WEBP) o un testo',
      );
    }
    return MIME_BY_KIND[kind];
  }

  /**
   * The same content already kept where the actor can see it: in the archive (by its reach) or
   * in a practice (members: only their own). Places the actor cannot see are never looked at.
   */
  private async findDuplicate(
    reach: Reach,
    contentHash: string,
  ): Promise<DuplicateDocumentError['duplicate'] | null> {
    const inArchive = await this.prisma.companyDocumentVersion.findFirst({
      where: { orgId: reach.orgId, contentHash, document: visibleWhere(reach) },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true, document: { select: { id: true, title: true } } },
    });
    if (inArchive) {
      return {
        where: 'archive',
        id: inArchive.document.id,
        title: inArchive.document.title,
        uploadedAt: inArchive.createdAt,
      };
    }
    const inPractice = await this.prisma.practiceAttachment.findFirst({
      where: {
        tenantId: reach.orgId,
        contentHash,
        ...(reach.onlyOwn ? { practice: personPracticesWhere(reach.userId) } : {}),
      },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true, practice: { select: { id: true, payload: true } } },
    });
    if (inPractice) {
      return {
        where: 'practice',
        id: inPractice.practice.id,
        title: readPracticePayload(inPractice.practice.payload).name ?? 'Pratica senza nome',
        uploadedAt: inPractice.createdAt,
      };
    }
    return null;
  }

  /** Reads a file; a failure leaves it to the background read (or FAILED without one). */
  private async read(
    content: Buffer | Uint8Array,
    mimeType: string,
    fileName: string,
    hint?: string,
  ): Promise<{ status: OcrStatus; result?: DocumentOcrResult }> {
    try {
      const result = await this.ocr.processDocument(Buffer.from(content), mimeType, fileName, hint);
      return { status: 'COMPLETED', result };
    } catch {
      return { status: this.retryFailedOcr ? 'PENDING' : 'FAILED' };
    }
  }

  /**
   * Writes a version and its trace in one transaction; the file stored first is removed if the
   * transaction fails, so no file is left without its record.
   */
  private async storeVersion(
    reach: Reach,
    seen: Reach | null,
    upload: DocumentUpload,
    write: (
      tx: PrismaTx,
      file: {
        fileName: string;
        mimeType: string;
        fileSize: number;
        storagePath: string;
        contentHash: string;
        ocrStatus: OcrStatus;
        ocrResult: DocumentOcrResult | undefined;
        imageMeta: ImageMeta | null;
      },
    ) => Promise<{ documentId: string; versionId: string }>,
  ): Promise<{ documentId: string; ocr: DocumentOcrResult | undefined }> {
    const mimeType = this.checkFile(upload.content, upload.eInvoice);
    const contentHash = createHash('sha256').update(upload.content).digest('hex');
    if (!upload.allowDuplicate) {
      // Looked for where the person can read, not only among what they uploaded.
      const duplicate = await this.findDuplicate(seen ?? reach, contentHash);
      if (duplicate) throw new DuplicateDocumentError(duplicate);
    }
    const fileName = (upload.fileName.trim() || 'documento').slice(0, 255);
    const read = await this.read(upload.content, mimeType, fileName, upload.hint);
    // Fase 5F-1: the metadata of a photo, read from the bytes as they arrived (never changed).
    const imageMeta = readImageMeta(upload.content, mimeType);
    const saved = await this.storage.save(reach.orgId, fileName, upload.content, mimeType);
    try {
      const ids = await withTransaction(this.prisma, async (tx) => {
        const written = await write(tx, {
          fileName,
          mimeType,
          fileSize: upload.content.length,
          storagePath: saved.storagePath,
          contentHash,
          ocrStatus: read.status,
          ocrResult: read.result,
          imageMeta,
        });
        await recordUsage(
          tx,
          attachmentUsage(written.versionId, read.result).map((u) => ({
            ...u,
            key: `archive.${u.key}`,
            tenantId: reach.orgId,
            actorOrgId: reach.actorOrgId,
            userId: reach.userId,
          })),
        );
        if (read.status === 'PENDING') {
          await new OutboxRepository(tx).createMessage({
            tenantId: reach.orgId,
            eventType: DOCUMENT_OCR,
            payload: {
              versionId: written.versionId,
              userId: reach.userId,
              actorOrgId: reach.actorOrgId,
            } satisfies DocumentOcrPayload,
          });
        }
        return written;
      });
      return { documentId: ids.documentId, ocr: read.result };
    } catch (err: unknown) {
      await this.storage.delete(reach.orgId, saved.storagePath).catch(() => undefined);
      throw err;
    }
  }

  private versionData(
    reach: Reach,
    documentId: string,
    version: number,
    file: Parameters<Parameters<CompanyDocumentService['storeVersion']>[3]>[1],
  ): Prisma.CompanyDocumentVersionUncheckedCreateInput {
    return {
      orgId: reach.orgId,
      documentId,
      version,
      fileName: file.fileName,
      mimeType: file.mimeType,
      fileSize: file.fileSize,
      storagePath: file.storagePath,
      contentHash: file.contentHash,
      ocrStatus: file.ocrStatus,
      ocrResult: file.ocrResult,
      ocrConfidence: file.ocrResult?.extraction?.confidence ?? null,
      imageMeta: file.imageMeta ?? undefined,
      uploadedBy: reach.userId,
    };
  }

  /** A new document of the archive, from a file: read, proposed, and to be checked. */
  async upload(who: DocumentActor, upload: DocumentUpload): Promise<DocumentDetail> {
    const reach = reachOf(who, 'document.create');
    const moduleId = await this.moduleOf(reach.orgId);
    const source = reach.delegate ? 'delegate' : (upload.channel ?? 'dashboard');
    const { documentId } = await this.storeVersion(
      reach,
      readReach(who),
      upload,
      async (tx, file) => {
        const proposal = proposalOf(file.ocrResult, file.fileName, upload.hint, moduleId);
        const document = await tx.companyDocument.create({
          data: {
            orgId: reach.orgId,
            title: proposal.title,
            category: proposal.category,
            documentDate: proposal.documentDate,
            expiresOn: proposal.expiresOn,
            source,
            uploadedBy: reach.userId,
            actorOrgId: reach.actorOrgId,
          },
          select: { id: true },
        });
        const version = await tx.companyDocumentVersion.create({
          data: this.versionData(reach, document.id, 1, file),
          select: { id: true },
        });
        await new AuditService(tx).logEvent({
          tenantId: reach.orgId,
          userId: reach.userId,
          eventType: 'DOCUMENT_ADDED',
          payload: {
            documentId: document.id,
            category: proposal.category,
            ocrStatus: file.ocrStatus,
            documentType: file.ocrResult?.documentType ?? null,
            channel: source,
            ...(upload.allowDuplicate ? { duplicateKept: true } : {}),
          },
        });
        // Fase 2C: its expiry is a deadline, kept in step with the document.
        await syncDocumentDeadline(tx, {
          orgId: reach.orgId,
          documentId: document.id,
          now: this.now(),
          actorUserId: reach.userId,
        });
        return { documentId: document.id, versionId: version.id };
      },
    );
    // Read with the reach of the upload: the uploader always sees what they just sent, even
    // with a custom role that does not read the archive.
    const row = await this.load(this.prisma, { ...reach, onlyOwn: true }, documentId);
    return toDetail(row, reach, todayInRome(this.now()), await this.placesFor(reach.orgId, [row]));
  }

  /** A new file for a document: a new version, and the document goes back to be checked. */
  async addVersion(
    who: DocumentActor,
    id: string,
    upload: DocumentUpload,
  ): Promise<DocumentDetail> {
    const reach = reachOf(who, 'document.manage');
    const current = await this.load(this.prisma, reach, id);
    if (current.archivedAt) throw archivedError();
    await this.storeVersion(reach, readReach(who), upload, async (tx, file) => {
      const next = current.currentVersion + 1;
      // Only from the version just read: two uploads at once never make the same version.
      const moved = await tx.companyDocument.updateMany({
        where: { id, orgId: reach.orgId, currentVersion: current.currentVersion, archivedAt: null },
        data: {
          currentVersion: next,
          verification: 'TO_REVIEW',
          verifiedAt: null,
          verifiedBy: null,
          rejectionReason: null,
        },
      });
      if (moved.count === 0) {
        throw new CompanyDocumentError(
          'Il documento è cambiato nel frattempo: ricarica e riprova',
          409,
          'DOCUMENT_CHANGED',
        );
      }
      const version = await tx.companyDocumentVersion.create({
        data: this.versionData(reach, id, next, file),
        select: { id: true },
      });
      await new AuditService(tx).logEvent({
        tenantId: reach.orgId,
        userId: reach.userId,
        eventType: 'DOCUMENT_VERSION_ADDED',
        payload: {
          documentId: id,
          version: next,
          ocrStatus: file.ocrStatus,
          documentType: file.ocrResult?.documentType ?? null,
          channel: reach.delegate ? 'delegate' : (upload.channel ?? 'dashboard'),
        },
      });
      // Fase 2C: its expiry is a deadline, kept in step with the document.
      await syncDocumentDeadline(tx, {
        orgId: reach.orgId,
        documentId: id,
        now: this.now(),
        actorUserId: reach.userId,
      });
      return { documentId: id, versionId: version.id };
    });
    return this.get(who, id);
  }

  // --- changes -----------------------------------------------------------------------------------

  /**
   * Upload by email: a file of «Da smistare» put where it belongs. A practice is linked as from
   * the document; an entry of a register gets a copy of the file (`copied`, done by the caller
   * first); «archive» leaves it where it is. Then it leaves «Da smistare», once.
   */
  async sort(
    who: DocumentActor,
    id: string,
    target: SortTarget,
    copied?: { feature: string; recordId: string },
  ): Promise<DocumentDetail> {
    const reach = reachOf(who, 'document.manage');
    const current = await this.load(this.prisma, reach, id);
    if (current.archivedAt) throw archivedError();
    if (!(SORTED_SOURCES as readonly string[]).includes(current.source) || current.sortedAt) {
      throw new CompanyDocumentError('Questo documento non è da smistare', 409, 'NOT_TO_SORT');
    }
    if (target.kind === 'practice') await this.update(who, id, { practiceId: target.practiceId });
    if (target.kind === 'record' && !copied) {
      throw new CompanyDocumentError('Il file non è stato allegato alla voce', 409, 'NOT_COPIED');
    }
    await withTransaction(this.prisma, async (tx) => {
      const moved = await tx.companyDocument.updateMany({
        where: { id, orgId: reach.orgId, sortedAt: null },
        data: { sortedAt: this.now(), sortedBy: reach.userId },
      });
      if (moved.count === 0) {
        throw new CompanyDocumentError('Il documento è già stato smistato', 409, 'NOT_TO_SORT');
      }
      await new AuditService(tx).logEvent({
        tenantId: reach.orgId,
        userId: reach.userId,
        eventType: 'DOCUMENT_SORTED',
        payload: {
          documentId: id,
          target: target.kind,
          ...(target.kind === 'practice' ? { practiceId: target.practiceId } : {}),
          ...(copied ? { feature: copied.feature, recordId: copied.recordId } : {}),
        },
      });
    });
    return this.get(who, id);
  }

  async update(who: DocumentActor, id: string, patch: DocumentPatch): Promise<DocumentDetail> {
    const reach = reachOf(who, 'document.manage');
    const moduleId = await this.moduleOf(reach.orgId);
    await withTransaction(this.prisma, async (tx) => {
      const current = await this.load(tx, reach, id);
      if (current.archivedAt) throw archivedError();
      const data: Prisma.CompanyDocumentUncheckedUpdateInput = {};
      const changed: string[] = [];
      const set = <K extends keyof DocumentPatch>(key: K, value: unknown, now: unknown) => {
        const same =
          value instanceof Date && now instanceof Date
            ? value.getTime() === now.getTime()
            : value === now;
        if (!same) {
          (data as Record<string, unknown>)[key] = value;
          changed.push(key);
        }
      };
      if (patch.title !== undefined) {
        const title = patch.title.trim();
        if (!title || title.length > TITLE_MAX) {
          throw new CompanyDocumentError(`Il titolo deve avere da 1 a ${TITLE_MAX} caratteri`);
        }
        set('title', title, current.title);
      }
      if (patch.category !== undefined) {
        if (!documentCategoriesOf(moduleId).some((c) => c.id === patch.category)) {
          throw new CompanyDocumentError('Categoria non prevista');
        }
        set('category', patch.category, current.category);
      }
      if (patch.documentDate !== undefined) {
        set(
          'documentDate',
          parseOptionalDate(patch.documentDate, 'Data del documento'),
          current.documentDate,
        );
      }
      if (patch.expiresOn !== undefined) {
        set('expiresOn', parseOptionalDate(patch.expiresOn, 'Scadenza'), current.expiresOn);
      }
      if (patch.retainUntil !== undefined) {
        set(
          'retainUntil',
          parseOptionalDate(patch.retainUntil, 'Conservare fino al'),
          current.retainUntil,
        );
      }
      if (patch.visibility !== undefined) {
        // Only who sees the confidential documents can make one (or make it visible again).
        if (!reach.confidential) throw new PermissionDeniedError('document.confidential');
        set('visibility', patch.visibility, current.visibility);
      }
      if (patch.notes !== undefined) {
        const notes = patch.notes?.trim() || null;
        if (notes && notes.length > NOTES_MAX) {
          throw new CompanyDocumentError(`Le note superano ${NOTES_MAX} caratteri`);
        }
        set('notes', notes, current.notes);
      }
      if (patch.practiceId !== undefined) {
        if (patch.practiceId) {
          const practice = await tx.practice.findFirst({
            where: { id: patch.practiceId, tenantId: reach.orgId },
            select: { id: true },
          });
          if (!practice) throw new CompanyDocumentError('Pratica non trovata', 404, 'NOT_FOUND');
        }
        set('practiceId', patch.practiceId ?? null, current.practiceId);
      }
      if (changed.length === 0) return;
      await tx.companyDocument.update({ where: { id }, data });
      await new AuditService(tx).logEvent({
        tenantId: reach.orgId,
        userId: reach.userId,
        eventType: 'DOCUMENT_UPDATED',
        // Names of the changed fields only, never their values.
        payload: { documentId: id, changedFields: changed },
      });
      // Fase 2C: its expiry is a deadline, kept in step with the document.
      await syncDocumentDeadline(tx, {
        orgId: reach.orgId,
        documentId: id,
        now: this.now(),
        actorUserId: reach.userId,
      });
    });
    return this.get(who, id);
  }

  /**
   * A person checks the document: verified (with the data of the current file confirmed or
   * corrected, when it was read) or rejected with a reason. Never done by the reader.
   */
  async verify(
    who: DocumentActor,
    id: string,
    input: {
      outcome: 'VERIFIED' | 'REJECTED';
      reason?: string;
      data?: { documentType: string; fields: Record<string, unknown> };
    },
  ): Promise<DocumentDetail> {
    const reach = reachOf(who, 'document.validate');
    const data = input.data ? checkValidation(input.data) : null;
    const reason = input.outcome === 'REJECTED' ? checkReason(input.reason, 'Rifiuto') : null;
    await withTransaction(this.prisma, async (tx) => {
      const current = await this.load(tx, reach, id);
      if (current.archivedAt) throw archivedError();
      const file = current.versions.find((v) => v.version === current.currentVersion);
      let correctedFields: string[] = [];
      if (data && file) {
        const read = readValues(file.ocrResult);
        const typeChanged = read.documentType !== data.documentType;
        correctedFields = Object.keys(data.fields).filter(
          (key) => typeChanged || (read.fields[key] ?? null) !== data.fields[key],
        );
        if (typeChanged) correctedFields.unshift('documentType');
        await tx.companyDocumentVersion.update({
          where: { id: file.id },
          data: {
            validatedData: data,
            validatedAt: this.now(),
            validatedBy: reach.userId,
          },
        });
      }
      await tx.companyDocument.update({
        where: { id },
        data: {
          verification: input.outcome,
          verifiedAt: this.now(),
          verifiedBy: reach.userId,
          rejectionReason: reason,
        },
      });
      await new AuditService(tx).logEvent({
        tenantId: reach.orgId,
        userId: reach.userId,
        eventType: input.outcome === 'VERIFIED' ? 'DOCUMENT_VERIFIED' : 'DOCUMENT_REJECTED',
        payload: {
          documentId: id,
          version: current.currentVersion,
          ...(data ? { documentType: data.documentType, correctedFields } : {}),
        },
      });
      // Fase 2C: its expiry is a deadline, kept in step with the document.
      await syncDocumentDeadline(tx, {
        orgId: reach.orgId,
        documentId: id,
        now: this.now(),
        actorUserId: reach.userId,
      });
    });
    return this.get(who, id);
  }

  /** Out of the lists, with its reason; never deleted (retention rules still to be decided). */
  async archive(who: DocumentActor, id: string, reasonInput: string): Promise<DocumentDetail> {
    const reach = reachOf(who, 'document.manage');
    const reason = checkReason(reasonInput, 'Archiviazione');
    await withTransaction(this.prisma, async (tx) => {
      const current = await this.load(tx, reach, id);
      if (current.archivedAt) throw archivedError();
      await tx.companyDocument.update({
        where: { id },
        data: { archivedAt: this.now(), archivedBy: reach.userId, archiveReason: reason },
      });
      await new AuditService(tx).logEvent({
        tenantId: reach.orgId,
        userId: reach.userId,
        eventType: 'DOCUMENT_ARCHIVED',
        payload: { documentId: id },
      });
      // Fase 2C: its expiry is a deadline, kept in step with the document.
      await syncDocumentDeadline(tx, {
        orgId: reach.orgId,
        documentId: id,
        now: this.now(),
        actorUserId: reach.userId,
      });
    });
    return this.get(who, id);
  }

  // --- the unified view --------------------------------------------------------------------------

  /**
   * Every file of the organization the person may see, wherever it is kept: the archive, the
   * practices and the registers of the sector. Nothing is moved; each file keeps the access of
   * the place it is kept in. Only for the people of the organization (not through a delegation).
   */
  async overview(
    principal: Principal,
    query: {
      search?: string;
      source?: 'archive' | 'practice' | 'register';
      page?: number;
      limit?: number;
    },
  ): Promise<{
    items: OverviewItem[];
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    /** True when a source had more files than the view reads (the newest are shown). */
    truncated: boolean;
  }> {
    const search = query.search?.trim().slice(0, SEARCH_MAX) || undefined;
    const contains = search ? { contains: search, mode: 'insensitive' as const } : undefined;
    const items: OverviewItem[] = [];
    let truncated = false;
    const take = OVERVIEW_PER_SOURCE + 1;
    const keep = <T>(rows: T[]): T[] => {
      if (rows.length > OVERVIEW_PER_SOURCE) truncated = true;
      return rows.slice(0, OVERVIEW_PER_SOURCE);
    };

    const archive = canUse(principal, 'document.read');
    if (archive && (!query.source || query.source === 'archive')) {
      const reach = reachOf({ kind: 'member', principal }, 'document.read');
      const rows = await this.prisma.companyDocument.findMany({
        where: {
          AND: [
            visibleWhere(reach),
            { archivedAt: null },
            ...(contains
              ? [{ OR: [{ title: contains }, { versions: { some: { fileName: contains } } }] }]
              : []),
          ],
        },
        include: { versions: { orderBy: { version: 'desc' }, take: 1 } },
        orderBy: { createdAt: 'desc' },
        take,
      });
      for (const r of keep(rows)) {
        const v = r.versions[0];
        items.push({
          source: 'archive',
          id: r.id,
          title: r.title,
          fileName: v?.fileName ?? null,
          mimeType: v?.mimeType ?? null,
          place: documentCategoryLabel(r.category),
          createdAt: r.createdAt.toISOString(),
          link: { documentId: r.id },
        });
      }
    }

    const attachments = canUse(principal, 'attachment.read');
    if (attachments && (!query.source || query.source === 'practice')) {
      const practiceWhere: Prisma.PracticeWhereInput =
        attachments.scope === 'tenant'
          ? {}
          : attachments.scope === 'assigned'
            ? {
                OR: [
                  { userId: principal.userId },
                  { holderUserId: principal.userId },
                  { assignedTo: principal.userId },
                ],
              }
            : personPracticesWhere(principal.userId);
      const rows = await this.prisma.practiceAttachment.findMany({
        where: {
          tenantId: principal.tenantId,
          practice: practiceWhere,
          ...(contains ? { fileName: contains } : {}),
        },
        select: {
          id: true,
          fileName: true,
          mimeType: true,
          createdAt: true,
          practice: { select: { id: true, payload: true } },
        },
        orderBy: { createdAt: 'desc' },
        take,
      });
      for (const r of keep(rows)) {
        const name = readPracticePayload(r.practice.payload).name ?? 'Pratica senza nome';
        items.push({
          source: 'practice',
          id: r.id,
          title: r.fileName,
          fileName: r.fileName,
          mimeType: r.mimeType,
          place: `Pratica «${name}»`,
          createdAt: r.createdAt.toISOString(),
          link: { practiceId: r.practice.id, attachmentId: r.id },
        });
      }
    }

    if (!query.source || query.source === 'register') {
      const registers = await this.readableRegisters(principal);
      if (registers.length > 0) {
        const rows = await this.prisma.sectorRecordAttachment.findMany({
          where: {
            orgId: principal.tenantId,
            ...(contains ? { fileName: contains } : {}),
            record: {
              OR: registers.map((r) => ({
                feature: r.feature,
                ...(r.onlyOwn ? { createdBy: principal.userId } : {}),
              })),
            },
          },
          select: {
            id: true,
            fileName: true,
            mimeType: true,
            createdAt: true,
            record: { select: { id: true, feature: true, title: true } },
          },
          orderBy: { createdAt: 'desc' },
          take,
        });
        const labels = new Map(registers.map((r) => [r.feature, r.label]));
        for (const r of keep(rows)) {
          items.push({
            source: 'register',
            id: r.id,
            title: r.fileName,
            fileName: r.fileName,
            mimeType: r.mimeType,
            place: `${labels.get(r.record.feature) ?? r.record.feature}: ${r.record.title}`,
            createdAt: r.createdAt.toISOString(),
            link: { feature: r.record.feature, recordId: r.record.id, attachmentId: r.id },
          });
        }
      }
    }

    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
    const limit = Math.min(Math.max(query.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    const page = Math.max(query.page ?? 1, 1);
    return {
      items: items.slice((page - 1) * limit, page * limit),
      page,
      limit,
      total: items.length,
      totalPages: Math.max(1, Math.ceil(items.length / limit)),
      truncated,
    };
  }

  /** The registers of the sector the person reads on the dashboard, with their reach. */
  private async readableRegisters(
    principal: Principal,
  ): Promise<Array<{ feature: string; label: string; onlyOwn: boolean }>> {
    const org = await this.prisma.tenant.findUnique({
      where: { id: principal.tenantId },
      select: { module: true, enabledFeatures: true },
    });
    if (!org) return [];
    const out: Array<{ feature: string; label: string; onlyOwn: boolean }> = [];
    for (const id of SECTOR_FEATURE_IDS) {
      const definition = sectorFeature(id);
      if (!definition || !hasRegister(id) || !sectorFeatureApplies(id, org.module)) continue;
      if (!org.enabledFeatures.includes(id)) continue;
      const grant = canUse(principal, `${id}.read` as Permission);
      if (grant)
        out.push({ feature: id, label: definition.label, onlyOwn: grant.scope !== 'tenant' });
    }
    return out;
  }
}

export type OverviewItem = {
  source: 'archive' | 'practice' | 'register';
  id: string;
  title: string;
  fileName: string | null;
  mimeType: string | null;
  /** Where it is kept, in words: its category, its practice, its register and entry. */
  place: string;
  createdAt: string;
  link: {
    documentId?: string;
    practiceId?: string;
    attachmentId?: string;
    feature?: string;
    recordId?: string;
  };
};

function archivedError(): CompanyDocumentError {
  return new CompanyDocumentError('Il documento è archiviato', 409, 'DOCUMENT_ARCHIVED');
}
