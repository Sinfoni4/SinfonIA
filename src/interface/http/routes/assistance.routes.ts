import { z } from 'zod';

import {
  listAssistanceRequests,
  requestAssistance,
  updateAssistanceRequest,
} from '../../../core/assistance/assistance.service.js';
import { PermissionDeniedError } from '../../../core/authz/authorization.service.js';
import { requirePermission } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import type { Grant } from '../../../core/authz/authorization.service.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply } from 'fastify';

export type AssistanceRoutesDeps = { prisma: PrismaClient };

const ListQuerySchema = z.object({
  status: z.enum(['open', 'closed', 'all']).default('open'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const ParamsSchema = z.object({ id: z.string().uuid() });
const RequestBodySchema = z
  .object({ topic: z.enum(['PRACTICE', 'DOCUMENT', 'DEADLINE', 'OTHER']).default('OTHER') })
  .strict();

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

/**
 * «Parla con un operatore» (H10): the requests from the chat, taken in charge and closed by the
 * ADMINs and OPERATORs of the organization.
 */
/** The requests are all of other people: who would manage only «their own» manages none. */
function requireWhole(grant: Grant): void {
  if (grant.scope !== 'tenant') throw new PermissionDeniedError(grant.permission);
}

export const assistanceRoutes: FastifyPluginCallback<AssistanceRoutesDeps> = (app, deps, done) => {
  // Telegram Mini App: «Parla con un operatore», as from the chat (one open request at a time).
  app.post(
    '/assistance/requests',
    { config: { permission: 'assistance.request' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'assistance.request');
        const body = RequestBodySchema.parse(req.body ?? {});
        const result = await requestAssistance(deps.prisma, {
          tenantId: grant.principal.tenantId,
          userId: grant.principal.userId,
          topic: body.topic,
          channel: 'TELEGRAM',
        });
        return reply.status(result.created ? 201 : 200).send(ok(result));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.get('/assistance', { config: { permission: 'assistance.manage' } }, async (req, reply) => {
    try {
      const grant = requirePermission(req, 'assistance.manage');
      requireWhole(grant);
      const query = ListQuerySchema.parse(req.query);
      return reply.send(
        ok(
          await listAssistanceRequests(deps.prisma, {
            tenantId: grant.principal.tenantId,
            ...query,
          }),
        ),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  for (const action of ['take', 'close'] as const) {
    app.post(
      `/assistance/:id/${action}`,
      { config: { permission: 'assistance.manage' } },
      async (req, reply) => {
        try {
          const grant = requirePermission(req, 'assistance.manage');
          requireWhole(grant);
          const { id } = ParamsSchema.parse(req.params);
          const result = await updateAssistanceRequest(deps.prisma, {
            tenantId: grant.principal.tenantId,
            id,
            actorUserId: grant.principal.userId,
            action,
          });
          return reply.send(ok(result));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );
  }

  done();
};
