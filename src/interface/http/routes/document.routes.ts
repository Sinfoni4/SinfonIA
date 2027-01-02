import { z } from 'zod';

import {
  auditDelegatedUse,
  DelegationError,
  resolveDelegatedAccess,
  type DelegatedAccess,
} from '../../../core/delegation/delegation.service.js';
import {
  CompanyDocumentService,
  type DocumentActor,
} from '../../../core/documents/company-document.service.js';
import { requirePermission, requirePrincipal } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import { attachmentBodyLimit, readAttachmentUpload } from './attachment-upload.js';

import type { StorageService } from '../../../data/storage/storage.service.js';
import type { GrantOperation, PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

export type DocumentRoutesDeps = {
  prisma: PrismaClient;
  storage?: StorageService;
  maxAttachmentBytes?: number;
  /** Tests pass their own (a reader that never calls a provider). */
  documentService?: CompanyDocumentService;
};

const IdParams = z.object({ id: z.string().uuid() });
const VersionParams = IdParams.extend({ version: z.coerce.number().int().min(1).max(10_000) });
const GrantParams = z.object({ id: z.string().uuid(), documentId: z.string().uuid() });
const GrantVersionParams = GrantParams.extend({
  version: z.coerce.number().int().min(1).max(10_000),
});
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const ListQuery = z
  .object({
    category: z
      .string()
      .regex(/^[a-z_]{2,40}$/)
      .optional(),
    verification: z.enum(['TO_REVIEW', 'VERIFIED', 'REJECTED']).optional(),
    state: z.enum(['active', 'archived', 'all']).optional(),
    source: z.enum(['dashboard', 'telegram', 'whatsapp', 'delegate', 'email', 'link']).optional(),
    // Upload by email: only the files of «Da smistare».
    toSort: z
      .enum(['true', '1'])
      .transform(() => true)
      .optional(),
    expiringWithinDays: z.coerce.number().int().min(0).max(3650).optional(),
    search: z.string().max(200).optional(),
    page: z.coerce.number().int().min(1).max(10_000).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();
const ExportQuery = ListQuery.omit({ page: true, limit: true });
const OverviewQuery = z
  .object({
    source: z.enum(['archive', 'practice', 'register']).optional(),
    search: z.string().max(200).optional(),
    page: z.coerce.number().int().min(1).max(10_000).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();
const UploadQuery = z
  .object({ allowDuplicate: z.enum(['true', 'false']).optional() })
  .strict()
  .transform((q) => q.allowDuplicate === 'true');

export const DocumentPatchSchema = z
  .object({
    title: z.string().max(200).optional(),
    category: z
      .string()
      .regex(/^[a-z_]{2,40}$/)
      .optional(),
    documentDate: IsoDate.nullable().optional(),
    expiresOn: IsoDate.nullable().optional(),
    visibility: z.enum(['ORGANIZATION', 'ADMINS']).optional(),
    retainUntil: IsoDate.nullable().optional(),
    practiceId: z.string().uuid().nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();
/** A delegate never changes who sees a document. */
const DelegatedPatchSchema = DocumentPatchSchema.omit({ visibility: true });
const VerificationSchema = z
  .object({
    outcome: z.enum(['VERIFIED', 'REJECTED']),
    reason: z.string().max(500).optional(),
    data: z
      .object({
        documentType: z.string().max(40),
        fields: z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
      })
      .strict()
      .optional(),
  })
  .strict();
const ArchiveSchema = z.object({ reason: z.string().max(500) }).strict();

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

function sendFile(
  reply: FastifyReply,
  file: { fileName: string; mimeType: string; content: Buffer },
) {
  // Never cached, never rendered by the browser.
  return reply
    .header('cache-control', 'no-store')
    .header('x-content-type-options', 'nosniff')
    .header(
      'content-disposition',
      `attachment; filename="${file.fileName.replace(/[^\w.-]/g, '_')}"`,
    )
    .type(file.mimeType)
    .send(file.content);
}

/**
 * Fase 2A: the archive of the company's documents, for its people (`/documents`) and through a
 * delegation that covers it (`/grants/:id/documents`). Every permission is checked again by the
 * service; a delegate's operation is checked against the delegation at each request and recorded
 * in the log of the grantor.
 */
export const documentRoutes: FastifyPluginCallback<DocumentRoutesDeps> = (app, deps, done) => {
  const service =
    deps.documentService ??
    new CompanyDocumentService(deps.prisma, {
      ...(deps.storage ? { storage: deps.storage } : {}),
      maxAttachmentBytes: deps.maxAttachmentBytes,
    });
  const bodyLimit = attachmentBodyLimit(service.getMaxAttachmentBytes());
  const member = (req: FastifyRequest): DocumentActor => ({
    kind: 'member',
    principal: requirePrincipal(req),
  });

  // --- the people of the organization ------------------------------------------------------------

  app.get('/documents', { config: { permission: 'document.read' } }, async (req, reply) => {
    try {
      return reply.send(ok(await service.list(member(req), ListQuery.parse(req.query))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get(
    '/documents/export',
    { config: { permission: 'document.export' } },
    async (req, reply) => {
      try {
        return sendFile(reply, await service.exportCsv(member(req), ExportQuery.parse(req.query)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // Every file the person may see, wherever it is kept (archive, practices, registers).
  app.get(
    '/documents/overview',
    { config: { permission: 'document.read' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'document.read');
        return reply.send(
          ok(await service.overview(grant.principal, OverviewQuery.parse(req.query))),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/documents',
    { config: { permission: 'document.create' }, bodyLimit },
    async (req, reply) => {
      try {
        const allowDuplicate = UploadQuery.parse(req.query);
        const upload = await readAttachmentUpload(req);
        const document = await service.upload(member(req), {
          fileName: upload.fileName,
          content: upload.content,
          hint: upload.hint,
          channel: 'dashboard',
          allowDuplicate,
        });
        return reply.status(201).send(ok(document));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.get('/documents/:id', { config: { permission: 'document.read' } }, async (req, reply) => {
    try {
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await service.get(member(req), id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get(
    '/documents/:id/versions/:version/download',
    { config: { permission: 'document.read' } },
    async (req, reply) => {
      try {
        const { id, version } = VersionParams.parse(req.params);
        return sendFile(reply, await service.download(member(req), id, version));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.patch('/documents/:id', { config: { permission: 'document.manage' } }, async (req, reply) => {
    try {
      const { id } = IdParams.parse(req.params);
      const patch = DocumentPatchSchema.parse(req.body);
      return reply.send(ok(await service.update(member(req), id, patch)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post(
    '/documents/:id/versions',
    { config: { permission: 'document.manage' }, bodyLimit },
    async (req, reply) => {
      try {
        const { id } = IdParams.parse(req.params);
        const allowDuplicate = UploadQuery.parse(req.query);
        const upload = await readAttachmentUpload(req);
        const document = await service.addVersion(member(req), id, {
          fileName: upload.fileName,
          content: upload.content,
          channel: 'dashboard',
          allowDuplicate,
        });
        return reply.status(201).send(ok(document));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/documents/:id/verification',
    { config: { permission: 'document.validate' } },
    async (req, reply) => {
      try {
        const { id } = IdParams.parse(req.params);
        const body = VerificationSchema.parse(req.body);
        return reply.send(ok(await service.verify(member(req), id, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/documents/:id/archive',
    { config: { permission: 'document.manage' } },
    async (req, reply) => {
      try {
        const { id } = IdParams.parse(req.params);
        const { reason } = ArchiveSchema.parse(req.body);
        return reply.send(ok(await service.archive(member(req), id, reason)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // --- through a delegation ----------------------------------------------------------------------

  const delegated = async (
    req: FastifyRequest,
    grantId: string,
    operation: GrantOperation,
  ): Promise<{ access: DelegatedAccess; actor: DocumentActor; userId: string }> => {
    const grant = requirePermission(req, 'grant.use');
    const access = await resolveDelegatedAccess(deps.prisma, {
      grantId,
      userId: grant.principal.userId,
      currentOrgId: grant.principal.tenantId,
      operation,
    });
    if (!access.documents) {
      throw new DelegationError(
        "L'archivio dei documenti non è compreso nella delega",
        403,
        'DOCUMENTS_NOT_DELEGATED',
      );
    }
    return {
      access,
      userId: grant.principal.userId,
      actor: {
        kind: 'delegate',
        grantorOrgId: access.grantorOrgId,
        userId: grant.principal.userId,
        actorOrgId: grant.principal.tenantId,
      },
    };
  };
  const delegationView = (a: DelegatedAccess) => ({
    grantorName: a.grantorName,
    operations: a.operations,
    validUntil: a.validUntil,
  });
  const config = { permission: 'grant.use' as const };

  app.get('/grants/:id/documents', { config }, async (req, reply) => {
    try {
      const { id } = IdParams.parse(req.params);
      const query = ListQuery.parse(req.query);
      const { access, actor, userId } = await delegated(req, id, 'READ');
      const page = await service.list(actor, query);
      await auditDelegatedUse(deps.prisma, access, userId, 'documents');
      return reply.send(ok({ ...page, delegation: delegationView(access) }));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/grants/:id/documents/export', { config }, async (req, reply) => {
    try {
      const { id } = IdParams.parse(req.params);
      const query = ExportQuery.parse(req.query);
      const { access, actor, userId } = await delegated(req, id, 'EXPORT');
      const file = await service.exportCsv(actor, query);
      await auditDelegatedUse(deps.prisma, access, userId, 'documents_export');
      return sendFile(reply, file);
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/grants/:id/documents', { config, bodyLimit }, async (req, reply) => {
    try {
      const { id } = IdParams.parse(req.params);
      const allowDuplicate = UploadQuery.parse(req.query);
      const { access, actor, userId } = await delegated(req, id, 'CREATE');
      const upload = await readAttachmentUpload(req);
      const document = await service.upload(actor, {
        fileName: upload.fileName,
        content: upload.content,
        hint: upload.hint,
        allowDuplicate,
      });
      await auditDelegatedUse(deps.prisma, access, userId, 'document_upload', {
        documentId: document.id,
      });
      return reply.status(201).send(ok(document));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/grants/:id/documents/:documentId', { config }, async (req, reply) => {
    try {
      const { id, documentId } = GrantParams.parse(req.params);
      const { access, actor, userId } = await delegated(req, id, 'READ');
      const document = await service.get(actor, documentId);
      await auditDelegatedUse(deps.prisma, access, userId, 'document_read', { documentId });
      return reply.send(ok({ ...document, delegation: delegationView(access) }));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get(
    '/grants/:id/documents/:documentId/versions/:version/download',
    { config },
    async (req, reply) => {
      try {
        const { id, documentId, version } = GrantVersionParams.parse(req.params);
        const { access, actor, userId } = await delegated(req, id, 'READ');
        const file = await service.download(actor, documentId, version);
        await auditDelegatedUse(deps.prisma, access, userId, 'document_download', {
          documentId,
          version: String(version),
        });
        return sendFile(reply, file);
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.patch('/grants/:id/documents/:documentId', { config }, async (req, reply) => {
    try {
      const { id, documentId } = GrantParams.parse(req.params);
      const patch = DelegatedPatchSchema.parse(req.body);
      const { access, actor, userId } = await delegated(req, id, 'UPDATE');
      const document = await service.update(actor, documentId, patch);
      await auditDelegatedUse(deps.prisma, access, userId, 'document_update', { documentId });
      return reply.send(ok(document));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post(
    '/grants/:id/documents/:documentId/versions',
    { config, bodyLimit },
    async (req, reply) => {
      try {
        const { id, documentId } = GrantParams.parse(req.params);
        const allowDuplicate = UploadQuery.parse(req.query);
        const { access, actor, userId } = await delegated(req, id, 'UPDATE');
        const upload = await readAttachmentUpload(req);
        const document = await service.addVersion(actor, documentId, {
          fileName: upload.fileName,
          content: upload.content,
          allowDuplicate,
        });
        await auditDelegatedUse(deps.prisma, access, userId, 'document_version', { documentId });
        return reply.status(201).send(ok(document));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post('/grants/:id/documents/:documentId/verification', { config }, async (req, reply) => {
    try {
      const { id, documentId } = GrantParams.parse(req.params);
      const body = VerificationSchema.parse(req.body);
      const { access, actor, userId } = await delegated(req, id, 'APPROVE');
      const document = await service.verify(actor, documentId, body);
      await auditDelegatedUse(deps.prisma, access, userId, 'document_verification', {
        documentId,
        outcome: body.outcome,
      });
      return reply.send(ok(document));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  done();
};
