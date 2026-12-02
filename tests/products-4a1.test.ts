/**
 * Fase 4A-1 (QD-02): the catalog of products. The platform fills and verifies it (by hand or
 * from a file); a company sees the verified products and its own, never verified; labels are
 * versions nobody changes; entries of the field book name a product with its name and
 * registration number of that day; what is written by hand or not verified is shown, not blocked.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import {
  commitProductImport,
  previewProductImport,
  productTemplateCsv,
} from '../src/core/field-book/products-import.js';
import {
  addCatalogLabel,
  cleanProduct,
  createCatalogProduct,
  updateCatalogProduct,
  verifyCatalogProducts,
} from '../src/core/field-book/products.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe('products written by people (Fase 4A-1)', () => {
  it('keeps a product in one form and refuses what is not one', () => {
    expect(
      cleanProduct({ name: '  Rame   35 ', registrationNumber: ' 12345 ', kind: 'FITOSANITARIO' }),
    ).toMatchObject({ name: 'Rame 35', registrationNumber: '12345', holder: null });
    expect(() => cleanProduct({ name: ' ', kind: 'CONCIME' })).toThrow('obbligatorio');
    expect(() =>
      cleanProduct({ name: 'X', registrationNumber: '12;45', kind: 'FITOSANITARIO' }),
    ).toThrow('Numero di registrazione');
    expect(productTemplateCsv()).toContain('Numero di registrazione;Nome commerciale');
  });
});

type Json = {
  data: Record<string, unknown> & Array<Record<string, unknown>>;
  error?: { code: string; message: string };
};

describe.runIf(Boolean(DATABASE_URL))('catalog of products of Fase 4A-1 with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  const reg = (n: number) => `T${run}-${n}`;
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', other: '', studio: '' };
  const people = {
    admin: '',
    member: '',
    stranger: '',
    consultant: '',
    platform: '',
  };
  const product = { verified: '', unverified: '', own: '', fertilizer: '' };
  let grantBook = '';
  let grantLand = '';

  const as = (who: Exclude<keyof typeof people, 'platform'>) => {
    const of = {
      admin: ['farm', 'ADMIN'],
      member: ['farm', 'MEMBER'],
      stranger: ['other', 'ADMIN'],
      consultant: ['studio', 'ADMIN'],
    } as const;
    const [o, role] = of[who];
    return authHeaders(org[o], people[who], role);
  };
  const call = async (
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    headers: Record<string, string>,
    payload?: object,
  ) => {
    const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
    return { status: res.statusCode, body: res.json<Json>() };
  };
  const csv = (lines: string[]) => ({
    fileName: `catalogo-${run}.csv`,
    content: Buffer.from(lines.join('\n'), 'utf8'),
  });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: `Azienda 4A ${run}`, module: 'agri' })).id;
    org.other = (await tenants.createTenant({ name: `Altra 4A ${run}`, module: 'agri' })).id;
    org.studio = (await tenants.createTenant({ name: `Studio 4A ${run}`, module: 'generic' })).id;
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@pr4a.local`, role })).id;
    people.admin = await user(org.farm, 'admin', 'ADMIN');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.stranger = await user(org.other, 'stranger', 'ADMIN');
    people.consultant = await user(org.studio, 'consultant', 'ADMIN');
    people.platform = await user(org.studio, 'platform', 'ADMIN');
    await prisma.tenant.updateMany({
      where: { id: { in: [org.farm, org.other] } },
      data: { enabledFeatures: ['field_book'] },
    });
    const grant = async (types: string[]) =>
      (
        await prisma.accessGrant.create({
          data: {
            grantorOrgId: org.farm,
            granteeType: 'USER',
            granteeUserId: people.consultant,
            scope: { types },
            operations: ['READ'],
            validUntil: new Date(Date.now() + 60 * 86_400_000),
          },
        })
      ).id;
    grantBook = await grant(['sector:field_book']);
    grantLand = await grant(['land']);
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3033',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-products-4a1',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      ...TEST_AUTH_ENV,
    });
    const service = new PracticeApplicationService(prisma);
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    app = buildServer(cfg, createLogger(cfg), {
      principals: testPrincipals(prisma),
      prisma,
      practiceService: service,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService: service }),
      contextService: new ContextService(service),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  it('lets only the platform verify, and asks again after any change', async () => {
    const actor = { userId: people.platform };
    product.verified = (
      await createCatalogProduct(prisma, actor, {
        name: `Rame ${run}`,
        registrationNumber: reg(1),
        kind: 'FITOSANITARIO',
      })
    ).id;
    product.unverified = (
      await createCatalogProduct(prisma, actor, {
        name: `Zolfo ${run}`,
        registrationNumber: reg(2),
        kind: 'FITOSANITARIO',
      })
    ).id;
    product.fertilizer = (
      await createCatalogProduct(prisma, actor, {
        name: `Letame ${run}`,
        registrationNumber: reg(3),
        kind: 'CONCIME',
      })
    ).id;
    await expect(
      createCatalogProduct(prisma, actor, {
        name: 'Doppione',
        registrationNumber: reg(1).toLowerCase(),
        kind: 'FITOSANITARIO',
      }),
    ).rejects.toThrow('numero di registrazione');
    expect(
      (await verifyCatalogProducts(prisma, actor, [product.verified, product.fertilizer])).verified,
    ).toBe(2);
    const read = () => prisma.plantProduct.findUniqueOrThrow({ where: { id: product.verified } });
    expect(await read()).toMatchObject({ verification: 'VERIFIED', verifiedBy: people.platform });

    // A new label must be checked again.
    expect(
      (
        await addCatalogLabel(prisma, actor, product.verified, {
          validFrom: '2026-01-15',
          source: 'Decreto di prova',
        })
      ).version,
    ).toBe(1);
    expect((await read()).verification).toBe('UNVERIFIED');
    await verifyCatalogProducts(prisma, actor, [product.verified]);
    await updateCatalogProduct(prisma, actor, product.verified, {
      name: `Rame ${run}`,
      registrationNumber: reg(1),
      holder: 'Titolare corretto',
      kind: 'FITOSANITARIO',
    });
    expect((await read()).verification).toBe('UNVERIFIED');
    await verifyCatalogProducts(prisma, actor, [product.verified]);

    const [{ app: appRole }] = await prisma.$queryRaw<Array<{ app: boolean }>>`
      SELECT NOT has_table_privilege(current_user, 'plant_product_label', 'UPDATE') AS app`;
    await expect(
      prisma.$executeRaw`UPDATE plant_product_label SET source = 'x' WHERE product_id = ${product.verified}::uuid`,
    ).rejects.toThrow(appRole ? /permission denied/ : /updates are not allowed/);
    const actions = await prisma.platformAuditLog.findMany({
      where: { actorUserId: people.platform },
      select: { action: true },
    });
    expect(new Set(actions.map((a) => a.action))).toEqual(
      new Set([
        'PLANT_PRODUCT_CREATED',
        'PLANT_PRODUCTS_VERIFIED',
        'PLANT_PRODUCT_LABEL_ADDED',
        'PLANT_PRODUCT_UPDATED',
      ]),
    );
  });

  it('imports a file: preview first, no doubles, changes to verify again', async () => {
    const header =
      'Numero di registrazione;Nome commerciale;Titolare;Formulazione;Sostanze attive;Tipo;Etichetta valida dal;Fonte dell’etichetta';
    const file = csv([
      header,
      `${reg(10)};Nuovo A ${run};Tit;WG;Rame;fitosanitario;2026-02-01;Decreto A`,
      `${reg(10)};Ripetuto ${run};Tit;WG;Rame;fitosanitario;;`,
      `${reg(11)};Nuovo B ${run};;;;concime;;`,
      `;Senza numero ${run};;;;fitosanitario;;`,
      `${reg(12)};Tipo sbagliato;;;;erbicida;;`,
      `${reg(13)};Data sbagliata;;;;altro;15/02/2026;Fonte`,
    ]);
    const preview = await previewProductImport(prisma, file);
    expect(preview.rows.map((r) => r.status)).toEqual([
      'NEW',
      'REPEATED',
      'NEW',
      'ERROR',
      'ERROR',
      'ERROR',
    ]);
    expect(await prisma.plantProduct.count({ where: { registrationNumber: reg(10) } })).toBe(0);
    const done = await commitProductImport(prisma, { userId: people.platform }, file);
    expect(done.counts).toMatchObject({ NEW: 2, ERROR: 3 });
    const a = await prisma.plantProduct.findFirstOrThrow({
      where: { registrationNumber: reg(10) },
      include: { labels: true },
    });
    expect(a).toMatchObject({ verification: 'UNVERIFIED', orgId: null, kind: 'FITOSANITARIO' });
    expect(a.labels.map((l) => l.source)).toEqual(['Decreto A']);

    await verifyCatalogProducts(prisma, { userId: people.platform }, [a.id]);
    const same = await previewProductImport(
      prisma,
      csv([header, file.content.toString().split('\n')[1]]),
    );
    expect(same.rows[0].status).toBe('UNCHANGED');
    const changed = csv([
      header,
      `${reg(10)};Nuovo A ${run};Altro titolare;WG;Rame;fitosanitario;2026-03-01;Decreto A2`,
    ]);
    expect(
      (await commitProductImport(prisma, { userId: people.platform }, changed)).rows[0],
    ).toMatchObject({
      status: 'UPDATE',
      label: true,
    });
    const after = await prisma.plantProduct.findFirstOrThrow({
      where: { registrationNumber: reg(10) },
      include: { labels: { orderBy: { version: 'asc' } } },
    });
    expect(after).toMatchObject({ holder: 'Altro titolare', verification: 'UNVERIFIED' });
    expect(after.labels.map((l) => l.version)).toEqual([1, 2]);
  });

  it('shows a company the verified catalog and its own products only', async () => {
    const created = await call('POST', '/products', as('admin'), {
      name: `Macerato di ortica ${run}`,
      kind: 'ALTRO',
    });
    expect(created.status).toBe(201);
    product.own = created.body.data.id as string;
    await call('POST', '/products', as('stranger'), { name: `Altrui ${run}`, kind: 'ALTRO' });
    expect(
      (await call('POST', '/products', as('member'), { name: 'X', kind: 'ALTRO' })).status,
    ).toBe(403);

    const list = (await call('GET', `/products?search=${run}`, as('member'))).body.data;
    const names = (list.items as Array<{ name: string; scope: string; verification: string }>).map(
      (p) => `${p.name}|${p.scope}|${p.verification}`,
    );
    expect(names.sort()).toEqual(
      [
        `Letame ${run}|catalog|VERIFIED`,
        `Macerato di ortica ${run}|company|UNVERIFIED`,
        `Rame ${run}|catalog|VERIFIED`,
      ].sort(),
    );
    const choices = (
      await call('GET', `/products/choices?q=${run}&kinds=FITOSANITARIO,ALTRO`, as('member'))
    ).body.data as unknown as Array<{ name: string; own: boolean }>;
    expect(choices.map((c) => c.name).sort()).toEqual(
      [`Macerato di ortica ${run}`, `Rame ${run}`].sort(),
    );
    expect((await call('GET', `/products/${product.own}`, as('stranger'))).status).toBe(404);
    expect((await call('GET', `/products/${product.unverified}`, as('admin'))).status).toBe(404);
    const label = await call('POST', `/products/${product.own}/labels`, as('admin'), {
      source: 'Scheda del fornitore',
    });
    expect(label.body.data).toEqual({ version: 1 });

    expect(
      (await call('GET', `/grants/${grantBook}/products?search=${run}`, as('consultant'))).status,
    ).toBe(200);
    expect(
      (await call('GET', `/grants/${grantLand}/products?search=${run}`, as('consultant'))).status,
    ).toBe(403);
    await prisma.tenant.update({ where: { id: org.other }, data: { enabledFeatures: [] } });
    expect((await call('GET', '/products', as('stranger'))).body.error?.code).toBe(
      'FIELD_BOOK_OFF',
    );
  });

  it('writes the product of the catalog in the entry, and shows what is not identified', async () => {
    await prisma.tenant.update({
      where: { id: org.farm },
      data: { enabledFeatures: ['field_book', 'land'] },
    });
    const entry = (kind: string, data: object) =>
      call('POST', '/sector/field_book/records', as('admin'), { kind, data });
    const base = { date: '2026-11-10', plot: 'Vigna', crop: 'Vite' };
    const linked = await entry('treatment', {
      ...base,
      product: 'scritto male',
      productId: product.verified,
      productRegistration: 'FALSO',
    });
    expect(linked.status).toBe(201);
    expect(linked.body.data.data).toMatchObject({
      product: `Rame ${run}`,
      productId: product.verified,
      productRegistration: reg(1),
    });
    const wrongKind = await entry('treatment', {
      ...base,
      product: 'x',
      productId: product.fertilizer,
    });
    expect(wrongKind.body.error?.message).toContain('Prodotto non trovato');
    const foreign = await prisma.plantProduct.findFirstOrThrow({
      where: { name: `Altrui ${run}` },
    });
    expect(
      (await entry('treatment', { ...base, product: 'x', productId: foreign.id })).status,
    ).toBe(400);
    expect(
      (await entry('fertilization', { ...base, product: 'x', productId: product.fertilizer }))
        .status,
    ).toBe(201);
    await entry('treatment', { ...base, product: 'Scritto a mano' });
    await entry('treatment', { ...base, product: 'x', productId: product.own });

    const checks = (await call('GET', '/land/anomalies', as('admin'))).body.data.filter((a) =>
      String(a.kind).startsWith('FIELD_BOOK_PRODUCT'),
    );
    expect(checks.map((c) => [c.kind, c.product]).sort()).toEqual(
      [
        ['FIELD_BOOK_PRODUCT_UNKNOWN', 'Scritto a mano'],
        ['FIELD_BOOK_PRODUCT_UNVERIFIED', `Macerato di ortica ${run}`],
      ].sort(),
    );
  });
});
