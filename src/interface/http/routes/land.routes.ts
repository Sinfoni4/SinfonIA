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
  addCropLine,
  approveCropPlan,
  campaignOf,
  CROP_STARTS,
  getCropPlan,
  getCropPlanVersion,
  removeCropLine,
  updateCropLine,
} from '../../../core/land/crop-plan.js';
import {
  areaSummary,
  fieldBookChecks,
  matchProposals,
} from '../../../core/land/field-book-link.js';
import { commitImport, previewImport, templateCsv } from '../../../core/land/land-import.js';
import {
  archiveTenure,
  createTenure,
  listTenures,
  TENURE_KINDS,
  updateTenure,
  type DocumentReach,
} from '../../../core/land/land-tenure.js';
import {
  archiveParcel,
  archivePlot,
  closeLink,
  createParcel,
  createPlot,
  landAnomalies,
  linkParcel,
  listParcels,
  listPlots,
  requireLand,
  updateParcel,
  updatePlot,
  getPhotoDistance,
  setPhotoDistance,
} from '../../../core/land/land.service.js';
import { PLOT_KEY, SectorRecordService } from '../../../core/sector/sector-records.service.js';
import { requirePermission, requirePrincipal } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import type { CropStart, GrantOperation, PrismaClient, TenureKind } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

export type LandRoutesDeps = { prisma: PrismaClient };

const IdParams = z.object({ id: z.string().uuid() });
const GrantParams = z.object({ grantId: z.string().uuid() });
const GrantIdParams = z.object({ grantId: z.string().uuid(), id: z.string().uuid() });
const ListQuery = z.object({
  archived: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  history: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});
