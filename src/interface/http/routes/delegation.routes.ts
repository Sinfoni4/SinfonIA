import { z } from 'zod';

import { setCaaInfoCommunications } from '../../../core/communications/communication.service.js';
import {
  auditDelegatedUse,
  DelegationError,
  delegatedPracticeOwner,
  describeGrantee,
  issueGrant,
  listIssuedGrants,
  listReceivedGrants,
  proposeBeneficiary,
  renewGrant,
  resolveDelegatedAccess,
  revokeGrant,
  setBeneficiary,
  setGrantOverdueReminders,
} from '../../../core/delegation/delegation.service.js';
import {
  getCompanyProfile,
  listProfileVersions,
  reviewCompanyProfile,
  saveCompanyProfile,
} from '../../../core/organization/company-profile.service.js';
import { getModuleCatalog } from '../../../core/organization/module-catalog.service.js';
import { listAssistedCompanies } from '../../../core/pac/pac-assisted.service.js';
import {
  dashboardTimes,
  exportWorkDashboard,
  teamWorkloads,
} from '../../../core/pac/pac-dashboard-team.service.js';
import { workDashboard } from '../../../core/pac/pac-dashboard.service.js';
import { validateAttachment } from '../../../core/practice/attachment-validation.js';
import {
  practiceChecklist,
  setAttachmentExpectedKey,
} from '../../../core/practice/document-checklist.js';
import {
  cancelDocumentRequest,
  createDocumentRequest,
  fulfilRequestManually,
  listDelegatedOpenRequests,
  listDocumentRequests,
} from '../../../core/practice/document-request.js';
import {
  addPracticeComment,
  listPracticeComments,
  withdrawPracticeComment,
} from '../../../core/practice/practice-comment.service.js';
import { moduleOfTenant, setPracticeSubState } from '../../../core/practice/practice-module.js';
import { deadlineCategoriesOf } from '../../../modules/registry.js';
import { requirePermission } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';
import {
  AttachmentExpectedBodySchema,
  DocumentRequestBodySchema,
  DocumentRequestFulfilBodySchema,
  PracticeAttachmentQuerySchema,
  PracticeCommentBodySchema,
  PracticeCreateBodySchema,
  PracticeExportBodySchema,
  PracticeListQuerySchema,
  PracticeSubStateBodySchema,
  PracticeTransitionBodySchema,
} from '../validation/practice.validation.js';

import { ValidationBodySchema } from './attachment-review.routes.js';
import { attachmentBodyLimit, readAttachmentUpload } from './attachment-upload.js';
import { StatsQuerySchema } from './network.routes.js';
import { ProfileBodySchema } from './organization.routes.js';

import type { DelegatedAccess } from '../../../core/delegation/delegation.service.js';
import type { PracticeApplicationService } from '../../../core/practice/practice.application.service.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply } from 'fastify';

export type DelegationRoutesDeps = {
  prisma: PrismaClient;
  practiceService: PracticeApplicationService;
};

const OPERATIONS = ['READ', 'CREATE', 'UPDATE', 'APPROVE', 'DELETE', 'EXPORT'] as const;
const DateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  // The delegation lasts until the end of the chosen day, Italian time.
  .transform((d) => new Date(`${d}T23:59:59+01:00`));

const GranteeParamsSchema = z.object({ orgId: z.string().uuid() });

