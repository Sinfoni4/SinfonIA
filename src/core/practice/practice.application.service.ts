import { createHash } from 'node:crypto';

import { defaultDocumentOcrService } from '../../ai/ocr/document-ocr.service.js';
import { NotFoundError } from '../../data/errors/errors.js';
import { AttachmentRepository } from '../../data/repositories/attachment.repository.js';
import { OutboxRepository } from '../../data/repositories/outbox.repository.js';
import { PracticeRepository } from '../../data/repositories/practice.repository.js';
import { AuditService } from '../../data/services/audit.service.js';
import { defaultStorageService, type StorageService } from '../../data/storage/storage.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { requireDatabase } from '../../runtime/runtime.guard.js';
import { csvCell } from '../../shared/csv.js';
import { authorize, scopedUserId, type Principal } from '../authz/authorization.service.js';
import { AttachmentRejectedError, DuplicateAttachmentError } from '../errors/attachment.errors.js';
import { attachmentUsage, recordUsage } from '../usage/usage.service.js';
import { PracticeWorkflow } from '../workflow/practice.workflow.js';
import { isClosedState, practiceStateLabel } from '../workflow/state-machine.js';

import { ATTACHMENT_OCR, type AttachmentOcrPayload } from './attachment-ocr.js';
import {
  practiceChecklist,
  requireExpectedKey,
  type ChecklistState,
} from './document-checklist.js';
import {
  fulfilWithAttachment,
  listDocumentRequests,
  requireOpenRequest,
  type FulfilledRequest,
} from './document-request.js';
import { isPersonPractice } from './practice-holder.js';
import { moduleOfTenant, resolvePracticeCreation, visibleSubState } from './practice-module.js';
import { exportFilterRange, exportFilterTitle } from './practice.export.js';
import { readPracticePayload } from './practice.payload.js';

import type { PracticeCommand } from './practice.commands.js';
import type { PracticeExportFilter } from './practice.export.js';
import type { PracticeKind, PracticePayloadKind } from './practice.payload.js';
import type { DocumentOcrService } from '../../ai/ocr/document-ocr.service.js';
import type { DocumentOcrResult } from '../../ai/ocr/ocr.types.js';
import type { DetectedFileKind } from '../../ai/ocr/text-extraction.js';
import type { PracticeAttachmentDTO } from '../../data/repositories/attachment.repository.js';
import type { PaginatedResult } from '../../data/repositories/practice.repository.js';
import type { PracticeDTO } from '../../data/types/domain.js';
import type { Permission } from '../authz/permissions.js';
import type { PracticeState } from '../types/workflow.types.js';
import type { PracticePriority, PrismaClient } from '@prisma/client';

export type PracticeActor = Principal;

const COMMAND_PERMISSIONS: Record<PracticeCommand['type'], Permission> = {
  CREATE_PRACTICE: 'practice.create',
  LIST_PRACTICES: 'practice.read',
  LIST_PRACTICE_DOCUMENTS: 'attachment.read',
  GET_PRACTICE_STATUS: 'practice.read',
  DELETE_PRACTICE: 'practice.delete',
  EXPORT_PRACTICES: 'practice.export',
  LIST_ORG_PRACTICES: 'practice.read',
  GET_ORG_PRACTICE_STATUS: 'practice.read',
  TRANSITION_ORG_PRACTICE: 'practice.transition',
  CONFIRM_TRANSITION: 'practice.transition',
  CONFIRM_DELETE: 'practice.delete',
  CANCEL_PRACTICE: 'practice.cancel',
  CONFIRM_CANCEL: 'practice.cancel',
};

/** Fase 2B: the priorities in Italian (export, chat). */
export const PRIORITY_LABELS: Record<PracticePriority, string> = {
  LOW: 'bassa',
  NORMAL: 'normale',
  HIGH: 'alta',
  URGENT: 'urgente',
};

/** Practices per page of the organization list in chat. */
export const ORG_PRACTICES_PAGE_SIZE = 10;
// Practices matching a name looked at when searching the whole organization.
const ORG_NAME_LOOKUP_LIMIT = 50;

export type PracticeView = {
  id: string;
  tenantId: string;
  userId: string;
  status: PracticeState;
  version: number;
  schemaVersion: number;
  name: string;
  kind: PracticePayloadKind;
  typeLabel: string;
  summary: string;
  payload: unknown;
  createdAt: Date;
  updatedAt: Date;
  /** A4: who follows the practice, if anyone. */
  assignedTo: string | null;
  /** AGX-03: the person the practice was opened for; null = its creator. */
  holderUserId: string | null;
  /** A05: the sub-state of the module inside the common state, if any. */
  subState: string | null;
  /** A04: the values of the fields the module declares for the kind. */
  fields: Record<string, unknown>;
  /** Fase 2B: the priority, the cancellation (when and why) and whether it waits for the company. */
  priority: PracticePriority;
  cancelledAt: Date | null;
  cancelReason: string | null;
  waitingOnCompany: boolean;
};

