import { z } from 'zod';

import {
  authorize,
  PermissionDeniedError,
  type Principal,
} from '../../../core/authz/authorization.service.js';
import {
  auditDelegatedUse,
  DelegationError,
  resolveDelegatedAccess,
} from '../../../core/delegation/delegation.service.js';
import {
  CompanyDocumentService,
  DuplicateDocumentError,
  type DocumentActor,
} from '../../../core/documents/company-document.service.js';
import {
  approveDeclaration,
  ApproveInput,
  exportDeclaration,
  getDeclaration,
  KmQuadriInput,
  markSent,
  OutcomeInput,
  recordOutcome,
  saveKmQuadri,
  SentInput,
} from '../../../core/excise/excise-declarations.service.js';
import {
  defaultInvoiceReaders,
  type InvoiceReaders,
} from '../../../core/excise/excise-invoice-reader.js';
import {
  acceptInvoiceCheck,
  addInvoiceLine,
  discardInvoice,
  getInvoice,
  getInvoiceText,
  listInvoices,
  reopenInvoice,
  setCloudOcr,
  setInvoiceLineExcluded,
  updateInvoiceHeader,
  updateInvoiceLine,
  uploadInvoice,
  validateInvoice,
} from '../../../core/excise/excise-invoices.service.js';
import { askForKm } from '../../../core/excise/excise-notices.js';
import { MAX_PHOTOS, photosToPdf } from '../../../core/excise/excise-photos.js';
import {
  changeRateTableState,
  deleteRateDraft,
  getRateTable,
  importRateTable,
  listRateTables,
  RateStateInput,
} from '../../../core/excise/excise-rate-tables.service.js';
import { ExciseError } from '../../../core/excise/excise-rates.js';
import { getReading, setReading } from '../../../core/excise/excise-reading.service.js';
import { exportRefund, getRefund } from '../../../core/excise/excise-refund.service.js';
import {
  createSupplier,
  listSuppliers,
  setSupplierArchived,
  SupplierInput,
  updateSupplier,
} from '../../../core/excise/excise-suppliers.service.js';
import {
  addPossession,
  confirmVehicle,
  createVehicle,
  deleteKmReading,
  getExciseOverview,
  removePossession,
  requireExcise,
  saveKmReading,
  setVehicleArchived,
  setVehicleEligibility,
  updateVehicle,
  type ExciseActor,
} from '../../../core/excise/excise-vehicles.service.js';
import { admWindow } from '../../../core/excise/excise-window.js';
import { requirePermission, requirePlatform } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import { attachmentBodyLimit, readAttachmentUpload } from './attachment-upload.js';

