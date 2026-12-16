import { z } from 'zod';

import {
  authorize,
  PermissionDeniedError,
  type Principal,
} from '../../../core/authz/authorization.service.js';
import {
  auditDelegatedUse,
  DelegationError,
  resolveDelegatedAccess,
} from '../../../core/delegation/delegation.service.js';
import {
  changeRateTableState,
  deleteRateDraft,
  getRateTable,
  importRateTable,
  listRateTables,
  RateStateInput,
} from '../../../core/excise/excise-rate-tables.service.js';
import {
  createSupplier,
  listSuppliers,
  setSupplierArchived,
  SupplierInput,
  updateSupplier,
} from '../../../core/excise/excise-suppliers.service.js';
import {
  addPossession,
  confirmVehicle,
  createVehicle,
  deleteKmReading,
  getExciseOverview,
  removePossession,
  requireExcise,
  saveKmReading,
  setVehicleArchived,
  setVehicleEligibility,
  updateVehicle,
  type ExciseActor,
} from '../../../core/excise/excise-vehicles.service.js';
import { requirePermission, requirePlatform } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import type { Permission } from '../../../core/authz/permissions.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Fase ART-A1-2a (ART-32): the tables of the excise refund rates and the catalog of the fuel
 * suppliers in the platform console (src/core/excise/). Platform administrators only.
 */
export type ExciseRoutesDeps = { prisma: PrismaClient };

const IdParams = z.object({ id: z.string().uuid() });
const ArchivedQuery = z.object({ archived: z.enum(['true', 'false']).optional() });

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