export type PracticePaginationParams = {
  tenantId: string;
  /** The person's practices: created by them or opened for them (AGX-03). */
  userId?: string;
  /** B2: the person's practices or those assigned to them. */
  reachableBy?: string;
  assignedTo?: string;
  status?: PracticeState;
  /** Fase 2B: only this priority, only those waiting for the company. */
  priority?: PracticePriority;
  waiting?: boolean;
  search?: string;
  page?: number;
  limit?: number;
  sortBy?: 'createdAt' | 'updatedAt' | 'priority';
  sortOrder?: 'asc' | 'desc';
};

export type PracticeExportResult = {
  filter: PracticeExportFilter;
  title: string;
  csv: string;
  /** Number of exported practices. */
  count: number;
};

// Practices read per query during an export.
const EXPORT_BATCH_SIZE = 1000;

export type PracticeCommandResult =
  | { type: 'created'; practice: PracticeView }
  | { type: 'list'; practices: PracticeView[] }
  /** AGX-12b: what each practice expects, the files sent and the documents asked for. */
  | { type: 'documents'; practices: PracticeDocuments[]; more: number }
  | { type: 'status'; practice: PracticeView }
  | { type: 'deleted'; practice: PracticeView }
  | { type: 'export'; result: PracticeExportResult; send: boolean }
  /** `orgHint`: the caller may search the whole organization with an explicit request. */
  | { type: 'not_found'; name: string; orgHint?: boolean }
  | {
      type: 'org_list';
      practices: Array<PracticeView & { own: boolean }>;
      page: number;
      totalPages: number;
      total: number;
    }
  | { type: 'org_status'; practice: PracticeView; own: boolean }
  /** Several practices of the organization have that name: nothing is done. */
  | { type: 'ambiguous'; name: string; practices: PracticeView[] }
  /** The caller's permission covers only their own practices. */
  | { type: 'org_view_denied' }
  /** The practice belongs to someone else: the person confirms before the transition. */
  | { type: 'confirm_transition'; practice: PracticeView; nextState: PracticeState }
  /** S05: a deletion is asked before it is done; «sì» confirms it. */
  | { type: 'confirm_delete'; practice: PracticeView }
  /** AGX-03: the practice was opened for the person by someone else, who alone deletes it. */
  | { type: 'delete_denied'; practice: PracticeView }
  | { type: 'transitioned'; practice: PracticeView }
  /** Fase 2B: a cancellation needs a reason: the person writes it after the name. */
  | { type: 'cancel_needs_reason'; name: string }
  /** Fase 2B: a cancellation is asked before it is done; «sì» confirms it. */
  | { type: 'confirm_cancel'; practice: PracticeView; reason: string }
  | { type: 'cancel_closed'; practice: PracticeView }
  | { type: 'cancelled'; practice: PracticeView };

/** The state of a file for the person: confirmed, being read, to check, unreadable, refused. */
export type ChatFileState =
  'confirmed' | 'read' | 'to_check' | 'reading' | 'unreadable' | 'rejected';

export type PracticeDocuments = {
  name: string;
  status: PracticeState;
  expected: Array<{ label: string; required: boolean; state: ChecklistState }>;
  /** Files that are not an expected document (most recent first, at most 5). */
  files: Array<{ fileName: string; state: ChatFileState }>;
  otherFiles: number;
  requests: Array<{ label: string | null; message: string; dueDate: string | null }>;
};

/** Practices shown at once by «documenti». */
const CHAT_DOCUMENT_PRACTICES = 5;

function chatFileState(a: {
  ocrStatus: string;
  ocrResult: unknown;
  validatedAt: Date | null;
  rejectedAt: Date | null;
}): ChatFileState {
  if (a.rejectedAt) return 'rejected';
  if (a.validatedAt) return 'confirmed';
  if (a.ocrStatus === 'FAILED') return 'unreadable';
  if (a.ocrStatus === 'PENDING' || a.ocrStatus === 'PROCESSING') return 'reading';
  return (a.ocrResult as { reviewRequired?: unknown } | null)?.reviewRequired === true
    ? 'to_check'
    : 'read';
}

export const DEFAULT_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

// The stored MIME type comes from the detected content, never from the client declaration.
const MIME_BY_KIND: Record<DetectedFileKind, string> = {
  pdf: 'application/pdf',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  text: 'text/plain',
};

function toView(dto: PracticeDTO): PracticeView {
  const payload = readPracticePayload(dto.payload);
  const name = payload.name ?? `Pratica ${dto.id.slice(0, 8)}`;

  return {
    id: dto.id,
    tenantId: dto.tenantId,
    userId: dto.userId,
    status: dto.status,
    version: dto.version,
    schemaVersion: payload.schemaVersion,
    name,
    kind: payload.kind,
    typeLabel: payload.typeLabel,
    summary: payload.name ? payload.summary : `${payload.typeLabel} ${name}`,
    payload: dto.payload,
    createdAt: dto.createdAt,
    updatedAt: dto.updatedAt,
    assignedTo: dto.assignedTo ?? null,
    holderUserId: dto.holderUserId ?? null,
    subState: visibleSubState(payload, dto.status),
    fields: payload.fields,
    priority: dto.priority ?? 'NORMAL',
    cancelledAt: dto.cancelledAt ?? null,
    cancelReason: dto.cancelReason ?? null,
    waitingOnCompany: dto.waiting === true,
  };
}

