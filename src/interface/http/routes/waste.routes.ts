import { z } from 'zod';

import {
  authorize,
  PermissionDeniedError,
  permits,
  type Principal,
} from '../../../core/authz/authorization.service.js';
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
import { requirePermission } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import type { Permission } from '../../../core/authz/permissions.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Fase 7B-1 (AGR-09): the waste of the company (src/core/waste/waste.service.ts), for farms and
 * artisans alike; Fase 7B-2: its register, stock, FIRs and deliveries (waste-register.service.ts). Reading needs `waste_records.read`; writing `waste_records.manage` on the whole
 * company.
 */

export type WasteRoutesDeps = { prisma: PrismaClient };

const IdParams = z.object({ id: z.string().uuid() });
const text = (max: number) => z.string().max(max).nullable().optional();
const day = z.string().max(10).nullable().optional();
const uuid = z.string().uuid().nullable().optional();
const codes = z.array(z.string().max(20)).max(200).optional();
const quantity = z.union([z.string().max(20), z.number()]);
const ReasonBody = z.object({ reason: z.string().max(2000) }).strict();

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

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err);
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
  const manage = { config: { permission: 'waste_records.manage' as Permission } };
  const actorOf = (req: FastifyRequest, write: boolean): WasteActor => {
    const permission = (write ? 'waste_records.manage' : 'waste_records.read') as Permission;
    const grant = requirePermission(req, permission);
    if (write && grant.scope !== 'tenant') throw new PermissionDeniedError(permission);
    return {
      orgId: grant.principal.tenantId,
      userId: grant.principal.userId,
      documents: documentsOf(grant.principal),
    };
  };
  const idOf = (req: FastifyRequest) => IdParams.parse(req.params).id;
  /** The function must be on before the body is read: another company gets 403, not 400. */
  const writer = async (req: FastifyRequest): Promise<WasteActor> => {
    const actor = actorOf(req, true);
    await requireWaste(db, actor.orgId);
    return actor;
  };

  app.get('/waste', read, async (req, reply) => {
    try {
      return reply.send(ok(await getWasteOverview(db, actorOf(req, false))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.put('/waste/profile', manage, async (req, reply) => {
    try {
      const actor = await writer(req);
      return reply.send(ok(await saveWasteProfile(db, actor, ProfileBody.parse(req.body))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // --- sites and screenings --------------------------------------------------------------------

  app.post('/waste/sites', manage, async (req, reply) => {
    try {
      const actor = await writer(req);
      return reply.status(201).send(ok(await createWasteSite(db, actor, SiteBody.parse(req.body))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.put('/waste/sites/:id', manage, async (req, reply) => {
    try {
      const actor = await writer(req);
      return reply.send(ok(await updateWasteSite(db, actor, idOf(req), SiteBody.parse(req.body))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/waste/sites/:id/archive', manage, async (req, reply) => {
    try {
      return reply.send(ok(await archiveWasteSite(db, actorOf(req, true), idOf(req))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/waste/sites/:id/screenings', read, async (req, reply) => {
    try {
      return reply.send(ok(await listScreenings(db, actorOf(req, false), idOf(req))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/waste/sites/:id/screenings', manage, async (req, reply) => {
    try {
      return reply.status(201).send(ok(await screenSite(db, actorOf(req, true), idOf(req))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/waste/screenings/:id/confirm', manage, async (req, reply) => {
    try {
      const actor = await writer(req);
      const body = ConfirmScreeningBody.parse(req.body);
      return reply.send(ok(await confirmScreening(db, actor, idOf(req), body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // --- waste types -----------------------------------------------------------------------------

  app.get('/waste/types', read, async (req, reply) => {
    try {
      return reply.send(ok(await listWasteTypes(db, actorOf(req, false))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/waste/types', manage, async (req, reply) => {
    try {
      const actor = await writer(req);
      return reply.status(201).send(ok(await createWasteType(db, actor, TypeBody.parse(req.body))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.put('/waste/types/:id', manage, async (req, reply) => {
    try {
      const actor = await writer(req);
      return reply.send(ok(await updateWasteType(db, actor, idOf(req), TypeBody.parse(req.body))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/waste/types/:id/confirm', manage, async (req, reply) => {
    try {
      const actor = await writer(req);
      return reply.send(
        ok(await confirmWasteType(db, actor, idOf(req), ConfirmTypeBody.parse(req.body))),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/waste/types/:id/archive', manage, async (req, reply) => {
    try {
      return reply.send(ok(await archiveWasteType(db, actorOf(req, true), idOf(req))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // --- transporters, plants, circuits ----------------------------------------------------------

  app.get('/waste/partners', read, async (req, reply) => {
    try {
      return reply.send(ok(await listWastePartners(db, actorOf(req, false))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/waste/partners', manage, async (req, reply) => {
    try {
      const actor = await writer(req);
      return reply
        .status(201)
        .send(ok(await createWastePartner(db, actor, PartnerBody.parse(req.body))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.put('/waste/partners/:id', manage, async (req, reply) => {
    try {
      const actor = await writer(req);
      return reply.send(
        ok(await updateWastePartner(db, actor, idOf(req), PartnerBody.parse(req.body))),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/waste/partners/:id/archive', manage, async (req, reply) => {
    try {
      return reply.send(ok(await archiveWastePartner(db, actorOf(req, true), idOf(req))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // --- Fase 7B-2: register, stock, FIRs, deliveries --------------------------------------------

  app.get('/waste/register', read, async (req, reply) => {
    try {
      const q = RegisterQuery.parse(req.query);
      return reply.send(ok(await listWasteRegister(db, actorOf(req, false), q)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/waste/register', manage, async (req, reply) => {
    try {
      const actor = await writer(req);
      return reply
        .status(201)
        .send(ok(await addWasteRegisterEntry(db, actor, EntryBody.parse(req.body))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/waste/register/:id/void', manage, async (req, reply) => {
    try {
      const actor = await writer(req);
      return reply.send(
        ok(await voidWasteRegisterEntry(db, actor, idOf(req), ReasonBody.parse(req.body))),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/waste/stock', read, async (req, reply) => {
    try {
      return reply.send(ok(await getWasteStock(db, actorOf(req, false))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/waste/forms', read, async (req, reply) => {
    try {
      return reply.send(ok(await listWasteForms(db, actorOf(req, false))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/waste/forms', manage, async (req, reply) => {
    try {
      const actor = await writer(req);
      return reply.status(201).send(ok(await createWasteForm(db, actor, FormBody.parse(req.body))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/waste/forms/:id/return', manage, async (req, reply) => {
    try {
      const actor = await writer(req);
      return reply.send(
        ok(await returnWasteForm(db, actor, idOf(req), ReturnBody.parse(req.body))),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/waste/forms/:id/cancel', manage, async (req, reply) => {
    try {
      const actor = await writer(req);
      return reply.send(
        ok(await cancelWasteForm(db, actor, idOf(req), ReasonBody.parse(req.body))),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/waste/deliveries', read, async (req, reply) => {
    try {
      return reply.send(ok(await listWasteDeliveries(db, actorOf(req, false))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/waste/deliveries', manage, async (req, reply) => {
    try {
      const actor = await writer(req);
      return reply
        .status(201)
        .send(ok(await createWasteDelivery(db, actor, DeliveryBody.parse(req.body))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/waste/deliveries/:id/cancel', manage, async (req, reply) => {
    try {
      const actor = await writer(req);
      return reply.send(
        ok(await cancelWasteDelivery(db, actor, idOf(req), ReasonBody.parse(req.body))),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  done();
};
