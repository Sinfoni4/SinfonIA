import { z } from 'zod';

import { CompanyDocumentService } from '../../../core/documents/company-document.service.js';
import { SectorRecordService } from '../../../core/sector/sector-records.service.js';
import { requirePrincipal } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import type { EmailIntakeService } from '../../../core/email-intake/email-intake.service.js';
import type { StorageService } from '../../../data/storage/storage.service.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply } from 'fastify';

export type EmailIntakeRoutesDeps = {
  prisma: PrismaClient;
  storage?: StorageService;
  maxAttachmentBytes?: number;
  documentService?: CompanyDocumentService;
  /** Absent: upload by email is off; the files already in «Da smistare» are still sorted. */
  emailIntake?: EmailIntakeService;
  /** The upload address, shown in the dashboard. */
  address?: string;
};

const IdParams = z.object({ id: z.string().uuid() });
const SortBody = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('practice'), practiceId: z.string().uuid() }).strict(),
  z
    .object({
      kind: z.literal('record'),
      feature: z.string().regex(/^[a-z_]{2,40}$/),
      recordId: z.string().uuid(),
    })
    .strict(),
  z.object({ kind: z.literal('archive') }).strict(),
]);

function sendError(reply: FastifyReply, err: unknown) {
  if (err instanceof z.ZodError) {
    return reply.status(400).send(fail('VALIDATION_ERROR', 'Richiesta non valida'));
  }
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

/**
 * Upload by email: the emails of the person waiting for an organization («Metti qui», «Scarta»),
 * and the files of «Da smistare» put in a practice, in an entry of a register, or left in the
 * archive. Permissions are checked again by the services.
 */
export const emailIntakeRoutes: FastifyPluginCallback<EmailIntakeRoutesDeps> = (
  app,
  deps,
  done,
) => {
  const documents =
    deps.documentService ??
    new CompanyDocumentService(deps.prisma, {
      ...(deps.storage ? { storage: deps.storage } : {}),
      maxAttachmentBytes: deps.maxAttachmentBytes,
    });
  const records = new SectorRecordService(deps.prisma, {
    ...(deps.storage ? { storage: deps.storage } : {}),
    ...(deps.maxAttachmentBytes ? { maxAttachmentBytes: deps.maxAttachmentBytes } : {}),
  });
  const intake = deps.emailIntake;

  app.get('/email-intake', { config: { permission: 'authenticated' } }, async (req, reply) => {
    try {
      const principal = requirePrincipal(req);
      return reply.send(
        ok({
          enabled: Boolean(intake),
          address: intake ? (deps.address ?? null) : null,
          pending: intake ? await intake.pending(principal) : [],
        }),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post(
    '/email-intake/:id/claim',
    { config: { permission: 'document.create' } },
    async (req, reply) => {
      try {
        if (!intake) return reply.status(404).send(fail('NOT_FOUND', 'Email non trovata'));
        const { id } = IdParams.parse(req.params);
        return reply.send(ok(await intake.claim(requirePrincipal(req), id)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/email-intake/:id/discard',
    { config: { permission: 'authenticated' } },
    async (req, reply) => {
      try {
        if (!intake) return reply.status(404).send(fail('NOT_FOUND', 'Email non trovata'));
        const { id } = IdParams.parse(req.params);
        await intake.discard(requirePrincipal(req), id);
        return reply.send(ok({ discarded: true }));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/documents/:id/sort',
    { config: { permission: 'document.manage' } },
    async (req, reply) => {
      try {
        const { id } = IdParams.parse(req.params);
        const principal = requirePrincipal(req);
        const who = { kind: 'member' as const, principal };
        // The document first: one of another archive is «not found», whatever the request says,
        // and a file of another archive is never copied.
        const current = await documents.get(who, id);
        const target = SortBody.parse(req.body);
        let copied: { feature: string; recordId: string } | undefined;
        if (target.kind === 'record') {
          if (!current.toSort) {
            return reply
              .status(409)
              .send(fail('NOT_TO_SORT', 'Questo documento non è da smistare'));
          }
          const file = await documents.download(who, id);
          await records.addAttachment(principal, {
            feature: target.feature,
            channel: 'dashboard',
            id: target.recordId,
            fileName: file.fileName,
            content: file.content,
          });
          copied = { feature: target.feature, recordId: target.recordId };
        }
        return reply.send(ok(await documents.sort(who, id, target, copied)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  done();
};
