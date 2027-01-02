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
  createWasteDossier,
  exportWasteRegister,
  exportWasteSummary,
  getWasteSummary,
  listWasteExports,
  verifyWasteFile,
} from '../../../core/waste/waste-export.service.js';
import {
  addWasteRegisterEntry,
  cancelWasteDelivery,
  cancelWasteForm,
  createWasteDelivery,
  createWasteForm,
  getWasteStock,
  listWasteDeliveries,
  listWasteForms,
  listWasteRegister,
  returnWasteForm,
  voidWasteRegisterEntry,
} from '../../../core/waste/waste-register.service.js';
import {
  archiveWastePartner,
  archiveWasteSite,
  archiveWasteType,
  confirmScreening,
  confirmWasteType,
  createWastePartner,
  createWasteSite,
  createWasteType,
  getWasteOverview,
  listScreenings,
  listWastePartners,
  listWasteTypes,
  requireWaste,
  saveWasteProfile,
  screenSite,
  updateWastePartner,
  updateWasteSite,
  updateWasteType,
  type WasteActor,
} from '../../../core/waste/waste.service.js';
import { defaultStorageService } from '../../../data/storage/storage.service.js';
import { requirePermission } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import { attachmentBodyLimit, readAttachmentUpload } from './attachment-upload.js';

import type { Permission } from '../../../core/authz/permissions.js';
import type { StorageService } from '../../../data/storage/storage.service.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Fase 7B-1 (AGR-09): the waste of the company (src/core/waste/waste.service.ts), for farms and
 * artisans alike; Fase 7B-2: its register, stock, FIRs and deliveries (waste-register.service.ts);
 * Fase 7B-3: the exports, the yearly summary and the dossier (waste-export.service.ts). Reading
 * needs `waste_records.read`; writing `waste_records.manage` on the whole company. Every route is
 * also under /grants/:grantId/waste, for a delegation that covers «rifiuti».
 */

export type WasteRoutesDeps = {
  prisma: PrismaClient;
  storage?: StorageService;
  maxAttachmentBytes?: number;
};

type Mode = 'read' | 'write' | 'export' | 'verify';
const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const GrantParams = z.object({ grantId: z.string().uuid() });

const IdParams = z.object({ id: z.string().uuid() });
const text = (max: number) => z.string().max(max).nullable().optional();
const day = z.string().max(10).nullable().optional();
const uuid = z.string().uuid().nullable().optional();
const codes = z.array(z.string().max(20)).max(200).optional();
const quantity = z.union([z.string().max(20), z.number()]);
const ReasonBody = z.object({ reason: z.string().max(2000) }).strict();
const YearQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100) }).strict();
const ExportQuery = z
  .object({
    year: z.coerce.number().int().min(2000).max(2100),
    siteId: z.string().uuid().optional(),
    format: z.enum(['csv', 'xlsx', 'pdf']),
  })
  .strict();

const RegisterQuery = z
  .object({
    siteId: z.string().uuid().optional(),
    year: z.coerce.number().int().min(2000).max(2100).optional(),
  })
  .strict();

const EntryBody = z
  .object({
    siteId: z.string().uuid(),
    typeId: z.string().uuid(),
    movement: z.string().max(10),
    operationOn: z.string().max(10),
    quantity,
    unit: z.string().max(5),
    destinationOp: text(5),
    notes: text(2000),
  })
  .strict();

const FormBody = z
  .object({
    siteId: z.string().uuid(),
    typeId: z.string().uuid(),
    number: z.string().max(60),
    transportOn: z.string().max(10),
    quantity,
    unit: z.string().max(5),
    estimated: z.boolean().optional(),
    hazardClasses: z.array(z.string().max(5)).max(15).optional(),
    destinationOp: z.string().max(5),
    transporterId: uuid,
    ownTransport: z.boolean().optional(),
    plantId: z.string().uuid(),
    intermediaryId: uuid,
    vehiclePlate: text(20),
    documentId: uuid,
    notes: text(2000),
    acceptWarnings: z.boolean().optional(),
  })
  .strict();

