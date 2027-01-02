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
  addLotInput,
  addLotOutput,
  createLot,
  getLot,
  listLots,
  lotPartners,
  moveLot,
  traceLot,
  traceSupplierLot,
  updateLot,
  voidLotMovement,
} from '../../../core/food-safety/food-lots.service.js';
import { addReadingPhotos } from '../../../core/food-safety/food-reading-photos.service.js';
import {
  closeNonConformity,
  createNonConformity,
  listNonConformities,
  listReadings,
  progressNonConformity,
  recordReading,
  voidReading,
} from '../../../core/food-safety/food-readings.service.js';
import {
  addRecallAuthority,
  addRecallLots,
  addRecallNotice,
  blockRecallLots,
  closeRecall,
  escalateRecall,
  getRecall,
  listRecalls,
  openRecall,
  openRecallsToNotify,
  recallCandidates,
  setRecallDeadline,
  voidRecallRow,
} from '../../../core/food-safety/food-recalls.service.js';
import { createFoodDossier } from '../../../core/food-safety/food-safety-dossier.service.js';
import {
  exportNonConformities,
  exportReadings,
  listFoodExports,
  verifyFoodFile,
} from '../../../core/food-safety/food-safety-export.service.js';
import {
  approvePlan,
  archiveControlPoint,
  archiveEstablishment,
  createControlPoint,
  createEstablishment,
  createPlanDraft,
  deletePlanDraft,
  getFoodSafetyOverview,
  listPointHistory,
  requireFoodSafety,
  updateControlPoint,
  updateEstablishment,
  updatePlanDraft,
  type FoodSafetyActor,
} from '../../../core/food-safety/food-safety.service.js';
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
 * Fase 7C-1 (AGR-07): food safety and self-control (src/core/food-safety/food-safety.service.ts).
 * Reading needs `food_safety.read`; writing `food_safety.manage` on the whole company. Every route
 * is also under /grants/:grantId/food-safety, for a delegation that covers «HACCP».
 *
 * Fase 7C-2: readings and non-conformities (food-readings.service.ts) and the registers that leave
 * SinfonIA (food-safety-export.service.ts). A reading is recorded by who manages HACCP or by the
 * person the point is given to (who only has `food_safety.read`); through a delegation UPDATE is
 * needed, EXPORT for the files.
 */

export type FoodSafetyRoutesDeps = {
  prisma: PrismaClient;
  maxAttachmentBytes?: number;
  /** Fase 7C-3b-2: the files of the documents put in the dossier. */
  storage?: StorageService;
};

/** `record`: a reading (the assignee of the point may too); `export`: a file that leaves. */
type Mode = 'read' | 'write' | 'record' | 'export' | 'verify';
const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const GrantParams = z.object({ grantId: z.string().uuid() });
const IdParams = z.object({ id: z.string().uuid() });
const text = (max: number) => z.string().max(max).nullable().optional();
const day = z.string().max(10).nullable().optional();
const limit = z
  .union([z.string().max(20), z.number()])
  .nullable()
  .optional();

const EstablishmentBody = z
  .object({
    name: z.string().max(120),
    address: text(200),
    municipality: text(100),
    province: text(2),
    registrationNumber: text(60),
    approvalNumber: text(60),
    activities: z.array(z.string().max(30)).max(20).optional(),
    notes: text(2000),
  })
  .strict();

const PlanBody = z
  .object({
    documentId: z.string().uuid().nullable().optional(),
    responsibleName: text(120),
    responsibleRole: text(120),
    approvedOn: day,
    reviewDueOn: day,
    notes: text(2000),
  })
  .strict();

const PointBody = z
  .object({
    establishmentId: z.string().uuid().optional(),
    code: text(20),
    name: z.string().max(160),
    kind: z.enum(['TEMPERATURE', 'CLEANING', 'PEST', 'RECEIPT', 'OTHER']),
    ccp: z.boolean().optional(),
    hazard: text(500),
    minValue: limit,
    maxValue: limit,
    unit: text(20),
    frequency: z.enum(['SHIFT', 'DAILY', 'WEEKLY', 'MONTHLY', 'BATCH']),
    correctiveAction: text(2000),
    assigneeId: z.string().uuid().nullable().optional(),
    notes: text(2000),
    reason: text(2000),
  })
  .strict();

