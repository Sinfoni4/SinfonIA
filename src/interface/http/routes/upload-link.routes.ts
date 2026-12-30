import { z } from 'zod';

import { CompanyDocumentService } from '../../../core/documents/company-document.service.js';
import {
  LINK_DAYS_MAX,
  LINK_FILES_MAX,
  UploadLinkService,
  type LinkTarget,
} from '../../../core/upload-links/upload-link.service.js';
import { requirePrincipal } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import { attachmentBodyLimit, readAttachmentUpload } from './attachment-upload.js';

import type { PrincipalResolver } from '../../../core/authz/authorization.service.js';
import type { EmailSender } from '../../../core/email/email.sender.js';
import type { StorageService } from '../../../data/storage/storage.service.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply } from 'fastify';

export type UploadLinkRoutesDeps = {
  prisma: PrismaClient;
  principals: PrincipalResolver;
  storage?: StorageService;
  maxAttachmentBytes: number;
  documentService?: CompanyDocumentService;
  uploadLinks?: UploadLinkService;
  sender?: EmailSender;
  appUrl?: string;
  /** Requests per minute and address on the public routes: opening a link, sending a file. */
  openPerMinute: number;
  uploadPerMinute: number;
};

/** The public routes: the person holding the link has no account (see auth.hook PUBLIC_PATHS). */
export const UPLOAD_LINK_PUBLIC_PATHS = ['/upload-links/open', '/upload-links/upload'] as const;

const IdParams = z.object({ id: z.string().uuid() });
const Feature = z.string().regex(/^[a-z_]{2,40}$/);
const TargetQuery = z.union([
  z.object({ practiceId: z.string().uuid() }).strict(),
  z.object({ feature: Feature, recordId: z.string().uuid() }).strict(),
]);
const TargetBody = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('practice'), practiceId: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('record'), feature: Feature, recordId: z.string().uuid() }).strict(),
]);
const CreateBody = z
  .object({
    target: TargetBody,
    label: z.string().trim().min(2).max(80),
    message: z.string().trim().max(500).nullish(),
    days: z.number().int().min(1).max(LINK_DAYS_MAX).optional(),
    maxFiles: z.number().int().min(1).max(LINK_FILES_MAX).optional(),
  })
  .strict();
const TokenBody = z.object({ token: z.string().min(1).max(100) }).strict();

function sendError(reply: FastifyReply, err: unknown) {
  if (err instanceof z.ZodError) {
    return reply.status(400).send(fail('VALIDATION_ERROR', 'Richiesta non valida'));
  }
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

function targetOf(query: z.infer<typeof TargetQuery>): LinkTarget {
  return 'practiceId' in query
    ? { kind: 'practice', practiceId: query.practiceId }
    : { kind: 'record', feature: query.feature, recordId: query.recordId };
}

/**
 * Upload links: made, listed and revoked by the people of the organization; opened and used by
 * whoever holds the link, with no account. The token travels in the body or in a header, never in
 * the address, so it is not written in the logs of the server or of a proxy.
 */
export const uploadLinkRoutes: FastifyPluginCallback<UploadLinkRoutesDeps> = (app, deps, done) => {
  const links =
    deps.uploadLinks ??
    new UploadLinkService(deps.prisma, {
      documents:
        deps.documentService ??
        new CompanyDocumentService(deps.prisma, {
          ...(deps.storage ? { storage: deps.storage } : {}),
          maxAttachmentBytes: deps.maxAttachmentBytes,
        }),
      principals: deps.principals,
      ...(deps.sender ? { sender: deps.sender } : {}),
      ...(deps.appUrl ? { appUrl: deps.appUrl } : {}),
    });

  app.get('/upload-links', { config: { permission: 'document.create' } }, async (req, reply) => {
    try {
      const target = targetOf(TargetQuery.parse(req.query));
      return reply.send(ok(await links.list(requirePrincipal(req), target)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/upload-links', { config: { permission: 'document.create' } }, async (req, reply) => {
    try {
      const body = CreateBody.parse(req.body);
      const created = await links.create(requirePrincipal(req), {
        target: body.target,
        label: body.label,
        message: body.message ?? null,
        ...(body.days ? { days: body.days } : {}),
        ...(body.maxFiles ? { maxFiles: body.maxFiles } : {}),
      });
      return reply.status(201).send(ok(created));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post(
    '/upload-links/:id/revoke',
    { config: { permission: 'document.create' } },
    async (req, reply) => {
      try {
        const { id } = IdParams.parse(req.params);
        return reply.send(ok(await links.revoke(requirePrincipal(req), id)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // --- public: whoever holds the link -----------------------------------------------------------

  app.post(
    '/upload-links/open',
    { config: { rateLimit: { max: deps.openPerMinute, timeWindow: '1 minute' } } },
    async (req, reply) => {
      try {
        const { token } = TokenBody.parse(req.body);
        return reply.send(ok(await links.open(token)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/upload-links/upload',
    {
      config: { rateLimit: { max: deps.uploadPerMinute, timeWindow: '1 minute' } },
      bodyLimit: attachmentBodyLimit(deps.maxAttachmentBytes),
    },
    async (req, reply) => {
      try {
        const header = req.headers['x-upload-token'];
        const token = typeof header === 'string' ? header.trim() : '';
        // The link first: no file is read for a link that is not in force.
        await links.open(token);
        const upload = await readAttachmentUpload(req);
        const result = await links.receive(token, {
          fileName: upload.fileName,
          content: upload.content,
        });
        return reply.status(201).send(ok(result));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  done();
};