const ReturnBody = z
  .object({
    returnedOn: z.string().max(10),
    acceptedQuantity: quantity.nullable().optional(),
    documentId: uuid,
  })
  .strict();

const DeliveryBody = z
  .object({
    siteId: z.string().uuid(),
    typeId: z.string().uuid(),
    partnerId: z.string().uuid(),
    deliveredOn: z.string().max(10),
    quantity,
    unit: z.string().max(5),
    receiptNumber: text(60),
    documentId: uuid,
    notes: text(2000),
  })
  .strict();

const ProfileBody = z
  .object({
    answers: z.record(z.string(), z.unknown()).optional(),
    rentriNumber: text(60),
    rentriRegisteredOn: day,
    rentriCancelledOn: day,
    managedBy: text(200),
    annualFee: z
      .union([z.string().max(20), z.number()])
      .nullable()
      .optional(),
    feePaidOn: day,
    registrationDocumentId: uuid,
    notes: text(2000),
  })
  .strict();

const SiteBody = z
  .object({
    name: z.string().max(500),
    address: text(500),
    municipality: text(120),
    province: text(2),
    region: text(40),
    registeredOffice: z.boolean().optional(),
    storage: text(2000),
    storageCriterion: text(20),
    employees: z.number().int().nullable().optional(),
    notes: text(2000),
  })
  .strict();

const TypeBody = z
  .object({
    siteId: uuid,
    description: z.string().max(500).optional(),
    origin: text(500),
    catalogId: text(80),
    physicalState: z.enum(['POWDER', 'SOLID', 'SLUDGE', 'LIQUID']).nullable().optional(),
    proposedEer: text(20),
    destinationOp: text(5),
    hazardClasses: codes,
    analysisDocumentId: uuid,
    analysisOn: day,
  })
  .strict();

const ConfirmTypeBody = z
  .object({
    eerCode: z.string().max(20),
    hazardClasses: codes,
    note: z.string().max(2000),
    analysisDocumentId: uuid,
    analysisOn: day,
  })
  .strict();

const PartnerBody = z
  .object({
    kind: z.enum(['TRANSPORTER', 'PLANT', 'INTERMEDIARY', 'CIRCUIT', 'COLLECTION_CENTER']),
    name: z.string().max(500),
    vatNumber: text(20),
    address: text(500),
    alboNumber: text(60),
    alboCategories: codes,
    alboExpiresOn: day,
    authorizationNumber: text(120),
    authorizationAuthority: text(200),
    authorizationExpiresOn: day,
    operations: codes,
    acceptedEer: codes,
    agreementNumber: text(120),
    agreementExpiresOn: day,
    documentId: uuid,
    notes: text(2000),
  })
  .strict();

const ConfirmScreeningBody = z
  .object({
    regime: z.enum(['RENTRI_REGISTERED', 'NOT_REGISTERED', 'EXCLUDED', 'TO_VERIFY']),
    note: z.string().max(2000),
    documentId: uuid,
  })
  .strict();

/** A file that leaves SinfonIA, with its SHA-256 (as for the grant dossier). */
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

/** The archive documents a person of the company reaches (as for the grants). */
function documentsOf(principal: Principal): WasteActor['documents'] {
  try {
    if (authorize(principal, 'document.read').scope === 'tenant') {
      return permits(principal, 'document.confidential') ? 'all' : 'organization';
    }
  } catch {
    return 'none';
  }
  return 'none';
}

