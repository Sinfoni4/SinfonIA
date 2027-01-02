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
import { openWineDeadlines, syncWineObligations } from '../../../core/winery/winery-deadlines.js';
import { createWineDossier } from '../../../core/winery/winery-dossier.service.js';
import {
  exportHarvest,
  exportRegister,
  exportStock,
  harvestSummary,
  listWineExports,
  stockAt,
  verifyWineFile,
} from '../../../core/winery/winery-export.service.js';
import {
  getWineryLedger,
  recordOperation,
  voidOperation,
} from '../../../core/winery/winery-operations.service.js';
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
import { defaultStorageService } from '../../../data/storage/storage.service.js';
import { requirePermission } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import { attachmentBodyLimit, readAttachmentUpload } from './attachment-upload.js';

import type { Permission } from '../../../core/authz/permissions.js';
import type { DocumentReach } from '../../../core/land/land-tenure.js';
import type { StorageService } from '../../../data/storage/storage.service.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Fase 7D-1 (AGR-04): the cellar (src/core/winery/winery.service.ts). Reading needs
 * `winery.read` (members read everything); writing `winery.manage` on the whole company. Every
 * route is also under /grants/:grantId/winery, for a delegation that covers «Cantina»: READ to
 * read, UPDATE to write.
 */

export type WineryRoutesDeps = {
  prisma: PrismaClient;
  maxAttachmentBytes?: number;
  /** Fase 7D-3b: the files of the documents put in the dossier. */
  storage?: StorageService;
};

const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;

type Mode = 'read' | 'write' | 'export' | 'verify';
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
    yieldThreshold: amount.nullable().optional(),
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

const KIND = z.enum([
  'PURCHASE_IN',
  'TRANSFER',
  'BLEND',
  'PRACTICE',
  'EXIT',
  'LOSS',
  'GRAPES_IN',
  'VINIFICATION',
  'BOTTLING',
]);
const uuid = z.string().uuid().nullable().optional();

const OperationBody = z
  .object({
    kind: KIND,
    occurredOn: z.string().max(10),
    vesselId: uuid,
    productId: uuid,
    liters: amount.nullable().optional(),
    fromVesselId: uuid,
    toVesselId: uuid,
    sources: z
      .array(z.object({ vesselId: z.string().uuid(), liters: amount }).strict())
      .max(20)
      .nullable()
      .optional(),
    practiceDirection: z.enum(['IN', 'OUT']).nullable().optional(),
    practiceSubstance: text(200),
    practiceQuantity: text(100),
    counterpartyName: text(200),
    counterpartyVat: text(30),
    documentType: z.enum(['MVV_E', 'DDT', 'INVOICE', 'DIRECT_SALE', 'OTHER']).nullable().optional(),
    documentNumber: text(60),
    documentId: uuid,
    reason: text(500),
    notes: text(2000),
    kg: amount.nullable().optional(),
    grapesProductId: uuid,
    fieldPlotId: uuid,
    vineyard: text(200),
    grapeVariety: text(120),
    sugarContent: text(60),
    targets: z
      .array(z.object({ vesselId: z.string().uuid(), liters: amount }).strict())
      .max(10)
      .nullable()
      .optional(),
    containers: z.number().int().nullable().optional(),
    containerLiters: amount.nullable().optional(),
    lotCode: text(60),
    haccpEstablishmentId: uuid,
    acceptWarnings: z.boolean().optional(),
  })
  .strict();

const LedgerQuery = z
  .object({
    from: z.string().max(10).optional(),
    to: z.string().max(10).optional(),
    vesselId: z.string().uuid().optional(),
    kind: KIND.optional(),
  })
  .strict();

const format = z.enum(['csv', 'pdf']).default('pdf');
const RegisterExportQuery = z
  .object({ from: z.string().max(10).optional(), to: z.string().max(10).optional(), format })
  .strict();
const StockQuery = z.object({ on: z.string().max(10).optional() }).strict();
const DossierQuery = z
  .object({ from: z.string().max(10).optional(), to: z.string().max(10).optional() })
  .strict();
const StockExportQuery = z.object({ on: z.string().max(10).optional(), format }).strict();
const HarvestQuery = z
  .object({ campaign: z.coerce.number().int().min(2000).max(2100).optional() })
  .strict();
const HarvestExportQuery = z
  .object({ campaign: z.coerce.number().int().min(2000).max(2100).optional(), format })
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

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

function scopeOf(principal: Principal, permission: Permission): string | null {
  try {
    return authorize(principal, permission).scope;
  } catch {
    return null;
  }
}

/** The documents of the archive the person may attach to an operation. */
function documentsOf(principal: Principal): DocumentReach {
  if (scopeOf(principal, 'document.read') !== 'tenant') return 'none';
  return permits(principal, 'document.confidential') ? 'all' : 'organization';
}