/**
 * Canonical application service for every practice use case.
 *
 * HTTP, Telegram and the scheduler are transport adapters: they must not
 * create or transition practices by themselves. This service is the only
 * write path and always uses a real persisted user.
 */
export class PracticeApplicationService {
  private readonly workflow: PracticeWorkflow;
  private readonly repository: PracticeRepository;
  private readonly attachmentRepository: AttachmentRepository;
  private readonly storageService: StorageService;
  private readonly ocrService: DocumentOcrService;

  private readonly maxAttachmentBytes: number;

  private readonly retryFailedOcr: boolean;

  constructor(
    private readonly prisma: PrismaClient,
    options?: {
      storageService?: StorageService;
      ocrService?: DocumentOcrService;
      attachmentRepository?: AttachmentRepository;
      maxAttachmentBytes?: number;
      /**
       * AGX-08: a failed read is retried in the background (default). Off, the file is marked
       * FAILED at once, as before, for processes that run no outbox dispatcher.
       */
      retryFailedOcr?: boolean;
    },
  ) {
    this.workflow = new PracticeWorkflow(prisma);
    this.repository = new PracticeRepository(prisma);
    this.attachmentRepository = options?.attachmentRepository ?? new AttachmentRepository(prisma);
    this.storageService = options?.storageService ?? defaultStorageService;
    this.ocrService = options?.ocrService ?? defaultDocumentOcrService;
    this.maxAttachmentBytes = options?.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
    this.retryFailedOcr = options?.retryFailedOcr ?? true;
  }

  getMaxAttachmentBytes(): number {
    return this.maxAttachmentBytes;
  }

  async createPractice(input: {
    tenantId: string;
    userId: string;
    name: string;
    /** Omitted: the default kind of the organization's module (A02). */
    kind?: PracticeKind;
    /** A04: the fields the module declares for the kind. */
    fields?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
    /**
     * AGX-03: the person the practice is opened for. The caller checks that the actor may choose
     * it (`practice.assign`); here it must be an active member of the organization.
     */
    holderUserId?: string | null;
    /**
     * AGX-04: who acts, when not the owner (a person working through a delegation): recorded in
     * the audit as the creator; the practice still belongs to `userId`.
     */
    actorUserId?: string;
    /** AGX-07: the organization that acts through a delegation, for the usage events. */
    actorOrgId?: string;
    /** Fase 2B: saved as a draft, to be opened later. */
    draft?: boolean;
  }): Promise<PracticeView> {
    const name = input.name.trim();
    if (!name) throw new NotFoundError('Practice name is required');

    const module = await moduleOfTenant(this.prisma, input.tenantId);
    const { kind, fields } = resolvePracticeCreation(module, {
      kind: input.kind,
      fields: input.fields,
    });
    // Fields and sub-state go only through the module's checks, never through free metadata.
    const metadata = { ...(input.metadata ?? {}) };
    delete metadata.fields;
    delete metadata.subState;
    const dto = await this.workflow.createPractice({
      tenantId: input.tenantId,
      userId: input.userId,
      name,
      kind,
      metadata: fields ? { ...metadata, fields } : metadata,
      holderUserId: input.holderUserId,
      actorUserId: input.actorUserId,
      actorOrgId: input.actorOrgId,
      draft: input.draft,
    });
    return toView(dto);
  }

  /** Fase 2B: cancels a practice not closed yet; the caller checked `practice.cancel`. */
  async cancelPractice(input: {
    tenantId: string;
    userId: string;
    practiceId: string;
    reason: string;
    actorOrgId?: string;
  }): Promise<PracticeView> {
    return toView(await this.workflow.cancelPractice(input));
  }

  /** Fase 2B: the priority of a practice; the caller checked `practice.prioritize`. */
  async setPriority(input: {
    tenantId: string;
    userId: string;
    practiceId: string;
    priority: PracticePriority;
    actorOrgId?: string;
  }): Promise<PracticeView> {
    return toView(await this.workflow.setPriority(input));
  }

  async transitionPractice(input: {
    tenantId: string;
    userId: string;
    practiceId: string;
    nextState: PracticeState;
    /** Set when the caller reaches only their own practices. */
    ownerUserId?: string;
    /** AGX-07: the organization that acts through a delegation, for the usage events. */
    actorOrgId?: string;
  }): Promise<PracticeView> {
    const dto = await this.workflow.transitionPractice({
      tenantId: input.tenantId,
      userId: input.userId,
      practiceId: input.practiceId,
      nextState: input.nextState,
      ownerUserId: input.ownerUserId,
      actorOrgId: input.actorOrgId,
    });
    return toView(dto);
  }