const IssueBodySchema = z
  .object({
    grantee: z.union([
      z.object({ orgId: z.string().trim().uuid() }).strict(),
      z.object({ email: z.string().trim().email().max(254) }).strict(),
    ]),
    operations: z.array(z.enum(OPERATIONS)).min(1).max(6),
    validUntil: DateSchema,
    /** Registers of sector functions covered besides the practices. */
    registers: z
      .array(z.string().regex(/^[a-z_]{2,40}$/))
      .max(20)
      .optional(),
    /** Fase 1C: the company profile of the grantor too. */
    profile: z.boolean().optional(),
    /** Fase 2A: the archive of documents of the grantor too. */
    documents: z.boolean().optional(),
    land: z.boolean().optional(),
    /** Fase 5A: the CAP campaigns of the grantor too. */
    pac: z.boolean().optional(),
    calls: z.boolean().optional(),
    /** Fase 7B-3: waste and RENTRI of the grantor too. */
    waste: z.boolean().optional(),
    /** Fase 7C-1: food safety (HACCP) of the grantor too. */
    foodSafety: z.boolean().optional(),
    /** Fase 7D-1: the cellar of the grantor too. */
    winery: z.boolean().optional(),
    excise: z.boolean().optional(),
    /** Fase 6A-2: overdue CAP deadlines reminded to the delegate too. */
    remindOverdue: z.boolean().optional(),
  })
  .strict();
const EnabledBodySchema = z.object({ enabled: z.boolean() }).strict();
const ReviewBodySchema = z
  .object({
    outcome: z.enum(['VERIFIED', 'NEEDS_INFO']),
    note: z.string().max(2000).optional(),
    expectedVersion: z.number().int().min(1).optional(),
  })
  .strict();
const IdSchema = z.object({ id: z.string().uuid() });
const PracticeParamsSchema = z.object({ id: z.string().uuid(), practiceId: z.string().uuid() });
const CommentParamsSchema = PracticeParamsSchema.extend({ commentId: z.string().uuid() });
const AttachmentParamsSchema = PracticeParamsSchema.extend({ attachmentId: z.string().uuid() });
const RequestParamsSchema = PracticeParamsSchema.extend({ requestId: z.string().uuid() });
/** AGX-04: a practice opened through a delegation: name, kind and fields, never an owner. */
const DelegatedCreateBodySchema = PracticeCreateBodySchema.pick({
  name: true,
  kind: true,
  fields: true,
}).strict();
const RenewBodySchema = z.object({ validUntil: DateSchema }).strict();
const RevokeBodySchema = z.object({ reason: z.string().max(500).optional() }).strict();
const PersonBodySchema = z.object({ userId: z.string().uuid() }).strict();

/** What the dashboard shows of a delegation while working through it. */
function delegationView(a: DelegatedAccess) {
  return { grantorName: a.grantorName, operations: a.operations, validUntil: a.validUntil };
}

/** AGX-04: the kinds, fields and steps of the grantor's module, for creating and updating. */
async function moduleView(prisma: PrismaClient, orgId: string) {
  const module = await moduleOfTenant(prisma, orgId);
  return {
    id: module.id,
    label: module.label,
    description: module.description,
    defaultKind: module.defaultKind,
    practiceTypes: module.practiceTypes,
    deadlineCategories: deadlineCategoriesOf(module),
  };
}

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

/**
 * MF8 (docs/PROGETTO_FASE1_IDENTITA_SICUREZZA.md §2.4, D3): delegations given and received, and
 * the work on the practices of the grantor through a delegation. Every use is checked against
 * the delegation at each request and recorded in the log of the grantor.
 */
