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
  closeNonConformity,
  createNonConformity,
  listNonConformities,
  listReadings,
  progressNonConformity,
  recordReading,
  voidReading,
} from '../../../core/food-safety/food-readings.service.js';
import {
  exportNonConformities,
  exportReadings,
  listFoodExports,
  verifyFoodFile,
} from '../../../core/food-safety/food-safety-export.service.js';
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

import { attachmentBodyLimit, readAttachmentUpload } from './attachment-upload.js';

import type { Permission } from '../../../core/authz/permissions.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Fase 7C-1 (AGR-07): food safety and self-control (src/core/food-safety/food-safety.service.ts).
 * Reading needs `food_safety.read`; writing `food_safety.manage` on the whole company. Every route
 * is also under /grants/:grantId/food-safety, for a delegation that covers «HACCP».
 *
 * Fase 7C-2: readings and non-conformities (food-readings.service.ts) and the registers that leave
 * SinfonIA (food-safety-export.service.ts). A reading is recorded by who manages HACCP or by the
 * person the point is given to (who only has `food_safety.read`); through a delegation UPDATE is
 * needed, EXPORT for the files.
 */

export type FoodSafetyRoutesDeps = { prisma: PrismaClient; maxAttachmentBytes?: number };

/** `record`: a reading (the assignee of the point may too); `export`: a file that leaves. */
type Mode = 'read' | 'write' | 'record' | 'export';
const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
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

const ReadingBody = z
  .object({
    pointId: z.string().uuid(),
    measuredAt: z.string().max(40).nullable().optional(),
    value: limit,
    conform: z.boolean().nullable().optional(),
    notes: text(2000),
  })
  .strict();

const ReadingQuery = z
  .object({
    establishmentId: z.string().uuid().optional(),
    pointId: z.string().uuid().optional(),
    from: z.string().max(10).optional(),
    to: z.string().max(10).optional(),
  })
  .strict();

const NcBody = z
  .object({
    establishmentId: z.string().uuid(),
    pointId: z.string().uuid().nullable().optional(),
    description: z.string().max(2000),
  })
  .strict();

const NcQuery = z
  .object({
    establishmentId: z.string().uuid().optional(),
    state: z.enum(['OPEN', 'IN_PROGRESS', 'CLOSED']).optional(),
    year: z.coerce.number().int().min(2000).max(2100).optional(),
  })
  .strict();

const NoteBody = z.object({ note: z.string().max(2000) }).strict();

const CloseBody = z
  .object({
    actionTaken: z.string().max(2000),
    productDecision: z.enum([
      'NONE_INVOLVED',
      'DISCARDED',
      'REWORKED',
      'RELEASED_AFTER_CHECK',
      'OTHER',
    ]),
    productNotes: text(2000),
  })
  .strict();

const format = z.enum(['csv', 'pdf']);
const ReadingsExportQuery = z
  .object({
    establishmentId: z.string().uuid(),
    from: z.string().max(10).optional(),
    to: z.string().max(10).optional(),
    format,
  })
  .strict();
const NcExportQuery = z
  .object({
    year: z.coerce.number().int().min(2000).max(2100),
    establishmentId: z.string().uuid().optional(),
    format,
  })
  .strict();

function sendFile(
  reply: FastifyReply,
  file: { fileName: string; mimeType: string; content: Buffer; sha256: string },
) {
  return reply
    .header('cache-control', 'no-store')
    .header('x-content-type-options', 'nosniff')
    .header('x-sha256', file.sha256)
    .header(
      'content-disposition',
      `attachment; filename="${file.fileName.replace(/[^\w.-]+/g, '_')}"`,
    )
    .type(file.mimeType)
    .send(file.content);
}

/** The scope a person has for a permission, or null when they do not have it. */
function scopeOf(principal: Principal, permission: Permission): string | null {
  try {
    return authorize(principal, permission).scope;
  } catch {
    return null;
  }
}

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
  const uploadLimit = attachmentBodyLimit(deps.maxAttachmentBytes ?? DEFAULT_MAX_BYTES);
  const own = (req: FastifyRequest, mode: Mode): FoodSafetyActor => {
    const permission = (mode === 'write' ? 'food_safety.manage' : 'food_safety.read') as Permission;
    const grant = requirePermission(req, permission);
    if (mode === 'write' && grant.scope !== 'tenant') throw new PermissionDeniedError(permission);
    return {
      orgId: grant.principal.tenantId,
      userId: grant.principal.userId,
      documents: documentsOf(grant.principal),
      canManage: scopeOf(grant.principal, 'food_safety.manage') === 'tenant',
      seesAll: scopeOf(grant.principal, 'food_safety.read') === 'tenant',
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
      operation:
        mode === 'export' ? 'EXPORT' : mode === 'write' || mode === 'record' ? 'UPDATE' : 'READ',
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
      mode === 'export'
        ? 'food_safety.export'
        : mode === 'write' || mode === 'record'
          ? 'food_safety.update'
          : 'food_safety',
    );
    return {
      orgId: access.grantorOrgId,
      userId: grant.principal.userId,
      actorOrgId: grant.principal.tenantId,
      documents: access.documents ? 'organization' : 'none',
      canManage: access.operations.includes('UPDATE'),
      seesAll: true,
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

    // --- Fase 7C-2: readings ---------------------------------------------------------------------

    app.get(`${r.prefix}/readings`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'read');
        return reply.send(ok(await listReadings(db, actor, ReadingQuery.parse(req.query))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/readings`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'record');
        await requireFoodSafety(db, actor.orgId);
        const body = ReadingBody.parse(req.body);
        return reply.status(201).send(ok(await recordReading(db, actor, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/readings/:id/void`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'record');
        await requireFoodSafety(db, actor.orgId);
        const body = ReasonBody.parse(req.body);
        return reply.send(ok(await voidReading(db, actor, idOf(req), body.reason)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- Fase 7C-2: non-conformities -------------------------------------------------------------

    app.get(`${r.prefix}/non-conformities`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'read');
        return reply.send(ok(await listNonConformities(db, actor, NcQuery.parse(req.query))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/non-conformities`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = NcBody.parse(req.body);
        return reply.status(201).send(ok(await createNonConformity(db, actor, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/non-conformities/:id/progress`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = NoteBody.parse(req.body);
        return reply.send(ok(await progressNonConformity(db, actor, idOf(req), body.note)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/non-conformities/:id/close`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = CloseBody.parse(req.body);
        return reply.send(ok(await closeNonConformity(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- Fase 7C-2: the registers that leave SinfonIA (a delegation needs EXPORT) ----------------

    app.get(`${r.prefix}/readings/export`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'export');
        return sendFile(
          reply,
          await exportReadings(db, actor, ReadingsExportQuery.parse(req.query)),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/non-conformities/export`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'export');
        return sendFile(
          reply,
          await exportNonConformities(db, actor, NcExportQuery.parse(req.query)),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/exports`, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await listFoodExports(db, await r.actor(req, 'read'))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(
      `${r.prefix}/exports/verify`,
      { ...r.read, bodyLimit: uploadLimit },
      async (req, reply) => {
        try {
          const actor = await r.actor(req, 'export');
          const upload = await readAttachmentUpload(req);
          return reply.send(ok(await verifyFoodFile(db, actor, upload.content)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );
  }

  done();
};
