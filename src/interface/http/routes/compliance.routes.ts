import { PermissionDeniedError, scopedUserId } from '../../../core/authz/authorization.service.js';
import { requirePermission } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';
import {
  ComplianceDeadlineCertaintyBodySchema,
  ComplianceDeadlineCreateBodySchema,
  ComplianceDeadlineListQuerySchema,
  ComplianceDeadlineParamsSchema,
} from '../validation/compliance.validation.js';

import type { ComplianceService } from '../../../core/compliance/compliance.service.js';
import type { FastifyPluginCallback } from 'fastify';

export type ComplianceRoutesDeps = {
  complianceService: ComplianceService;
};

export const complianceRoutes: FastifyPluginCallback<ComplianceRoutesDeps> = (app, deps, done) => {
  // POST /compliance/deadlines — Create a deadline (reminders at 30/15/7/1 days and on the day)
  app.post(
    '/compliance/deadlines',
    { config: { permission: 'compliance.manage' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'compliance.manage');
        const auth = grant.principal;
        const body = ComplianceDeadlineCreateBodySchema.parse(req.body);
        // Who manages only their own deadlines adds them for themselves.
        const userId = scopedUserId(grant, body.userId ?? undefined) ?? null;
        if (body.userId && body.userId !== userId) {
          throw new PermissionDeniedError('compliance.manage');
        }

        const created = await deps.complianceService.createDeadline({
          tenantId: auth.tenantId,
          createdBy: auth.userId,
          userId,
          category: body.category,
          title: body.title,
          dueDate: body.dueDate,
          notes: body.notes ?? null,
          ...(body.certainty ? { certainty: body.certainty } : {}),
        });

        return reply.status(201).send(ok(created));
      } catch (err: unknown) {
        const mapped = mapErrorToHttp(err, reply.log);
        return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
      }
    },
  );

  // GET /compliance/deadlines — List deadlines, soonest first
  app.get(
    '/compliance/deadlines',
    { config: { permission: 'compliance.read' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'compliance.read');
        const auth = grant.principal;
        const query = ComplianceDeadlineListQuerySchema.parse(req.query);

        // Own-scoped callers only see the deadlines that refer to them.
        const userId = scopedUserId(grant, query.userId);

        const deadlines = await deps.complianceService.listDeadlines({
          tenantId: auth.tenantId,
          status: query.status,
          category: query.category,
          certainty: query.certainty,
          userId,
          withinDays: query.withinDays,
          limit: query.limit,
        });

        return reply.send(ok(deadlines));
      } catch (err: unknown) {
        const mapped = mapErrorToHttp(err, reply.log);
        return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
      }
    },
  );

  // POST /compliance/deadlines/:id/close — Close a deadline (renewed or handled): no more reminders
  app.post(
    '/compliance/deadlines/:id/close',
    { config: { permission: 'compliance.manage' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'compliance.manage');
        const auth = grant.principal;
        const params = ComplianceDeadlineParamsSchema.parse(req.params);

        const closed = await deps.complianceService.closeDeadline({
          tenantId: auth.tenantId,
          idOrPrefix: params.id,
          closedBy: auth.userId,
          userId: scopedUserId(grant),
        });

        return reply.send(ok(closed));
      } catch (err: unknown) {
        const mapped = mapErrorToHttp(err, reply.log);
        return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
      }
    },
  );

  // POST /compliance/deadlines/:id/certainty — Confirmed, to be checked or for information only
  app.post(
    '/compliance/deadlines/:id/certainty',
    { config: { permission: 'compliance.manage' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'compliance.manage');
        const auth = grant.principal;
        const params = ComplianceDeadlineParamsSchema.parse(req.params);
        const body = ComplianceDeadlineCertaintyBodySchema.parse(req.body);
        const changed = await deps.complianceService.setCertainty({
          tenantId: auth.tenantId,
          id: params.id,
          certainty: body.certainty,
          changedBy: auth.userId,
          userId: scopedUserId(grant),
        });
        return reply.send(ok(changed));
      } catch (err: unknown) {
        const mapped = mapErrorToHttp(err, reply.log);
        return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
      }
    },
  );

  done();
};
