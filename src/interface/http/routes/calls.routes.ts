import { z } from 'zod';

import {
  authorize,
  PermissionDeniedError,
  permits,
  type Principal,
} from '../../../core/authz/authorization.service.js';
import {
  companySource,
  followCall,
  getCallForCompany,
  listCallsForCompany,
  listCallsForGrant,
  unfollowCall,
} from '../../../core/calls/call-company.service.js';
import {
  CALL_FACTS,
  CALL_OPS_BY_TYPE,
  CALL_SECTOR_LABELS,
} from '../../../core/calls/call-content.js';
import {
  createCall,
  getOwnedCall,
  listOwnedCalls,
  newDraft,
  ownedSource,
  publishVersion,
  requirePublisher,
  setSource,
  updateDraft,
  withdrawVersion,
  type CallOwner,
} from '../../../core/calls/call.service.js';
import {
  createApplication,
  getApplication,
  listApplications,
  moveApplication,
  setBudget,
  updateApplication,
  type ApplicationActor,
} from '../../../core/calls/grant-application.service.js';
import {
  addExpense,
  cancelExpense,
  getExpenses,
  updateExpense,
  verifyExpense,
} from '../../../core/calls/grant-expense.service.js';
import {
  createReportDossier,
  listReportExports,
  verifyReportFile,
} from '../../../core/calls/grant-report.service.js';
import {
  auditDelegatedUse,
  DelegationError,
  resolveDelegatedAccess,
} from '../../../core/delegation/delegation.service.js';
import { defaultStorageService } from '../../../data/storage/storage.service.js';
import { ITALIAN_REGIONS } from '../../../modules/italian-regions.js';
import { requirePermission, requirePlatform } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import { attachmentBodyLimit, readAttachmentUpload } from './attachment-upload.js';

import type { Permission } from '../../../core/authz/permissions.js';
import type { PlatformPermission } from '../../../core/authz/platform.js';
import type { StorageService } from '../../../data/storage/storage.service.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance, FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Fase 7A-1 (AGR-11): the calls for grants.
 * - a company (`/calls`): the calls it sees, with an indicative compatibility, and «mi interessa»;
 *   reading needs `grants.read`, following needs `grants.manage` for the whole company;
 * - a network or a CAA (`/managed-calls`): writes and publishes its calls (`communications.send`,
 *   as for its communications), and sees the companies that follow them;
 * - the platform console (`/platform/calls`): publishes a person other than who wrote it, and sees
 *   only how many companies follow a call;
 * - through a delegation that covers the calls or the profile (`/grants/:grantId/calls`).
 */

export type CallRoutesDeps = {
  prisma: PrismaClient;
  storage?: StorageService;
  maxAttachmentBytes?: number;
};

const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const CallParams = z.object({ callId: z.string().uuid() });
const VersionParams = z.object({ versionId: z.string().uuid() });
const GrantParams = z.object({ grantId: z.string().uuid() });
const WithdrawBody = z.object({ reason: z.string().max(500) }).strict();
const ApplicationParams = z.object({ applicationId: z.string().uuid() });
const GrantApplicationParams = z.object({
  grantId: z.string().uuid(),
  applicationId: z.string().uuid(),
});
const Amount = z.union([z.string().max(30), z.number()]);
const CreateApplicationBody = z
  .object({ callId: z.string().uuid(), practiceId: z.string().uuid().nullable().optional() })
  .strict();
const PatchApplicationBody = z
  .object({
    practiceId: z.string().uuid().nullable().optional(),
    vatEligible: z.boolean().optional(),
    vatNote: z.string().max(2000).nullable().optional(),
    odooRef: z.string().max(100).nullable().optional(),
    reportingDueOn: z.string().max(10).nullable().optional(),
    eligibleFrom: z.string().max(10).nullable().optional(),
    eligibleTo: z.string().max(10).nullable().optional(),
  })
  .strict();