import type { DocumentOcrService } from '../../../ai/ocr/document-ocr.service.js';
import type { PdfOcr } from '../../../ai/ocr/mistral-ocr.js';
import type { InvoiceOcr } from '../../../ai/ocr/ocr.types.js';
import type { Permission } from '../../../core/authz/permissions.js';
import type { StorageService } from '../../../data/storage/storage.service.js';
import type { PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Fase ART-A1-2a (ART-32): the tables of the excise refund rates and the catalog of the fuel
 * suppliers in the platform console (src/core/excise/). Platform administrators only.
 */
export type ExciseRoutesDeps = { prisma: PrismaClient };

const IdParams = z.object({ id: z.string().uuid() });
const ArchivedQuery = z.object({ archived: z.enum(['true', 'false']).optional() });
const ReadingInput = z
  .object({ reader: z.enum(['LEGACY', 'SPE']), autoValidateOcr: z.boolean() })
  .strict();

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

export const platformExciseRoutes: FastifyPluginCallback<ExciseRoutesDeps> = (app, deps, done) => {
  const platform = { config: { permission: 'platform:shared' as const } };
  const db = deps.prisma;

  app.get('/platform/excise/rate-tables', platform, async (req, reply) => {
    try {
      requirePlatform(req);
      return reply.send(ok(await listRateTables(db)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/excise/rate-tables', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      return reply.status(201).send(ok(await importRateTable(db, { userId }, req.body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/platform/excise/rate-tables/:id', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await getRateTable(db, { userId }, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.delete('/platform/excise/rate-tables/:id', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await deleteRateDraft(db, { userId }, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/excise/rate-tables/:id/state', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      const body = RateStateInput.parse(req.body);
      return reply.send(ok(await changeRateTableState(db, { userId }, id, body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/platform/excise/suppliers', platform, async (req, reply) => {
    try {
      requirePlatform(req);
      const { archived } = ArchivedQuery.parse(req.query);
      return reply.send(ok(await listSuppliers(db, { archived: archived === 'true' })));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/excise/suppliers', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const body = SupplierInput.parse(req.body);
      return reply.status(201).send(ok(await createSupplier(db, { userId }, body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.patch('/platform/excise/suppliers/:id', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      const body = SupplierInput.parse(req.body);
      return reply.send(ok(await updateSupplier(db, { userId }, id, body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/excise/suppliers/:id/archive', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await setSupplierArchived(db, { userId }, id, true)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  // SPE F3b (decision 4a): who reads the fuel invoices of an organization, with its shadow comparison.
  app.get('/platform/excise/organizations/:id/reading', platform, async (req, reply) => {
    try {
      requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await getReading(db, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.put('/platform/excise/organizations/:id/reading', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      const body = ReadingInput.parse(req.body);
      return reply.send(ok(await setReading(db, { userId }, id, body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/excise/suppliers/:id/restore', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await setSupplierArchived(db, { userId }, id, false)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  done();
};

// --- Fase ART-A1-2b: the vehicles and km of a company ------------------------------------------------

/**
 * Reading needs `excise_refund.read`; writing `excise_refund.manage` on the whole company. Every
 * route is also under /grants/:grantId/excise, for a delegation that covers «Rimborso accise»
 * (UPDATE to change); every use goes to the activity log of both organizations.
 */
/**
 * ART-A2b: «export» reads, but through a delegation it needs the operation EXPORT.
 * ART-A4a: «approve» (the declaration) needs an administrator of the company, or a delegation with
 * the operation APPROVE, checked at the moment of the approval.
 */
type Mode = 'read' | 'write' | 'export' | 'approve';
const GrantParams = z.object({ grantId: z.string().uuid() });
const PeriodParams = z.object({ id: z.string().uuid(), periodId: z.string().uuid() });
const OverviewQuery = z
  .object({
    quarter: z.string().max(7).optional(),
    archived: z.enum(['true', 'false']).optional(),
  })
  .strict();
const count = z
  .union([z.number(), z.string().max(12)])
  .nullable()
  .optional();
const VehicleBody = z
  .object({
    plate: z.string().max(20),
    kind: z.enum(['TRACTOR', 'TRUCK', 'SPECIAL_TRAILER', 'OTHER']),
    euroClass: count,
    maxMassKg: count,
    special: z.boolean().optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();
const EligibilityBody = z
  .object({
    eligibility: z.enum(['ELIGIBLE', 'EXCLUDED']).nullable(),
    reason: z.string().max(1000).nullable().optional(),
  })
  .strict();
const PossessionBody = z
  .object({
    from: z.string().max(10),
    to: z.string().max(10).nullable().optional(),
    basis: z.string().max(120).nullable().optional(),
  })
  .strict();
const reading = z.union([z.number(), z.string().max(16)]);
const KmBody = z
  .object({
    vehicleId: z.string().uuid(),
    quarter: z.string().max(7),
    start: reading,
    end: reading,
    source: z.string().max(300).nullable().optional(),
  })
  .strict();

function scopeOf(principal: Principal, permission: Permission): string | null {
  try {
    return authorize(principal, permission).scope;
  } catch {
    return null;
  }
}

type CompanyDocumentServiceOcr = Pick<DocumentOcrService, 'processDocument'>;

export type ExciseCompanyRoutesDeps = {
  prisma: PrismaClient;
  /** Where the archive keeps the invoice files. */
  storage?: StorageService;
  maxAttachmentBytes?: number;
  /** ART-A2a: Mistral OCR for scanned invoices; null when the server has it off. */
  invoiceOcr?: PdfOcr | null;
  /** Tests: the readers of the PDF. */
  invoiceReaders?: InvoiceReaders;
  /** SPE F3a: the shadow comparison of the uploaded invoices (EXCISE_SPE_SHADOW). */
  speShadow?: boolean;
  /** SPE F4: electronic invoices (.xml, .xml.p7m) can be uploaded (EXCISE_XML). */
  xmlInvoices?: boolean;
};

const StateQuery = z.object({ state: z.enum(['TO_REVIEW', 'VALIDATED', 'DISCARDED']).optional() });
const LineParams = z.object({ id: z.string().uuid(), lineId: z.string().uuid() });
const amount = z
  .union([z.number(), z.string().trim().max(20)])
  .nullable()
  .optional();
const asText = (v: number | string | null | undefined) =>
  v === undefined ? undefined : v === null ? null : String(v);
const HeaderBody = z
  .object({
    number: z.string().max(60).nullable().optional(),
    issueDate: z.string().max(10).nullable().optional(),
    taxable: amount,
    vat: amount,
    total: amount,
    kind: z.enum(['INVOICE', 'CREDIT_NOTE']).optional(),
    creditOfId: z.string().uuid().nullable().optional(),
  })
  .strict();
const LineBody = z
  .object({
    plate: z.string().max(20).nullable().optional(),
    product: z
      .enum(['DIESEL', 'HVO', 'ADBLUE', 'FUEL_CONTRIBUTION', 'UREA_CONTRIBUTION', 'OTHER'])
      .optional(),
    refuelDate: z.string().max(10).nullable().optional(),
    refuelTime: z.string().max(5).nullable().optional(),
    liters: amount,
    price: amount,
    amount,
  })
  .strict();
const ReasonBody = z.object({ reason: z.string().max(300).nullable() }).strict();
const DiscardBody = z.object({ reason: z.string().max(300) }).strict();
const CheckBody = z
  .object({
    code: z.string().min(1).max(40),
    ref: z.string().max(80).nullable(),
    reason: z.string().max(300).nullable(),
  })
  .strict();
const SettingsBody = z.object({ cloudOcr: z.boolean() }).strict();
const RefundQuery = z.object({ quarter: z.string().max(7).optional() }).strict();
const RefundExportQuery = z
  .object({ quarter: z.string().max(7).optional(), format: z.enum(['pdf', 'xlsx']) })
  .strict();
const FormatQuery = z.object({ format: z.enum(['pdf', 'xlsx']) }).strict();
const KmRequestBody = z.object({ quarter: z.string().regex(/^\d{4}-Q[1-4]$/) }).strict();
const PhotosBody = z
  .object({
    photos: z
      .array(z.object({ contentBase64: z.string().min(1) }).passthrough())
      .min(1)
      .max(MAX_PHOTOS),
  })
  .strict();

export const exciseRoutes: FastifyPluginCallback<ExciseCompanyRoutesDeps> = (app, deps, done) => {
  const db = deps.prisma;
  const ocr = deps.invoiceOcr ?? null;
  const readers = (): InvoiceReaders =>
    deps.invoiceReaders ? { ...deps.invoiceReaders, mistral: ocr } : defaultInvoiceReaders(ocr);
  const maxBytes = deps.maxAttachmentBytes ?? 10 * 1024 * 1024;
  const upload = { bodyLimit: attachmentBodyLimit(maxBytes) };
  const photosUpload = { bodyLimit: attachmentBodyLimit(maxBytes) + MAX_PHOTOS * 1024 };
  /** The photos as multipart parts named «file», or JSON `{ photos: [{ contentBase64 }] }`. */
  const readPhotos = async (req: FastifyRequest): Promise<Array<{ content: Buffer }>> => {
    if (!req.isMultipart()) {
      return PhotosBody.parse(req.body).photos.map((p) => ({
        content: Buffer.from(p.contentBase64, 'base64'),
      }));
    }
    const photos: Array<{ content: Buffer }> = [];
    // The server takes one file per upload; here the photos of one invoice, up to MAX_PHOTOS.
    try {
      for await (const part of req.parts({
        limits: { files: MAX_PHOTOS, fileSize: maxBytes, fields: 5 },
      })) {
        if (part.type === 'file' && part.fieldname === 'file') {
          photos.push({ content: await part.toBuffer() });
        }
      }
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code === 'FST_FILES_LIMIT') {
        throw new ExciseError(`Al massimo ${MAX_PHOTOS} foto`, 'EXCISE_INVALID_FILE');
      }
      if (code === 'FST_REQ_FILE_TOO_LARGE') {
        throw new ExciseError('Una foto è troppo grande', 'EXCISE_INVALID_FILE');
      }
      throw err;
    }
    return photos;
  };
  const read = { config: { permission: 'excise_refund.read' as Permission } };
  const manage = { config: { permission: 'excise_refund.manage' as Permission } };
  const delegate = { config: { permission: 'grant.use' as Permission } };
  type Actor = ExciseActor & {
    canManage: boolean;
    canApprove: boolean;
    canExport: boolean;
    grantId?: string;
    document: DocumentActor;
  };
  const own = (req: FastifyRequest, mode: Mode): Actor => {
    const permission = (
      mode === 'write'
        ? 'excise_refund.manage'
        : mode === 'approve'
          ? 'excise_refund.approve'
          : mode === 'export'
            ? 'excise_refund.export'
            : 'excise_refund.read'
    ) as Permission;
    const grant = requirePermission(req, permission);
    // A4-2: a file holds what its author may read, so exporting needs reading too.
    if (mode === 'export') requirePermission(req, 'excise_refund.read');
    if (mode !== 'read' && grant.scope !== 'tenant') {
      throw new PermissionDeniedError(permission);
    }
    return {
      orgId: grant.principal.tenantId,
      userId: grant.principal.userId,
      canManage: scopeOf(grant.principal, 'excise_refund.manage') === 'tenant',
      // Only an administrator signs the declaration for the company.
      canApprove: scopeOf(grant.principal, 'excise_refund.approve') === 'tenant',
      canExport: scopeOf(grant.principal, 'excise_refund.export') === 'tenant',
      document: { kind: 'member', principal: grant.principal },
    };
  };
  const delegated = async (req: FastifyRequest, mode: Mode): Promise<Actor> => {
    const { grantId } = GrantParams.parse(req.params);
    const grant = requirePermission(req, 'grant.use');
    const access = await resolveDelegatedAccess(db, {
      grantId,
      userId: grant.principal.userId,
      currentOrgId: grant.principal.tenantId,
      operation:
        mode === 'write'
          ? 'UPDATE'
          : mode === 'export'
            ? 'EXPORT'
            : mode === 'approve'
              ? 'APPROVE'
              : 'READ',
    });
    if (!access.excise) {
      throw new DelegationError(
        'Il rimborso accise non è compreso nella delega',
        403,
        'EXCISE_NOT_DELEGATED',
      );
    }
    await auditDelegatedUse(
      db,
      access,
      grant.principal.userId,
      mode === 'write'
        ? 'excise_refund.update'
        : mode === 'export'
          ? 'excise_refund.export'
          : mode === 'approve'
            ? 'excise_refund.approve'
            : 'excise_refund',
    );
    return {
      orgId: access.grantorOrgId,
      userId: grant.principal.userId,
      actorOrgId: grant.principal.tenantId,
      grantId,
      canManage: access.operations.includes('UPDATE'),
      canApprove: access.operations.includes('APPROVE'),
      canExport: access.operations.includes('EXPORT'),
      document: {
        kind: 'delegate',
        grantorOrgId: access.grantorOrgId,
        userId: grant.principal.userId,
        actorOrgId: grant.principal.tenantId,
      },
    };
  };
  const approve = { config: { permission: 'excise_refund.approve' as Permission } };
  const exports = { config: { permission: 'excise_refund.export' as Permission } };
  const routes = [
    { prefix: '/excise', read, write: manage, approve, export: exports, actor: own },
    {
      prefix: '/grants/:grantId/excise',
      read: delegate,
      write: delegate,
      approve: delegate,
      export: delegate,
      actor: delegated,
    },
  ] as const;
  const idOf = (req: FastifyRequest) => IdParams.parse(req.params).id;
  const documents = (ocrService?: CompanyDocumentServiceOcr) =>
    new CompanyDocumentService(db, {
      ...(deps.storage ? { storage: deps.storage } : {}),
      maxAttachmentBytes: maxBytes,
      ...(ocrService ? { ocrService } : {}),
    });
  /**
   * The invoice file goes to the archive of the company, with what was read as its proposal (no
   * second reading). Already there: that document. A person without the archive: none.
   */
  const archiveInvoice = async (
    actor: Actor,
    file: { fileName: string; content: Buffer },
    proposal: InvoiceOcr,
  ): Promise<string | null> => {
    try {
      const document = await documents({ processDocument: () => Promise.resolve(proposal) }).upload(
        actor.document,
        {
          fileName: file.fileName,
          content: file.content,
          hint: `Fattura carburante${proposal.documentNumber ? ` n. ${proposal.documentNumber}` : ''}`,
          channel: 'dashboard',
          // Only an upload with EXCISE_XML on gets here with one.
          eInvoice: true,
        },
      );
      return document.id;
    } catch (err: unknown) {
      if (err instanceof DuplicateDocumentError) {
        return err.duplicate.where === 'archive' ? err.duplicate.id : null;
      }
      if (err instanceof PermissionDeniedError) return null;
      throw err;
    }
  };

  /** The approved PDF also goes to the archive of the company; a person without it: not stored. */
  const archiveDeclaration = async (
    actor: Actor,
    file: { fileName: string; content: Buffer },
  ): Promise<string | null> => {
    try {
      const title = file.fileName.replace(/\.pdf$/i, '').replace(/_/g, ' ');
      const document = await documents({
        processDocument: () =>
          Promise.resolve({
            documentType: 'generic' as const,
            title,
            extractedText: '',
            detectedKeywords: ['accise', 'dichiarazione'],
            missingFields: [],
            warnings: [],
            reviewRequired: false,
          }),
      }).upload(actor.document, {
        fileName: file.fileName,
        content: file.content,
        hint: title,
        channel: 'dashboard',
      });
      return document.id;
    } catch (err: unknown) {
      if (err instanceof DuplicateDocumentError) {
        return err.duplicate.where === 'archive' ? err.duplicate.id : null;
      }
      if (err instanceof PermissionDeniedError) return null;
      throw err;
    }
  };

  for (const r of routes) {
    /** The function must be on before the body is read: another company gets 403, not 400. */
    const writer = async (req: FastifyRequest): Promise<Actor> => {
      const actor = await r.actor(req, 'write');
      await requireExcise(db, actor.orgId);
      return actor;
    };
    /** The invoices too are read only with the function on, as the vehicles. */
    const invoiceReader = async (req: FastifyRequest): Promise<Actor> => {
      const actor = await r.actor(req, 'read');
      await requireExcise(db, actor.orgId);
      return actor;
    };

    app.get(r.prefix, r.read, async (req, reply) => {
      try {
        const query = OverviewQuery.parse(req.query);
        const actor = await r.actor(req, 'read');
        return reply.send(
          ok(
            await getExciseOverview(db, actor, {
              ...(query.quarter ? { quarter: query.quarter } : {}),
              archived: query.archived === 'true',
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/vehicles`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const body = VehicleBody.parse(req.body);
        return reply.status(201).send(ok(await createVehicle(db, actor, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/vehicles/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const body = VehicleBody.parse(req.body);
        return reply.send(ok(await updateVehicle(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/vehicles/:id/eligibility`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const body = EligibilityBody.parse(req.body);
        return reply.send(ok(await setVehicleEligibility(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/vehicles/:id/confirm`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        return reply.send(ok(await confirmVehicle(db, actor, idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    for (const [path, archived] of [
      ['archive', true],
      ['restore', false],
    ] as const) {
      app.post(`${r.prefix}/vehicles/:id/${path}`, r.write, async (req, reply) => {
        try {
          const actor = await writer(req);
          return reply.send(ok(await setVehicleArchived(db, actor, idOf(req), archived)));
        } catch (err: unknown) {
          return sendError(reply, err);
        }
      });
    }

    app.post(`${r.prefix}/vehicles/:id/possession`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const body = PossessionBody.parse(req.body);
        return reply.status(201).send(ok(await addPossession(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.delete(`${r.prefix}/vehicles/:id/possession/:periodId`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const { id, periodId } = PeriodParams.parse(req.params);
        return reply.send(ok(await removePossession(db, actor, id, periodId)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/km`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const body = KmBody.parse(req.body);
        return reply.send(ok(await saveKmReading(db, actor, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // ART-A5: the delegate asks the company for the km and vehicles of a quarter, in chat.
    app.post(`${r.prefix}/km/request`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        if (!actor.grantId) {
          throw new ExciseError(
            'La richiesta dei km la fa l’associazione che ha la delega',
            'EXCISE_INVALID',
          );
        }
        const { quarter } = KmRequestBody.parse(req.body);
        return reply.send(ok(await askForKm(db, actor, quarter)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.delete(`${r.prefix}/km/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        return reply.send(ok(await deleteKmReading(db, actor, idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- ART-A2a: the fuel invoices ---------------------------------------------------------------

    app.get(`${r.prefix}/invoices`, r.read, async (req, reply) => {
      try {
        const { state } = StateQuery.parse(req.query);
        const actor = await invoiceReader(req);
        return reply.send(
          ok(
            await listInvoices(db, actor, {
              ...(state ? { state } : {}),
              cloudOcrAvailable: ocr !== null,
              xmlAvailable: deps.xmlInvoices ?? false,
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/invoices`, { ...r.write, ...upload }, async (req, reply) => {
      try {
        const actor = await writer(req);
        const file = await readAttachmentUpload(req);
        const detail = await uploadInvoice(
          db,
          actor,
          { fileName: file.fileName, content: file.content },
          {
            readers: readers(),
            archive: (proposal) => archiveInvoice(actor, file, proposal),
            shadow: deps.speShadow ?? false,
            xml: deps.xmlInvoices ?? false,
          },
        );
        return reply.status(201).send(ok(detail));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // ART-A4b: photos of an invoice (Mini App), one PDF with a page each, read as a scan.
    app.post(`${r.prefix}/invoices/photos`, { ...r.write, ...photosUpload }, async (req, reply) => {
      try {
        const actor = await writer(req);
        const photos = await readPhotos(req);
        const total = photos.reduce((s, p) => s + p.content.length, 0);
        if (total > maxBytes) {
          return reply.status(413).send(fail('ATTACHMENT_TOO_LARGE', 'Le foto sono troppo grandi'));
        }
        const content = await photosToPdf(photos);
        const file = { fileName: `foto-fattura-${Date.now()}.pdf`, content };
        const detail = await uploadInvoice(db, actor, file, {
          readers: readers(),
          archive: (proposal) => archiveInvoice(actor, file, proposal),
          shadow: deps.speShadow ?? false,
        });
        return reply.status(201).send(ok(detail));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/invoices/:id`, r.read, async (req, reply) => {
      try {
        const actor = await invoiceReader(req);
        return reply.send(ok(await getInvoice(db, actor, idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- ART-A2b: the refund of the quarter ----------------------------------------------------

    app.get(`${r.prefix}/refund`, r.read, async (req, reply) => {
      try {
        const { quarter } = RefundQuery.parse(req.query);
        const actor = await r.actor(req, 'read');
        const view = await getRefund(db, actor, quarter);
        // ART-A5: the ADM window of the quarter, and the end of the delegation used, if any.
        const grant = actor.grantId
          ? await db.accessGrant.findUnique({
              where: { id: actor.grantId },
              select: { validUntil: true },
            })
          : null;
        return reply.send(
          ok({
            ...view,
            window: admWindow(view.quarter),
            delegationUntil: grant ? grant.validUntil.toISOString() : null,
          }),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/refund/export`, r.export, async (req, reply) => {
      try {
        const { quarter, format } = RefundExportQuery.parse(req.query);
        const actor = await r.actor(req, 'export');
        const file = await exportRefund(db, actor, quarter, format);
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
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // --- ART-A4a: km per quadro and the declaration ------------------------------------------

    app.put(`${r.prefix}/refund/km`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const body = KmQuadriInput.parse(req.body);
        return reply.send(ok(await saveKmQuadri(db, actor, body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/declarations`, r.approve, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'approve');
        await requireExcise(db, actor.orgId);
        const body = ApproveInput.parse(req.body);
        const declaration = await approveDeclaration(db, actor, body, (file) =>
          archiveDeclaration(actor, file),
        );
        return reply.status(201).send(ok(declaration));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/declarations/:id`, r.read, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'read');
        return reply.send(ok(await getDeclaration(db, actor, idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/declarations/:id/export`, r.export, async (req, reply) => {
      try {
        const actor = await r.actor(req, 'export');
        // The declaration of another company is not found before the query is read.
        const query = FormatQuery.safeParse(req.query);
        const file = await exportDeclaration(
          db,
          actor,
          idOf(req),
          query.success ? query.data.format : null,
        );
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
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/declarations/:id/sent`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const body = SentInput.parse(req.body);
        return reply.send(ok(await markSent(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/declarations/:id/outcome`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const body = OutcomeInput.parse(req.body);
        return reply.send(ok(await recordOutcome(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/invoices/:id/file`, r.read, async (req, reply) => {
      try {
        const actor = await invoiceReader(req);
        const invoice = await getInvoice(db, actor, idOf(req));
        if (!invoice.documentId) {
          return reply.status(404).send(fail('EXCISE_NOT_FOUND', 'File non trovato'));
        }
        const file = await documents().download(actor.document, invoice.documentId);
        // An XML is saved, never opened by the browser (it may carry its own style sheet).
        const xml = invoice.format === 'XML';
        return reply
          .header('cache-control', 'no-store')
          .header('x-content-type-options', 'nosniff')
          .header(
            'content-disposition',
            `${xml ? 'attachment' : 'inline'}; filename="${file.fileName.replace(/[^\w.-]/g, '_')}"`,
          )
          .type(xml ? 'application/octet-stream' : 'application/pdf')
          .send(file.content);
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    // SPE F4: an invoice read from its XML, as a text to read next to its data.
    app.get(`${r.prefix}/invoices/:id/text`, r.read, async (req, reply) => {
      try {
        const actor = await invoiceReader(req);
        const view = await getInvoiceText(
          db,
          actor,
          idOf(req),
          async (documentId) => (await documents().download(actor.document, documentId)).content,
        );
        return reply.header('cache-control', 'no-store').send(ok(view));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/invoices/:id`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const body = HeaderBody.parse(req.body);
        return reply.send(
          ok(
            await updateInvoiceHeader(db, actor, idOf(req), {
              ...body,
              taxable: asText(body.taxable),
              vat: asText(body.vat),
              total: asText(body.total),
            }),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    const lineInput = (body: z.infer<typeof LineBody>) => ({
      ...body,
      liters: asText(body.liters),
      price: asText(body.price),
      amount: asText(body.amount),
    });

    app.post(`${r.prefix}/invoices/:id/lines`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const body = LineBody.parse(req.body);
        return reply
          .status(201)
          .send(ok(await addInvoiceLine(db, actor, idOf(req), lineInput(body))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/invoices/:id/lines/:lineId`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const { id, lineId } = LineParams.parse(req.params);
        const body = LineBody.parse(req.body);
        return reply.send(ok(await updateInvoiceLine(db, actor, id, lineId, lineInput(body))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/invoices/:id/lines/:lineId/exclude`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const { id, lineId } = LineParams.parse(req.params);
        const { reason } = ReasonBody.parse(req.body);
        return reply.send(ok(await setInvoiceLineExcluded(db, actor, id, lineId, reason)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/invoices/:id/checks`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const body = CheckBody.parse(req.body);
        return reply.send(ok(await acceptInvoiceCheck(db, actor, idOf(req), body)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/invoices/:id/validate`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        return reply.send(ok(await validateInvoice(db, actor, idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/invoices/:id/reopen`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        return reply.send(ok(await reopenInvoice(db, actor, idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.post(`${r.prefix}/invoices/:id/discard`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const { reason } = DiscardBody.parse(req.body);
        return reply.send(ok(await discardInvoice(db, actor, idOf(req), reason)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.put(`${r.prefix}/settings`, r.write, async (req, reply) => {
      try {
        const actor = await writer(req);
        const { cloudOcr } = SettingsBody.parse(req.body);
        return reply.send(ok(await setCloudOcr(db, actor, cloudOcr)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
  }

  done();
};