const ParcelBody = z
  .object({
    municipality: z.string().max(200),
    municipalityCode: z.string().max(10).nullable().optional(),
    sheet: z.string().max(40),
    number: z.string().max(40),
    sub: z.string().max(40).nullable().optional(),
    cadastralArea: z.number().int().nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();
const PlotBody = z
  .object({
    name: z.string().max(200),
    notes: z.string().max(2000).nullable().optional(),
    // Fase 5F-1: null removes the reference point; left out, it stays as it is.
    reference: z.object({ lat: z.number(), lon: z.number() }).strict().nullable().optional(),
  })
  .strict();
const PhotoDistanceBody = z.object({ metres: z.number().int() }).strict();
const LinkBody = z
  .object({
    parcelId: z.string().uuid(),
    area: z.number().int(),
    from: z.string().max(10).optional(),
  })
  .strict();
const TenureBody = z
  .object({
    kind: z.enum(TENURE_KINDS as [TenureKind, ...TenureKind[]]),
    from: z.string().max(10),
    to: z.string().max(10).nullable().optional(),
    share: z.number().int().nullable().optional(),
    area: z.number().int().nullable().optional(),
    grantor: z.string().max(200).nullable().optional(),
    documentId: z.string().uuid().nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();
const CampaignParams = z.object({ campaign: z.coerce.number().int() });
const CropLineBody = z
  .object({
    plotId: z.string().uuid(),
    crop: z.string().max(200),
    variety: z.string().max(200).nullable().optional(),
    area: z.number().int(),
    start: z
      .enum(CROP_STARTS as [CropStart, ...CropStart[]])
      .nullable()
      .optional(),
    startDate: z.string().max(10).nullable().optional(),
    harvestDate: z.string().max(10).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();
const MatchBody = z.object({ plotId: z.string().uuid() }).strict();
const CloseBody = z.object({ to: z.string().max(10).optional() }).strict();
const ImportBody = z
  .object({
    fileName: z.string().min(1).max(200),
    contentBase64: z.string().max(8 * 1024 * 1024),
    confirm: z.boolean().optional(),
  })
  .strict();
/** A file of 5 MB in base64, with room for the rest of the body. */
const IMPORT_BODY_LIMIT = 8 * 1024 * 1024;

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

type Context = {
  orgId: string;
  userId: string;
  actorOrgId?: string;
  /** Fase 3B: which archive documents may be shown or chosen as the contract of a title. */
  documents: DocumentReach;
  /** Fase 3D: whether the entries of the field book may be shown (their checks). */
  fieldBook: boolean;
};

/** Whether a person of the company reads the whole field book (its checks name its entries). */
function fieldBookReachOf(principal: Principal): boolean {
  try {
    return authorize(principal, 'field_book.read').scope === 'tenant';
  } catch {
    return false;
  }
}

/** The archive documents a person of the company reaches (as in the archive itself). */
function documentReachOf(principal: Principal): DocumentReach {
  try {
    if (authorize(principal, 'document.read').scope !== 'tenant') return 'none';
  } catch {
    return 'none';
  }
  return permits(principal, 'document.confidential') ? 'all' : 'organization';
}

/**
 * Fase 3A: the land of a company (`/land/...`) and, through a delegation that covers it, of the
 * company that gave it (`/grants/:grantId/land/...`). Reading needs `land.read` or a delegation
 * with READ; changing needs `land.manage` or UPDATE. «Terreni» must be on for the company.
 * Fase 3B: the conduct titles of a parcel (`/parcels/:id/tenures`, `/tenures/:id`).
 * Fase 3C: the crop plan of a campaign (`/crop-plans/:campaign`), approved only by the company.
 * Fase 3D: the areas of a campaign (`/area-summary/:campaign`), the checks of the field book with
 * the anomalies, and the links of its old entries to a plot (`/land/field-book/matches`).
 */
export const landRoutes: FastifyPluginCallback<LandRoutesDeps> = (app, deps, done) => {
  // Fase 3D: the field book, to link its entries to a plot (no files, no reminders here).
  const records = new SectorRecordService(deps.prisma);
  const own = async (req: FastifyRequest, write: boolean): Promise<Context> => {
    const grant = requirePermission(req, write ? 'land.manage' : 'land.read');
    // The land belongs to the whole company: changing it needs the organization-wide scope (a
    // member's «own» scope is for the entries they write in a register, not for parcels).
    if (write && grant.scope !== 'tenant') throw new PermissionDeniedError('land.manage');
    await requireLand(deps.prisma, grant.principal.tenantId);
    return {
      orgId: grant.principal.tenantId,
      userId: grant.principal.userId,
      documents: documentReachOf(grant.principal),
      fieldBook: fieldBookReachOf(grant.principal),
    };
  };
  const delegated = async (req: FastifyRequest, write: boolean): Promise<Context> => {
    const { grantId } = GrantParams.parse(req.params);
    const grant = requirePermission(req, 'grant.use');
    const operation: GrantOperation = write ? 'UPDATE' : 'READ';
    const access = await resolveDelegatedAccess(deps.prisma, {
      grantId,
      userId: grant.principal.userId,
      currentOrgId: grant.principal.tenantId,
      operation,
    });
    if (!access.land) {
      throw new DelegationError(
        'I terreni non sono compresi nella delega',
        403,
        'LAND_NOT_DELEGATED',
      );
    }
    await requireLand(deps.prisma, access.grantorOrgId);
    await auditDelegatedUse(
      deps.prisma,
      access,
      grant.principal.userId,
      write ? 'land.update' : 'land',
    );
    return {
      orgId: access.grantorOrgId,
      userId: grant.principal.userId,
      actorOrgId: grant.principal.tenantId,
      // A delegate sees the documents for the whole company when the delegation covers them.
      documents: access.documents ? 'organization' : 'none',
      // The checks of the field book only when the delegation covers that register too.
      fieldBook: access.registers.includes('field_book'),
    };
  };

  const routes: Array<{
    prefix: string;
    config: { permission: 'land.read' | 'land.manage' | 'grant.use' };
    configWrite: { permission: 'land.manage' | 'grant.use' };
    ctx: (req: FastifyRequest, write: boolean) => Promise<Context>;
    idOf: (req: FastifyRequest) => string;
  }> = [
    {
      prefix: '/land',
      config: { permission: 'land.read' },
      configWrite: { permission: 'land.manage' },
      ctx: own,
      idOf: (req) => IdParams.parse(req.params).id,
    },
    {
      prefix: '/grants/:grantId/land',
      config: { permission: 'grant.use' },
      configWrite: { permission: 'grant.use' },
      ctx: delegated,
      idOf: (req) => GrantIdParams.parse(req.params).id,
    },
  ];

  for (const r of routes) {
    app.get(`${r.prefix}/parcels`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        const q = ListQuery.parse(req.query);
        return reply.send(ok(await listParcels(deps.prisma, c.orgId, { archived: q.archived })));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/parcels`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        const body = ParcelBody.parse(req.body);
        return reply.status(201).send(ok(await createParcel(deps.prisma, c, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.patch(`${r.prefix}/parcels/:id`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        const body = ParcelBody.parse(req.body);
        return reply.send(ok(await updateParcel(deps.prisma, c, r.idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/parcels/:id/archive`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        return reply.send(ok(await archiveParcel(deps.prisma, c, r.idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/plots`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        const q = ListQuery.parse(req.query);
        return reply.send(
          ok(await listPlots(deps.prisma, c.orgId, { archived: q.archived, history: q.history })),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/plots`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        const body = PlotBody.parse(req.body);
        return reply.status(201).send(ok(await createPlot(deps.prisma, c, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.patch(`${r.prefix}/plots/:id`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        const body = PlotBody.parse(req.body);
        return reply.send(ok(await updatePlot(deps.prisma, c, r.idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/photo-distance`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        return reply.send(ok(await getPhotoDistance(deps.prisma, c.orgId)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/photo-distance`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        const body = PhotoDistanceBody.parse(req.body);
        return reply.send(ok(await setPhotoDistance(deps.prisma, c, body.metres)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/plots/:id/archive`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        return reply.send(ok(await archivePlot(deps.prisma, c, r.idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/plots/:id/links`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        const body = LinkBody.parse(req.body);
        return reply
          .status(201)
          .send(ok(await linkParcel(deps.prisma, c, { plotId: r.idOf(req), ...body })));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/links/:id/close`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        const body = CloseBody.parse(req.body ?? {});
        return reply.send(ok(await closeLink(deps.prisma, c, { linkId: r.idOf(req), ...body })));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/parcels/:id/tenures`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        return reply.send(ok(await listTenures(deps.prisma, c.orgId, r.idOf(req), c.documents)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/parcels/:id/tenures`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        const body = TenureBody.parse(req.body);
        return reply
          .status(201)
          .send(ok(await createTenure(deps.prisma, c, r.idOf(req), body, c.documents)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.patch(`${r.prefix}/tenures/:id`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        const body = TenureBody.parse(req.body);
        return reply.send(ok(await updateTenure(deps.prisma, c, r.idOf(req), body, c.documents)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/tenures/:id/archive`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        return reply.send(ok(await archiveTenure(deps.prisma, c, r.idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/area-summary/:campaign`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        const { campaign } = CampaignParams.parse(req.params);
        return reply.send(ok(await areaSummary(deps.prisma, c.orgId, campaignOf(campaign))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/crop-plans/:campaign`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        const { campaign } = CampaignParams.parse(req.params);
        return reply.send(ok(await getCropPlan(deps.prisma, c.orgId, campaign)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(
      `${r.prefix}/crop-plans/:campaign/lines`,
      { config: r.configWrite },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, true);
          const { campaign } = CampaignParams.parse(req.params);
          const body = CropLineBody.parse(req.body);
          return reply.status(201).send(ok(await addCropLine(deps.prisma, c, campaign, body)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    app.patch(`${r.prefix}/crop-plan-lines/:id`, { config: r.configWrite }, async (req, reply) => {
      try {
        const c = await r.ctx(req, true);
        const body = CropLineBody.parse(req.body);
        return reply.send(ok(await updateCropLine(deps.prisma, c, r.idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(
      `${r.prefix}/crop-plan-lines/:id/remove`,
      { config: r.configWrite },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, true);
          return reply.send(ok(await removeCropLine(deps.prisma, c, r.idOf(req))));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );

    app.get(`${r.prefix}/crop-plan-versions/:id`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        return reply.send(ok(await getCropPlanVersion(deps.prisma, c.orgId, r.idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/anomalies`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req, false);
        const [land, book] = await Promise.all([
          landAnomalies(deps.prisma, c.orgId),
          c.fieldBook ? fieldBookChecks(deps.prisma, c.orgId) : Promise.resolve([]),
        ]);
        return reply.send(ok([...land, ...book]));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(
      `${r.prefix}/import`,
      { config: r.configWrite, bodyLimit: IMPORT_BODY_LIMIT },
      async (req, reply) => {
        try {
          const c = await r.ctx(req, true);
          const body = ImportBody.parse(req.body);
          const file = {
            fileName: body.fileName,
            content: Buffer.from(body.contentBase64, 'base64'),
          };
          return reply.send(
            ok(
              body.confirm
                ? await commitImport(deps.prisma, c, file)
                : await previewImport(deps.prisma, c.orgId, file),
            ),
          );
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );
  }

  // Fase 3D: entries of the field book without a plot, with the plot of the same name proposed;
  // a person of the company confirms the link (a correction of the entry, in its history).
  app.get(
    '/land/field-book/matches',
    { config: { permission: 'land.read' } },
    async (req, reply) => {
      try {
        const c = await own(req, false);
        return reply.send(ok(c.fieldBook ? await matchProposals(deps.prisma, c.orgId) : []));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    '/land/field-book/matches/:id/confirm',
    { config: { permission: 'land.manage' } },
    async (req, reply) => {
      try {
        await own(req, true);
        const { id } = IdParams.parse(req.params);
        const { plotId } = MatchBody.parse(req.body);
        const principal = requirePrincipal(req);
        const current = await records.get(principal, {
          feature: 'field_book',
          channel: 'dashboard',
          id,
        });
        const updated = await records.update(principal, {
          feature: 'field_book',
          channel: 'dashboard',
          id,
          data: { ...current.data, [PLOT_KEY]: plotId },
          reason: 'Abbinamento all’appezzamento',
          ...(current.version ? { expectedVersion: current.version } : {}),
        });
        return reply.send(ok({ id: updated.id, plot: updated.data.plot ?? null }));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // Fase 3C: only the company approves its crop plan, never through a delegation.
  app.post(
    '/land/crop-plans/:campaign/approve',
    { config: { permission: 'land.manage' } },
    async (req, reply) => {
      try {
        const c = await own(req, true);
        const { campaign } = CampaignParams.parse(req.params);
        return reply.status(201).send(ok(await approveCropPlan(deps.prisma, c, campaign)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // The template of the import: the same for everyone, no data.
  app.get('/land/template', { config: { permission: 'land.read' } }, async (req, reply) => {
    try {
      requirePermission(req, 'land.read');
      return reply.send(ok({ fileName: 'modello-particelle.csv', csv: templateCsv() }));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  done();
};