// Fase 7A-2b: the expenses of an application.
const ExpenseParams = z.object({ expenseId: z.string().uuid() }).passthrough();
const ExpenseBody = z
  .object({
    expenseDate: z.string().max(10),
    supplier: z.string().max(200),
    supplierVat: z.string().max(30).nullable().optional(),
    invoiceNumber: z.string().max(60).nullable().optional(),
    description: z.string().max(500),
    categoryKey: z.string().max(100).nullable().optional(),
    amount: Amount,
    vatAmount: Amount.nullable().optional(),
    paidOn: z.string().max(10).nullable().optional(),
    paymentMethod: z
      .enum(['BANK_TRANSFER', 'CARD', 'RIBA', 'SDD', 'CHEQUE', 'CASH', 'OTHER'])
      .nullable()
      .optional(),
    invoiceDocumentId: z.string().uuid().nullable().optional(),
    paymentDocumentId: z.string().uuid().nullable().optional(),
    odooRef: z.string().max(100).nullable().optional(),
  })
  .strict();
const CancelExpenseBody = z.object({ reason: z.string().max(500) }).strict();
const VerifyExpenseBody = z
  .object({ verified: z.boolean(), note: z.string().max(1000).nullable().optional() })
  .strict();
const BudgetBody = z
  .object({
    lines: z
      .array(
        z
          .object({
            categoryKey: z.string().max(60).nullable().optional(),
            description: z.string().max(300),
            amount: Amount,
            vatAmount: Amount.nullable().optional(),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();
const MoveBody = z
  .object({
    to: z.enum([
      'INTEREST',
      'PREPARING',
      'SUBMITTED',
      'ADMITTED',
      'PARTIALLY_ADMITTED',
      'REJECTED',
      'REPORTING',
      'REPORTED',
      'CLOSED',
      'WITHDRAWN',
    ]),
    date: z.string().max(10).nullable().optional(),
    protocolNumber: z.string().max(100).nullable().optional(),
    documentId: z.string().uuid().nullable().optional(),
    admittedAmount: Amount.nullable().optional(),
    reportingDueOn: z.string().max(10).nullable().optional(),
    reason: z.string().max(2000).nullable().optional(),
  })
  .strict();

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

/** The archive documents and the practices a person of the company reaches (as elsewhere). */
function reachOf(principal: Principal): Pick<ApplicationActor, 'documents' | 'practices'> {
  let documents: ApplicationActor['documents'] = 'none';
  try {
    if (authorize(principal, 'document.read').scope === 'tenant') {
      documents = permits(principal, 'document.confidential') ? 'all' : 'organization';
    }
  } catch {
    documents = 'none';
  }
  let practices = false;
  try {
    practices = authorize(principal, 'practice.read').scope === 'tenant';
  } catch {
    practices = false;
  }
  return { documents, practices };
}

function sendPdf(
  reply: FastifyReply,
  file: { fileName: string; mimeType: string; content: Buffer },
) {
  return reply
    .header('cache-control', 'no-store')
    .header('x-content-type-options', 'nosniff')
    .header(
      'content-disposition',
      `attachment; filename="${file.fileName.replace(/[^\w.-]+/g, '_')}"`,
    )
    .type(file.mimeType)
    .send(file.content);
}

export const callRoutes: FastifyPluginCallback<CallRoutesDeps> = (app, deps, done) => {
  const db = deps.prisma;
  const storage = deps.storage ?? defaultStorageService;

  // --- the company -------------------------------------------------------------------------------

  const read = { config: { permission: 'grants.read' as Permission } };
  const manage = { config: { permission: 'grants.manage' as Permission } };
  const company = (req: FastifyRequest, write: boolean) => {
    const permission = (write ? 'grants.manage' : 'grants.read') as Permission;
    const grant = requirePermission(req, permission);
    // Following a call is for the whole company.
    if (write && grant.scope !== 'tenant') throw new PermissionDeniedError(permission);
    return { orgId: grant.principal.tenantId, userId: grant.principal.userId };
  };

  app.get('/calls', read, async (req, reply) => {
    try {
      const c = company(req, false);
      return reply.send(ok(await listCallsForCompany(db, c.orgId)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/calls/:callId', read, async (req, reply) => {
    try {
      const c = company(req, false);
      const { callId } = CallParams.parse(req.params);
      return reply.send(ok(await getCallForCompany(db, c.orgId, callId)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/calls/:callId/source', read, async (req, reply) => {
    try {
      const c = company(req, false);
      const { callId } = CallParams.parse(req.params);
      return sendPdf(reply, await companySource(db, storage, c.orgId, callId));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/calls/:callId/follow', manage, async (req, reply) => {
    try {
      const c = company(req, true);
      const { callId } = CallParams.parse(req.params);
      return reply.status(201).send(ok(await followCall(db, c, callId)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.delete('/calls/:callId/follow', manage, async (req, reply) => {
    try {
      const c = company(req, true);
      const { callId } = CallParams.parse(req.params);
      await unfollowCall(db, c, callId);
      return reply.send(ok({ followed: false }));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // --- through a delegation ----------------------------------------------------------------------

  app.get(
    '/grants/:grantId/calls',
    { config: { permission: 'grant.use' as Permission } },
    async (req, reply) => {
      try {
        const { grantId } = GrantParams.parse(req.params);
        const grant = requirePermission(req, 'grant.use');
        const access = await resolveDelegatedAccess(db, {
          grantId,
          userId: grant.principal.userId,
          currentOrgId: grant.principal.tenantId,
          operation: 'READ',
        });
        return reply.send(ok(await listCallsForGrant(db, access, grant.principal.userId)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // --- Fase 7A-2a: the applications, of the company and through a delegation -----------------------

  const ownApplications = (
    req: FastifyRequest,
    write: boolean,
    exporting = false,
  ): ApplicationActor => {
    const c = company(req, write);
    // A4-2: the reporting dossier leaves SinfonIA.
    if (exporting) requirePermission(req, 'grants.export');
    const grant = requirePermission(req, write ? 'grants.manage' : 'grants.read');
    return { ...c, ...reachOf(grant.principal) };
  };
  const delegatedApplications = async (
    req: FastifyRequest,
    write: boolean,
    exporting = false,
  ): Promise<ApplicationActor> => {
    const { grantId } = GrantParams.parse(req.params);
    const grant = requirePermission(req, 'grant.use');
    const access = await resolveDelegatedAccess(db, {
      grantId,
      userId: grant.principal.userId,
      currentOrgId: grant.principal.tenantId,
      // Fase 7A-2b: the reporting dossier leaves SinfonIA, so a delegation needs EXPORT for it.
      operation: exporting ? 'EXPORT' : write ? 'UPDATE' : 'READ',
    });
    // The scope «bandi» covers the applications too; the profile alone does not.
    if (!access.calls) {
      throw new DelegationError(
        'Le domande di contributo non sono comprese nella delega',
        403,
        'CALLS_NOT_DELEGATED',
      );
    }
    await auditDelegatedUse(
      db,
      access,
      grant.principal.userId,
      exporting
        ? 'grant_applications.export'
        : write
          ? 'grant_applications.update'
          : 'grant_applications',
    );
    return {
      orgId: access.grantorOrgId,
      userId: grant.principal.userId,
      actorOrgId: grant.principal.tenantId,
      // A delegate sees the documents for the whole company when the delegation covers them.
      documents: access.documents ? 'organization' : 'none',
      // Every delegation covers the practices.
      practices: true,
    };
  };
  const applicationRoutes: Array<{
    prefix: string;
    read: { config: { permission: Permission } };
    write: { config: { permission: Permission } };
    export: { config: { permission: Permission } };
    actor: (
      req: FastifyRequest,
      write: boolean,
      exporting?: boolean,
    ) => ApplicationActor | Promise<ApplicationActor>;
    idOf: (req: FastifyRequest) => string;
  }> = [
    {
      prefix: '/grant-applications',
      read,
      write: manage,
      export: { config: { permission: 'grants.export' } },
      actor: ownApplications,
      idOf: (req) => ApplicationParams.parse(req.params).applicationId,
    },
    {
      prefix: '/grants/:grantId/grant-applications',
      read: { config: { permission: 'grant.use' } },
      write: { config: { permission: 'grant.use' } },
      export: { config: { permission: 'grant.use' } },
      actor: delegatedApplications,
      idOf: (req) => GrantApplicationParams.parse(req.params).applicationId,
    },
  ];
  for (const r of applicationRoutes) {
    app.get(r.prefix, r.read, async (req, reply) => {
      try {
        const a = await r.actor(req, false);
        return reply.send(ok(await listApplications(db, a.orgId)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
    app.post(r.prefix, r.write, async (req, reply) => {
      try {
        const a = await r.actor(req, true);
        const body = CreateApplicationBody.parse(req.body);
        return reply.status(201).send(ok(await createApplication(db, a, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
    app.get(`${r.prefix}/:applicationId`, r.read, async (req, reply) => {
      try {
        const a = await r.actor(req, false);
        return reply.send(ok(await getApplication(db, a.orgId, r.idOf(req), a)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
    app.patch(`${r.prefix}/:applicationId`, r.write, async (req, reply) => {
      try {
        const a = await r.actor(req, true);
        const body = PatchApplicationBody.parse(req.body);
        return reply.send(ok(await updateApplication(db, a, r.idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
    app.put(`${r.prefix}/:applicationId/budget`, r.write, async (req, reply) => {
      try {
        const a = await r.actor(req, true);
        const body = BudgetBody.parse(req.body);
        return reply.send(ok(await setBudget(db, a, r.idOf(req), body.lines)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
    app.post(`${r.prefix}/:applicationId/state`, r.write, async (req, reply) => {
      try {
        const a = await r.actor(req, true);
        const body = MoveBody.parse(req.body);
        return reply.send(ok(await moveApplication(db, a, r.idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // Fase 7A-2b: the expenses, their checks and the reporting dossier.
    const expenseIdOf = (req: FastifyRequest) => ExpenseParams.parse(req.params).expenseId;
    app.get(`${r.prefix}/:applicationId/expenses`, r.read, async (req, reply) => {
      try {
        const a = await r.actor(req, false);
        return reply.send(ok(await getExpenses(db, a.orgId, r.idOf(req), a)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
    app.post(`${r.prefix}/:applicationId/expenses`, r.write, async (req, reply) => {
      try {
        const a = await r.actor(req, true);
        const body = ExpenseBody.parse(req.body);
        return reply.status(201).send(ok(await addExpense(db, a, r.idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
    app.put(`${r.prefix}/:applicationId/expenses/:expenseId`, r.write, async (req, reply) => {
      try {
        const a = await r.actor(req, true);
        const body = ExpenseBody.parse(req.body);
        return reply.send(ok(await updateExpense(db, a, r.idOf(req), expenseIdOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
    app.post(
      `${r.prefix}/:applicationId/expenses/:expenseId/cancel`,
      r.write,
      async (req, reply) => {
        try {
          const a = await r.actor(req, true);
          const body = CancelExpenseBody.parse(req.body);
          return reply.send(
            ok(await cancelExpense(db, a, r.idOf(req), expenseIdOf(req), body.reason)),
          );
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );
    app.post(
      `${r.prefix}/:applicationId/expenses/:expenseId/verify`,
      r.write,
      async (req, reply) => {
        try {
          const a = await r.actor(req, true);
          const body = VerifyExpenseBody.parse(req.body);
          return reply.send(ok(await verifyExpense(db, a, r.idOf(req), expenseIdOf(req), body)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );
    // The dossier: who may export the calls (A4-2), a delegation with EXPORT.
    app.get(`${r.prefix}/:applicationId/report-dossier`, r.export, async (req, reply) => {
      try {
        const a = await r.actor(req, false, true);
        const file = await createReportDossier(db, storage, a, r.idOf(req));
        return reply
          .header('cache-control', 'no-store')
          .header('x-content-type-options', 'nosniff')
          .header('x-sha256', file.sha256)
          .header(
            'content-disposition',
            `attachment; filename="${file.fileName.replace(/[^\w.-]+/g, '_')}"`,
          )
          .type('application/zip')
          .send(file.content);
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
    app.get(`${r.prefix}/:applicationId/report-dossiers`, r.read, async (req, reply) => {
      try {
        const a = await r.actor(req, false);
        return reply.send(
          ok(await listReportExports(db, a.orgId, r.idOf(req), { people: !a.actorOrgId })),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
    app.post(
      `${r.prefix}/:applicationId/report-dossiers/verify`,
      { ...r.read, bodyLimit: attachmentBodyLimit(deps.maxAttachmentBytes ?? DEFAULT_MAX_BYTES) },
      async (req, reply) => {
        try {
          // Comparing a file one already has: reading, or EXPORT through a delegation.
          const a = await r.actor(req, false, r.prefix.startsWith('/grants/'));
          const upload = await readAttachmentUpload(req);
          return reply.send(ok(await verifyReportFile(db, a.orgId, r.idOf(req), upload.content)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );
  }

  // A network or a CAA: its staff, for the whole organization (as for its communications).
  registerPublisherRoutes(
    app,
    deps,
    '/managed-calls',
    { config: { permission: 'communications.send' } },
    async (req) => {
      const grant = requirePermission(req, 'communications.send');
      if (grant.scope !== 'tenant') throw new PermissionDeniedError('communications.send');
      await requirePublisher(db, grant.principal.tenantId);
      return { orgId: grant.principal.tenantId, userId: grant.principal.userId };
    },
  );

  done();
};

// --- who publishes: a network or a CAA, and the platform -----------------------------------------

/** The routes of who publishes calls, the same for a network or a CAA and for the console. */
function registerPublisherRoutes(
  app: FastifyInstance,
  deps: CallRoutesDeps,
  prefix: string,
  config: { config: { permission: Permission | PlatformPermission } },
  owner: (req: FastifyRequest) => Promise<CallOwner>,
) {
  const db = deps.prisma;
  const storage = deps.storage ?? defaultStorageService;
  const uploadLimit = attachmentBodyLimit(deps.maxAttachmentBytes ?? DEFAULT_MAX_BYTES);

  app.get(`${prefix}/facts`, config, async (req, reply) => {
    try {
      await owner(req);
      return reply.send(
        ok({
          facts: CALL_FACTS,
          ops: CALL_OPS_BY_TYPE,
          regions: ITALIAN_REGIONS,
          sectors: CALL_SECTOR_LABELS,
        }),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get(prefix, config, async (req, reply) => {
    try {
      return reply.send(ok(await listOwnedCalls(db, await owner(req))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post(prefix, config, async (req, reply) => {
    try {
      return reply.status(201).send(ok(await createCall(db, await owner(req), req.body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get(`${prefix}/:callId`, config, async (req, reply) => {
    try {
      const o = await owner(req);
      const { callId } = CallParams.parse(req.params);
      return reply.send(ok(await getOwnedCall(db, o, callId)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post(`${prefix}/:callId/versions`, config, async (req, reply) => {
    try {
      const o = await owner(req);
      const { callId } = CallParams.parse(req.params);
      return reply.status(201).send(ok(await newDraft(db, o, callId)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.patch(`${prefix}/versions/:versionId`, config, async (req, reply) => {
    try {
      const o = await owner(req);
      const { versionId } = VersionParams.parse(req.params);
      return reply.send(ok(await updateDraft(db, o, versionId, req.body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post(
    `${prefix}/versions/:versionId/source`,
    { ...config, bodyLimit: uploadLimit },
    async (req, reply) => {
      try {
        const o = await owner(req);
        const { versionId } = VersionParams.parse(req.params);
        const upload = await readAttachmentUpload(req);
        return reply.send(ok(await setSource(db, storage, o, versionId, upload)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.get(`${prefix}/versions/:versionId/source`, config, async (req, reply) => {
    try {
      const o = await owner(req);
      const { versionId } = VersionParams.parse(req.params);
      return sendPdf(reply, await ownedSource(db, storage, o, versionId));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post(`${prefix}/versions/:versionId/publish`, config, async (req, reply) => {
    try {
      const o = await owner(req);
      const { versionId } = VersionParams.parse(req.params);
      return reply.send(ok(await publishVersion(db, o, versionId)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post(`${prefix}/versions/:versionId/withdraw`, config, async (req, reply) => {
    try {
      const o = await owner(req);
      const { versionId } = VersionParams.parse(req.params);
      const { reason } = WithdrawBody.parse(req.body);
      return reply.send(ok(await withdrawVersion(db, o, versionId, reason)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });
}

/** The calls of the platform, in the console (platform administrators only). */
export const platformCallRoutes: FastifyPluginCallback<CallRoutesDeps> = (app, deps, done) => {
  registerPublisherRoutes(
    app,
    deps,
    '/platform/calls',
    { config: { permission: 'platform:shared' } },
    (req) => Promise.resolve({ orgId: null, userId: requirePlatform(req).userId }),
  );
  done();
};