const DossierQuery = z.object({
  establishmentId: z.string().uuid(),
  from: z.string().max(10).optional(),
  to: z.string().max(10).optional(),
});
const ReadingPhotosBody = z.object({
  documentIds: z.array(z.string().uuid()).min(1).max(5),
  notes: z.string().max(500).nullish(),
});
const ReasonBody = z.object({ reason: z.string().max(2000) }).strict();

const ReadingBody = z
  .object({
    pointId: z.string().uuid(),
    measuredAt: z.string().max(40).nullable().optional(),
    value: limit,
    conform: z.boolean().nullable().optional(),
    notes: text(2000),
    lotId: z.string().uuid().nullable().optional(),
  })
  .strict();

const ReadingQuery = z
  .object({
    establishmentId: z.string().uuid().optional(),
    pointId: z.string().uuid().optional(),
    from: z.string().max(10).optional(),
    to: z.string().max(10).optional(),
  })
  .strict();

const NcBody = z
  .object({
    establishmentId: z.string().uuid(),
    pointId: z.string().uuid().nullable().optional(),
    lotId: z.string().uuid().nullable().optional(),
    description: z.string().max(2000),
  })
  .strict();

// --- Fase 7C-3a: lots ------------------------------------------------------------------------------

const lotUnit = z.enum(['KG', 'L', 'PIECES', 'PACKS']);
const lotFields = {
  code: z.string().max(60),
  product: z.string().max(200),
  producedOn: z.string().max(10),
  quantity: z.union([z.string().max(20), z.number()]),
  unit: lotUnit,
  bestBefore: day,
  bestBeforeKind: z.enum(['EXPIRY', 'TMC']).nullable().optional(),
  notes: text(2000),
};
const LotBody = z.object({ establishmentId: z.string().uuid(), ...lotFields }).strict();
const LotUpdateBody = z.object({ ...lotFields, reason: z.string().max(2000) }).strict();
const LotQuery = z
  .object({
    establishmentId: z.string().uuid().optional(),
    state: z.enum(['ACTIVE', 'BLOCKED', 'CLOSED']).optional(),
    q: z.string().max(60).optional(),
  })
  .strict();
const LotInputBody = z
  .object({
    kind: z.enum(['SUPPLIER', 'LOT']),
    supplierName: text(200),
    supplierVat: text(20),
    supplierLot: text(60),
    sourceLotId: z.string().uuid().nullable().optional(),
    receivedOn: z.string().max(10),
    quantity: z
      .union([z.string().max(20), z.number()])
      .nullable()
      .optional(),
    unit: lotUnit.nullable().optional(),
    documentId: z.string().uuid().nullable().optional(),
    notes: text(2000),
  })
  .strict();
const LotOutputBody = z
  .object({
    kind: z.enum(['CUSTOMER', 'DIRECT_SALE']),
    customerName: text(200),
    customerVat: text(20),
    shippedOn: z.string().max(10),
    quantity: z.union([z.string().max(20), z.number()]),
    documentId: z.string().uuid().nullable().optional(),
    notes: text(2000),
  })
  .strict();
const SupplierTraceQuery = z
  .object({ supplierLot: z.string().max(60), supplierVat: z.string().max(20).optional() })
  .strict();

// --- Fase 7C-3b-1: withdrawals and recalls -------------------------------------------------------

const RecallLots = z
  .array(
    z
      .object({ lotId: z.string().uuid(), viaLotId: z.string().uuid().nullable().optional() })
      .strict(),
  )
  .min(1)
  .max(50);
