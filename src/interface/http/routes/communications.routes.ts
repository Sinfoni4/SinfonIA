import { z } from 'zod';

import {
  COMMUNICATION_KINDS,
  countUnread,
  getSent,
  listReceived,
  listSent,
  listTargets,
  MAX_BODY,
  MAX_RECIPIENTS,
  MAX_REPLY,
  MAX_TITLE,
  openReceived,
  replyToCommunication,
  sendCommunication,
  setInfoCommunications,
  withdrawCommunication,
} from '../../../core/communications/communication.service.js';
import { requirePermission } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply } from 'fastify';

export type CommunicationRoutesDeps = { prisma: PrismaClient };

const IdParamsSchema = z.object({ id: z.string().uuid() });
const ListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  before: z.string().datetime().optional(),
  unread: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});
const SendBodySchema = z
  .object({
    kind: z.enum(COMMUNICATION_KINDS),
    // Lengths are checked again, in Italian, by the service.
    title: z.string().max(MAX_TITLE * 2),
    body: z.string().max(MAX_BODY * 2),
    confidential: z.boolean().optional(),
    recipients: z.union([
      z.object({ all: z.literal(true) }).strict(),
      z.object({ orgIds: z.array(z.string().uuid()).max(MAX_RECIPIENTS) }).strict(),
    ]),
  })
  .strict();
const ReplyBodySchema = z.object({ body: z.string().max(MAX_REPLY * 2) }).strict();
const InfoBodySchema = z.object({ enabled: z.boolean() }).strict();

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

/**
 * Fase 2D (spec §2.7): a network writes to its member companies (`/network/communications`), a
 * company reads and answers what it received (`/communications`) and chooses whether to receive
 * the informative ones of each network (`/memberships/:id/communications`).
 */
export const communicationRoutes: FastifyPluginCallback<CommunicationRoutesDeps> = (
  app,
  deps,
  done,
) => {
  // --- the network ---------------------------------------------------------------------------

  app.get(
    '/network/communications/targets',
    { config: { permission: 'communications.send' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'communications.send');
        return reply.send(ok(await listTargets(deps.prisma, grant.principal.tenantId)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    '/network/communications',
    { config: { permission: 'communications.send' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'communications.send');
        const query = ListQuerySchema.parse(req.query);
        return reply.send(
          ok(
            await listSent(deps.prisma, grant.principal.tenantId, {
              ...(query.limit ? { limit: query.limit } : {}),
              ...(query.before ? { before: new Date(query.before) } : {}),
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/network/communications',
    { config: { permission: 'communications.send' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'communications.send');
        const body = SendBodySchema.parse(req.body);
        const result = await sendCommunication(deps.prisma, {
          networkId: grant.principal.tenantId,
          actorUserId: grant.principal.userId,
          kind: body.kind,
          title: body.title,
          body: body.body,
          confidential: body.confidential ?? false,
          recipients: body.recipients,
        });
        return reply.status(201).send(ok(result));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    '/network/communications/:id',
    { config: { permission: 'communications.send' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'communications.send');
        const { id } = IdParamsSchema.parse(req.params);
        return reply.send(ok(await getSent(deps.prisma, grant.principal.tenantId, id)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/network/communications/:id/withdraw',
    { config: { permission: 'communications.send' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'communications.send');
        const { id } = IdParamsSchema.parse(req.params);
        return reply.send(
          ok(
            await withdrawCommunication(deps.prisma, {
              networkId: grant.principal.tenantId,
              id,
              actorUserId: grant.principal.userId,
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // --- the company ---------------------------------------------------------------------------

  app.get(
    '/communications',
    { config: { permission: 'communications.read' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'communications.read');
        const query = ListQuerySchema.parse(req.query);
        return reply.send(
          ok(
            await listReceived(deps.prisma, grant.principal.tenantId, {
              unread: query.unread,
              ...(query.limit ? { limit: query.limit } : {}),
              ...(query.before ? { before: new Date(query.before) } : {}),
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    '/communications/unread',
    { config: { permission: 'communications.read' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'communications.read');
        return reply.send(ok({ count: await countUnread(deps.prisma, grant.principal.tenantId) }));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // Opening it marks it as read for the whole company (the first time only).
  app.get(
    '/communications/:id',
    { config: { permission: 'communications.read' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'communications.read');
        const { id } = IdParamsSchema.parse(req.params);
        return reply.send(
          ok(
            await openReceived(deps.prisma, {
              orgId: grant.principal.tenantId,
              id,
              userId: grant.principal.userId,
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/communications/:id/replies',
    { config: { permission: 'communications.reply' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'communications.reply');
        const { id } = IdParamsSchema.parse(req.params);
        const body = ReplyBodySchema.parse(req.body);
        const result = await replyToCommunication(deps.prisma, {
          orgId: grant.principal.tenantId,
          id,
          userId: grant.principal.userId,
          body: body.body,
        });
        return reply.status(201).send(ok(result));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.patch(
    '/memberships/:id/communications',
    { config: { permission: 'memberships.manage' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'memberships.manage');
        const { id } = IdParamsSchema.parse(req.params);
        const body = InfoBodySchema.parse(req.body);
        return reply.send(
          ok(
            await setInfoCommunications(deps.prisma, {
              relationId: id,
              orgId: grant.principal.tenantId,
              actorUserId: grant.principal.userId,
              enabled: body.enabled,
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  done();
};