export const wasteRoutes: FastifyPluginCallback<WasteRoutesDeps> = (app, deps, done) => {
  const db = deps.prisma;
  const read = { config: { permission: 'waste_records.read' as Permission } };
  const exports = { config: { permission: 'waste_records.export' as Permission } };
  const manage = { config: { permission: 'waste_records.manage' as Permission } };
  const storage = deps.storage ?? defaultStorageService;
  const uploadLimit = attachmentBodyLimit(deps.maxAttachmentBytes ?? DEFAULT_MAX_BYTES);
  const own = (req: FastifyRequest, mode: Mode): WasteActor => {
    const permission: Permission =
      mode === 'write'
        ? 'waste_records.manage'
        : mode === 'export'
          ? 'waste_records.export'
          : 'waste_records.read';
    const grant = requirePermission(req, permission);
    // A4-2: a file holds what its author may read, so exporting needs reading too.
    if (mode === 'export') requirePermission(req, 'waste_records.read');
    if ((mode === 'write' || mode === 'export') && grant.scope !== 'tenant') {
      throw new PermissionDeniedError(permission);
    }
    return {
      orgId: grant.principal.tenantId,
      userId: grant.principal.userId,
      documents: documentsOf(grant.principal),
    };
  };
  /**
   * Fase 7B-3: a CAA or a consultant with a delegation that covers «rifiuti» (UPDATE to change,
   * EXPORT for the files that leave SinfonIA). Every use is in the activity log of both.
   */
  const delegated = async (req: FastifyRequest, mode: Mode): Promise<WasteActor> => {
    const { grantId } = GrantParams.parse(req.params);
    const grant = requirePermission(req, 'grant.use');
    const access = await resolveDelegatedAccess(db, {
      grantId,
      userId: grant.principal.userId,
      currentOrgId: grant.principal.tenantId,
      operation:
        mode === 'export' || mode === 'verify' ? 'EXPORT' : mode === 'write' ? 'UPDATE' : 'READ',
    });
    if (!access.waste) {
      throw new DelegationError(
        'Rifiuti e RENTRI non sono compresi nella delega',
        403,
        'WASTE_NOT_DELEGATED',
      );
    }
    await auditDelegatedUse(
      db,
      access,
      grant.principal.userId,
      mode === 'export' || mode === 'verify'
        ? 'waste.export'
        : mode === 'write'
          ? 'waste.update'
          : 'waste',
    );
    return {
      orgId: access.grantorOrgId,
      userId: grant.principal.userId,
      actorOrgId: grant.principal.tenantId,
      documents: access.documents ? 'organization' : 'none',
    };
  };
  const delegate = { config: { permission: 'grant.use' as Permission } };
  const routes: Array<{
    prefix: string;
    read: { config: { permission: Permission } };
    write: { config: { permission: Permission } };
    export: { config: { permission: Permission } };
    actor: (req: FastifyRequest, mode: Mode) => WasteActor | Promise<WasteActor>;
  }> = [
    { prefix: '/waste', read, write: manage, export: exports, actor: own },
    {
      prefix: '/grants/:grantId/waste',
      read: delegate,
      write: delegate,
      export: delegate,
      actor: delegated,
    },
  ];
  const idOf = (req: FastifyRequest) => IdParams.parse(req.params).id;
  /** The function must be on before the body is read: another company gets 403, not 400. */
  const writer = async (r: (typeof routes)[number], req: FastifyRequest): Promise<WasteActor> => {
    const actor = await r.actor(req, 'write');
    await requireWaste(db, actor.orgId);
    return actor;
  };

  for (const r of routes) {
    app.get(r.prefix, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await getWasteOverview(db, await r.actor(req, 'read'))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/profile`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.send(ok(await saveWasteProfile(db, actor, ProfileBody.parse(req.body))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- sites and screenings --------------------------------------------------------------------

    app.post(`${r.prefix}/sites`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply
          .status(201)
          .send(ok(await createWasteSite(db, actor, SiteBody.parse(req.body))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/sites/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.send(
          ok(await updateWasteSite(db, actor, idOf(req), SiteBody.parse(req.body))),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/sites/:id/archive`, r.write, async (req, reply) => {
      try {
        return reply.send(ok(await archiveWasteSite(db, await r.actor(req, 'write'), idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/sites/:id/screenings`, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await listScreenings(db, await r.actor(req, 'read'), idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/sites/:id/screenings`, r.write, async (req, reply) => {
      try {
        return reply
          .status(201)
          .send(ok(await screenSite(db, await r.actor(req, 'write'), idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/screenings/:id/confirm`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = ConfirmScreeningBody.parse(req.body);
        return reply.send(ok(await confirmScreening(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- waste types -----------------------------------------------------------------------------

    app.get(`${r.prefix}/types`, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await listWasteTypes(db, await r.actor(req, 'read'))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/types`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply
          .status(201)
          .send(ok(await createWasteType(db, actor, TypeBody.parse(req.body))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/types/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.send(
          ok(await updateWasteType(db, actor, idOf(req), TypeBody.parse(req.body))),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/types/:id/confirm`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.send(
          ok(await confirmWasteType(db, actor, idOf(req), ConfirmTypeBody.parse(req.body))),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/types/:id/archive`, r.write, async (req, reply) => {
      try {
        return reply.send(ok(await archiveWasteType(db, await r.actor(req, 'write'), idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- transporters, plants, circuits ----------------------------------------------------------

    app.get(`${r.prefix}/partners`, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await listWastePartners(db, await r.actor(req, 'read'))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/partners`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply
          .status(201)
          .send(ok(await createWastePartner(db, actor, PartnerBody.parse(req.body))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/partners/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.send(
          ok(await updateWastePartner(db, actor, idOf(req), PartnerBody.parse(req.body))),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/partners/:id/archive`, r.write, async (req, reply) => {
      try {
        return reply.send(
          ok(await archiveWastePartner(db, await r.actor(req, 'write'), idOf(req))),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- Fase 7B-2: register, stock, FIRs, deliveries --------------------------------------------

    app.get(`${r.prefix}/register`, r.read, async (req, reply) => {
      try {
        const q = RegisterQuery.parse(req.query);
        return reply.send(ok(await listWasteRegister(db, await r.actor(req, 'read'), q)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/register`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply
          .status(201)
          .send(ok(await addWasteRegisterEntry(db, actor, EntryBody.parse(req.body))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/register/:id/void`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.send(
          ok(await voidWasteRegisterEntry(db, actor, idOf(req), ReasonBody.parse(req.body))),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/stock`, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await getWasteStock(db, await r.actor(req, 'read'))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/forms`, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await listWasteForms(db, await r.actor(req, 'read'))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/forms`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply
          .status(201)
          .send(ok(await createWasteForm(db, actor, FormBody.parse(req.body))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/forms/:id/return`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.send(
          ok(await returnWasteForm(db, actor, idOf(req), ReturnBody.parse(req.body))),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/forms/:id/cancel`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.send(
          ok(await cancelWasteForm(db, actor, idOf(req), ReasonBody.parse(req.body))),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/deliveries`, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await listWasteDeliveries(db, await r.actor(req, 'read'))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/deliveries`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply
          .status(201)
          .send(ok(await createWasteDelivery(db, actor, DeliveryBody.parse(req.body))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/deliveries/:id/cancel`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.send(
          ok(await cancelWasteDelivery(db, actor, idOf(req), ReasonBody.parse(req.body))),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- Fase 7B-3: what leaves SinfonIA (a delegation needs EXPORT) -----------------------------

    app.get(`${r.prefix}/register/export`, r.export, async (req, reply) => {
      try {
        const a = await r.actor(req, 'export');
        const q = ExportQuery.parse(req.query);
        return sendFile(reply, await exportWasteRegister(db, a, q));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/summary`, r.read, async (req, reply) => {
      try {
        const { year } = YearQuery.parse(req.query);
        return reply.send(ok(await getWasteSummary(db, await r.actor(req, 'read'), year)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/summary/export`, r.export, async (req, reply) => {
      try {
        const a = await r.actor(req, 'export');
        const q = ExportQuery.omit({ siteId: true }).parse(req.query);
        return sendFile(reply, await exportWasteSummary(db, a, q));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/dossier`, r.export, async (req, reply) => {
      try {
        const a = await r.actor(req, 'export');
        const { year } = YearQuery.parse(req.query);
        const file = await createWasteDossier(db, storage, a, year);
        return sendFile(reply, { ...file, mimeType: 'application/zip' });
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/exports`, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await listWasteExports(db, await r.actor(req, 'read'))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(
      `${r.prefix}/exports/verify`,
      { ...r.read, bodyLimit: uploadLimit },
      async (req, reply) => {
        try {
          const a = await r.actor(req, 'verify');
          const upload = await readAttachmentUpload(req);
          return reply.send(ok(await verifyWasteFile(db, a, upload.content)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );
  }

  done();
};