const LotIds = z.array(z.string().uuid()).max(50);
const RecallBody = z
  .object({
    kind: z.enum(['WITHDRAWAL', 'RECALL']),
    reason: z.string().max(2000),
    lots: RecallLots,
    blockLotIds: LotIds.optional(),
    supplierLot: text(60),
    supplierVat: text(20),
  })
  .strict();
const RecallQuery = z.object({ state: z.enum(['OPEN', 'CLOSED']).optional() }).strict();
const CandidatesQuery = z
  .object({
    lotIds: z
      .string()
      .max(50 * 37)
      .transform((v) => v.split(',').filter(Boolean))
      .pipe(LotIds),
  })
  .strict();
const RecallLotsBody = z.object({ lots: RecallLots, blockLotIds: LotIds.optional() }).strict();
const BlockBody = z.object({ lotIds: LotIds.min(1) }).strict();
const DeadlineBody = z
  .object({ deadlineOn: z.string().max(10), source: z.string().max(500) })
  .strict();
const NoticeBody = z
  .object({
    kind: z.enum(['CUSTOMER', 'PUBLIC']),
    customerName: text(200),
    customerVat: text(20),
    notifiedOn: z.string().max(10),
    notifiedBy: z.string().max(200),
    channel: z.enum(['PHONE', 'EMAIL', 'PEC', 'IN_PERSON', 'OTHER']).nullable().optional(),
    documentId: z.string().uuid().nullable().optional(),
    notes: text(2000),
  })
  .strict();
const AuthorityBody = z
  .object({
    authority: z.string().max(300),
    sentOn: z.string().max(10),
    sentBy: z.string().max(200),
    documentId: z.string().uuid().nullable().optional(),
    notes: text(2000),
  })
  .strict();
const RecallCloseBody = z
  .object({
    outcome: z.string().max(2000),
    destination: z.enum(['DESTROYED', 'RETURNED_TO_SUPPLIER', 'REWORKED', 'OTHER']),
    destinationNotes: text(2000),
  })
  .strict();

const NcQuery = z
  .object({
    establishmentId: z.string().uuid().optional(),
    state: z.enum(['OPEN', 'IN_PROGRESS', 'CLOSED']).optional(),
    year: z.coerce.number().int().min(2000).max(2100).optional(),
  })
  .strict();

const NoteBody = z.object({ note: z.string().max(2000) }).strict();

const CloseBody = z
  .object({
    actionTaken: z.string().max(2000),
    productDecision: z.enum([
      'NONE_INVOLVED',
      'DISCARDED',
      'REWORKED',
      'RELEASED_AFTER_CHECK',
      'OTHER',
    ]),
    productNotes: text(2000),
  })
  .strict();

const format = z.enum(['csv', 'pdf']);
const ReadingsExportQuery = z
  .object({
    establishmentId: z.string().uuid(),
    from: z.string().max(10).optional(),
    to: z.string().max(10).optional(),
    format,
  })
  .strict();
const NcExportQuery = z
  .object({
    year: z.coerce.number().int().min(2000).max(2100),
    establishmentId: z.string().uuid().optional(),
    format,
  })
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

/** The scope a person has for a permission, or null when they do not have it. */
function scopeOf(principal: Principal, permission: Permission): string | null {
  try {
    return authorize(principal, permission).scope;
  } catch {
    return null;
  }
}

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

/** The archive documents a person of the company reaches (as for waste). */
function documentsOf(principal: Principal): FoodSafetyActor['documents'] {
  try {
    if (authorize(principal, 'document.read').scope === 'tenant') {
      return permits(principal, 'document.confidential') ? 'all' : 'organization';
    }
  } catch {
    return 'none';
  }
  return 'none';
}

