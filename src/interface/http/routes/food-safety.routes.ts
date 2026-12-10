import { z } from 'zod';

import {
  authorize,
  PermissionDeniedError,
  permits,
  type Principal,
} from '../../../core/authz/authorization.service.js';
import {
  auditDelegatedUse,
  DelegationError,
  resolveDelegatedAccess,
} from '../../../core/delegation/delegation.service.js';
import {
  approvePlan,
  archiveControlPoint,
  archiveEstablishment,
  createControlPoint,
  createEstablishment,
  createPlanDraft,
  deletePlanDraft,
  getFoodSafetyOverview,
  listPointHistory,
  requireFoodSafety,
  updateControlPoint,
  updateEstablishment,
  updatePlanDraft,
  type FoodSafetyActor,
} from '../../../core/food-safety/food-safety.service.js';
import { requirePermission } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import type { Permission } from '../../../core/authz/permissions.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Fase 7C-1 (AGR-07): food safety and self-control (src/core/food-safety/food-safety.service.ts).
 * Reading needs `food_safety.read`; writing `food_safety.manage` on the whole company. Every route
 * is also under /grants/:grantId/food-safety, for a delegation that covers «HACCP».
 */

export type FoodSafetyRoutesDeps = { prisma: PrismaClient };

type Mode = 'read' | 'write';
const GrantParams = z.object({ grantId: z.string().uuid() });
const IdParams = z.object({ id: z.string().uuid() });
const text = (max: number) => z.string().max(max).nullable().optional();
const day = z.string().max(10).nullable().optional();
const limit = z
  .union([z.string().max(20), z.number()])
  .nullable()
  .optional();

const EstablishmentBody = z
  .object({
    name: z.string().max(120),
    address: text(200),
    municipality: text(100),
    province: text(2),
    registrationNumber: text(60),
    approvalNumber: text(60),
    activities: z.array(z.string().max(30)).max(20).optional(),
    notes: text(2000),
  })
  .strict();

const PlanBody = z
  .object({
    documentId: z.string().uuid().nullable().optional(),
    responsibleName: text(120),
    responsibleRole: text(120),
    approvedOn: day,
    reviewDueOn: day,
    notes: text(2000),
  })
  .strict();

const PointBody = z
  .object({
    establishmentId: z.string().uuid().optional(),
    code: text(20),
    name: z.string().max(160),
    kind: z.enum(['TEMPERATURE', 'CLEANING', 'PEST', 'RECEIPT', 'OTHER']),
    ccp: z.boolean().optional(),
    hazard: text(500),
    minValue: limit,
    maxValue: limit,
    unit: text(20),
    frequency: z.enum(['SHIFT', 'DAILY', 'WEEKLY', 'MONTHLY', 'BATCH']),
    correctiveAction: text(2000),
    assigneeId: z.string().uuid().nullable().optional(),
    notes: text(2000),
    reason: text(2000),
  })
  .strict();

const ReasonBody = z.object({ reason: z.string().max(2000) }).strict();

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

/** The archive documents a person of the company reaches (as for waste). */
function documentsOf(principal: Principal): FoodSafetyActor['documents'] {
  try {
    if (authorize(principal, 'document.read').scope === 'tenant') {
      return permits(principal, 'document.confidential') ? 'all' : 'organization';
    }
  } catch {
    return 'none';
  }
  return 'none';
}

