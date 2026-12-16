import { z } from 'zod';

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
import { requirePlatform } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply } from 'fastify';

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
