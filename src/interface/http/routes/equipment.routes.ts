import { z } from 'zod';

import { PermissionDeniedError } from '../../../core/authz/authorization.service.js';
import {
  auditDelegatedUse,
  DelegationError,
  resolveDelegatedAccess,
} from '../../../core/delegation/delegation.service.js';
import {
  archiveEquipment,
  archiveOperator,
  createEquipment,
  createOperator,
  EQUIPMENT_KINDS,
  licenseChoices,
  listEquipment,
  listOperators,
  updateEquipment,
  updateOperator,
} from '../../../core/field-book/equipment-operators.js';
import { ProductError, type CompanyActor } from '../../../core/field-book/products.js';
import { personLabel } from '../../../core/sector/sector-records.service.js';
import { requirePermission } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import type { EquipmentKind, PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

export type EquipmentRoutesDeps = { prisma: PrismaClient };

const FIELD_BOOK = 'field_book';
const IdParams = z.object({ id: z.string().uuid() });
const GrantParams = z.object({ grantId: z.string().uuid() });
const ListQuery = z.object({
  archived: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});
const EquipmentBody = z
  .object({
    name: z.string().max(300),
    kind: z.enum(EQUIPMENT_KINDS as [EquipmentKind, ...EquipmentKind[]]),
    identifier: z.string().max(200).nullable().optional(),
    functionalCheckDue: z.string().max(10).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();
/** SPE F8a: a new piece of equipment may come from the photo of its plate. */
const NewEquipmentBody = EquipmentBody.extend({ perceptionDraftId: z.string().uuid().optional() });
const OperatorBody = z
  .object({
    name: z.string().max(300),
    userId: z.string().uuid().nullable().optional(),
    licenseRecordId: z.string().uuid().nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

/**
 * Fase 4A-2: the equipment and the operators of the field book of a company (`/equipment`,
 * `/operators`), and through a delegation that covers the field book, to read them
 * (`/grants/:grantId/equipment`, `/grants/:grantId/operators`). Reading with `field_book.read`;
 * changing with `field_book.manage` for the whole organization. The field book must be on.
 */
export const equipmentRoutes: FastifyPluginCallback<EquipmentRoutesDeps> = (app, deps, done) => {
  const fieldBookOn = async (orgId: string) => {
    const tenant = await deps.prisma.tenant.findUnique({
      where: { id: orgId },
      select: { enabledFeatures: true, miniAppFeatures: true },
    });
    if (
      !tenant?.enabledFeatures.includes(FIELD_BOOK) &&
      !tenant?.miniAppFeatures.includes(FIELD_BOOK)
    ) {
      throw new ProductError(
        'Il «Quaderno di campagna» non è attivo per questa azienda',
        403,
        'FIELD_BOOK_OFF',
      );
    }
  };
  const own = async (req: FastifyRequest, write: boolean): Promise<CompanyActor> => {
    const grant = requirePermission(req, write ? 'field_book.manage' : 'field_book.read');
    if (write && grant.scope !== 'tenant') throw new PermissionDeniedError('field_book.manage');
    await fieldBookOn(grant.principal.tenantId);
    return { orgId: grant.principal.tenantId, userId: grant.principal.userId };
  };
  const delegated = async (req: FastifyRequest): Promise<CompanyActor> => {
    const { grantId } = GrantParams.parse(req.params);
    const grant = requirePermission(req, 'grant.use');
    const access = await resolveDelegatedAccess(deps.prisma, {
      grantId,
      userId: grant.principal.userId,
      currentOrgId: grant.principal.tenantId,
      operation: 'READ',
    });
    if (!access.registers.includes(FIELD_BOOK)) {
      throw new DelegationError(
        'Il quaderno di campagna non è compreso nella delega',
        403,
        'FIELD_BOOK_NOT_DELEGATED',
      );
    }
    await fieldBookOn(access.grantorOrgId);
    await auditDelegatedUse(deps.prisma, access, grant.principal.userId, 'equipment');
    return {
      orgId: access.grantorOrgId,
      userId: grant.principal.userId,
      actorOrgId: grant.principal.tenantId,
    };
  };
  const read = { config: { permission: 'field_book.read' as const } };
  const manage = { config: { permission: 'field_book.manage' as const } };
  const viaGrant = { config: { permission: 'grant.use' as const } };

  const readers: Array<{
    prefix: string;
    opts: { config: { permission: 'field_book.read' | 'grant.use' } };
    ctx: (req: FastifyRequest) => Promise<CompanyActor>;
  }> = [
    { prefix: '', opts: read, ctx: (req) => own(req, false) },
    { prefix: '/grants/:grantId', opts: viaGrant, ctx: delegated },
  ];
  for (const { prefix, opts, ctx } of readers) {
    app.get(`${prefix}/equipment`, opts, async (req, reply) => {
      try {
        const c = await ctx(req);
        return reply.send(
          ok(await listEquipment(deps.prisma, c.orgId, ListQuery.parse(req.query))),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
    app.get(`${prefix}/operators`, opts, async (req, reply) => {
      try {
        const c = await ctx(req);
        return reply.send(
          ok(await listOperators(deps.prisma, c.orgId, ListQuery.parse(req.query))),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
  }

  // What an operator may be linked to: the licences of the register and the people.
  app.get('/operators/choices', manage, async (req, reply) => {
    try {
      const c = await own(req, true);
      const [licenses, people] = await Promise.all([
        licenseChoices(deps.prisma, c.orgId),
        deps.prisma.membership.findMany({
          where: { orgId: c.orgId, status: 'ACTIVE' },
          select: { user: { select: { id: true, email: true } } },
          take: 1000,
        }),
      ]);
      return reply.send(
        ok({
          licenses,
          people: people
            .map((m) => ({ id: m.user.id, label: personLabel(m.user) }))
            .sort((a, b) => a.label.localeCompare(b.label, 'it')),
        }),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/equipment', manage, async (req, reply) => {
    try {
      const c = await own(req, true);
      const { perceptionDraftId, ...body } = NewEquipmentBody.parse(req.body);
      return reply
        .status(201)
        .send(ok(await createEquipment(deps.prisma, c, body, perceptionDraftId)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.patch('/equipment/:id', manage, async (req, reply) => {
    try {
      const c = await own(req, true);
      const { id } = IdParams.parse(req.params);
      return reply.send(
        ok(await updateEquipment(deps.prisma, c, id, EquipmentBody.parse(req.body))),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/equipment/:id/archive', manage, async (req, reply) => {
    try {
      const c = await own(req, true);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await archiveEquipment(deps.prisma, c, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/operators', manage, async (req, reply) => {
    try {
      const c = await own(req, true);
      return reply
        .status(201)
        .send(ok(await createOperator(deps.prisma, c, OperatorBody.parse(req.body))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.patch('/operators/:id', manage, async (req, reply) => {
    try {
      const c = await own(req, true);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await updateOperator(deps.prisma, c, id, OperatorBody.parse(req.body))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/operators/:id/archive', manage, async (req, reply) => {
    try {
      const c = await own(req, true);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await archiveOperator(deps.prisma, c, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  done();
};