export const delegationRoutes: FastifyPluginCallback<DelegationRoutesDeps> = (app, deps, done) => {
  // --- the grantor -------------------------------------------------------------------------------

  app.get('/grants/issued', { config: { permission: 'grant.issue' } }, async (req, reply) => {
    try {
      const grant = requirePermission(req, 'grant.issue');
      return reply.send(ok(await listIssuedGrants(deps.prisma, grant.principal.tenantId)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // Fase 6A-1: the organization behind a code, before delegating it (name and type).
  app.get(
    '/grants/grantee/:orgId',
    { config: { permission: 'grant.issue' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'grant.issue');
        const { orgId } = GranteeParamsSchema.parse(req.params);
        return reply.send(
          ok(
            await describeGrantee(deps.prisma, {
              orgId,
              grantorOrgId: grant.principal.tenantId,
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post('/grants', { config: { permission: 'grant.issue' } }, async (req, reply) => {
    try {
      const grant = requirePermission(req, 'grant.issue');
      const body = IssueBodySchema.parse(req.body);
      const created = await issueGrant(deps.prisma, {
        grantorOrgId: grant.principal.tenantId,
        actorUserId: grant.principal.userId,
        grantee: body.grantee,
        operations: body.operations,
        validUntil: body.validUntil,
        registers: body.registers,
        profile: body.profile,
        documents: body.documents,
        land: body.land,
        pac: body.pac,
        calls: body.calls,
        waste: body.waste,
        foodSafety: body.foodSafety,
        winery: body.winery,
        excise: body.excise,
        remindOverdue: body.remindOverdue,
      });
      return reply.status(201).send(ok(created));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/grants/:id/renew', { config: { permission: 'grant.issue' } }, async (req, reply) => {
    try {
      const grant = requirePermission(req, 'grant.issue');
      const { id } = IdSchema.parse(req.params);
      const body = RenewBodySchema.parse(req.body);
      await renewGrant(deps.prisma, {
        grantId: id,
        grantorOrgId: grant.principal.tenantId,
        actorUserId: grant.principal.userId,
        validUntil: body.validUntil,
      });
      return reply.send(ok({ renewed: true }));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // Fase 6A-2: the overdue CAP deadlines reminded to the delegate, on or off.
  app.post(
    '/grants/:id/overdue-reminders',
    { config: { permission: 'grant.issue' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'grant.issue');
        const { id } = IdSchema.parse(req.params);
        const body = EnabledBodySchema.parse(req.body);
        return reply.send(
          ok(
            await setGrantOverdueReminders(deps.prisma, {
              grantId: id,
              grantorOrgId: grant.principal.tenantId,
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

  // Fase 6A-2: the informative communications of the CAA delegated, received or refused.
  app.post(
    '/grants/:id/info-communications',
    { config: { permission: 'grant.issue' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'grant.issue');
        const { id } = IdSchema.parse(req.params);
        const body = EnabledBodySchema.parse(req.body);
        return reply.send(
          ok(
            await setCaaInfoCommunications(deps.prisma, {
              grantId: id,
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

  app.post('/grants/:id/revoke', { config: { permission: 'grant.issue' } }, async (req, reply) => {
    try {
      const grant = requirePermission(req, 'grant.issue');
      const { id } = IdSchema.parse(req.params);
      const body = RevokeBodySchema.parse(req.body ?? {});
      await revokeGrant(deps.prisma, {
        grantId: id,
        grantorOrgId: grant.principal.tenantId,
        actorUserId: grant.principal.userId,
        reason: body.reason,
      });
      return reply.send(ok({ revoked: true }));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  for (const [path, approve] of [
    ['approve', true],
    ['remove', false],
  ] as const) {
    app.post(
      `/grants/:id/beneficiaries/${path}`,
      { config: { permission: 'grant.issue' } },
      async (req, reply) => {
        try {
          const grant = requirePermission(req, 'grant.issue');
          const { id } = IdSchema.parse(req.params);
          const body = PersonBodySchema.parse(req.body);
          await setBeneficiary(deps.prisma, {
            grantId: id,
            grantorOrgId: grant.principal.tenantId,
            actorUserId: grant.principal.userId,
            userId: body.userId,
            approve,
          });
          return reply.send(ok({ done: true }));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );
  }

  // --- the receiver ------------------------------------------------------------------------------

  app.get('/grants/received', { config: { permission: 'grant.use' } }, async (req, reply) => {
    try {
      const grant = requirePermission(req, 'grant.use');
      return reply.send(
        ok(
          await listReceivedGrants(deps.prisma, {
            userId: grant.principal.userId,
            orgId: grant.principal.tenantId,
          }),
        ),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // Fase 6A-1: the companies the organization assists, with their CAP campaign of the year.
  app.get('/grants/assisted', { config: { permission: 'grant.use' } }, async (req, reply) => {
    try {
      const grant = requirePermission(req, 'grant.use');
      return reply.send(
        ok(
          await listAssistedCompanies(deps.prisma, {
            userId: grant.principal.userId,
            orgId: grant.principal.tenantId,
          }),
        ),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // Fase 6C-1: the dashboard of the work on the assisted companies (only usable delegations).
  app.get('/grants/work-dashboard', { config: { permission: 'grant.use' } }, async (req, reply) => {
    try {
      const grant = requirePermission(req, 'grant.use');
      return reply.send(
        ok(
          await workDashboard(deps.prisma, {
            userId: grant.principal.userId,
            orgId: grant.principal.tenantId,
          }),
        ),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // Fase 6C-2: the processing times on the companies the person can follow (threshold of 5).
  app.get(
    '/grants/work-dashboard/times',
    { config: { permission: 'grant.use' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'grant.use');
        const query = StatsQuerySchema.parse(req.query);
        return reply.send(
          ok(
            await dashboardTimes(deps.prisma, {
              userId: grant.principal.userId,
              orgId: grant.principal.tenantId,
              kind: query.period,
              previous: query.previous,
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // Fase 6C-2: the workloads of the people of the organization, for who manages its people.
  app.get(
    '/grants/work-dashboard/workloads',
    { config: { permission: 'members.manage' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'members.manage');
        return reply.send(ok(await teamWorkloads(deps.prisma, grant.principal.tenantId)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // Fase 6C-2: the progress per company as CSV, only of the delegations that allow exporting.
  app.get(
    '/grants/work-dashboard/export',
    { config: { permission: 'grant.use' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'grant.use');
        const file = await exportWorkDashboard(deps.prisma, {
          userId: grant.principal.userId,
          orgId: grant.principal.tenantId,
        });
        return reply.send(ok(file));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // The open requests for documents of every company that gave a delegation (network queue).
  app.get(
    '/grants/document-requests',
    { config: { permission: 'grant.use' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'grant.use');
        return reply.send(
          ok(
            await listDelegatedOpenRequests(deps.prisma, {
              userId: grant.principal.userId,
              orgId: grant.principal.tenantId,
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/grants/:id/beneficiaries',
    { config: { permission: 'grant.beneficiaries' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'grant.beneficiaries');
        const { id } = IdSchema.parse(req.params);
        const body = PersonBodySchema.parse(req.body);
        await proposeBeneficiary(deps.prisma, {
          grantId: id,
          granteeOrgId: grant.principal.tenantId,
          actorUserId: grant.principal.userId,
          userId: body.userId,
        });
        return reply.status(201).send(ok({ proposed: true }));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // --- work on the data of the grantor -----------------------------------------------------------

  const access = (
    req: Parameters<typeof requirePermission>[0],
    grantId: string,
    operation: 'READ' | 'CREATE' | 'UPDATE' | 'EXPORT',
  ) => {
    const grant = requirePermission(req, 'grant.use');
    return resolveDelegatedAccess(deps.prisma, {
      grantId,
      userId: grant.principal.userId,
      currentOrgId: grant.principal.tenantId,
      operation,
    }).then((a) => ({
      access: a,
      userId: grant.principal.userId,
      orgId: grant.principal.tenantId,
    }));
  };

  app.get('/grants/:id/practices', { config: { permission: 'grant.use' } }, async (req, reply) => {
    try {
      const { id } = IdSchema.parse(req.params);
      const query = PracticeListQuerySchema.parse(req.query);
      const { access: a, userId } = await access(req, id, 'READ');
      const result = await deps.practiceService.listPracticesPaginated({
        tenantId: a.grantorOrgId,
        status: query.status,
        priority: query.priority,
        waiting: query.waiting,
        search: query.search,
        page: query.page,
        limit: query.limit,
        sortBy: query.sortBy,
        sortOrder: query.sortOrder,
      });
      await auditDelegatedUse(deps.prisma, a, userId, 'list');
      return reply.send(
        ok({
          ...result,
          delegation: delegationView(a),
          module: await moduleView(deps.prisma, a.grantorOrgId),
        }),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get(
    '/grants/:id/practices/:practiceId',
    { config: { permission: 'grant.use' } },
    async (req, reply) => {
      try {
        const { id, practiceId } = PracticeParamsSchema.parse(req.params);
        const { access: a, userId } = await access(req, id, 'READ');
        const practice = await deps.practiceService.getPractice({
          tenantId: a.grantorOrgId,
          practiceId,
        });
        const attachments = await deps.practiceService.listAttachments({
          tenantId: a.grantorOrgId,
          practiceId,
        });
        await auditDelegatedUse(deps.prisma, a, userId, 'read', { practiceId });
        return reply.send(
          ok({
            ...practice,
            waitingOnCompany: await deps.practiceService.isWaiting(a.grantorOrgId, practiceId),
            attachments,
            // AGX-05: what is still missing, to check or rejected.
            checklist: await practiceChecklist(deps.prisma, {
              tenantId: a.grantorOrgId,
              practiceId,
            }),
            // AGX-06: the document requests of the practice.
            documentRequests: await listDocumentRequests(deps.prisma, {
              tenantId: a.grantorOrgId,
              practiceId,
            }),
            delegation: delegationView(a),
            module: await moduleView(deps.prisma, a.grantorOrgId),
          }),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/grants/:id/practices/:practiceId/transition',
    { config: { permission: 'grant.use' } },
    async (req, reply) => {
      try {
        const { id, practiceId } = PracticeParamsSchema.parse(req.params);
        const body = PracticeTransitionBodySchema.parse(req.body);
        const { access: a, userId, orgId } = await access(req, id, 'UPDATE');
        const practice = await deps.practiceService.transitionPractice({
          tenantId: a.grantorOrgId,
          userId,
          practiceId,
          nextState: body.nextState,
          actorOrgId: orgId,
        });
        await auditDelegatedUse(deps.prisma, a, userId, 'transition', {
          practiceId,
          to: body.nextState,
        });
        return reply.send(ok(practice));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // Fase 2B: comments and internal notes of the grantor's practices. Who works through a
  // delegation reads and writes the notes too; each use is recorded like the other accesses.
  const delegatedActor = (a: DelegatedAccess, userId: string, orgId: string) => ({
    tenantId: a.grantorOrgId,
    userId,
    notes: true,
    actorOrgId: orgId,
  });

  app.get(
    '/grants/:id/practices/:practiceId/comments',
    { config: { permission: 'grant.use' } },
    async (req, reply) => {
      try {
        const { id, practiceId } = PracticeParamsSchema.parse(req.params);
        const { access: a, userId, orgId } = await access(req, id, 'READ');
        await deps.practiceService.getPractice({ tenantId: a.grantorOrgId, practiceId });
        const comments = await listPracticeComments(
          deps.prisma,
          delegatedActor(a, userId, orgId),
          practiceId,
        );
        await auditDelegatedUse(deps.prisma, a, userId, 'comments', { practiceId });
        return reply.send(ok(comments));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/grants/:id/practices/:practiceId/comments',
    { config: { permission: 'grant.use' } },
    async (req, reply) => {
      try {
        const { id, practiceId } = PracticeParamsSchema.parse(req.params);
        const { access: a, userId, orgId } = await access(req, id, 'UPDATE');
        await deps.practiceService.getPractice({ tenantId: a.grantorOrgId, practiceId });
        const body = PracticeCommentBodySchema.parse(req.body);
        const created = await addPracticeComment(deps.prisma, delegatedActor(a, userId, orgId), {
          practiceId,
          body: body.body,
          internal: body.internal,
          channel: 'delegate',
        });
        await auditDelegatedUse(deps.prisma, a, userId, 'comment', { practiceId });
        return reply.status(201).send(ok(created));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/grants/:id/practices/:practiceId/comments/:commentId/withdraw',
    { config: { permission: 'grant.use' } },
    async (req, reply) => {
      try {
        const { id, practiceId, commentId } = CommentParamsSchema.parse(req.params);
        const { access: a, userId, orgId } = await access(req, id, 'UPDATE');
        const withdrawn = await withdrawPracticeComment(
          deps.prisma,
          delegatedActor(a, userId, orgId),
          { practiceId, commentId },
        );
        await auditDelegatedUse(deps.prisma, a, userId, 'comment_withdraw', { practiceId });
        return reply.send(ok(withdrawn));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // AGX-04: opens a practice for the grantor. It belongs to whoever issued the delegation (or an
  // administrator of the grantor); the person who acted is recorded in both audit events.
  app.post('/grants/:id/practices', { config: { permission: 'grant.use' } }, async (req, reply) => {
    try {
      const { id } = IdSchema.parse(req.params);
      const body = DelegatedCreateBodySchema.parse(req.body);
      const { access: a, userId, orgId } = await access(req, id, 'CREATE');
      const owner = await delegatedPracticeOwner(deps.prisma, a);
      const practice = await deps.practiceService.createPractice({
        tenantId: a.grantorOrgId,
        userId: owner,
        actorUserId: userId,
        actorOrgId: orgId,
        name: body.name,
        kind: body.kind,
        fields: body.fields,
      });
      await auditDelegatedUse(deps.prisma, a, userId, 'create', { practiceId: practice.id });
      return reply.status(201).send(ok(practice));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get(
    '/grants/:id/practices/:practiceId/attachments/:attachmentId/download',
    { config: { permission: 'grant.use' } },
    async (req, reply) => {
      try {
        const { id, practiceId, attachmentId } = AttachmentParamsSchema.parse(req.params);
        const { access: a, userId } = await access(req, id, 'READ');
        const file = await deps.practiceService.downloadAttachment({
          tenantId: a.grantorOrgId,
          practiceId,
          attachmentId,
        });
        await auditDelegatedUse(deps.prisma, a, userId, 'download', { practiceId, attachmentId });
        // Same headers as the download of one's own documents: never cached, never rendered.
        return reply
          .header('cache-control', 'no-store')
          .header('x-content-type-options', 'nosniff')
          .header(
            'content-disposition',
            `attachment; filename="${file.fileName.replace(/[^\w.-]/g, '_')}"`,
          )
          .type(file.mimeType)
          .send(file.content);
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/grants/:id/practices/:practiceId/attachments',
    {
      bodyLimit: attachmentBodyLimit(deps.practiceService.getMaxAttachmentBytes()),
      config: { permission: 'grant.use' },
    },
    async (req, reply) => {
      try {
        const { id, practiceId } = PracticeParamsSchema.parse(req.params);
        const { allowDuplicate } = PracticeAttachmentQuerySchema.parse(req.query);
        // The delegation is checked before the file is read.
        const { access: a, userId, orgId } = await access(req, id, 'UPDATE');
        const upload = await readAttachmentUpload(req);
        const result = await deps.practiceService.addAttachment({
          tenantId: a.grantorOrgId,
          userId,
          practiceId,
          ...upload,
          allowDuplicate,
          channel: 'delegation',
          delegated: true,
          actorOrgId: orgId,
        });
        await auditDelegatedUse(deps.prisma, a, userId, 'upload', {
          practiceId,
          attachmentId: result.attachment.id,
        });
        return reply.status(201).send(ok(result));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/grants/:id/practices/:practiceId/attachments/:attachmentId/validation',
    { config: { permission: 'grant.use' } },
    async (req, reply) => {
      try {
        const { id, practiceId, attachmentId } = AttachmentParamsSchema.parse(req.params);
        const body = ValidationBodySchema.parse(req.body);
        const { access: a, userId } = await access(req, id, 'UPDATE');
        const result = await validateAttachment(deps.prisma, {
          tenantId: a.grantorOrgId,
          practiceId,
          attachmentId,
          actorUserId: userId,
          data: body,
        });
        await auditDelegatedUse(deps.prisma, a, userId, 'validation', {
          practiceId,
          attachmentId,
        });
        return reply.send(ok(result));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/grants/:id/practices/:practiceId/attachments/:attachmentId/expected',
    { config: { permission: 'grant.use' } },
    async (req, reply) => {
      try {
        const { id, practiceId, attachmentId } = AttachmentParamsSchema.parse(req.params);
        const body = AttachmentExpectedBodySchema.parse(req.body);
        const { access: a, userId } = await access(req, id, 'UPDATE');
        const result = await setAttachmentExpectedKey(deps.prisma, {
          tenantId: a.grantorOrgId,
          practiceId,
          attachmentId,
          expectedKey: body.expectedKey,
          actorUserId: userId,
        });
        await auditDelegatedUse(deps.prisma, a, userId, 'expected', { practiceId, attachmentId });
        return reply.send(ok(result));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // AGX-06: asking for a document through a delegation with UPDATE (the network for a company).
  // Who asked hears the answer in their own organization, while the delegation lets them read.
  app.post(
    '/grants/:id/practices/:practiceId/document-requests',
    { config: { permission: 'grant.use' } },
    async (req, reply) => {
      try {
        const { id, practiceId } = PracticeParamsSchema.parse(req.params);
        const body = DocumentRequestBodySchema.parse(req.body);
        const { access: a, userId, orgId } = await access(req, id, 'UPDATE');
        const created = await createDocumentRequest(deps.prisma, {
          tenantId: a.grantorOrgId,
          practiceId,
          expectedKey: body.expectedKey ?? null,
          message: body.message,
          dueDate: body.dueDate ?? null,
          actorUserId: userId,
          requesterOrgId: orgId,
          grantId: a.grantId,
          channel: 'delegation',
        });
        await auditDelegatedUse(deps.prisma, a, userId, 'document_request', {
          practiceId,
          requestId: created.id,
        });
        return reply.status(201).send(ok(created));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  for (const [path, action] of [
    ['cancel', 'document_request_cancel'],
    ['fulfil', 'document_request_fulfil'],
  ] as const) {
    app.post(
      `/grants/:id/practices/:practiceId/document-requests/:requestId/${path}`,
      { config: { permission: 'grant.use' } },
      async (req, reply) => {
        try {
          const { id, practiceId, requestId } = RequestParamsSchema.parse(req.params);
          const body =
            path === 'fulfil' ? DocumentRequestFulfilBodySchema.parse(req.body) : undefined;
          const { access: a, userId } = await access(req, id, 'UPDATE');
          const input = { tenantId: a.grantorOrgId, practiceId, requestId, actorUserId: userId };
          const result = body
            ? await fulfilRequestManually(deps.prisma, {
                ...input,
                attachmentId: body.attachmentId,
              })
            : (await cancelDocumentRequest(deps.prisma, input), { cancelled: true });
          await auditDelegatedUse(deps.prisma, a, userId, action, { practiceId, requestId });
          return reply.send(ok(result));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );
  }

  app.post(
    '/grants/:id/practices/:practiceId/sub-state',
    { config: { permission: 'grant.use' } },
    async (req, reply) => {
      try {
        const { id, practiceId } = PracticeParamsSchema.parse(req.params);
        const body = PracticeSubStateBodySchema.parse(req.body);
        const { access: a, userId } = await access(req, id, 'UPDATE');
        const result = await setPracticeSubState(deps.prisma, {
          tenantId: a.grantorOrgId,
          practiceId,
          subState: body.subState,
          actorUserId: userId,
        });
        await auditDelegatedUse(deps.prisma, a, userId, 'sub_state', { practiceId });
        return reply.send(ok(result));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post('/grants/:id/export', { config: { permission: 'grant.use' } }, async (req, reply) => {
    try {
      const { id } = IdSchema.parse(req.params);
      const body = PracticeExportBodySchema.parse(req.body ?? {});
      const { access: a, userId } = await access(req, id, 'EXPORT');
      const exported = await deps.practiceService.exportPractices({
        tenantId: a.grantorOrgId,
        filter: body.filter,
        audit: { actorUserId: userId, channel: 'delegation' },
      });
      await auditDelegatedUse(deps.prisma, a, userId, 'export');
      return reply.send(ok(exported));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // --- Fase 1C: the company profile of the grantor -----------------------------------------------
  // READ reads it and its history; UPDATE writes a new version (marked as written by a delegate)
  // and checks it. The company never checks itself: checking exists only here.
  const profileAccess = async (
    req: Parameters<typeof requirePermission>[0],
    grantId: string,
    operation: 'READ' | 'UPDATE',
  ) => {
    const result = await access(req, grantId, operation);
    if (!result.access.profile) {
      throw new DelegationError(
        'Il profilo aziendale non è compreso nella delega',
        403,
        'PROFILE_NOT_DELEGATED',
      );
    }
    return result;
  };

  app.get('/grants/:id/profile', { config: { permission: 'grant.use' } }, async (req, reply) => {
    try {
      const { id } = IdSchema.parse(req.params);
      const { access: a, userId } = await profileAccess(req, id, 'READ');
      const profile = await getCompanyProfile(deps.prisma, a.grantorOrgId);
      await auditDelegatedUse(deps.prisma, a, userId, 'profile');
      return reply.send(ok({ ...profile, delegation: delegationView(a) }));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // Fase 1D: the catalog of the modules of the grantor, with the suggestions of its profile.
  app.get('/grants/:id/modules', { config: { permission: 'grant.use' } }, async (req, reply) => {
    try {
      const { id } = IdSchema.parse(req.params);
      const { access: a, userId } = await profileAccess(req, id, 'READ');
      const catalog = await getModuleCatalog(deps.prisma, a.grantorOrgId);
      await auditDelegatedUse(deps.prisma, a, userId, 'modules');
      return reply.send(ok({ ...catalog, delegation: delegationView(a) }));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get(
    '/grants/:id/profile/versions',
    { config: { permission: 'grant.use' } },
    async (req, reply) => {
      try {
        const { id } = IdSchema.parse(req.params);
        const { access: a, userId } = await profileAccess(req, id, 'READ');
        const versions = await listProfileVersions(deps.prisma, a.grantorOrgId);
        await auditDelegatedUse(deps.prisma, a, userId, 'profile_history');
        return reply.send(ok(versions));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.put('/grants/:id/profile', { config: { permission: 'grant.use' } }, async (req, reply) => {
    try {
      const { id } = IdSchema.parse(req.params);
      const { access: a, userId } = await profileAccess(req, id, 'UPDATE');
      const body = ProfileBodySchema.parse(req.body);
      const profile = await saveCompanyProfile(deps.prisma, {
        orgId: a.grantorOrgId,
        userId,
        source: 'DELEGATE',
        grantId: a.grantId,
        ...body,
      });
      await auditDelegatedUse(deps.prisma, a, userId, 'profile_update');
      return reply.send(ok({ ...profile, delegation: delegationView(a) }));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post(
    '/grants/:id/profile/review',
    { config: { permission: 'grant.use' } },
    async (req, reply) => {
      try {
        const { id } = IdSchema.parse(req.params);
        const { access: a, userId } = await profileAccess(req, id, 'UPDATE');
        const body = ReviewBodySchema.parse(req.body);
        const profile = await reviewCompanyProfile(deps.prisma, {
          orgId: a.grantorOrgId,
          userId,
          grantId: a.grantId,
          ...body,
        });
        await auditDelegatedUse(deps.prisma, a, userId, 'profile_review');
        return reply.send(ok({ ...profile, delegation: delegationView(a) }));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  done();
};
