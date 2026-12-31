import { z } from 'zod';

import { PermissionDeniedError } from '../../../core/authz/authorization.service.js';
import {
  auditDelegatedUse,
  DelegationError,
  resolveDelegatedAccess,
} from '../../../core/delegation/delegation.service.js';
import {
  commitOfficialImport,
  MAX_OFFICIAL_BYTES,
  previewOfficialImport,
} from '../../../core/field-book/official-catalog.js';
import {
  commitProductImport,
  previewProductImport,
  productTemplateCsv,
} from '../../../core/field-book/products-import.js';
import {
  addCatalogLabel,
  addOwnLabel,
  archiveCatalogProduct,
  archiveOwnProduct,
  createCatalogProduct,
  createOwnProduct,
  getCatalogProduct,
  getCompanyProduct,
  listCatalog,
  listCompanyProducts,
  PRODUCT_KINDS,
  ProductError,
  productChoices,
  updateCatalogProduct,
  updateOwnProduct,
  verifyCatalogProducts,
  type CompanyActor,
} from '../../../core/field-book/products.js';
import { requirePermission, requirePlatform } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import type { PlantProductKind, PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

export type ProductRoutesDeps = { prisma: PrismaClient };

const FIELD_BOOK = 'field_book';
const KIND = z.enum(PRODUCT_KINDS as [PlantProductKind, ...PlantProductKind[]]);
const IdParams = z.object({ id: z.string().uuid() });
const GrantParams = z.object({ grantId: z.string().uuid() });
const GrantIdParams = z.object({ grantId: z.string().uuid(), id: z.string().uuid() });
const ListQuery = z.object({
  search: z.string().max(100).optional(),
  kind: KIND.optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
});
const CompanyQuery = ListQuery.extend({
  all: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});
const ChoicesQuery = z.object({
  q: z.string().max(100).optional(),
  kinds: z
    .string()
    .max(100)
    .optional()
    .transform((v) => (v ? v.split(',').filter(Boolean) : []))
    .pipe(z.array(KIND)),
});
const CatalogQuery = ListQuery.extend({
  verification: z.enum(['VERIFIED', 'UNVERIFIED']).optional(),
  archived: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});
const ProductBody = z
  .object({
    registrationNumber: z.string().max(100).nullable().optional(),
    name: z.string().max(300),
    holder: z.string().max(300).nullable().optional(),
    formulation: z.string().max(200).nullable().optional(),
    activeSubstances: z.string().max(1000).nullable().optional(),
    kind: KIND,
    source: z.string().max(500).nullable().optional(),
  })
  .strict();
/** SPE F8a: a new product of the company may come from the photo of its label. */
const NewProductBody = ProductBody.extend({ perceptionDraftId: z.string().uuid().optional() });
const LabelBody = z
  .object({
    validFrom: z.string().max(10).nullable().optional(),
    source: z.string().max(500),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();
const VerifyBody = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }).strict();
const ImportBody = z
  .object({
    fileName: z.string().min(1).max(200),
    contentBase64: z.string().max(8 * 1024 * 1024),
    confirm: z.boolean().optional(),
  })
  .strict();
const IMPORT_BODY_LIMIT = 8 * 1024 * 1024;
/** SPE F6b: the file of the Ministry in base64, with the rest of the body. */
const OFFICIAL_BODY_LIMIT = Math.ceil((MAX_OFFICIAL_BYTES * 4) / 3) + 64 * 1024;
const OfficialBody = ImportBody.extend({ contentBase64: z.string().max(OFFICIAL_BODY_LIMIT) });

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

/**
 * Fase 4A-1: the products of the field book.
 *
 * - A company (`/products`): the verified catalog and its own products, with the field book on
 *   (dashboard or Mini App). Reading with `field_book.read`; adding its own products with
 *   `field_book.manage` for the whole organization.
 * - Through a delegation that covers the field book (`/grants/:grantId/products`): reading, to
 *   choose a product when writing an entry for the company.
 * - The platform (`/platform/products`): the catalog, its import and its verification.
 */
export const productRoutes: FastifyPluginCallback<ProductRoutesDeps> = (app, deps, done) => {
  const fieldBookOn = async (orgId: string) => {
    const tenant = await deps.prisma.tenant.findUnique({
      where: { id: orgId },
      select: { enabledFeatures: true, miniAppFeatures: true },
    });
    if (
      !tenant?.enabledFeatures.includes(FIELD_BOOK) &&
      !tenant?.miniAppFeatures.includes(FIELD_BOOK)
    ) {
      throw new ProductError(
        'Il «Quaderno di campagna» non è attivo per questa azienda',
        403,
        'FIELD_BOOK_OFF',
      );
    }
  };
  const own = async (req: FastifyRequest, write: boolean): Promise<CompanyActor> => {
    const grant = requirePermission(req, write ? 'field_book.manage' : 'field_book.read');
    // The products belong to the whole company: adding one needs the organization-wide scope.
    if (write && grant.scope !== 'tenant') throw new PermissionDeniedError('field_book.manage');
    await fieldBookOn(grant.principal.tenantId);
    return { orgId: grant.principal.tenantId, userId: grant.principal.userId };
  };
  const delegated = async (req: FastifyRequest): Promise<CompanyActor> => {
    const { grantId } = GrantParams.parse(req.params);
    const grant = requirePermission(req, 'grant.use');
    const access = await resolveDelegatedAccess(deps.prisma, {
      grantId,
      userId: grant.principal.userId,
      currentOrgId: grant.principal.tenantId,
      operation: 'READ',
    });
    if (!access.registers.includes(FIELD_BOOK)) {
      throw new DelegationError(
        'Il quaderno di campagna non è compreso nella delega',
        403,
        'FIELD_BOOK_NOT_DELEGATED',
      );
    }
    await fieldBookOn(access.grantorOrgId);
    await auditDelegatedUse(deps.prisma, access, grant.principal.userId, 'products');
    return {
      orgId: access.grantorOrgId,
      userId: grant.principal.userId,
      actorOrgId: grant.principal.tenantId,
    };
  };

  const readers: Array<{
    prefix: string;
    config: { permission: 'field_book.read' | 'grant.use' };
    ctx: (req: FastifyRequest) => Promise<CompanyActor>;
    idOf: (req: FastifyRequest) => string;
  }> = [
    {
      prefix: '/products',
      config: { permission: 'field_book.read' },
      ctx: (req) => own(req, false),
      idOf: (req) => IdParams.parse(req.params).id,
    },
    {
      prefix: '/grants/:grantId/products',
      config: { permission: 'grant.use' },
      ctx: delegated,
      idOf: (req) => GrantIdParams.parse(req.params).id,
    },
  ];

  for (const r of readers) {
    app.get(r.prefix, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req);
        return reply.send(
          ok(await listCompanyProducts(deps.prisma, c.orgId, CompanyQuery.parse(req.query))),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/choices`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req);
        const q = ChoicesQuery.parse(req.query);
        return reply.send(ok(await productChoices(deps.prisma, c.orgId, q)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });

    app.get(`${r.prefix}/:id`, { config: r.config }, async (req, reply) => {
      try {
        const c = await r.ctx(req);
        return reply.send(ok(await getCompanyProduct(deps.prisma, c.orgId, r.idOf(req))));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    });
  }

  const manage = { config: { permission: 'field_book.manage' as const } };

  app.post('/products', manage, async (req, reply) => {
    try {
      const c = await own(req, true);
      const { perceptionDraftId, ...body } = NewProductBody.parse(req.body);
      return reply
        .status(201)
        .send(ok(await createOwnProduct(deps.prisma, c, body, perceptionDraftId)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.patch('/products/:id', manage, async (req, reply) => {
    try {
      const c = await own(req, true);
      const { id } = IdParams.parse(req.params);
      return reply.send(
        ok(await updateOwnProduct(deps.prisma, c, id, ProductBody.parse(req.body))),
      );
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/products/:id/archive', manage, async (req, reply) => {
    try {
      const c = await own(req, true);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await archiveOwnProduct(deps.prisma, c, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/products/:id/labels', manage, async (req, reply) => {
    try {
      const c = await own(req, true);
      const { id } = IdParams.parse(req.params);
      return reply
        .status(201)
        .send(ok(await addOwnLabel(deps.prisma, c, id, LabelBody.parse(req.body))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  done();
};

/**
 * Fase 4A-1: the catalog of the platform, from the console only (registered with the other routes
 * of the console, where it exists).
 */
export const platformProductRoutes: FastifyPluginCallback<ProductRoutesDeps> = (
  app,
  deps,
  done,
) => {
  // --- the platform ------------------------------------------------------------------------------
  const platform = { config: { permission: 'platform:shared' as const } };

  app.get('/platform/products', platform, async (req, reply) => {
    try {
      requirePlatform(req);
      return reply.send(ok(await listCatalog(deps.prisma, CatalogQuery.parse(req.query))));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/platform/products/template', platform, async (req, reply) => {
    try {
      requirePlatform(req);
      return reply.send(ok({ fileName: 'modello-prodotti.csv', csv: productTemplateCsv() }));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/platform/products/:id', platform, async (req, reply) => {
    try {
      requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await getCatalogProduct(deps.prisma, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/products', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const body = ProductBody.parse(req.body);
      return reply.status(201).send(ok(await createCatalogProduct(deps.prisma, { userId }, body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.patch('/platform/products/:id', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      const body = ProductBody.parse(req.body);
      return reply.send(ok(await updateCatalogProduct(deps.prisma, { userId }, id, body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/products/:id/archive', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await archiveCatalogProduct(deps.prisma, { userId }, id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/products/:id/labels', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { id } = IdParams.parse(req.params);
      const body = LabelBody.parse(req.body);
      return reply.status(201).send(ok(await addCatalogLabel(deps.prisma, { userId }, id, body)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post('/platform/products/verify', platform, async (req, reply) => {
    try {
      const { userId } = requirePlatform(req);
      const { ids } = VerifyBody.parse(req.body);
      return reply.send(ok(await verifyCatalogProducts(deps.prisma, { userId }, ids)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.post(
    '/platform/products/import',
    { ...platform, bodyLimit: IMPORT_BODY_LIMIT },
    async (req, reply) => {
      try {
        const { userId } = requirePlatform(req);
        const body = ImportBody.parse(req.body);
        const file = {
          fileName: body.fileName,
          content: Buffer.from(body.contentBase64, 'base64'),
        };
        return reply.send(
          ok(
            body.confirm
              ? await commitProductImport(deps.prisma, { userId }, file)
              : await previewProductImport(deps.prisma, file),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // SPE F6b: the open data of the Ministry of Health, first a preview and then the import.
  app.post(
    '/platform/products/import-official',
    { ...platform, bodyLimit: OFFICIAL_BODY_LIMIT },
    async (req, reply) => {
      try {
        const { userId } = requirePlatform(req);
        const body = OfficialBody.parse(req.body);
        const file = {
          fileName: body.fileName,
          content: Buffer.from(body.contentBase64, 'base64'),
        };
        return reply.send(
          ok(
            body.confirm
              ? await commitOfficialImport(deps.prisma, { userId }, file)
              : await previewOfficialImport(deps.prisma, file),
          ),
        );
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  done();
};