  async listPractices(input: {
    tenantId: string;
    userId?: string;
    status?: PracticeState;
    search?: string;
    limit?: number;
  }): Promise<PracticeView[]> {
    requireDatabase();

    const rows = await this.repository.listPractices(input.tenantId, {
      userId: input.userId,
      status: input.status,
      search: input.search,
      ...(typeof input.limit === 'number' && input.limit > 0 ? { limit: input.limit } : {}),
    });
    return rows.map(toView);
  }

  async listPracticesPaginated(
    input: PracticePaginationParams,
  ): Promise<PaginatedResult<PracticeView>> {
    requireDatabase();

    const result = await this.repository.findPracticesPaginated(input.tenantId, {
      userId: input.userId,
      reachableBy: input.reachableBy,
      assignedTo: input.assignedTo,
      status: input.status,
      priority: input.priority,
      waiting: input.waiting,
      search: input.search,
      page: input.page,
      limit: input.limit,
      sortBy: input.sortBy,
      sortOrder: input.sortOrder,
    });

    return {
      items: result.items.map(toView),
      total: result.total,
      page: result.page,
      limit: result.limit,
      totalPages: result.totalPages,
    };
  }

  async getPractice(input: {
    tenantId: string;
    practiceId: string;
    /** Reachable when it is this person's: created by them or opened for them (AGX-03). */
    userId?: string;
    /** B2: also reachable when assigned to this person. */
    reachableBy?: string;
  }): Promise<PracticeView> {
    requireDatabase();

    const dto = await this.repository.getPracticeById(input.tenantId, input.practiceId);
    if (input.userId && !isPersonPractice(dto, input.userId)) {
      throw new NotFoundError('Practice not found');
    }
    if (
      input.reachableBy &&
      !isPersonPractice(dto, input.reachableBy) &&
      dto.assignedTo !== input.reachableBy
    ) {
      throw new NotFoundError('Practice not found');
    }
    return toView(dto);
  }

  /** Fase 2B: whether the practice waits for the company (an open request, an integration). */
  async isWaiting(tenantId: string, practiceId: string): Promise<boolean> {
    requireDatabase();
    return this.repository.isWaiting(tenantId, practiceId);
  }

  /** The view with «in attesa dell'azienda», for the answers that show one practice. */
  private async withWaiting(practice: PracticeView): Promise<PracticeView> {
    return {
      ...practice,
      waitingOnCompany: await this.repository.isWaiting(practice.tenantId, practice.id),
    };
  }

  async deletePractice(input: {
    tenantId: string;
    practiceId: string;
    userId?: string;
  }): Promise<PracticeView> {
    requireDatabase();

    return withTransaction(this.prisma, async (tx) => {
      const repository = new PracticeRepository(tx);
      const audit = new AuditService(tx);

      const dto = await repository.getPracticeById(input.tenantId, input.practiceId);
      // Only its creator deletes a practice: not the person it was opened for (AGX-03).
      if (input.userId && dto.userId !== input.userId) {
        throw new NotFoundError('Practice not found');
      }

      await repository.deletePracticeById(input.tenantId, input.practiceId);
      await audit.logEvent({
        tenantId: input.tenantId,
        userId: input.userId ?? null,
        eventType: 'PRACTICE_DELETED',
        payload: { practiceId: input.practiceId },
      });

      return toView(dto);
    });
  }

