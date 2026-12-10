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
  archiveProduct,
  archiveWinery,
  createProduct,
  createVessel,
  createWinery,
  getWineryOverview,
  recordOpeningStock,
  requireWinery,
  retireVessel,
  updateProduct,
  updateVessel,
  updateWinery,
  voidOpeningStock,
  type WineryActor,
} from '../../../core/winery/winery.service.js';
import { requirePermission } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import type { Permission } from '../../../core/authz/permissions.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Fase 7D-1 (AGR-04): the cellar (src/core/winery/winery.service.ts). Reading needs
 * `winery.read` (members read everything); writing `winery.manage` on the whole company. Every
 * route is also under /grants/:grantId/winery, for a delegation that covers «Cantina»: READ to
 * read, UPDATE to write.
 */

export type WineryRoutesDeps = { prisma: PrismaClient };

type Mode = 'read' | 'write';
const GrantParams = z.object({ grantId: z.string().uuid() });
const IdParams = z.object({ id: z.string().uuid() });
const text = (max: number) => z.string().max(max).nullable().optional();
const amount = z.union([z.string().max(20), z.number()]);

const WineryBody = z
  .object({
    name: z.string().max(120),
    address: text(200),
    municipality: text(100),
    province: text(2),
    icqrfCode: text(40),
    sianCode: text(40),
    registerStartOn: z.string().max(10).nullable().optional(),
    notes: text(2000),
  })
  .strict();

const VesselBody = z
  .object({
    code: z.string().max(40),
    kind: z.enum(['TANK', 'BARREL', 'BARRIQUE', 'AUTOCLAVE', 'AMPHORA', 'OTHER']),
    material: text(80),
    capacityLiters: amount,
    notes: text(2000),
  })
  .strict();

const ProductBody = z
  .object({
    name: z.string().max(120),
    category: z.enum(['GRAPES', 'MUST', 'WINE', 'WINE_PDO', 'WINE_PGI', 'OTHER']),
    denomination: text(120),
    vintage: z.number().int().nullable().optional(),
    varieties: z.array(z.string().max(60)).max(20).optional(),
    color: z.enum(['RED', 'WHITE', 'ROSE']).nullable().optional(),
    organic: z.boolean().optional(),
    notes: text(2000),
  })
  .strict();

const OpeningBody = z
  .object({
    vesselId: z.string().uuid().nullable().optional(),
    productId: z.string().uuid(),
    liters: amount,
    onDate: z.string().max(10),
    notes: text(2000),
  })
  .strict();

const ReasonBody = z.object({ reason: z.string().max(500) }).strict();

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

function scopeOf(principal: Principal, permission: Permission): string | null {
  try {
    return authorize(principal, permission).scope;
  } catch {
    return null;
  }
}

export const wineryRoutes: FastifyPluginCallback<WineryRoutesDeps> = (app, deps, done) => {
  const db = deps.prisma;
  const read = { config: { permission: 'winery.read' as Permission } };
  const manage = { config: { permission: 'winery.manage' as Permission } };
  const own = (req: FastifyRequest, mode: Mode): WineryActor => {
    const permission = (mode === 'write' ? 'winery.manage' : 'winery.read') as Permission;
    const grant = requirePermission(req, permission);
    if (mode === 'write' && grant.scope !== 'tenant') throw new PermissionDeniedError(permission);
    return {
      orgId: grant.principal.tenantId,
      userId: grant.principal.userId,
      canManage: scopeOf(grant.principal, 'winery.manage') === 'tenant',
    };
  };
  /** A CAA or a consultant with a delegation that covers «Cantina» (UPDATE to change). */
  const delegated = async (req: FastifyRequest, mode: Mode): Promise<WineryActor> => {
    const { grantId } = GrantParams.parse(req.params);
    const grant = requirePermission(req, 'grant.use');
    const access = await resolveDelegatedAccess(db, {
      grantId,
      userId: grant.principal.userId,
      currentOrgId: grant.principal.tenantId,
      operation: mode === 'write' ? 'UPDATE' : 'READ',
    });
    if (!access.winery) {
      throw new DelegationError(
        'La cantina non è compresa nella delega',
        403,
        'WINERY_NOT_DELEGATED',
      );
    }
    await auditDelegatedUse(
      db,
      access,
      grant.principal.userId,
      mode === 'write' ? 'winery.update' : 'winery',
    );
    return {
      orgId: access.grantorOrgId,
      userId: grant.principal.userId,
      actorOrgId: grant.principal.tenantId,
      canManage: access.operations.includes('UPDATE'),
    };
  };
  const delegate = { config: { permission: 'grant.use' as Permission } };
  const routes: Array<{
    prefix: string;
    read: { config: { permission: Permission } };
    write: { config: { permission: Permission } };
    actor: (req: FastifyRequest, mode: Mode) => WineryActor | Promise<WineryActor>;
  }> = [
    { prefix: '/winery', read, write: manage, actor: own },
    { prefix: '/grants/:grantId/winery', read: delegate, write: delegate, actor: delegated },
  ];
  const idOf = (req: FastifyRequest) => IdParams.parse(req.params).id;
  /** The function must be on before the body is read: another company gets 403, not 400. */
  const writer = async (r: (typeof routes)[number], req: FastifyRequest): Promise<WineryActor> => {
    const actor = await r.actor(req, 'write');
    await requireWinery(db, actor.orgId);
    return actor;
  };

  for (const r of routes) {
    app.get(r.prefix, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await getWineryOverview(db, await r.actor(req, 'read'))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- cellars ---------------------------------------------------------------------------------

    app.post(`${r.prefix}/wineries`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply
          .status(201)
          .send(ok(await createWinery(db, actor, WineryBody.parse(req.body))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/wineries/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = WineryBody.parse(req.body);
        return reply.send(ok(await updateWinery(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/wineries/:id/archive`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.send(ok(await archiveWinery(db, actor, idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- vessels ---------------------------------------------------------------------------------

    app.post(`${r.prefix}/wineries/:id/vessels`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = VesselBody.parse(req.body);
        return reply.status(201).send(ok(await createVessel(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/vessels/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = VesselBody.parse(req.body);
        return reply.send(ok(await updateVessel(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/vessels/:id/retire`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const { reason } = ReasonBody.parse(req.body);
        return reply.send(ok(await retireVessel(db, actor, idOf(req), reason)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- products --------------------------------------------------------------------------------

    app.post(`${r.prefix}/products`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = ProductBody.parse(req.body);
        return reply.status(201).send(ok(await createProduct(db, actor, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/products/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = ProductBody.parse(req.body);
        return reply.send(ok(await updateProduct(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/products/:id/archive`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.send(ok(await archiveProduct(db, actor, idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- opening stock ---------------------------------------------------------------------------

    app.post(`${r.prefix}/wineries/:id/opening-stocks`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = OpeningBody.parse(req.body);
        return reply.status(201).send(ok(await recordOpeningStock(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/opening-stocks/:id/void`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const { reason } = ReasonBody.parse(req.body);
        return reply.send(ok(await voidOpeningStock(db, actor, idOf(req), reason)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
  }

  done();
};