export const platformExciseRoutes: FastifyPluginCallback<ExciseRoutesDeps> = (app, deps, done) => {
  const platform = { config: { permission: 'platform' as const } };
  const db = deps.prisma;

  app.get('/platform/excise/rate-tables', platform, async (req, reply) => {
    try {
      requirePlatform(req);
      return reply.send(ok(await listRateTables(db)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/excise/rate-tables', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      return reply.status(201).send(ok(await importRateTable(db, { userId }, req.body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/platform/excise/rate-tables/:id', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await getRateTable(db, { userId }, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.delete('/platform/excise/rate-tables/:id', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await deleteRateDraft(db, { userId }, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/excise/rate-tables/:id/state', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      const body = RateStateInput.parse(req.body);
      return reply.send(ok(await changeRateTableState(db, { userId }, id, body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/platform/excise/suppliers', platform, async (req, reply) => {
    try {
      requirePlatform(req);
      const { archived } = ArchivedQuery.parse(req.query);
      return reply.send(ok(await listSuppliers(db, { archived: archived === 'true' })));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/excise/suppliers', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const body = SupplierInput.parse(req.body);
      return reply.status(201).send(ok(await createSupplier(db, { userId }, body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.patch('/platform/excise/suppliers/:id', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      const body = SupplierInput.parse(req.body);
      return reply.send(ok(await updateSupplier(db, { userId }, id, body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/excise/suppliers/:id/archive', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await setSupplierArchived(db, { userId }, id, true)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/excise/suppliers/:id/restore', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await setSupplierArchived(db, { userId }, id, false)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  done();
};

// --- Fase ART-A1-2b: the vehicles and km of a company ------------------------------------------------

/**
 * Reading needs `excise_refund.read`; writing `excise_refund.manage` on the whole company. Every
 * route is also under /grants/:grantId/excise, for a delegation that covers «Rimborso accise»
 * (UPDATE to change); every use goes to the activity log of both organizations.
 */
type Mode = 'read' | 'write';
const GrantParams = z.object({ grantId: z.string().uuid() });
const PeriodParams = z.object({ id: z.string().uuid(), periodId: z.string().uuid() });
const OverviewQuery = z
  .object({
    quarter: z.string().max(7).optional(),
    archived: z.enum(['true', 'false']).optional(),
  })
  .strict();
const count = z
  .union([z.number(), z.string().max(12)])
  .nullable()
  .optional();
const VehicleBody = z
  .object({
    plate: z.string().max(20),
    kind: z.enum(['TRACTOR', 'TRUCK', 'SPECIAL_TRAILER', 'OTHER']),
    euroClass: count,
    maxMassKg: count,
    special: z.boolean().optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();
const EligibilityBody = z
  .object({
    eligibility: z.enum(['ELIGIBLE', 'EXCLUDED']).nullable(),
    reason: z.string().max(1000).nullable().optional(),
  })
  .strict();
const PossessionBody = z
  .object({
    from: z.string().max(10),
    to: z.string().max(10).nullable().optional(),
    basis: z.string().max(120).nullable().optional(),
  })
  .strict();
const reading = z.union([z.number(), z.string().max(16)]);
const KmBody = z
  .object({
    vehicleId: z.string().uuid(),
    quarter: z.string().max(7),
    start: reading,
    end: reading,
    source: z.string().max(300).nullable().optional(),
  })
  .strict();

function scopeOf(principal: Principal, permission: Permission): string | null {
  try {
    return authorize(principal, permission).scope;
  } catch {
    return null;
  }
}

export const exciseRoutes: FastifyPluginCallback<ExciseRoutesDeps> = (app, deps, done) => {
  const db = deps.prisma;
  const read = { config: { permission: 'excise_refund.read' as Permission } };
  const manage = { config: { permission: 'excise_refund.manage' as Permission } };
  const delegate = { config: { permission: 'grant.use' as Permission } };
  type Actor = ExciseActor & { canManage: boolean };
  const own = (req: FastifyRequest, mode: Mode): Actor => {
    const permission = (
      mode === 'write' ? 'excise_refund.manage' : 'excise_refund.read'
    ) as Permission;
    const grant = requirePermission(req, permission);
    if (mode === 'write' && grant.scope !== 'tenant') throw new PermissionDeniedError(permission);
    return {
      orgId: grant.principal.tenantId,
      userId: grant.principal.userId,
      canManage: scopeOf(grant.principal, 'excise_refund.manage') === 'tenant',
    };
  };
  const delegated = async (req: FastifyRequest, mode: Mode): Promise<Actor> => {
    const { grantId } = GrantParams.parse(req.params);
    const grant = requirePermission(req, 'grant.use');
    const access = await resolveDelegatedAccess(db, {
      grantId,
      userId: grant.principal.userId,
      currentOrgId: grant.principal.tenantId,
      operation: mode === 'write' ? 'UPDATE' : 'READ',
    });
    if (!access.excise) {
      throw new DelegationError(
        'Il rimborso accise non è compreso nella delega',
        403,
        'EXCISE_NOT_DELEGATED',
      );
    }
    await auditDelegatedUse(
      db,
      access,
      grant.principal.userId,
      mode === 'write' ? 'excise_refund.update' : 'excise_refund',
    );
    return {
      orgId: access.grantorOrgId,
      userId: grant.principal.userId,
      actorOrgId: grant.principal.tenantId,
      canManage: access.operations.includes('UPDATE'),
    };
  };
  const routes = [
    { prefix: '/excise', read, write: manage, actor: own },
    { prefix: '/grants/:grantId/excise', read: delegate, write: delegate, actor: delegated },
  ] as const;
  const idOf = (req: FastifyRequest) => IdParams.parse(req.params).id;

  for (const r of routes) {
    /** The function must be on before the body is read: another company gets 403, not 400. */
    const writer = async (req: FastifyRequest): Promise<Actor> => {
      const actor = await r.actor(req, 'write');
      await requireExcise(db, actor.orgId);
      return actor;
    };

    app.get(r.prefix, r.read, async (req, reply) => {
      try {
        const query = OverviewQuery.parse(req.query);
        const actor = await r.actor(req, 'read');
        return reply.send(
          ok(
            await getExciseOverview(db, actor, {
              ...(query.quarter ? { quarter: query.quarter } : {}),
              archived: query.archived === 'true',
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/vehicles`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const body = VehicleBody.parse(req.body);
        return reply.status(201).send(ok(await createVehicle(db, actor, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/vehicles/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const body = VehicleBody.parse(req.body);
        return reply.send(ok(await updateVehicle(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/vehicles/:id/eligibility`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const body = EligibilityBody.parse(req.body);
        return reply.send(ok(await setVehicleEligibility(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/vehicles/:id/confirm`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        return reply.send(ok(await confirmVehicle(db, actor, idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    for (const [path, archived] of [
      ['archive', true],
      ['restore', false],
    ] as const) {
      app.post(`${r.prefix}/vehicles/:id/${path}`, r.write, async (req, reply) => {
        try {
          const actor = await writer(req);
          return reply.send(ok(await setVehicleArchived(db, actor, idOf(req), archived)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      });
    }

    app.post(`${r.prefix}/vehicles/:id/possession`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const body = PossessionBody.parse(req.body);
        return reply.status(201).send(ok(await addPossession(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.delete(`${r.prefix}/vehicles/:id/possession/:periodId`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const { id, periodId } = PeriodParams.parse(req.params);
        return reply.send(ok(await removePossession(db, actor, id, periodId)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/km`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const body = KmBody.parse(req.body);
        return reply.send(ok(await saveKmReading(db, actor, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.delete(`${r.prefix}/km/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        return reply.send(ok(await deleteKmReading(db, actor, idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
  }

  done();
};
