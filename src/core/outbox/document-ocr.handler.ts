import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { DOCUMENT_OCR, type DocumentOcrPayload } from '../documents/company-document.service.js';
import { attachmentUsage, recordUsage } from '../usage/usage.service.js';

import type { OutboxDelivery, OutboxEventHandler } from './outbox.delivery.js';
import type { DocumentOcrService } from '../../ai/ocr/document-ocr.service.js';
import type { DocumentOcrResult } from '../../ai/ocr/ocr.types.js';
import type { ClaimedOutboxMessage } from '../../data/repositories/outbox.repository.js';
import type { StorageService } from '../../data/storage/storage.service.js';
import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * Fase 2A: reads again, in the background, a file of the archive whose read failed on upload (as
 * AttachmentOcrHandler does for the practices). A failure is thrown, so the dispatcher retries it
 * with backoff; the last allowed attempt marks the file `FAILED`, and a person fills its data in.
 * Only a file still `PENDING` is changed, so a repeated delivery does nothing twice. The category
 * and dates of the document are left as they are: a person may already have set them.
 */
export class DocumentOcrHandler implements OutboxEventHandler {
  readonly eventType = DOCUMENT_OCR;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly deps: {
      ocrService: Pick<DocumentOcrService, 'processDocument'>;
      storageService: Pick<StorageService, 'read'>;
      /** Attempts in the background, at most the outbox's own limit. */
      maxAttempts: number;
    },
  ) {}

  resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    return Promise.resolve([{ target: 'ocr', send: () => this.read(message) }]);
  }

  private async read(message: ClaimedOutboxMessage): Promise<void> {
    const payload = message.payload as DocumentOcrPayload;
    const file = await this.prisma.companyDocumentVersion.findFirst({
      where: { id: payload.versionId, orgId: message.tenantId },
      select: {
        id: true,
        documentId: true,
        fileName: true,
        mimeType: true,
        storagePath: true,
        ocrStatus: true,
      },
    });
    if (file?.ocrStatus !== 'PENDING') return;

    let result: DocumentOcrResult | null = null;
    try {
      const content = await this.deps.storageService.read(message.tenantId, file.storagePath);
      result = await this.deps.ocrService.processDocument(content, file.mimeType, file.fileName);
    } catch (err: unknown) {
      if (message.attempts < this.deps.maxAttempts) throw err;
    }

    await withTransaction(this.prisma, async (tx) => {
      const changed = await tx.companyDocumentVersion.updateMany({
        where: { id: file.id, orgId: message.tenantId, ocrStatus: 'PENDING' },
        data: result
          ? {
              ocrStatus: 'COMPLETED',
              ocrResult: result as unknown as Prisma.InputJsonValue,
              ocrConfidence: result.extraction?.confidence ?? null,
            }
          : { ocrStatus: 'FAILED' },
      });
      if (changed.count === 0) return;
      if (result) {
        // The pages read now (the upload counted the document, with no page).
        await recordUsage(
          tx,
          attachmentUsage(file.id, result)
            .filter((u) => u.kind === 'OCR_PAGES')
            .map((u) => ({
              ...u,
              key: `archive.${u.key}`,
              tenantId: message.tenantId,
              actorOrgId: payload.actorOrgId,
              userId: payload.userId,
            })),
        );
      }
      await new AuditService(tx).logEvent({
        tenantId: message.tenantId,
        userId: null,
        eventType: result ? 'DOCUMENT_READ_RETRIED' : 'DOCUMENT_READ_FAILED',
        payload: {
          documentId: file.documentId,
          attempts: message.attempts,
          ...(result ? { documentType: result.documentType } : {}),
        },
      });
    });
  }
}