  async addAttachment(input: {
    tenantId: string;
    userId: string;
    practiceId: string;
    fileName: string;
    mimeType: string;
    content: Buffer | Uint8Array;
    hint?: string;
    /**
     * AGX-01: the person confirmed sending a file they already sent; without it the same content
     * in one of their practices (or in this one) is refused with DuplicateAttachmentError.
     */
    allowDuplicate?: boolean;
    /** Where the file came from, for the audit (`dashboard`, `telegram`, `whatsapp`). */
    channel?: string;
    /**
     * AGX-04: sent through a delegation already checked by the caller: any practice of the tenant,
     * not only the uploader's own (they are not a member of it).
     */
    delegated?: boolean;
    /** AGX-05: the expected document of the practice's type this file is. */
    expectedKey?: string | null;
    /** AGX-06: the open request this file answers; otherwise matched when unambiguous. */
    requestId?: string;
    /** AGX-07: the organization that sends it through a delegation, for the usage events. */
    actorOrgId?: string;
  }): Promise<{
    attachment: PracticeAttachmentDTO;
    practice: PracticeView;
    ocrResult?: DocumentOcrResult;
    /** AGX-06: the request this file fulfilled, if any. */
    fulfilledRequest?: FulfilledRequest | null;
  }> {
    requireDatabase();

    const practice = await this.getPractice({
      tenantId: input.tenantId,
      practiceId: input.practiceId,
      ...(input.delegated ? {} : { userId: input.userId }),
    });

    if (input.expectedKey) requireExpectedKey(practice.payload, input.expectedKey);
    if (input.requestId) {
      await requireOpenRequest(this.prisma, {
        tenantId: input.tenantId,
        practiceId: input.practiceId,
        requestId: input.requestId,
      });
    }
    const mimeType = this.validateAttachment(input.content);
    const contentHash = createHash('sha256').update(input.content).digest('hex');
    const duplicateOf = await this.findDuplicate(
      input.tenantId,
      input.userId,
      input.practiceId,
      contentHash,
    );
    if (duplicateOf && !input.allowDuplicate) {
      throw new DuplicateAttachmentError(duplicateOf);
    }

    const storageResult = await this.storageService.save(
      input.tenantId,
      input.fileName,
      input.content,
      mimeType,
    );

    // AGX-08: a failed read waits for the background one (PENDING) instead of failing at once.
    let ocrStatus: 'COMPLETED' | 'FAILED' | 'PENDING' = 'COMPLETED';
    let ocrResult: DocumentOcrResult | undefined;
    try {
      ocrResult = await this.ocrService.processDocument(
        input.content,
        mimeType,
        input.fileName,
        input.hint,
      );
    } catch {
      ocrStatus = this.retryFailedOcr ? 'PENDING' : 'FAILED';
    }

    let attachment: PracticeAttachmentDTO;
    try {
      attachment = await this.attachmentRepository.createAttachment(input.tenantId, {
        practiceId: input.practiceId,
        fileName: input.fileName,
        mimeType,
        fileSize: storageResult.fileSize,
        storagePath: storageResult.storagePath,
        ocrStatus,
        ocrResult,
        contentHash,
        expectedKey: input.expectedKey ?? null,
      });
    } catch (err: unknown) {
      // Without its record the stored file could never be listed or deleted: remove it.
      await this.storageService
        .delete(input.tenantId, storageResult.storagePath)
        .catch(() => undefined);
      throw err;
    }

    // AGX-01: every file received leaves a trace, without its name or content. AGX-07: with its
    // usage (the document, and the pages read with OCR), in the same transaction.
    const usage = attachmentUsage(attachment.id, ocrResult);
    try {
      await withTransaction(this.prisma, async (tx) => {
        await new AuditService(tx).logEvent({
          tenantId: input.tenantId,
          userId: input.userId,
          eventType: 'ATTACHMENT_ADDED',
          payload: {
            practiceId: input.practiceId,
            attachmentId: attachment.id,
            ocrStatus,
            documentType: ocrResult?.documentType ?? null,
            channel: input.channel ?? null,
            duplicateOf: duplicateOf?.attachmentId ?? null,
          },
        });
        await recordUsage(
          tx,
          usage.map((u) => ({
            ...u,
            tenantId: input.tenantId,
            actorOrgId: input.actorOrgId,
            userId: input.userId,
            practiceId: input.practiceId,
          })),
        );
        // AGX-08: the read is tried again in the background, with the file's own record.
        if (ocrStatus === 'PENDING') {
          await new OutboxRepository(tx).createMessage({
            tenantId: input.tenantId,
            eventType: ATTACHMENT_OCR,
            payload: {
              attachmentId: attachment.id,
              practiceId: input.practiceId,
              userId: input.userId,
              channel: input.channel ?? null,
              actorOrgId: input.actorOrgId ?? null,
            } satisfies AttachmentOcrPayload,
          });
        }
      });
    } catch (err: unknown) {
      // A file without its trace is not kept: the person sends it again.
      await this.attachmentRepository
        .deleteAttachment(input.tenantId, attachment.id)
        .catch(() => undefined);
      await this.storageService
        .delete(input.tenantId, storageResult.storagePath)
        .catch(() => undefined);
      throw err;
    }

    let updatedPractice = practice;
    if (ocrResult) {
      const currentPayload =
        practice.payload && typeof practice.payload === 'object'
          ? (practice.payload as Record<string, unknown>)
          : {};

      const existingAttachments = Array.isArray(currentPayload.attachments)
        ? (currentPayload.attachments as unknown[])
        : [];

      const enrichedPayload = {
        ...currentPayload,
        attachments: [
          ...existingAttachments,
          {
            id: attachment.id,
            fileName: attachment.fileName,
            mimeType: attachment.mimeType,
            uploadedAt: attachment.createdAt.toISOString(),
            ocrStatus,
            documentType: ocrResult.documentType,
            reviewRequired: ocrResult.reviewRequired,
          },
        ],
        lastOcrResult: ocrResult,
      };

      const updatedDto = await this.repository.updatePracticePayload(
        input.tenantId,
        input.practiceId,
        enrichedPayload,
      );
      updatedPractice = toView(updatedDto);
    }

    // AGX-06: the file answers an open request of the practice. The file is kept even if the
    // request changed meanwhile (cancelled, answered by another file).
    let fulfilledRequest: FulfilledRequest | null = null;
    try {
      fulfilledRequest = await fulfilWithAttachment(this.prisma, {
        tenantId: input.tenantId,
        practiceId: input.practiceId,
        attachmentId: attachment.id,
        expectedKey: attachment.expectedKey,
        actorUserId: input.userId,
        requestId: input.requestId,
      });
    } catch {
      fulfilledRequest = null;
    }

    return {
      attachment,
      practice: updatedPractice,
      ocrResult,
      fulfilledRequest,
    };
  }