export const foodSafetyRoutes: FastifyPluginCallback<FoodSafetyRoutesDeps> = (app, deps, done) => {
  const db = deps.prisma;
  const read = { config: { permission: 'food_safety.read' as Permission } };
  const exports = { config: { permission: 'food_safety.export' as Permission } };
  const manage = { config: { permission: 'food_safety.manage' as Permission } };
  const uploadLimit = attachmentBodyLimit(deps.maxAttachmentBytes ?? DEFAULT_MAX_BYTES);
  const storage = deps.storage ?? defaultStorageService;
  const own = (req: FastifyRequest, mode: Mode): FoodSafetyActor => {
    const permission: Permission =
      mode === 'write'
        ? 'food_safety.manage'
        : mode === 'export'
          ? 'food_safety.export'
          : 'food_safety.read';
    const grant = requirePermission(req, permission);
    // A4-2: a file holds what its author may read, so exporting needs reading too.
    if (mode === 'export') requirePermission(req, 'food_safety.read');
    if ((mode === 'write' || mode === 'export') && grant.scope !== 'tenant') {
      throw new PermissionDeniedError(permission);
    }
    return {
      orgId: grant.principal.tenantId,
      userId: grant.principal.userId,
      documents: documentsOf(grant.principal),
      canManage: scopeOf(grant.principal, 'food_safety.manage') === 'tenant',
      seesAll: scopeOf(grant.principal, 'food_safety.read') === 'tenant',
    };
  };
  /** A CAA or a consultant with a delegation that covers «HACCP» (UPDATE to change). */
  const delegated = async (req: FastifyRequest, mode: Mode): Promise<FoodSafetyActor> => {
    const { grantId } = GrantParams.parse(req.params);
    const grant = requirePermission(req, 'grant.use');
    const access = await resolveDelegatedAccess(db, {
      grantId,
      userId: grant.principal.userId,
      currentOrgId: grant.principal.tenantId,
      operation:
        mode === 'export' || mode === 'verify'
          ? 'EXPORT'
          : mode === 'write' || mode === 'record'
            ? 'UPDATE'
            : 'READ',
    });
    if (!access.foodSafety) {
      throw new DelegationError(
        'HACCP e autocontrollo non sono compresi nella delega',
        403,
        'FOOD_SAFETY_NOT_DELEGATED',
      );
    }
    await auditDelegatedUse(
      db,
      access,
      grant.principal.userId,
      mode === 'export' || mode === 'verify'
        ? 'food_safety.export'
        : mode === 'write' || mode === 'record'
          ? 'food_safety.update'
          : 'food_safety',
    );
    return {
      orgId: access.grantorOrgId,
      userId: grant.principal.userId,
      actorOrgId: grant.principal.tenantId,
      documents: access.documents ? 'organization' : 'none',
      canManage: access.operations.includes('UPDATE'),
      seesAll: true,
    };
  };
  const delegate = { config: { permission: 'grant.use' as Permission } };
  const routes: Array<{
    prefix: string;
    read: { config: { permission: Permission } };
    write: { config: { permission: Permission } };
    export: { config: { permission: Permission } };
    actor: (req: FastifyRequest, mode: Mode) => FoodSafetyActor | Promise<FoodSafetyActor>;
  }> = [
    { prefix: '/food-safety', read, write: manage, export: exports, actor: own },
    {
      prefix: '/grants/:grantId/food-safety',
      read: delegate,
      write: delegate,
      export: delegate,
      actor: delegated,
    },
  ];
  const idOf = (req: FastifyRequest) => IdParams.parse(req.params).id;
  /** The function must be on before the body is read: another company gets 403, not 400. */
  const writer = async (
    r: (typeof routes)[number],
    req: FastifyRequest,
  ): Promise<FoodSafetyActor> => {
    const actor = await r.actor(req, 'write');
    await requireFoodSafety(db, actor.orgId);
    return actor;
  };

  for (const r of routes) {
    app.get(r.prefix, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await getFoodSafetyOverview(db, await r.actor(req, 'read'))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- plants ----------------------------------------------------------------------------------

    app.post(`${r.prefix}/establishments`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = EstablishmentBody.parse(req.body);
        return reply.status(201).send(ok(await createEstablishment(db, actor, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/establishments/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = EstablishmentBody.parse(req.body);
        return reply.send(ok(await updateEstablishment(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/establishments/:id/archive`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.send(ok(await archiveEstablishment(db, actor, idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- the self-control plan -------------------------------------------------------------------

    app.post(`${r.prefix}/establishments/:id/plans`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = PlanBody.parse(req.body ?? {});
        return reply.status(201).send(ok(await createPlanDraft(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/plans/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = PlanBody.parse(req.body);
        return reply.send(ok(await updatePlanDraft(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.delete(`${r.prefix}/plans/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.send(ok(await deletePlanDraft(db, actor, idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/plans/:id/approve`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.send(ok(await approvePlan(db, actor, idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- control points --------------------------------------------------------------------------

    app.post(`${r.prefix}/points`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = PointBody.parse(req.body);
        return reply.status(201).send(ok(await createControlPoint(db, actor, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/points/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = PointBody.parse(req.body);
        return reply.send(ok(await updateControlPoint(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/points/:id/archive`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = ReasonBody.parse(req.body);
        return reply.send(ok(await archiveControlPoint(db, actor, idOf(req), body.reason)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/points/:id/history`, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await listPointHistory(db, await r.actor(req, 'read'), idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- Fase 7C-2: readings ---------------------------------------------------------------------

    app.get(`${r.prefix}/readings`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'read');
        return reply.send(ok(await listReadings(db, actor, ReadingQuery.parse(req.query))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/readings`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'record');
        await requireFoodSafety(db, actor.orgId);
        const body = ReadingBody.parse(req.body);
        return reply.status(201).send(ok(await recordReading(db, actor, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/readings/:id/void`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'record');
        await requireFoodSafety(db, actor.orgId);
        const body = ReasonBody.parse(req.body);
        return reply.send(ok(await voidReading(db, actor, idOf(req), body.reason)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // Fase 7C-3b-2: photos of the archive attached to a reading (only added).
    app.post(`${r.prefix}/readings/:id/photos`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'record');
        await requireFoodSafety(db, actor.orgId);
        const body = ReadingPhotosBody.parse(req.body);
        return reply.status(201).send(ok(await addReadingPhotos(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- Fase 7C-2: non-conformities -------------------------------------------------------------

    app.get(`${r.prefix}/non-conformities`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'read');
        return reply.send(ok(await listNonConformities(db, actor, NcQuery.parse(req.query))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/non-conformities`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = NcBody.parse(req.body);
        return reply.status(201).send(ok(await createNonConformity(db, actor, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/non-conformities/:id/progress`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = NoteBody.parse(req.body);
        return reply.send(ok(await progressNonConformity(db, actor, idOf(req), body.note)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/non-conformities/:id/close`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = CloseBody.parse(req.body);
        return reply.send(ok(await closeNonConformity(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- Fase 7C-3a: lots, what went in, where they went, traceability -------------------------

    app.get(`${r.prefix}/lots`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'read');
        return reply.send(ok(await listLots(db, actor, LotQuery.parse(req.query))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/lots`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.status(201).send(ok(await createLot(db, actor, LotBody.parse(req.body))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/lots/partners`, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await lotPartners(db, await r.actor(req, 'read'))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/lots/supplier-trace`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'read');
        return reply.send(
          ok(await traceSupplierLot(db, actor, SupplierTraceQuery.parse(req.query))),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/lots/:id`, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await getLot(db, await r.actor(req, 'read'), idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/lots/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = LotUpdateBody.parse(req.body);
        return reply.send(ok(await updateLot(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    for (const move of ['block', 'release', 'close'] as const) {
      app.post(`${r.prefix}/lots/:id/${move}`, r.write, async (req, reply) => {
        try {
          const actor = await writer(r, req);
          const body = ReasonBody.parse(req.body);
          return reply.send(ok(await moveLot(db, actor, idOf(req), move, body.reason)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      });
    }

    app.get(`${r.prefix}/lots/:id/trace`, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await traceLot(db, await r.actor(req, 'read'), idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/lots/:id/inputs`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = LotInputBody.parse(req.body);
        return reply.status(201).send(ok(await addLotInput(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/lots/:id/outputs`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = LotOutputBody.parse(req.body);
        return reply.status(201).send(ok(await addLotOutput(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    for (const kind of ['input', 'output'] as const) {
      app.post(`${r.prefix}/lot-${kind}s/:id/void`, r.write, async (req, reply) => {
        try {
          const actor = await writer(r, req);
          const body = ReasonBody.parse(req.body);
          return reply.send(ok(await voidLotMovement(db, actor, kind, idOf(req), body.reason)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      });
    }

    // --- Fase 7C-3b-1: withdrawals and recalls -----------------------------------------------

    app.get(`${r.prefix}/recalls`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'read');
        return reply.send(ok(await listRecalls(db, actor, RecallQuery.parse(req.query))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/recalls`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        return reply.status(201).send(ok(await openRecall(db, actor, RecallBody.parse(req.body))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/recalls/candidates`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'read');
        const { lotIds } = CandidatesQuery.parse(req.query);
        return reply.send(ok(await recallCandidates(db, actor, lotIds)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/recalls/to-notify`, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await openRecallsToNotify(db, await r.actor(req, 'read'))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/recalls/:id`, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await getRecall(db, await r.actor(req, 'read'), idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/recalls/:id/lots`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = RecallLotsBody.parse(req.body);
        return reply.send(ok(await addRecallLots(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/recalls/:id/block`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = BlockBody.parse(req.body);
        return reply.send(ok(await blockRecallLots(db, actor, idOf(req), body.lotIds)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/recalls/:id/escalate`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = ReasonBody.parse(req.body);
        return reply.send(ok(await escalateRecall(db, actor, idOf(req), body.reason)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/recalls/:id/deadline`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = DeadlineBody.parse(req.body);
        return reply.send(ok(await setRecallDeadline(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/recalls/:id/notices`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = NoticeBody.parse(req.body);
        return reply.status(201).send(ok(await addRecallNotice(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/recalls/:id/authorities`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = AuthorityBody.parse(req.body);
        return reply.status(201).send(ok(await addRecallAuthority(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/recalls/:id/close`, r.write, async (req, reply) => {
      try {
        const actor = await writer(r, req);
        const body = RecallCloseBody.parse(req.body);
        return reply.send(ok(await closeRecall(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    for (const kind of ['lot', 'notice', 'authority'] as const) {
      const path = kind === 'authority' ? 'recall-authorities' : `recall-${kind}s`;
      app.post(`${r.prefix}/${path}/:id/void`, r.write, async (req, reply) => {
        try {
          const actor = await writer(r, req);
          const body = ReasonBody.parse(req.body);
          return reply.send(ok(await voidRecallRow(db, actor, kind, idOf(req), body.reason)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      });
    }

    // --- Fase 7C-2: the registers that leave SinfonIA (a delegation needs EXPORT) ----------------

    app.get(`${r.prefix}/readings/export`, r.export, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'export');
        return sendFile(
          reply,
          await exportReadings(db, actor, ReadingsExportQuery.parse(req.query)),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/non-conformities/export`, r.export, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'export');
        return sendFile(
          reply,
          await exportNonConformities(db, actor, NcExportQuery.parse(req.query)),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // Fase 7C-3b-2: the dossier for an audit of a plant in a period (a ZIP with the PDF).
    app.get(`${r.prefix}/dossier`, r.export, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'export');
        const q = DossierQuery.parse(req.query);
        const file = await createFoodDossier(db, storage, actor, q);
        return sendFile(reply, { ...file, mimeType: 'application/zip' });
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/exports`, r.read, async (req, reply) => {
      try {
        return reply.send(ok(await listFoodExports(db, await r.actor(req, 'read'))));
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
          return reply.send(ok(await verifyFoodFile(db, actor, upload.content)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      },
    );
  }

  done();
};