export const foodSafetyRoutes: FastifyPluginCallback<FoodSafetyRoutesDeps> = (app, deps, done) => {
  const db = deps.prisma;
  const read = { config: { permission: 'food_safety.read' as Permission } };
  const manage = { config: { permission: 'food_safety.manage' as Permission } };
  const own = (req: FastifyRequest, mode: Mode): FoodSafetyActor => {
    const permission = (mode === 'write' ? 'food_safety.manage' : 'food_safety.read') as Permission;
    const grant = requirePermission(req, permission);
    if (mode === 'write' && grant.scope !== 'tenant') throw new PermissionDeniedError(permission);
    return {
      orgId: grant.principal.tenantId,
      userId: grant.principal.userId,
      documents: documentsOf(grant.principal),
    };
  };
  /** A CAA or a consultant with a delegation that covers «HACCP» (UPDATE to change). */
  const delegated = async (req: FastifyRequest, mode: Mode): Promise<FoodSafetyActor> => {
    const { grantId } = GrantParams.parse(req.params);
    const grant = requirePermission(req, 'grant.use');
    const access = await resolveDelegatedAccess(db, {
      grantId,
      userId: grant.principal.userId,
      currentOrgId: grant.principal.tenantId,
      operation: mode === 'write' ? 'UPDATE' : 'READ',
    });
    if (!access.foodSafety) {
      throw new DelegationError(
        'HACCP e autocontrollo non sono compresi nella delega',
        403,
        'FOOD_SAFETY_NOT_DELEGATED',
      );
    }
    await auditDelegatedUse(
      db,
      access,
      grant.principal.userId,
      mode === 'write' ? 'food_safety.update' : 'food_safety',
    );
    return {
      orgId: access.grantorOrgId,
      userId: grant.principal.userId,
      actorOrgId: grant.principal.tenantId,
      documents: access.documents ? 'organization' : 'none',
    };
  };
  const delegate = { config: { permission: 'grant.use' as Permission } };
  const routes: Array<{
    prefix: string;
    read: { config: { permission: Permission } };
    write: { config: { permission: Permission } };
    actor: (req: FastifyRequest, mode: Mode) => FoodSafetyActor | Promise<FoodSafetyActor>;
  }> = [
    { prefix: '/food-safety', read, write: manage, actor: own },
    {
      prefix: '/grants/:grantId/food-safety',
      read: delegate,
      write: delegate,
      actor: delegated,
    },
  ];
  const idOf = (req: FastifyRequest) => IdParams.parse(req.params).id;
  /** The function must be on before the body is read: another company gets 403, not 400. */
  const writer = async (
    r: (typeof routes)[number],
    req: FastifyRequest,
  ): Promise<FoodSafetyActor> => {
    const actor = await r.actor(req, 'write');
    await requireFoodSafety(db, actor.orgId);
    return actor;
  };

  for (const r of routes) {
    app.get(r.prefix, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await getFoodSafetyOverview(db, await r.actor(req, 'read'))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- plants ----------------------------------------------------------------------------------

    app.post(`${r.prefix}/establishments`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = EstablishmentBody.parse(req.body);
        return reply.status(201).send(ok(await createEstablishment(db, actor, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/establishments/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = EstablishmentBody.parse(req.body);
        return reply.send(ok(await updateEstablishment(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/establishments/:id/archive`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.send(ok(await archiveEstablishment(db, actor, idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- the self-control plan -------------------------------------------------------------------

    app.post(`${r.prefix}/establishments/:id/plans`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = PlanBody.parse(req.body ?? {});
        return reply.status(201).send(ok(await createPlanDraft(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/plans/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = PlanBody.parse(req.body);
        return reply.send(ok(await updatePlanDraft(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.delete(`${r.prefix}/plans/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.send(ok(await deletePlanDraft(db, actor, idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/plans/:id/approve`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.send(ok(await approvePlan(db, actor, idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- control points --------------------------------------------------------------------------

    app.post(`${r.prefix}/points`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = PointBody.parse(req.body);
        return reply.status(201).send(ok(await createControlPoint(db, actor, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/points/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = PointBody.parse(req.body);
        return reply.send(ok(await updateControlPoint(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/points/:id/archive`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = ReasonBody.parse(req.body);
        return reply.send(ok(await archiveControlPoint(db, actor, idOf(req), body.reason)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/points/:id/history`, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await listPointHistory(db, await r.actor(req, 'read'), idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
  }

  done();
};
