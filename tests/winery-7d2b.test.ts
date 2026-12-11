/**
 * Fase 7D-2b (AGR-04): grapes in kilograms in a balance of their own, the vinification with the
 * yield and the threshold the person wrote, the bottling into the packaged stock with the HACCP lot
 * created only when asked; voiding a bottling leaves the lot.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { WineryLedgerView } from '../src/core/winery/winery-operations.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;

describe.runIf(Boolean(DATABASE_URL))('grapes, vinification and bottling (Fase 7D-2b)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', caa: '' };
  const people = { farm: '', member: '', caa: '' };
  const ids = {
    winery: '',
    a: '',
    b: '',
    grapes: '',
    must: '',
    bottles: '',
    plot: '',
    est: '',
    lot: '',
    bottling: '',
  };

  type Res = {
    status: number;
    body: { data?: unknown; error?: { code: string; message: string } };
  };
  const call = (
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    orgId: string,
    userId: string,
    body?: unknown,
    role: 'ADMIN' | 'MEMBER' = 'ADMIN',
  ): Promise<Res> =>
    app
      .inject({
        method,
        url,
        headers: authHeaders(orgId, userId, role),
        ...(body === undefined ? {} : { payload: body as object }),
      })
      .then((res) => ({ status: res.statusCode, body: res.json() }));
  const data = <T>(r: Res) => r.body.data as T;
  const farm = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) =>
    call(method, url, org.farm, people.farm, body);
  const ledger = async (query = '') =>
    data<WineryLedgerView>(await farm('GET', `/winery/wineries/${ids.winery}/ledger${query}`));
  const op = (body: object) => farm('POST', `/winery/wineries/${ids.winery}/operations`, body);
  const vessel = (v: WineryLedgerView, id: string) =>
    v.balances.vessels.find((x) => x.vesselId === id)!;
  const delegation = async (types: string[], operations: string[]) => {
    const g = await prisma.accessGrant.create({
      data: {
        grantorOrgId: org.farm,
        granteeType: 'ORGANIZATION',
        granteeOrgId: org.caa,
        scope: { types },
        operations: operations as never,
        validUntil: new Date(Date.now() + 30 * DAY),
      },
    });
    await prisma.accessGrantBeneficiary.create({
      data: { grantId: g.id, userId: people.caa, status: 'ACTIVE' },
    });
    return g.id;
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    const tenant = async (name: string, module: string, features: string[]) => {
      const id = (await tenants.createTenant({ name: `${name} ${run}`, module })).id;
      await prisma.tenant.update({ where: { id }, data: { enabledFeatures: features } });
      return id;
    };
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER' = 'ADMIN') =>
      (await users.createUser(orgId, { email: `${name}-${run}@winery7d2b.local`, role })).id;
    org.farm = await tenant('Azienda vitivinicola (dato di prova)', 'agri', [
      'winery',
      'land',
      'food_safety',
    ]);
    org.caa = await tenant('CAA cantina', 'generic', []);
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    people.farm = await user(org.farm, 'farm');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.caa = await user(org.caa, 'caa');

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3046',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-winery-7d2b',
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
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  it('records grapes in kilograms, from a plot, a written vineyard or a grower', async () => {
    ids.winery = data<{ id: string }>(
      await farm('POST', '/winery/wineries', {
        name: 'Cantina delle uve (dato di prova)',
        registerStartOn: '2026-08-01',
      }),
    ).id;
    const v = async (code: string, capacityLiters: string) =>
      data<{ id: string }>(
        await farm('POST', `/winery/wineries/${ids.winery}/vessels`, {
          code,
          kind: 'TANK',
          capacityLiters,
        }),
      ).id;
    ids.a = await v('A', '1000');
    ids.b = await v('B', '1000');
    const p = async (body: object) =>
      data<{ id: string }>(await farm('POST', '/winery/products', body)).id;
    ids.grapes = await p({ name: 'Uve Friulano (dato di prova)', category: 'GRAPES' });
    ids.must = await p({
      name: 'Mosto Friulano (dato di prova)',
      category: 'MUST',
      yieldThreshold: '70',
    });
    ids.bottles = await p({ name: 'Friulano in bottiglia (dato di prova)', category: 'WINE' });
    expect(
      (
        await farm('POST', '/winery/products', {
          name: 'Soglia sbagliata',
          category: 'MUST',
          yieldThreshold: '120',
        })
      ).status,
    ).toBe(400);
    ids.plot = (
      await prisma.fieldPlot.create({
        data: { orgId: org.farm, name: 'Vigna Ronchi (dato di prova)' },
      })
    ).id;

    const grapes = { kind: 'GRAPES_IN', occurredOn: '2026-09-05', grapesProductId: ids.grapes };
    // Grapes never go through the other operations.
    const wrong = await op({
      kind: 'PURCHASE_IN',
      occurredOn: '2026-09-05',
      vesselId: ids.a,
      productId: ids.grapes,
      liters: '10',
      counterpartyName: 'X',
      documentType: 'DDT',
      documentNumber: '1',
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error?.message).toMatch(/entrata delle uve/);
    expect((await op({ ...grapes, kg: '1000' })).status).toBe(400); // no origin
    expect((await op({ ...grapes, kg: '0', vineyard: 'Ronchi' })).status).toBe(400);
    expect(
      (await op({ ...grapes, grapesProductId: ids.must, kg: '10', vineyard: 'R' })).status,
    ).toBe(400);
    const own = await op({
      ...grapes,
      kg: '1000',
      fieldPlotId: ids.plot,
      grapeVariety: 'Friulano',
      sugarContent: '19,5 °Babo',
    });
    expect(own.status).toBe(201);
    expect(
      (await op({ ...grapes, kg: '500,50', vineyard: 'Vigna del vicino (dato di prova)' })).status,
    ).toBe(201);
    const grower = await op({
      ...grapes,
      occurredOn: '2026-09-06',
      kg: '500',
      counterpartyName: 'Conferitore Rossi (dato di prova)',
      counterpartyVat: '01234567890',
      documentType: 'DDT',
      documentNumber: 'C-12',
    });
    expect(grower.status).toBe(201);

    const view = await ledger();
    expect(view.balances.grapes).toEqual([
      { productId: ids.grapes, productName: 'Uve Friulano (dato di prova)', kg: '2000.50' },
    ]);
    expect(view.options.plots).toEqual([{ id: ids.plot, name: 'Vigna Ronchi (dato di prova)' }]);
    expect(view.options.establishments).toEqual([]);
    const first = view.operations.find((o) => o.number === 1)!;
    expect(first).toMatchObject({
      kind: 'GRAPES_IN',
      fieldPlotName: 'Vigna Ronchi (dato di prova)',
      grapeVariety: 'Friulano',
      sugarContent: '19,5 °Babo',
    });
    expect(first.movements).toEqual([
      expect.objectContaining({ direction: 'IN', vesselId: null, liters: '1000.00', unit: 'KG' }),
    ]);
  });

  it('vinifies kilograms into liters, with the yield and the threshold the person wrote', async () => {
    const vin = {
      kind: 'VINIFICATION',
      occurredOn: '2026-09-07',
      grapesProductId: ids.grapes,
      productId: ids.must,
      kg: '1000',
      targets: [
        { vesselId: ids.a, liters: '400' },
        { vesselId: ids.b, liters: '380' },
      ],
    };
    expect((await op({ ...vin, targets: [] })).status).toBe(400);
    expect(
      (
        await op({
          ...vin,
          targets: [
            { vesselId: ids.a, liters: '1' },
            { vesselId: ids.a, liters: '1' },
          ],
        })
      ).status,
    ).toBe(400);
    // 780 L from 10 quintals: 78 L/q, above the 70 written.
    const warned = await op(vin);
    expect(warned.status).toBe(409);
    expect(warned.body.error?.code).toBe('WINERY_OPERATION_WARNINGS');
    expect(warned.body.error?.message).toMatch(/Resa 78 L\/q oltre la soglia scritta di 70 L\/q/);
    expect((await op({ ...vin, acceptWarnings: true })).status).toBe(201);
    // More grapes than received: below zero.
    const over = await op({
      ...vin,
      occurredOn: '2026-09-08',
      kg: '1500',
      targets: [{ vesselId: ids.a, liters: '100' }],
    });
    expect(over.status).toBe(409);
    expect(over.body.error?.message).toMatch(
      /La giacenza delle uve Uve Friulano \(dato di prova\) va sotto zero \(-499,50 kg\)/,
    );

    const view = await ledger();
    expect(view.balances.grapes[0].kg).toBe('1000.50');
    expect(vessel(view, ids.a)).toMatchObject({ productId: ids.must, liters: '400.00' });
    expect(vessel(view, ids.b)).toMatchObject({ productId: ids.must, liters: '380.00' });
    const done = view.operations.find((o) => o.kind === 'VINIFICATION')!;
    expect(done.yieldPerQuintal).toBe('78.00');
    expect(done.acceptedWarnings[0]).toMatch(/Resa 78 L\/q/);
    const products = await prisma.wineProduct.findUniqueOrThrow({ where: { id: ids.must } });
    expect(products.yieldThreshold?.toString()).toBe('70');
  });

  it('bottles into the packaged stock and, when asked, creates the HACCP lot', async () => {
    const bottling = {
      kind: 'BOTTLING',
      occurredOn: '2026-10-01',
      vesselId: ids.a,
      productId: ids.bottles,
      liters: '300',
      containers: 400,
      containerLiters: '0,75',
      lotCode: 'L26-001',
    };
    expect((await op({ ...bottling, lotCode: '' })).status).toBe(400);
    expect((await op({ ...bottling, lotCode: '#1' })).status).toBe(400);
    expect((await op({ ...bottling, containers: 0 })).status).toBe(400);
    expect((await op({ ...bottling, containerLiters: '0' })).status).toBe(400);
    // 390 bottles of 0.75 make 292.50 L, not 300: more than 0.5% apart.
    const off = await op({ ...bottling, containers: 390 });
    expect(off.status).toBe(409);
    expect(off.body.error?.message).toMatch(/390 contenitori da 0,75 L fanno 292,50 L, non 300 L/);
    // An establishment that does not exist: nothing is saved.
    const lost = await op({ ...bottling, haccpEstablishmentId: randomUUID() });
    expect(lost.status).toBe(404);

    ids.est = data<{ id: string }>(
      await farm('POST', '/food-safety/establishments', {
        name: 'Cantina (dato di prova)',
        activities: ['PROCESSING'],
      }),
    ).id;
    expect((await ledger()).options.establishments).toEqual([
      { id: ids.est, name: 'Cantina (dato di prova)' },
    ]);
    const saved = await op({ ...bottling, haccpEstablishmentId: ids.est });
    expect(saved.status).toBe(201);
    ids.bottling = data<{ id: string }>(saved).id;
    const row = await prisma.wineOperation.findUniqueOrThrow({ where: { id: ids.bottling } });
    expect(row.foodLotId).not.toBeNull();
    ids.lot = row.foodLotId!;
    const lot = await prisma.foodLot.findUniqueOrThrow({ where: { id: ids.lot } });
    expect(lot).toMatchObject({
      code: 'L26-001',
      product: 'Friulano in bottiglia (dato di prova)',
      unit: 'L',
      state: 'ACTIVE',
      establishmentId: ids.est,
    });
    expect(lot.quantity.toString()).toBe('300');
    expect(lot.producedOn.toISOString().slice(0, 10)).toBe('2026-10-01');

    // The same code again: the HACCP refuses it and the cellar saves nothing.
    const again = await op({
      ...bottling,
      vesselId: ids.b,
      liters: '30',
      containers: 40,
      haccpEstablishmentId: ids.est,
    });
    expect(again.status).toBe(409);
    expect(again.body.error?.message).toMatch(/già un lotto con il codice «L26-001»/);
    // Without the lot, the same cellar code is fine.
    expect((await op({ ...bottling, vesselId: ids.b, liters: '30', containers: 40 })).status).toBe(
      201,
    );

    const view = await ledger();
    expect(vessel(view, ids.a).liters).toBe('100.00');
    expect(vessel(view, ids.b).liters).toBe('350.00');
    expect(view.balances.packaged).toEqual([
      {
        productId: ids.bottles,
        productName: 'Friulano in bottiglia (dato di prova)',
        liters: '330.00',
      },
    ]);
    const shown = view.operations.find((o) => o.id === ids.bottling)!;
    expect(shown).toMatchObject({
      containers: 400,
      containerLiters: '0.75',
      lotCode: 'L26-001',
      foodLotId: ids.lot,
    });
  });

  it('voids a bottling and leaves the HACCP lot, with a warning', async () => {
    const res = await farm('POST', `/winery/operations/${ids.bottling}/void`, {
      reason: 'Litri sbagliati (dato di prova)',
    });
    expect(res.status).toBe(200);
    expect(data<{ warnings: string[] }>(res).warnings).toContain(
      'Il lotto HACCP «L26-001» resta: gestiscilo nella pagina HACCP.',
    );
    expect((await prisma.foodLot.findUniqueOrThrow({ where: { id: ids.lot } })).state).toBe(
      'ACTIVE',
    );
    expect(vessel(await ledger(), ids.a).liters).toBe('400.00');
  });

  it('keeps the new fields frozen and the units in the movements', async () => {
    await expect(
      prisma.wineOperation.update({ where: { id: ids.bottling }, data: { lotCode: 'X' } }),
    ).rejects.toThrow(/never changes|permission denied/);
    await expect(
      prisma.wineOperation.update({ where: { id: ids.bottling }, data: { foodLotId: null } }),
    ).rejects.toThrow(/never changes|permission denied/);
    const kg = await prisma.wineMovement.findFirstOrThrow({
      where: { operation: { wineryId: ids.winery }, unit: 'KG' },
    });
    await expect(
      prisma.wineMovement.update({ where: { id: kg.id }, data: { unit: 'L' } }),
    ).rejects.toThrow(/never changes|permission denied/);
  });

  it('lets a delegate create the HACCP lot only when HACCP is delegated too', async () => {
    const wineOnly = await delegation(['winery'], ['READ', 'UPDATE']);
    const both = await delegation(['winery', 'food_safety'], ['READ', 'UPDATE']);
    const via = (grantId: string, body: object) =>
      call(
        'POST',
        `/grants/${grantId}/winery/wineries/${ids.winery}/operations`,
        org.caa,
        people.caa,
        body,
      );
    const view = async (grantId: string) =>
      data<WineryLedgerView>(
        await call(
          'GET',
          `/grants/${grantId}/winery/wineries/${ids.winery}/ledger`,
          org.caa,
          people.caa,
        ),
      );
    expect((await view(wineOnly)).options.establishments).toBeNull();
    expect((await view(both)).options.establishments).toHaveLength(1);
    const bottling = {
      kind: 'BOTTLING',
      occurredOn: '2026-10-02',
      vesselId: ids.a,
      productId: ids.bottles,
      liters: '75',
      containers: 100,
      containerLiters: '0.75',
      lotCode: 'L26-002',
      haccpEstablishmentId: ids.est,
    };
    const denied = await via(wineOnly, bottling);
    expect(denied.status).toBe(403);
    expect(denied.body.error?.message).toMatch(/gestisce l’HACCP/);
    expect((await via(both, bottling)).status).toBe(201);
    const lot = await prisma.foodLot.findFirstOrThrow({
      where: { orgId: org.farm, code: 'L26-002' },
    });
    expect(lot.actorOrgId).toBe(org.caa);
  });
});
