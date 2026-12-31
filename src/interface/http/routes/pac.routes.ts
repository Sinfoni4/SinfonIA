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
import { listPlots } from '../../../core/land/land.service.js';
import {
  addEvidence,
  assessEvidence,
  closeCase,
  confirmPosition,
  listCases,
  moveCase,
  openCase,
  PAC_ANOMALY_KINDS,
  PAC_ANOMALY_SEVERITIES,
  PAC_EVIDENCE_QUALITIES,
  removeEvidence,
  reopenCase,
  updateCase,
} from '../../../core/pac/pac-anomaly.service.js';
import {
  addIntervention,
  addSurfaces,
  changeState,
  createCampaign,
  cropPlanProposals,
  getCampaign,
  listCampaigns,
  PAC_REQUEST_STATUSES,
  PAC_STATES,
  removeIntervention,
  removeSurface,
  updateCampaign,
  updateIntervention,
  type PacReach,
} from '../../../core/pac/pac-campaign.service.js';
import {
  decideItem,
  answerItem,
  getChecklist,
  linkEvidence,
  markItemSeen,
  PAC_CHECKLIST_STATUSES,
  setItemStatus,
  syncCampaignChecklist,
  unlinkEvidence,
} from '../../../core/pac/pac-checklist.service.js';
import {
  addAction,
  cancelCheck,
  closeNonconformity,
  completeAction,
  createInspection,
  getControls,
  linkRecordDocument,
  openNonconformity,
  PAC_CHECK_OUTCOMES,
  PAC_INSPECTION_KINDS,
  PAC_INSPECTION_OUTCOMES,
  recordCheck,
  reopenNonconformity,
  resolveNonconformity,
  unlinkRecordDocument,
  updateAction,
  updateInspection,
} from '../../../core/pac/pac-controls.service.js';
import {
  createCasePdf,
  createDossier,
  listDossiers,
  verifyDossier,
} from '../../../core/pac/pac-dossier.service.js';
import {
  archivePlatformIntervention,
  createCompanyIntervention,
  createPlatformIntervention,
  interventionChoices,
  listPlatformInterventions,
  PAC_INTERVENTION_TYPES,
  PacError,
  requirePac,
  updatePlatformIntervention,
  verifyPlatformInterventions,
} from '../../../core/pac/pac-interventions.js';
import {
  approvePackage,
  downloadPackage,
  listPackages,
  packageRecipients,
  preparePackage,
  withdrawPackage,
} from '../../../core/pac/pac-package.service.js';
import {
  answerRequest,
  closeRequest,
  listRequests,
  openRequest,
} from '../../../core/pac/pac-request.service.js';
import { NotFoundError } from '../../../data/errors/errors.js';
import { defaultStorageService } from '../../../data/storage/storage.service.js';
import { requirePermission, requirePlatform } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import { attachmentBodyLimit, readAttachmentUpload } from './attachment-upload.js';

import type { StorageService } from '../../../data/storage/storage.service.js';
import type {
  GrantOperation,
  PacCampaignState,
  PacCheckOutcome,
  PacChecklistStatus,
  PacInspectionKind,
  PacInspectionOutcome,
  PacInterventionType,
  PacRequestStatus,
  PrismaClient,
} from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

export type PacRoutesDeps = {
  prisma: PrismaClient;
  maxAttachmentBytes?: number;
  /** Fase 5E-1: where the delivery packages are kept, with the files of the archive. */
  storage?: StorageService;
};

/** The largest file to check against the dossiers, when the server does not say (as for registers). */
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