  /** Enforces size and format limits; returns the MIME type detected from the content. */
  /**
   * AGX-01: the same content already attached to this practice or to one of the person's own
   * practices. Practices of others are never looked at, so the answer reveals nothing about them.
   */
  private async findDuplicate(
    tenantId: string,
    userId: string,
    practiceId: string,
    contentHash: string,
  ): Promise<DuplicateAttachmentError['duplicate'] | null> {
    const found = await this.prisma.practiceAttachment.findFirst({
      where: {
        tenantId,
        contentHash,
        OR: [{ practiceId }, { practice: { OR: [{ userId }, { holderUserId: userId }] } }],
      },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        createdAt: true,
        practiceId: true,
        practice: { select: { payload: true } },
      },
    });
    if (!found) return null;
    return {
      attachmentId: found.id,
      practiceId: found.practiceId,
      practiceName: readPracticePayload(found.practice.payload).name ?? 'Pratica senza nome',
      uploadedAt: found.createdAt,
    };
  }

  private validateAttachment(content: Buffer | Uint8Array): string {
    if (content.length === 0) {
      throw new AttachmentRejectedError('EMPTY_ATTACHMENT', 'The attached file is empty');
    }
    if (content.length > this.maxAttachmentBytes) {
      const maxMb = Math.round((this.maxAttachmentBytes / 1024 / 1024) * 10) / 10;
      throw new AttachmentRejectedError(
        'ATTACHMENT_TOO_LARGE',
        `The attached file exceeds the ${maxMb} MB limit`,
      );
    }
    const kind = this.ocrService.detectFileKind(content);
    if (!kind) {
      throw new AttachmentRejectedError(
        'UNSUPPORTED_MEDIA_TYPE',
        'Unsupported file format: allowed formats are PDF, JPEG, PNG, WEBP and plain text',
      );
    }
    return MIME_BY_KIND[kind];
  }

  async listAttachments(input: {
    tenantId: string;
    practiceId: string;
    userId?: string;
    reachableBy?: string;
  }): Promise<PracticeAttachmentDTO[]> {
    requireDatabase();

    await this.getPractice({
      tenantId: input.tenantId,
      practiceId: input.practiceId,
      userId: input.userId,
      reachableBy: input.reachableBy,
    });

    return this.attachmentRepository.listAttachmentsByPractice(input.tenantId, input.practiceId);
  }

  /**
   * The file of an attachment, with the same access check as the practice (own-scoped callers
   * only reach their own practices). The attachment must belong to that practice.
   */
  async downloadAttachment(input: {
    tenantId: string;
    practiceId: string;
    attachmentId: string;
    userId?: string;
    reachableBy?: string;
  }): Promise<{ fileName: string; mimeType: string; content: Buffer }> {
    requireDatabase();
    await this.getPractice({
      tenantId: input.tenantId,
      practiceId: input.practiceId,
      userId: input.userId,
      reachableBy: input.reachableBy,
    });
    const attachment = await this.attachmentRepository.getAttachmentById(
      input.tenantId,
      input.attachmentId,
    );
    if (attachment.practiceId !== input.practiceId) {
      throw new NotFoundError('Attachment not found');
    }
    const content = await this.storageService.read(input.tenantId, attachment.storagePath);
    return { fileName: attachment.fileName, mimeType: attachment.mimeType, content };
  }

  /**
   * CSV export of a tenant's (or a user's) practices. Read from the database in batches with the
   * date filter applied in the query, and without payloads, so memory does not grow with the
   * number or size of the practices (10,000 practices are covered by a test).
   */
  async exportPractices(input: {
    tenantId: string;
    userId?: string;
    filter: PracticeExportFilter;
    /** Manual exports are audited (D5): who, through which channel, what perimeter, how many. */
    audit?: { actorUserId: string; channel: string };
  }): Promise<PracticeExportResult> {
    requireDatabase();
    const range = exportFilterRange(input.filter);
    const lines: string[] = [];
    let after: { createdAt: Date; id: string } | undefined;

    for (;;) {
      const batch = await this.repository.findExportBatch(input.tenantId, {
        userId: input.userId,
        ...range,
        ...(after ? { after } : {}),
        take: EXPORT_BATCH_SIZE,
      });
      for (const row of batch) {
        const name = row.name?.trim() || `Pratica ${row.id.slice(0, 8)}`;
        // Fase 2B: the state in the words of the specification and the priority.
        lines.push(
          [
            csvCell(name),
            csvCell(row.createdAt.toISOString()),
            csvCell(practiceStateLabel(row.status)),
            csvCell(PRIORITY_LABELS[row.priority]),
          ].join(','),
        );
      }
      if (batch.length < EXPORT_BATCH_SIZE) break;
      const last = batch[batch.length - 1];
      after = { createdAt: last.createdAt, id: last.id };
    }

    if (input.audit) {
      await new AuditService(this.prisma).logEvent({
        tenantId: input.tenantId,
        userId: input.audit.actorUserId,
        eventType: 'EXPORT_GENERATED',
        payload: {
          channel: input.audit.channel,
          scope: input.userId ? 'own' : 'tenant',
          filter: input.filter,
          rows: lines.length,
        },
      });
    }

    return {
      filter: input.filter,
      title: exportFilterTitle(input.filter),
      csv: lines.length === 0 ? '' : `Nome,Data Creazione,Stato,Priorità\n${lines.join('\n')}\n`,
      count: lines.length,
    };
  }

  async executeCommand(
    command: PracticeCommand,
    actor: PracticeActor,
    /** Channel of the request, recorded in the audit of exports. */
    options: { channel?: string } = {},
  ): Promise<PracticeCommandResult> {
    const grant = authorize(actor, COMMAND_PERMISSIONS[command.type]);
    // Default view (C2): text commands work on the actor's own practices; the organization only
    // through the explicit commands below, and never beyond the permission.
    switch (command.type) {
      case 'CREATE_PRACTICE':
        return {
          type: 'created',
          practice: await this.createPractice({
            tenantId: actor.tenantId,
            userId: actor.userId,
            // The module of the organization decides the kind (A02).
            name: command.payload.name,
          }),
        };

      case 'LIST_PRACTICES':
        return {
          type: 'list',
          practices: await this.listPractices({
            tenantId: actor.tenantId,
            userId: actor.userId,
          }),
        };

      case 'LIST_PRACTICE_DOCUMENTS': {
        const named = command.payload.name;
        if (named) {
          const practice = await this.findPracticeByName(actor, named);
          if (!practice) return { type: 'not_found', name: named };
          return {
            type: 'documents',
            practices: [await this.practiceDocuments(actor.tenantId, practice)],
            more: 0,
          };
        }
        const open = (
          await this.listPractices({ tenantId: actor.tenantId, userId: actor.userId })
        ).filter((p) => !isClosedState(p.status));
        return {
          type: 'documents',
          practices: await Promise.all(
            open
              .slice(0, CHAT_DOCUMENT_PRACTICES)
              .map((p) => this.practiceDocuments(actor.tenantId, p)),
          ),
          more: Math.max(0, open.length - CHAT_DOCUMENT_PRACTICES),
        };
      }

      case 'GET_PRACTICE_STATUS': {
        const practice = await this.findPracticeByName(actor, command.payload.name);
        return practice
          ? { type: 'status', practice: await this.withWaiting(practice) }
          : {
              type: 'not_found',
              name: command.payload.name,
              ...(grant.scope === 'tenant' ? { orgHint: true } : {}),
            };
      }

      case 'LIST_ORG_PRACTICES': {
        if (grant.scope !== 'tenant') return { type: 'org_view_denied' };
        const page = await this.listPracticesPaginated({
          tenantId: actor.tenantId,
          page: command.payload.page,
          limit: ORG_PRACTICES_PAGE_SIZE,
          sortBy: 'updatedAt',
          sortOrder: 'desc',
        });
        return {
          type: 'org_list',
          practices: page.items.map((p) => ({ ...p, own: isPersonPractice(p, actor.userId) })),
          page: page.page,
          totalPages: page.totalPages,
          total: page.total,
        };
      }

      case 'GET_ORG_PRACTICE_STATUS': {
        if (grant.scope !== 'tenant') return { type: 'org_view_denied' };
        const found = await this.findOrgPracticesByName(actor, command.payload.name);
        if (found.length === 0) return { type: 'not_found', name: command.payload.name };
        if (found.length > 1) {
          return { type: 'ambiguous', name: command.payload.name, practices: found };
        }
        return {
          type: 'org_status',
          practice: await this.withWaiting(found[0]),
          own: isPersonPractice(found[0], actor.userId),
        };
      }

      case 'TRANSITION_ORG_PRACTICE': {
        if (grant.scope !== 'tenant') return { type: 'org_view_denied' };
        const found = await this.findOrgPracticesByName(actor, command.payload.name);
        if (found.length === 0) return { type: 'not_found', name: command.payload.name };
        if (found.length > 1) {
          return { type: 'ambiguous', name: command.payload.name, practices: found };
        }
        const practice = found[0];
        if (!isPersonPractice(practice, actor.userId)) {
          return { type: 'confirm_transition', practice, nextState: command.payload.nextState };
        }
        return {
          type: 'transitioned',
          practice: await this.transitionPractice({
            tenantId: actor.tenantId,
            userId: actor.userId,
            practiceId: practice.id,
            nextState: command.payload.nextState,
          }),
        };
      }

      case 'CONFIRM_TRANSITION': {
        // Checked again at confirmation: the role or the practice may have changed meanwhile.
        await this.getPractice({
          tenantId: actor.tenantId,
          practiceId: command.payload.practiceId,
          userId: scopedUserId(grant),
        });
        return {
          type: 'transitioned',
          practice: await this.transitionPractice({
            tenantId: actor.tenantId,
            userId: actor.userId,
            practiceId: command.payload.practiceId,
            nextState: command.payload.nextState,
          }),
        };
      }

      case 'DELETE_PRACTICE': {
        const practice = await this.findPracticeByName(actor, command.payload.name);
        if (!practice) {
          return { type: 'not_found', name: command.payload.name };
        }
        // AGX-03: a practice opened for the person by someone else is deleted only by its creator.
        if (practice.userId !== actor.userId) return { type: 'delete_denied', practice };

        // S05: never deleted by the command itself: the person confirms first.
        return { type: 'confirm_delete', practice };
      }

      case 'CONFIRM_DELETE': {
        // Checked again at confirmation: own practice (the permission is "own" for every role).
        const practice = await this.getPractice({
          tenantId: actor.tenantId,
          practiceId: command.payload.practiceId,
          userId: scopedUserId(grant) ?? actor.userId,
        });
        return {
          type: 'deleted',
          practice: await this.deletePractice({
            tenantId: actor.tenantId,
            practiceId: practice.id,
            userId: actor.userId,
          }),
        };
      }

      case 'CANCEL_PRACTICE': {
        const { name, reason } = command.payload;
        // Staff look in the whole organization (one practice with that name), others in theirs.
        let practice: PracticeView | null;
        if (grant.scope === 'tenant') {
          const found = await this.findOrgPracticesByName(actor, name);
          if (found.length > 1) return { type: 'ambiguous', name, practices: found };
          practice = found[0] ?? null;
        } else {
          practice = await this.findPracticeByName(actor, name);
        }
        if (!practice) return { type: 'not_found', name };
        if (isClosedState(practice.status)) return { type: 'cancel_closed', practice };
        if (!reason) return { type: 'cancel_needs_reason', name: practice.name };
        return { type: 'confirm_cancel', practice, reason };
      }

      case 'CONFIRM_CANCEL': {
        // Checked again at confirmation: the role or the practice may have changed meanwhile.
        await this.getPractice({
          tenantId: actor.tenantId,
          practiceId: command.payload.practiceId,
          userId: scopedUserId(grant),
        });
        return {
          type: 'cancelled',
          practice: await this.cancelPractice({
            tenantId: actor.tenantId,
            userId: actor.userId,
            practiceId: command.payload.practiceId,
            reason: command.payload.reason,
          }),
        };
      }

      case 'EXPORT_PRACTICES':
        return {
          type: 'export',
          // D5: an export by text command is always of the caller's own practices.
          result: await this.exportPractices({
            tenantId: actor.tenantId,
            userId: actor.userId,
            filter: command.payload.filter,
            audit: { actorUserId: actor.userId, channel: options.channel ?? 'api' },
          }),
          send: command.payload.send,
        };
    }
  }

  /** Practices of the whole organization with exactly that name (case-insensitive). */
  private async findOrgPracticesByName(
    actor: PracticeActor,
    name: string,
  ): Promise<PracticeView[]> {
    const needle = name.trim().toLowerCase();
    if (!needle) return [];
    const practices = await this.listPractices({
      tenantId: actor.tenantId,
      search: name.trim(),
      limit: ORG_NAME_LOOKUP_LIMIT,
    });
    return practices.filter((practice) => practice.name.toLowerCase() === needle);
  }

  /** AGX-12b: the documents of one practice the caller reaches, for the chat. */
  private async practiceDocuments(
    tenantId: string,
    practice: PracticeView,
  ): Promise<PracticeDocuments> {
    const [checklist, attachments, requests] = await Promise.all([
      practiceChecklist(this.prisma, { tenantId, practiceId: practice.id }),
      this.prisma.practiceAttachment.findMany({
        where: { tenantId, practiceId: practice.id, expectedKey: null },
        orderBy: { createdAt: 'desc' },
        select: {
          fileName: true,
          ocrStatus: true,
          ocrResult: true,
          validatedAt: true,
          rejectedAt: true,
        },
      }),
      listDocumentRequests(this.prisma, { tenantId, practiceId: practice.id }),
    ]);
    return {
      name: practice.name,
      status: practice.status,
      expected: checklist.items.map((i) => ({
        label: i.label,
        required: i.required,
        state: i.state,
      })),
      files: attachments.slice(0, 5).map((a) => ({
        fileName: a.fileName,
        state: chatFileState(a),
      })),
      otherFiles: Math.max(0, attachments.length - 5),
      requests: requests
        .filter((r) => r.status === 'OPEN')
        .map((r) => ({ label: r.expectedLabel, message: r.message, dueDate: r.dueDate })),
    };
  }

  private async findPracticeByName(
    actor: PracticeActor,
    name: string,
  ): Promise<PracticeView | null> {
    const needle = name.trim().toLowerCase();
    if (!needle) return null;

    const practices = await this.listPractices({
      tenantId: actor.tenantId,
      userId: actor.userId,
    });
    return practices.find((practice) => practice.name.toLowerCase() === needle) ?? null;
  }
}
