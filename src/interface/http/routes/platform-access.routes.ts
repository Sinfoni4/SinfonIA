import { z } from 'zod';

import {
  ACCESS_HOURS,
  ACCESS_PARTS,
  accessReadings,
  answerAccess,
  closeAccess,
  companyAccesses,
  consoleAccesses,
  endOwnAccess,
  mayAnswer,
  openAccesses,
  recordReading,
  requestAccess,
  resolveAccess,
  type OpenAccess,
} from '../../../core/platform-access/platform-access.service.js';
import {
  readDocuments,
  readPractice,
  readPractices,
} from '../../../core/platform-access/platform-readings.js';
import { readerOf } from '../../../core/platform-access/platform-sections.js';
import { requirePermission, requirePlatform } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import type { CompanyDocumentService } from '../../../core/documents/company-document.service.js';
import type { LoginService } from '../../../core/identity/login.service.js';
import type { PracticeApplicationService } from '../../../core/practice/practice.application.service.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

const IdParams = z.object({ id: z.string().uuid() });
const ObjectParams = IdParams.extend({ objectId: z.string().uuid() });
const PageQuery = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  search: z.string().trim().max(200).optional(),
});
const PartQuery = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  quarter: z
    .string()
    .regex(/^20\d\d-Q[1-4]$/)
    .optional(),
});
const Parts = z
  .array(z.string().regex(/^[a-z_:]{2,60}$/))
  .min(1)
  .max(40);
const Hours = z.number().int().min(1).max(ACCESS_HOURS.max);
const RequestBody = z
  .object({
    parts: Parts,
    hours: Hours.default(ACCESS_HOURS.usual),
    reason: z.string().trim().min(5).max(500),
    verification: z.object({ code: z.string().trim().min(6).max(20) }).strict(),
  })
  .strict();
const AcceptBody = z.object({ parts: Parts, hours: Hours }).strict();

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

/** A3-4: the company sees who asks, answers, closes, and reads what was looked at. */
export const companyAccessRoutes: FastifyPluginCallback<{ prisma: PrismaClient }> = (
  app,
  deps,
  done,
) => {
  const config = { permission: 'organization.manage' as const };
  const actor = (req: FastifyRequest) => requirePermission(req, 'organization.manage').principal;

  app.get('/sinfonia-access', { config }, async (req, reply) => {
    try {
      const who = actor(req);
      return reply.send(
        ok({
          items: await companyAccesses(deps.prisma, who.tenantId),
          mayAnswer: mayAnswer(who),
        }),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/sinfonia-access/:id/readings', { config }, async (req, reply) => {
    try {
      const { tenantId } = actor(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await accessReadings(deps.prisma, tenantId, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/sinfonia-access/:id/accept', { config }, async (req, reply) => {
    try {
      const who = actor(req);
      const { id } = IdParams.parse(req.params);
      const body = AcceptBody.parse(req.body);
      return reply.send(ok(await answerAccess(deps.prisma, who, id, { accept: true, ...body })));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/sinfonia-access/:id/refuse', { config }, async (req, reply) => {
    try {
      const who = actor(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await answerAccess(deps.prisma, who, id, { accept: false })));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/sinfonia-access/:id/close', { config }, async (req, reply) => {
    try {
      const who = actor(req);
      const { id } = IdParams.parse(req.params);
      await closeAccess(deps.prisma, who.tenantId, who.userId, id);
      return reply.status(204).send();
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  done();
};

export type PlatformAccessRoutesDeps = {
  prisma: PrismaClient;
  login: LoginService;
  practices: PracticeApplicationService;
  documents: Pick<CompanyDocumentService, 'list'>;
};

/**
 * A3-4: the console asks a company to read it, and reads what was granted. Every address under
 * `/platform/access/:id/` that shows data goes through `reading`, which checks the access and
 * writes the line for the company before answering: reading is the only thing it can do.
 */
export const platformAccessRoutes: FastifyPluginCallback<PlatformAccessRoutesDeps> = (
  app,
  deps,
  done,
) => {
  const config = { permission: 'platform:shared' as const };

  app.get('/platform/organizations/:id/access', { config }, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await consoleAccesses(deps.prisma, id, userId)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/organizations/:id/access', { config }, async (req, reply) => {
    try {
      const person = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      const { verification, ...body } = RequestBody.parse(req.body);
      await deps.login.confirmWithFactor(person, verification.code);
      return reply
        .status(201)
        .send(ok(await requestAccess(deps.prisma, person, { orgId: id, ...body })));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/platform/access', { config }, async (req, reply) => {
    try {
      return reply.send(ok(await openAccesses(deps.prisma, requirePlatform(req).userId)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/access/:id/end', { config }, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      await endOwnAccess(deps.prisma, userId, id);
      return reply.status(204).send();
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  const reading = (
    path: string,
    part: string,
    load: (access: OpenAccess, req: FastifyRequest) => Promise<unknown>,
  ) => {
    const one = path.includes(':objectId');
    app.get(`/platform/access/:id/${path}`, { config }, async (req, reply) => {
      try {
        const { userId } = requirePlatform(req);
        const { id } = IdParams.parse(req.params);
        const objectId = one ? ObjectParams.parse(req.params).objectId : undefined;
        const access = await resolveAccess(deps.prisma, { accessId: id, userId, part });
        const data = await load(access, req);
        await recordReading(deps.prisma, access, one ? 'read' : 'list', objectId);
        return reply.send(ok(data));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
  };

  reading('practices', 'practices', (a, req) =>
    readPractices(deps.practices, a.orgId, PageQuery.parse(req.query)),
  );
  reading('practices/:objectId', 'practices', (a, req) =>
    readPractice(deps.prisma, deps.practices, a.orgId, ObjectParams.parse(req.params).objectId),
  );
  reading('documents', 'documents', (a, req) =>
    readDocuments(deps.documents, a, PageQuery.pick({ page: true }).parse(req.query)),
  );

  // A3-4b: the modules and the registers, each read by its own rules (platform-sections.ts).
  for (const part of Object.keys(ACCESS_PARTS)) {
    const reader = readerOf(part);
    if (!reader) continue;
    const path = `parts/${part.replace(':', '-')}`;
    reading(path, part, (a, req) => reader.list(deps.prisma, a, PartQuery.parse(req.query)));
    const { one } = reader;
    if (one) {
      reading(`${path}/:objectId`, part, (a, req) =>
        one(deps.prisma, a, ObjectParams.parse(req.params).objectId),
      );
    }
  }

  done();
};