const IdParams = z.object({ id: z.string().uuid() });
const GrantParams = z.object({ grantId: z.string().uuid() });
const GrantIdParams = z.object({ grantId: z.string().uuid(), id: z.string().uuid() });
const CampaignBody = z
  .object({
    year: z.number().int(),
    payingAgency: z.string().max(200).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();
const CampaignPatch = z
  .object({
    payingAgency: z.string().max(200).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();
const StateBody = z
  .object({
    to: z.enum(PAC_STATES as [PacCampaignState, ...PacCampaignState[]]),
    reason: z.string().max(2000).nullable().optional(),
    documentId: z.string().uuid().nullable().optional(),
    packageId: z.string().uuid().nullable().optional(),
  })
  .strict();
const PackageBody = z.object({ grantId: z.string().uuid().optional() }).strict();
const PackageParams = z.object({ id: z.string().uuid(), packageId: z.string().uuid() });
const RequestStatus = z.enum(PAC_REQUEST_STATUSES as [PacRequestStatus, ...PacRequestStatus[]]);
const InterventionLineBody = z
  .object({
    interventionId: z.string().uuid(),
    status: RequestStatus.optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();
const InterventionLinePatch = z
  .object({
    status: RequestStatus.optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();
const SurfacesBody = z
  .object({
    items: z
      .array(
        z
          .object({
            plotId: z.string().uuid(),
            crop: z.string().max(200).nullable().optional(),
            area: z.number().int(),
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();
const InterventionBody = z
  .object({
    code: z.string().max(100),
    name: z.string().max(400),
    type: z.enum(PAC_INTERVENTION_TYPES as [PacInterventionType, ...PacInterventionType[]]),
    fromYear: z.number().int().nullable().optional(),
    toYear: z.number().int().nullable().optional(),
    sourceUrl: z.string().max(1000).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();
const ChoicesQuery = z.object({
  year: z.coerce.number().int().optional(),
  q: z.string().max(100).optional(),
});
const PlatformListQuery = z.object({
  archived: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});
const VerifyBody = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }).strict();
const DecisionBody = z
  .object({
    decision: z.enum(['APPLIES', 'NOT_APPLICABLE']).nullable(),
    reason: z.string().max(2000).nullable().optional(),
  })
  .strict();
const ItemStatusBody = z
  .object({
    status: z.enum(PAC_CHECKLIST_STATUSES as [PacChecklistStatus, ...PacChecklistStatus[]]),
    reason: z.string().max(2000).nullable().optional(),
  })
  .strict();
const AnswersBody = z
  .object({
    answers: z.record(
      z.string().max(10),
      z.union([z.boolean(), z.number(), z.string().max(60), z.null()]),
    ),
  })
  .strict();
const EvidenceBody = z
  .object({ evidence: z.string().min(1).max(300), documentId: z.string().uuid() })
  .strict();

// Fase 5D-2A: verifications, controls, non-conformities and corrective actions.
const Day = z.string().max(10);
const Text = z.string().max(2000).nullable().optional();
const DocumentIds = z.array(z.string().uuid()).max(10).optional();
const CheckBody = z
  .object({
    checkedOn: Day,
    outcome: z.enum(PAC_CHECK_OUTCOMES as [PacCheckOutcome, ...PacCheckOutcome[]]),
    notes: Text,
    documentIds: DocumentIds,
  })
  .strict();
const ReasonBody = z.object({ reason: Text }).strict();
const NoteBody = z.object({ note: Text }).strict();
const InspectionFields = {
  inspectedOn: Day.optional(),
  body: z.string().max(200).optional(),
  kind: z.enum(PAC_INSPECTION_KINDS as [PacInspectionKind, ...PacInspectionKind[]]).optional(),
  outcome: z
    .enum(PAC_INSPECTION_OUTCOMES as [PacInspectionOutcome, ...PacInspectionOutcome[]])
    .optional(),
  notes: Text,
  itemIds: z.array(z.string().uuid()).max(200).optional(),
};
const InspectionBody = z.object({ ...InspectionFields, documentIds: DocumentIds }).strict();
const InspectionPatch = z.object(InspectionFields).strict();
const NonconformityBody = z
  .object({
    description: Text,
    itemId: z.string().uuid().nullable().optional(),
    inspectionId: z.string().uuid().nullable().optional(),
  })
  .strict();
const ActionBody = z
  .object({
    description: Text,
    responsibleUserId: z.string().uuid().nullable().optional(),
    responsibleName: z.string().max(200).nullable().optional(),
    dueDate: Day.optional(),
  })
  .strict();
const DoneBody = z.object({ doneOn: Day, note: Text, documentIds: DocumentIds }).strict();
const DocumentBody = z.object({ documentId: z.string().uuid() }).strict();

// Fase 5E-2: requests on a campaign.
const RequestBody = z
  .object({
    message: z.string().max(2000),
    itemId: z.string().uuid().nullable().optional(),
    dueDate: Day.nullable().optional(),
  })
  .strict();
const AnswerBody = z
  .object({ documentId: z.string().uuid().nullable().optional(), note: Text })
  .strict();

// Fase 5F-2A: anomaly cases of a campaign.
const Ids = z.array(z.string().uuid()).max(50);
const CaseFields = {
  kind: z.enum(PAC_ANOMALY_KINDS as [string, ...string[]]),
  source: z.string().max(300),
  receivedOn: Day,
  description: z.string().max(2000),
  severity: z.enum(PAC_ANOMALY_SEVERITIES as [string, ...string[]]).optional(),
  plotIds: Ids.optional(),
  parcelIds: Ids.optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  dueDate: Day.nullable().optional(),
  dueSource: z.string().max(300).nullable().optional(),
  dueDocumentId: z.string().uuid().nullable().optional(),
};
const CaseBody = z.object(CaseFields).strict();
const CasePatch = z.object(CaseFields).partial().strict();
const CaseStateBody = z.object({ state: z.enum(['OPEN', 'IN_REVIEW']) }).strict();
const CaseEvidenceBody = z
  .object({ documentIds: z.array(z.string().uuid()).min(1).max(10) })
  .strict();
const EvidenceRequestBody = z
  .object({ message: z.string().max(2000), dueDate: Day.nullable().optional() })
  .strict();
const AssessBody = z
  .object({ quality: z.enum(PAC_EVIDENCE_QUALITIES as [string, ...string[]]), note: Text })
  .strict();
const PositionBody = z.object({ confirm: z.boolean() }).strict();
const CloseCaseBody = z
  .object({
    outcome: z.string().max(2000),
    outcomeDocumentId: z.string().uuid().nullable().optional(),
  })
  .strict();
const ReopenBody = z.object({ reason: z.string().max(2000) }).strict();

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

type Context = {
  orgId: string;
  userId: string;
  actorOrgId?: string;
  reach: PacReach;
};

/** The archive documents and the practices a person of the company reaches (as elsewhere). */
function reachOf(principal: Principal): PacReach {
  let documents: PacReach['documents'] = 'none';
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

/**
 * Fase 5A: the CAP campaigns of a company (`/pac/...`) and, through a delegation that covers
 * them, of the company that gave it (`/grants/:grantId/pac/...`). Reading needs
 * `pac_campaign.read` or a delegation with READ; changing needs `pac_campaign.manage` for the whole
 * company or UPDATE. «Campagne PAC» must be on for the company.
 * The catalog of the interventions is kept by the platform (`/platform/pac-interventions`).
 * Fase 5C: the checklist of a campaign from the published rules, brought in step when read.
 */
export const pacRoutes: FastifyPluginCallback<PacRoutesDeps> = (app, deps, done) => {
  const storage = deps.storage ?? defaultStorageService;
  const own = async (req: FastifyRequest, write: boolean): Promise<Context> => {
    const grant = requirePermission(req, write ? 'pac_campaign.manage' : 'pac_campaign.read');
    // The campaign belongs to the whole company: changing it needs the organization-wide scope.
    if (write && grant.scope !== 'tenant') throw new PermissionDeniedError('pac_campaign.manage');
    await requirePac(deps.prisma, grant.principal.tenantId);
    return {
      orgId: grant.principal.tenantId,
      userId: grant.principal.userId,
      reach: reachOf(grant.principal),
    };
  };
  const delegated = async (
    req: FastifyRequest,
    write: boolean,
    exporting = false,
  ): Promise<Context> => {
    const { grantId } = GrantParams.parse(req.params);
    const grant = requirePermission(req, 'grant.use');
    // Fase 5D-2B: a dossier leaves SinfonIA, so a delegation needs EXPORT for it.
    const operation: GrantOperation = exporting ? 'EXPORT' : write ? 'UPDATE' : 'READ';
    const access = await resolveDelegatedAccess(deps.prisma, {
      grantId,
      userId: grant.principal.userId,
      currentOrgId: grant.principal.tenantId,
      operation,
    });
    if (!access.pac) {
      throw new DelegationError(
        'Le campagne PAC non sono comprese nella delega',
        403,
        'PAC_NOT_DELEGATED',
      );
    }
    await requirePac(deps.prisma, access.grantorOrgId);
    await auditDelegatedUse(
      deps.prisma,
      access,
      grant.principal.userId,
      exporting ? 'pac.export' : write ? 'pac.update' : 'pac',
    );
    return {
      orgId: access.grantorOrgId,
      userId: grant.principal.userId,
      actorOrgId: grant.principal.tenantId,
      reach: {
        // A delegate sees the documents for the whole company when the delegation covers them.
        documents: access.documents ? 'organization' : 'none',
        // Every delegation covers the practices.
        practices: true,
      },
    };
  };

  const routes: Array<{
    prefix: string;
    config: { permission: 'pac_campaign.read' | 'grant.use' };
    configWrite: { permission: 'pac_campaign.manage' | 'grant.use' };
    ctx: (req: FastifyRequest, write: boolean, exporting?: boolean) => Promise<Context>;
    idOf: (req: FastifyRequest) => string;
  }> = [
    {
      prefix: '/pac',
      config: { permission: 'pac_campaign.read' },
      configWrite: { permission: 'pac_campaign.manage' },
      ctx: own,
      idOf: (req) => IdParams.parse(req.params).id,
    },
    {
      prefix: '/grants/:grantId/pac',
      config: { permission: 'grant.use' },
      configWrite: { permission: 'grant.use' },
      ctx: delegated,
      idOf: (req) => GrantIdParams.parse(req.params).id,
    },
  ];

  for (const r of routes) {
    app.get(`${r.prefix}/campaigns`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        return reply.send(ok(await listCampaigns(deps.prisma, c.orgId)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/campaigns`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        const body = CampaignBody.parse(req.body);
        return reply.status(201).send(ok(await createCampaign(deps.prisma, c, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/campaigns/:id`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        return reply.send(ok(await getCampaign(deps.prisma, c.orgId, r.idOf(req), c.reach)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.patch(`${r.prefix}/campaigns/:id`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        const body = CampaignPatch.parse(req.body);
        return reply.send(ok(await updateCampaign(deps.prisma, c, r.idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/campaigns/:id/state`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        const body = StateBody.parse(req.body);
        // Fase 5D-1: the critical evidence is checked on a checklist in step with the rules.
        if (body.to === 'READY' || body.to === 'DELIVERED') {
          await syncCampaignChecklist(deps.prisma, c.orgId, r.idOf(req));
        }
        const changed = await changeState(deps.prisma, c, r.idOf(req), body, c.reach);
        // Fase 5C: a closed campaign closes the deadlines of its checklist; one reopened follows
        // the rules again. The state is saved: what is left behind the daily check catches.
        try {
          await syncCampaignChecklist(deps.prisma, c.orgId, changed.id);
        } catch (err: unknown) {
          req.log.error({ err }, 'PAC checklist not brought in step after a change of state');
        }
        return reply.send(ok(changed));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/campaigns/:id/crop-plan`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        return reply.send(ok(await cropPlanProposals(deps.prisma, c.orgId, r.idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(
      `${r.prefix}/campaigns/:id/interventions`,
      { config: r.configWrite },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, true);
          const body = InterventionLineBody.parse(req.body);
          return reply
            .status(201)
            .send(ok(await addIntervention(deps.prisma, c, r.idOf(req), body)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    app.patch(
      `${r.prefix}/campaign-interventions/:id`,
      { config: r.configWrite },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, true);
          const body = InterventionLinePatch.parse(req.body);
          return reply.send(ok(await updateIntervention(deps.prisma, c, r.idOf(req), body)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    app.delete(
      `${r.prefix}/campaign-interventions/:id`,
      { config: r.configWrite },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, true);
          return reply.send(ok(await removeIntervention(deps.prisma, c, r.idOf(req))));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    app.post(
      `${r.prefix}/campaign-interventions/:id/surfaces`,
      { config: r.configWrite },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, true);
          const body = SurfacesBody.parse(req.body);
          return reply
            .status(201)
            .send(ok(await addSurfaces(deps.prisma, c, r.idOf(req), body.items)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    app.delete(`${r.prefix}/surfaces/:id`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        return reply.send(ok(await removeSurface(deps.prisma, c, r.idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/campaigns/:id/checklist`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        const id = r.idOf(req);
        await syncCampaignChecklist(deps.prisma, c.orgId, id);
        return reply.send(ok(await getChecklist(deps.prisma, c.orgId, id, c.reach)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(
      `${r.prefix}/checklist-items/:id/decision`,
      { config: r.configWrite },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, true);
          const body = DecisionBody.parse(req.body);
          return reply.send(ok(await decideItem(deps.prisma, c, r.idOf(req), body)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    app.post(
      `${r.prefix}/checklist-items/:id/status`,
      { config: r.configWrite },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, true);
          const body = ItemStatusBody.parse(req.body);
          return reply.send(ok(await setItemStatus(deps.prisma, c, r.idOf(req), body)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    app.post(
      `${r.prefix}/checklist-items/:id/seen`,
      { config: r.configWrite },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, true);
          return reply.send(ok(await markItemSeen(deps.prisma, c, r.idOf(req))));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    app.post(
      `${r.prefix}/checklist-items/:id/answers`,
      { config: r.configWrite },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, true);
          const body = AnswersBody.parse(req.body);
          return reply.send(ok(await answerItem(deps.prisma, c, r.idOf(req), body.answers)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    app.post(
      `${r.prefix}/checklist-items/:id/evidence`,
      { config: r.configWrite },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, true);
          const body = EvidenceBody.parse(req.body);
          return reply
            .status(201)
            .send(ok(await linkEvidence(deps.prisma, c, r.idOf(req), body, c.reach)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    app.delete(
      `${r.prefix}/checklist-evidence/:id`,
      { config: r.configWrite },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, true);
          return reply.send(ok(await unlinkEvidence(deps.prisma, c, r.idOf(req))));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    // --- Fase 5D-2A: verifications, controls, non-conformities, corrective actions ---------------

    // Fase 5D-2B: the dossier of a campaign, its recorded copies and the check of a file.
    app.get(`${r.prefix}/campaigns/:id/dossier`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false, true);
        const id = r.idOf(req);
        await syncCampaignChecklist(deps.prisma, c.orgId, id);
        const file = await createDossier(deps.prisma, c, id);
        return reply
          .header('cache-control', 'no-store')
          .header('x-content-type-options', 'nosniff')
          .header('x-sha256', file.sha256)
          .header('content-disposition', `attachment; filename="${file.fileName}"`)
          .type(file.mimeType)
          .send(file.content);
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/campaigns/:id/dossiers`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        return reply.send(
          ok(await listDossiers(deps.prisma, c.orgId, r.idOf(req), { people: !c.actorOrgId })),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(
      `${r.prefix}/campaigns/:id/dossiers/verify`,
      {
        config: r.config,
        bodyLimit: attachmentBodyLimit(deps.maxAttachmentBytes ?? DEFAULT_MAX_BYTES),
      },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, false, true);
          const upload = await readAttachmentUpload(req);
          return reply.send(
            ok(await verifyDossier(deps.prisma, c.orgId, r.idOf(req), upload.content)),
          );
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    // Fase 5E-1: the delivery packages of a campaign, and their file.
    app.get(`${r.prefix}/campaigns/:id/packages`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        const grantId = c.actorOrgId ? GrantParams.parse(req.params).grantId : undefined;
        return reply.send(
          ok(
            await listPackages(deps.prisma, c.orgId, r.idOf(req), {
              people: !c.actorOrgId,
              ...(grantId ? { grantId } : {}),
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(
      `${r.prefix}/campaigns/:id/packages`,
      { config: r.configWrite },
      async (req, reply) => {
        try {
          // Preparing a package is an export: a delegation needs EXPORT, for itself only. A1: in the
          // company it is for who manages the campaigns.
          const c = await r.ctx(req, true, true);
          const body = PackageBody.parse(req.body ?? {});
          const grantId = c.actorOrgId ? GrantParams.parse(req.params).grantId : body.grantId;
          if (!grantId) throw new PacError('Scegli a chi è destinato il pacchetto');
          const id = r.idOf(req);
          await syncCampaignChecklist(deps.prisma, c.orgId, id);
          return reply
            .status(201)
            .send(ok(await preparePackage(deps.prisma, storage, c, id, grantId)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    app.get(
      `${r.prefix}/campaigns/:id/packages/:packageId/download`,
      { config: r.config },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, false, true);
          const { packageId } = PackageParams.parse(req.params);
          const delegation = c.actorOrgId
            ? { grantId: GrantParams.parse(req.params).grantId }
            : null;
          // A1: the package holds documents of the archive, so in the company it is for who reads
          // the whole archive.
          if (!delegation && c.reach.documents === 'none') {
            throw new PermissionDeniedError('document.read');
          }
          const file = await downloadPackage(
            deps.prisma,
            storage,
            c,
            r.idOf(req),
            packageId,
            delegation,
          );
          return reply
            .header('cache-control', 'no-store')
            .header('x-content-type-options', 'nosniff')
            .header('x-sha256', file.sha256)
            .header('content-disposition', `attachment; filename="${file.fileName}"`)
            .type('application/zip')
            .send(file.content);
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    app.get(`${r.prefix}/campaigns/:id/controls`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        return reply.send(
          ok(
            await getControls(deps.prisma, c.orgId, r.idOf(req), c.reach, {
              people: !c.actorOrgId,
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    const write = <B>(
      method: 'post' | 'patch' | 'delete',
      path: string,
      schema: z.ZodType<B> | null,
      run: (c: Context, id: string, body: B) => Promise<unknown>,
      status = 200,
    ) => {
      app[method](`${r.prefix}${path}`, { config: r.configWrite }, async (req, reply) => {
        try {
          const c = await r.ctx(req, true);
          const body = schema ? schema.parse(req.body) : (undefined as B);
          return reply.status(status).send(ok(await run(c, r.idOf(req), body)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      });
    };

    write(
      'post',
      '/checklist-items/:id/checks',
      CheckBody,
      (c, id, body) => recordCheck(deps.prisma, c, id, body, c.reach),
      201,
    );
    write('post', '/checks/:id/cancel', ReasonBody, (c, id, body) =>
      cancelCheck(deps.prisma, c, id, body),
    );
    write(
      'post',
      '/campaigns/:id/inspections',
      InspectionBody,
      (c, id, body) => createInspection(deps.prisma, c, id, body, c.reach),
      201,
    );
    write('patch', '/inspections/:id', InspectionPatch, (c, id, body) =>
      updateInspection(deps.prisma, c, id, body),
    );
    write(
      'post',
      '/inspections/:id/documents',
      DocumentBody,
      (c, id, body) =>
        linkRecordDocument(deps.prisma, c, { inspectionId: id }, body.documentId, c.reach),
      201,
    );
    write(
      'post',
      '/campaigns/:id/nonconformities',
      NonconformityBody,
      (c, id, body) => openNonconformity(deps.prisma, c, id, body),
      201,
    );
    write('post', '/nonconformities/:id/resolve', NoteBody, (c, id, body) =>
      resolveNonconformity(deps.prisma, c, id, body),
    );
    write('post', '/nonconformities/:id/close', ReasonBody, (c, id, body) =>
      closeNonconformity(deps.prisma, c, id, body),
    );
    write('post', '/nonconformities/:id/reopen', ReasonBody, (c, id, body) =>
      reopenNonconformity(deps.prisma, c, id, body),
    );
    write(
      'post',
      '/nonconformities/:id/actions',
      ActionBody,
      (c, id, body) => addAction(deps.prisma, c, id, body),
      201,
    );
    write('patch', '/corrective-actions/:id', ActionBody, (c, id, body) =>
      updateAction(deps.prisma, c, id, body),
    );
    write('post', '/corrective-actions/:id/done', DoneBody, (c, id, body) =>
      completeAction(deps.prisma, c, id, body, c.reach),
    );
    write(
      'post',
      '/corrective-actions/:id/documents',
      DocumentBody,
      (c, id, body) =>
        linkRecordDocument(deps.prisma, c, { actionId: id }, body.documentId, c.reach),
      201,
    );
    write('delete', '/record-documents/:id', null, (c, id) =>
      unlinkRecordDocument(deps.prisma, c, id),
    );

    // Fase 5E-2: the requests on a campaign; only who opened one closes it.
    app.get(`${r.prefix}/campaigns/:id/requests`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        return reply.send(
          ok(
            await listRequests(deps.prisma, c.orgId, r.idOf(req), {
              userId: c.userId,
              orgId: c.actorOrgId ?? c.orgId,
              reach: c.reach,
              people: !c.actorOrgId,
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(
      `${r.prefix}/campaigns/:id/requests`,
      { config: r.configWrite },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, true);
          const body = RequestBody.parse(req.body);
          const grantId = c.actorOrgId ? GrantParams.parse(req.params).grantId : undefined;
          return reply
            .status(201)
            .send(
              ok(
                await openRequest(
                  deps.prisma,
                  { ...c, ...(grantId ? { grantId } : {}) },
                  r.idOf(req),
                  body,
                ),
              ),
            );
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    write('post', '/campaign-requests/:id/close', NoteBody, (c, id, body) =>
      closeRequest(deps.prisma, c, id, body),
    );

    // Fase 5F-2A: the anomaly cases of a campaign; only the company closes and reopens them.
    app.get(`${r.prefix}/campaigns/:id/anomalies`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        return reply.send(
          ok(
            await listCases(deps.prisma, c.orgId, r.idOf(req), {
              userId: c.userId,
              orgId: c.actorOrgId ?? c.orgId,
              reach: c.reach,
              people: !c.actorOrgId,
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(
      `${r.prefix}/campaigns/:id/anomalies`,
      { config: r.configWrite },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, true);
          const body = CaseBody.parse(req.body) as Parameters<typeof openCase>[3];
          const grantId = c.actorOrgId ? GrantParams.parse(req.params).grantId : undefined;
          return reply
            .status(201)
            .send(
              ok(
                await openCase(
                  deps.prisma,
                  { ...c, ...(grantId ? { grantId } : {}) },
                  r.idOf(req),
                  body,
                  c.reach,
                ),
              ),
            );
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    write('patch', '/anomaly-cases/:id', CasePatch, (c, id, body) =>
      updateCase(deps.prisma, c, id, body as Parameters<typeof updateCase>[3], c.reach),
    );
    write('post', '/anomaly-cases/:id/state', CaseStateBody, (c, id, body) =>
      moveCase(deps.prisma, c, id, body.state),
    );
    write(
      'post',
      '/anomaly-cases/:id/evidence',
      CaseEvidenceBody,
      (c, id, body) => addEvidence(deps.prisma, c, id, body, c.reach),
      201,
    );

    // A request for evidence is a request of the campaign (5E-2) on the case.
    app.post(
      `${r.prefix}/anomaly-cases/:id/evidence-requests`,
      { config: r.configWrite },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, true);
          const body = EvidenceRequestBody.parse(req.body);
          const anomaly = await deps.prisma.pacAnomalyCase.findFirst({
            where: { id: r.idOf(req), orgId: c.orgId },
            select: { id: true, campaignId: true },
          });
          if (!anomaly) throw new NotFoundError('Case not found');
          const grantId = c.actorOrgId ? GrantParams.parse(req.params).grantId : undefined;
          return reply
            .status(201)
            .send(
              ok(
                await openRequest(
                  deps.prisma,
                  { ...c, ...(grantId ? { grantId } : {}) },
                  anomaly.campaignId,
                  { message: body.message, dueDate: body.dueDate ?? null, caseId: anomaly.id },
                ),
              ),
            );
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    // Fase 5F-2B: the PDF of a case, as the dossier (a delegate needs EXPORT).
    app.get(`${r.prefix}/anomaly-cases/:id/pdf`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false, true);
        const file = await createCasePdf(deps.prisma, c, r.idOf(req));
        return reply
          .header('cache-control', 'no-store')
          .header('x-content-type-options', 'nosniff')
          .header('x-sha256', file.sha256)
          .header('content-disposition', `attachment; filename="${file.fileName}"`)
          .type(file.mimeType)
          .send(file.content);
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    write('delete', '/anomaly-evidence/:id', null, (c, id) => removeEvidence(deps.prisma, c, id));
    write('post', '/anomaly-evidence/:id/assess', AssessBody, (c, id, body) =>
      assessEvidence(deps.prisma, c, id, body as Parameters<typeof assessEvidence>[3]),
    );
    write('post', '/anomaly-evidence/:id/position', PositionBody, (c, id, body) =>
      confirmPosition(deps.prisma, c, id, body.confirm, c.reach),
    );

    // The plots in use, to choose the surfaces from (a delegate may not have the land).
    app.get(`${r.prefix}/plots`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        const plots = await listPlots(deps.prisma, c.orgId);
        return reply.send(ok(plots.map((p) => ({ id: p.id, name: p.name, area: p.area }))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/interventions`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        const q = ChoicesQuery.parse(req.query);
        return reply.send(ok(await interventionChoices(deps.prisma, c.orgId, q)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/interventions`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        const body = InterventionBody.parse(req.body);
        return reply.status(201).send(ok(await createCompanyIntervention(deps.prisma, c, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
  }

  // --- Fase 5E-1: what only the company does with its delivery packages -----------------------

  // The delegations a package can be for.
  app.get(
    '/pac/campaigns/:id/package-recipients',
    { config: { permission: 'pac_campaign.read' } },
    async (req, reply) => {
      try {
        const c = await own(req, false);
        const { id } = IdParams.parse(req.params);
        const campaign = await deps.prisma.pacCampaign.findFirst({
          where: { id, orgId: c.orgId },
          select: { id: true },
        });
        if (!campaign) throw new NotFoundError('Campaign not found');
        return reply.send(ok(await packageRecipients(deps.prisma, c.orgId)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // Only an administrator of the company approves what leaves it (who issues delegations).
  app.post(
    '/pac/campaigns/:id/packages/:packageId/approve',
    { config: { permission: 'grant.issue' } },
    async (req, reply) => {
      try {
        const grant = requirePermission(req, 'grant.issue');
        if (grant.scope !== 'tenant') throw new PermissionDeniedError('grant.issue');
        const c = await own(req, false);
        const { id, packageId } = PackageParams.parse(req.params);
        return reply.send(ok(await approvePackage(deps.prisma, c, id, packageId)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/pac/campaigns/:id/packages/:packageId/withdraw',
    { config: { permission: 'pac_campaign.manage' } },
    async (req, reply) => {
      try {
        const c = await own(req, true);
        const { id, packageId } = PackageParams.parse(req.params);
        const body = ReasonBody.parse(req.body ?? {});
        return reply.send(
          ok(await withdrawPackage(deps.prisma, c, id, packageId, body.reason ?? null)),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // --- Fase 5F-2A: only the company closes and reopens an anomaly case ------------------------

  app.post(
    '/pac/anomaly-cases/:id/close',
    { config: { permission: 'pac_campaign.manage' } },
    async (req, reply) => {
      try {
        const c = await own(req, true);
        const { id } = IdParams.parse(req.params);
        const body = CloseCaseBody.parse(req.body);
        return reply.send(ok(await closeCase(deps.prisma, c, id, body, c.reach)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/pac/anomaly-cases/:id/reopen',
    { config: { permission: 'pac_campaign.manage' } },
    async (req, reply) => {
      try {
        const c = await own(req, true);
        const { id } = IdParams.parse(req.params);
        const body = ReopenBody.parse(req.body);
        return reply.send(ok(await reopenCase(deps.prisma, c, id, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // --- Fase 5E-2: the company answers the requests on its campaigns ----------------------------

  app.post(
    '/pac/campaign-requests/:id/answers',
    { config: { permission: 'pac_campaign.manage' } },
    async (req, reply) => {
      try {
        const c = await own(req, true);
        const { id } = IdParams.parse(req.params);
        const body = AnswerBody.parse(req.body);
        return reply.status(201).send(ok(await answerRequest(deps.prisma, c, id, body, c.reach)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  done();
};

/** Fase 5A: the catalog of the interventions of the CAP, kept by the platform from the console. */
export const platformPacRoutes: FastifyPluginCallback<PacRoutesDeps> = (app, deps, done) => {
  const platform = { config: { permission: 'platform:shared' as const } };

  app.get('/platform/pac-interventions', platform, async (req, reply) => {
    try {
      requirePlatform(req);
      const q = PlatformListQuery.parse(req.query);
      return reply.send(ok(await listPlatformInterventions(deps.prisma, q)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/pac-interventions', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const body = InterventionBody.parse(req.body);
      return reply
        .status(201)
        .send(ok(await createPlatformIntervention(deps.prisma, { userId }, body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.patch('/platform/pac-interventions/:id', platform, async (req, reply) => {
    try {
      requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      const body = InterventionBody.parse(req.body);
      return reply.send(ok(await updatePlatformIntervention(deps.prisma, id, body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/pac-interventions/:id/archive', platform, async (req, reply) => {
    try {
      requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await archivePlatformIntervention(deps.prisma, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/pac-interventions/verify', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { ids } = VerifyBody.parse(req.body);
      return reply.send(ok(await verifyPlatformInterventions(deps.prisma, { userId }, ids)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  done();
};