export const wineryRoutes: FastifyPluginCallback<WineryRoutesDeps> = (app, deps, done) => {
  const db = deps.prisma;
  const uploadLimit = attachmentBodyLimit(deps.maxAttachmentBytes ?? DEFAULT_MAX_BYTES);
  const storage = deps.storage ?? defaultStorageService;
  const read = { config: { permission: 'winery.read' as Permission } };
  const exports = { config: { permission: 'winery.export' as Permission } };
  const manage = { config: { permission: 'winery.manage' as Permission } };
  const own = (req: FastifyRequest, mode: Mode): WineryActor => {
    const permission: Permission =
      mode === 'write' ? 'winery.manage' : mode === 'export' ? 'winery.export' : 'winery.read';
    const grant = requirePermission(req, permission);
    // A4-2: a file holds what its author may read, so exporting needs reading too.
    if (mode === 'export') requirePermission(req, 'winery.read');
    if ((mode === 'write' || mode === 'export') && grant.scope !== 'tenant') {
      throw new PermissionDeniedError(permission);
    }
    return {
      orgId: grant.principal.tenantId,
      userId: grant.principal.userId,
      canManage: scopeOf(grant.principal, 'winery.manage') === 'tenant',
      documents: documentsOf(grant.principal),
      haccp: scopeOf(grant.principal, 'food_safety.manage') === 'tenant',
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
      operation:
        mode === 'write' ? 'UPDATE' : mode === 'export' || mode === 'verify' ? 'EXPORT' : 'READ',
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
      mode === 'write'
        ? 'winery.update'
        : mode === 'export' || mode === 'verify'
          ? 'winery.export'
          : 'winery',
    );
    return {
      orgId: access.grantorOrgId,
      userId: grant.principal.userId,
      actorOrgId: grant.principal.tenantId,
      canManage: access.operations.includes('UPDATE'),
      documents: access.documents ? 'organization' : 'none',
      haccp: access.foodSafety && access.operations.includes('UPDATE'),
    };
  };
  const delegate = { config: { permission: 'grant.use' as Permission } };
  const routes: Array<{
    prefix: string;
    read: { config: { permission: Permission } };
    write: { config: { permission: Permission } };
    export: { config: { permission: Permission } };
    actor: (req: FastifyRequest, mode: Mode) => WineryActor | Promise<WineryActor>;
  }> = [
    { prefix: '/winery', read, write: manage, export: exports, actor: own },
    {
      prefix: '/grants/:grantId/winery',
      read: delegate,
      write: delegate,
      export: delegate,
      actor: delegated,
    },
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
        const actor = await r.actor(req, 'read');
        const overview = await getWineryOverview(db, actor);
        // Fase 7D-3b: the open deadlines of the published rules on the cellar.
        return reply.send(ok({ ...overview, deadlines: await openWineDeadlines(db, actor.orgId) }));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- cellars ---------------------------------------------------------------------------------

    app.post(`${r.prefix}/wineries`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const created = await createWinery(db, actor, WineryBody.parse(req.body));
        await syncWineObligations(db, actor.orgId, new Date(), actor.userId);
        return reply.status(201).send(ok(created));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/wineries/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = WineryBody.parse(req.body);
        const updated = await updateWinery(db, actor, idOf(req), body);
        // Fase 7D-3b: a register that starts brings the deadlines of the rules on the cellar.
        await syncWineObligations(db, actor.orgId, new Date(), actor.userId);
        return reply.send(ok(updated));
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

    // --- operations and balances (Fase 7D-2a) ----------------------------------------------------

    app.get(`${r.prefix}/wineries/:id/ledger`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'read');
        const query = LedgerQuery.parse(req.query);
        return reply.send(ok(await getWineryLedger(db, actor, idOf(req), query)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/wineries/:id/operations`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = OperationBody.parse(req.body);
        return reply.status(201).send(ok(await recordOperation(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/operations/:id/void`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const { reason } = ReasonBody.parse(req.body);
        return reply.send(ok(await voidOperation(db, actor, idOf(req), reason)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- Fase 7D-3a: what leaves the register (a delegation needs EXPORT for the files) ----------

    app.get(`${r.prefix}/wineries/:id/stock`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'read');
        const { on } = StockQuery.parse(req.query);
        return reply.send(ok(await stockAt(db, actor, idOf(req), on)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/wineries/:id/harvest`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'read');
        const { campaign } = HarvestQuery.parse(req.query);
        return reply.send(ok(await harvestSummary(db, actor, idOf(req), campaign)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/wineries/:id/register/export`, r.export, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'export');
        const q = RegisterExportQuery.parse(req.query);
        return sendFile(reply, await exportRegister(db, actor, idOf(req), q));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/wineries/:id/stock/export`, r.export, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'export');
        const q = StockExportQuery.parse(req.query);
        return sendFile(reply, await exportStock(db, actor, idOf(req), q));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/wineries/:id/harvest/export`, r.export, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'export');
        const q = HarvestExportQuery.parse(req.query);
        return sendFile(reply, await exportHarvest(db, actor, idOf(req), q));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // Fase 7D-3b: the dossier of a cellar in a period (a ZIP with the PDF and the documents).
    app.get(`${r.prefix}/wineries/:id/dossier`, r.export, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'export');
        const q = DossierQuery.parse(req.query);
        const file = await createWineDossier(db, storage, actor, idOf(req), q);
        return sendFile(reply, { ...file, mimeType: 'application/zip' });
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/exports`, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await listWineExports(db, await r.actor(req, 'read'))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(
      `${r.prefix}/exports/verify`,
      { ...r.read, bodyLimit: uploadLimit },
      async (req, reply) => {
        try {
          const actor = await r.actor(req, 'verify');
          const upload = await readAttachmentUpload(req);
          return reply.send(ok(await verifyWineFile(db, actor, upload.content)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );
  }

  done();
};
