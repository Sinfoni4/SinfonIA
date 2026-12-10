/**
 * Fase 7D-1 (AGR-04): the cellar. The cellars with their codes, the vessels (retired, never
 * deleted), the products, the opening stock recorded once (only voided with a reason) and the
 * delegation «Cantina» for a CAA or a consultant.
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

import type { WineryOverview } from '../src/core/winery/winery.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

describe.runIf(Boolean(DATABASE_URL))('the cellar (Fase 7D-1)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', caa: '', plain: '', craft: '' };
  const people = { farm: '', member: '', caa: '', plain: '', craft: '' };
  const ids = { winery: '', vessel: '', small: '', wine: '', grapes: '', opening: '' };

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
  const overview = async () => data<WineryOverview>(await farm('GET', '/winery'));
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
      (await users.createUser(orgId, { email: `${name}-${run}@winery7d1.local`, role })).id;
    org.farm = await tenant('Azienda vitivinicola (dato di prova)', 'agri', ['winery']);
    org.plain = await tenant('Azienda senza cantina', 'agri', []);
    org.craft = await tenant('Laboratorio artigiano', 'artisan', []);
    org.caa = await tenant('CAA cantina', 'generic', []);
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    people.farm = await user(org.farm, 'farm');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.caa = await user(org.caa, 'caa');
    people.plain = await user(org.plain, 'plain');
    people.craft = await user(org.craft, 'craft');

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3044',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-winery-7d1',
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

  it('opens only where the function is on, and a member only reads', async () => {
    const off = await call('GET', '/winery', org.plain, people.plain);
    expect(off.status).toBe(403);
    expect(off.body.error?.code).toBe('WINERY_FEATURE_OFF');
    // The function is only for farms: an artisan cannot have it on.
    await expect(
      prisma.tenant.update({ where: { id: org.craft }, data: { enabledFeatures: ['winery'] } }),
    ).resolves.toBeTruthy();
    const craft = await call('GET', '/winery', org.craft, people.craft);
    expect(craft.status).toBe(403);

    const first = await overview();
    expect(first.wineries).toEqual([]);
    expect(first.limits).toContain('SIAN');
    expect(first.access.canManage).toBe(true);
    const member = await call('GET', '/winery', org.farm, people.member, undefined, 'MEMBER');
    expect(member.status).toBe(200);
    expect(data<WineryOverview>(member).access.canManage).toBe(false);
    const write = await call(
      'POST',
      '/winery/wineries',
      org.farm,
      people.member,
      { name: 'Cantina del socio' },
      'MEMBER',
    );
    expect(write.status).toBe(403);
  });

  it('keeps the cellars with their codes and warns of what is missing', async () => {
    const future = await farm('POST', '/winery/wineries', {
      name: 'Cantina',
      registerStartOn: iso(Date.now() + 3 * DAY),
    });
    expect(future.status).toBe(400);
    const created = await farm('POST', '/winery/wineries', {
      name: 'Cantina di Borgo (dato di prova)',
      municipality: 'Cormons',
      province: 'go',
    });
    expect(created.status).toBe(201);
    ids.winery = data<{ id: string }>(created).id;
    let w = (await overview()).wineries[0];
    expect(w.province).toBe('GO');
    expect(w.warnings.join(' ')).toContain('codice della cantina');
    expect(w.warnings.join(' ')).toContain('inizio del registro');

    const updated = await farm('PUT', `/winery/wineries/${ids.winery}`, {
      name: 'Cantina di Borgo (dato di prova)',
      municipality: 'Cormons',
      province: 'GO',
      icqrfCode: 'GO/123',
      registerStartOn: '2026-08-01',
    });
    expect(updated.status).toBe(200);
    w = (await overview()).wineries[0]!;
    expect(w.icqrfCode).toBe('GO/123');
    expect(w.registerStartOn).toBe('2026-08-01');
    expect(w.warnings).toEqual([]);
  });

  it('keeps the vessels with a code unique in the cellar, retired with a reason', async () => {
    const tank = await farm('POST', `/winery/wineries/${ids.winery}/vessels`, {
      code: 'V1',
      kind: 'TANK',
      material: 'Acciaio inox',
      capacityLiters: '5000,50',
    });
    expect(tank.status).toBe(201);
    ids.vessel = data<{ id: string }>(tank).id;
    const twice = await farm('POST', `/winery/wineries/${ids.winery}/vessels`, {
      code: 'V1',
      kind: 'BARREL',
      capacityLiters: 1000,
    });
    expect(twice.status).toBe(409);
    const zero = await farm('POST', `/winery/wineries/${ids.winery}/vessels`, {
      code: 'V0',
      kind: 'BARREL',
      capacityLiters: 0,
    });
    expect(zero.status).toBe(400);
    const small = await farm('POST', `/winery/wineries/${ids.winery}/vessels`, {
      code: 'B1',
      kind: 'BARRIQUE',
      capacityLiters: 225,
    });
    ids.small = data<{ id: string }>(small).id;
    const vessels = (await overview()).wineries[0].vessels;
    expect(vessels.map((v) => [v.code, v.capacityLiters])).toEqual([
      ['B1', '225.00'],
      ['V1', '5000.50'],
    ]);

    const noReason = await farm('POST', `/winery/vessels/${ids.small}/retire`, { reason: ' ' });
    expect(noReason.status).toBe(400);
    const retired = await farm('POST', `/winery/vessels/${ids.small}/retire`, {
      reason: 'Botte rotta',
    });
    expect(retired.status).toBe(200);
    const after = (await overview()).wineries[0].vessels.find((v) => v.id === ids.small)!;
    expect(after.retiredReason).toBe('Botte rotta');
    const change = await farm('PUT', `/winery/vessels/${ids.small}`, {
      code: 'B1',
      kind: 'BARRIQUE',
      capacityLiters: 300,
    });
    expect(change.status).toBe(409);
  });

  it('keeps the products: PDO and PGI wines need their denomination', async () => {
    const noName = await farm('POST', '/winery/products', {
      name: 'Collio Friulano',
      category: 'WINE_PDO',
    });
    expect(noName.status).toBe(400);
    const wine = await farm('POST', '/winery/products', {
      name: 'Friulano 2026 (dato di prova)',
      category: 'WINE_PDO',
      denomination: 'Collio',
      vintage: 2026,
      varieties: ['Friulano', 'Friulano', ' '],
      color: 'WHITE',
      organic: true,
    });
    expect(wine.status).toBe(201);
    ids.wine = data<{ id: string }>(wine).id;
    const grapes = await farm('POST', '/winery/products', {
      name: 'Uve Friulano',
      category: 'GRAPES',
      denomination: 'ignorata',
    });
    ids.grapes = data<{ id: string }>(grapes).id;
    const badYear = await farm('POST', '/winery/products', {
      name: 'Vino',
      category: 'WINE',
      vintage: 1800,
    });
    expect(badYear.status).toBe(400);
    const products = (await overview()).products;
    expect(products.find((p) => p.id === ids.wine)).toMatchObject({
      denomination: 'Collio',
      varieties: ['Friulano'],
      color: 'WHITE',
      organic: true,
    });
    expect(products.find((p) => p.id === ids.grapes)?.denomination).toBeNull();
  });

  it('records the opening stock once, warns over capacity, voids it with a reason', async () => {
    const grapes = await farm('POST', `/winery/wineries/${ids.winery}/opening-stocks`, {
      vesselId: ids.vessel,
      productId: ids.grapes,
      liters: 100,
      onDate: '2026-08-01',
    });
    expect(grapes.status).toBe(400);
    const retired = await farm('POST', `/winery/wineries/${ids.winery}/opening-stocks`, {
      vesselId: ids.small,
      productId: ids.wine,
      liters: 100,
      onDate: '2026-08-01',
    });
    expect(retired.status).toBe(409);
    const future = await farm('POST', `/winery/wineries/${ids.winery}/opening-stocks`, {
      vesselId: ids.vessel,
      productId: ids.wine,
      liters: 100,
      onDate: iso(Date.now() + 3 * DAY),
    });
    expect(future.status).toBe(400);

    const over = await farm('POST', `/winery/wineries/${ids.winery}/opening-stocks`, {
      vesselId: ids.vessel,
      productId: ids.wine,
      liters: '6000',
      onDate: '2026-08-02',
    });
    expect(over.status).toBe(201);
    const res = data<{ id: string; warnings: string[] }>(over);
    ids.opening = res.id;
    expect(res.warnings.join(' ')).toContain('capacità del vaso (5.000,50 L)');
    expect(res.warnings.join(' ')).toContain('inizio del registro');
    let w = (await overview()).wineries[0];
    const v1 = w.vessels.find((v) => v.id === ids.vessel)!;
    expect(v1.opening?.liters).toBe('6000.00');
    expect(v1.opening?.productName).toContain('Friulano');
    expect(v1.warnings.join(' ')).toContain('supera la capacità');
    expect(w.warnings.join(' ')).toContain('data diversa');

    const again = await farm('POST', `/winery/wineries/${ids.winery}/opening-stocks`, {
      vesselId: ids.vessel,
      productId: ids.wine,
      liters: 100,
      onDate: '2026-08-01',
    });
    expect(again.status).toBe(409);
    // A vessel with stock is not retired.
    const retire = await farm('POST', `/winery/vessels/${ids.vessel}/retire`, {
      reason: 'Vecchio',
    });
    expect(retire.status).toBe(409);

    // Never changed nor deleted.
    await expect(
      prisma.wineOpeningStock.update({ where: { id: ids.opening }, data: { liters: '10' } }),
    ).rejects.toThrow(/never changes|permission denied/);
    await expect(prisma.wineOpeningStock.delete({ where: { id: ids.opening } })).rejects.toThrow(
      /never deleted|permission denied/,
    );

    const voided = await farm('POST', `/winery/opening-stocks/${ids.opening}/void`, {
      reason: 'Litri sbagliati',
    });
    expect(voided.status).toBe(200);
    const twice = await farm('POST', `/winery/opening-stocks/${ids.opening}/void`, {
      reason: 'Ancora',
    });
    expect(twice.status).toBe(409);
    const right = await farm('POST', `/winery/wineries/${ids.winery}/opening-stocks`, {
      vesselId: ids.vessel,
      productId: ids.wine,
      liters: '4200,5',
      onDate: '2026-08-01',
    });
    expect(right.status).toBe(201);
    expect(data<{ warnings: string[] }>(right).warnings).toEqual([]);
    const packaged = await farm('POST', `/winery/wineries/${ids.winery}/opening-stocks`, {
      productId: ids.wine,
      liters: 750,
      onDate: '2026-08-01',
    });
    expect(packaged.status).toBe(201);
    w = (await overview()).wineries[0]!;
    expect(w.vessels.find((v) => v.id === ids.vessel)?.opening?.liters).toBe('4200.50');
    expect(w.packaged.map((s) => s.liters)).toEqual(['750.00']);
    expect(w.voided.map((s) => s.voidReason)).toEqual(['Litri sbagliati']);
    expect(w.warnings).toEqual([]);

    const events = await prisma.auditLog.count({
      where: { tenantId: org.farm, eventType: { startsWith: 'winery.opening_stock' } },
    });
    expect(events).toBe(4);
  });

  it('opens the cellar to a delegation that covers it: READ reads, UPDATE writes', async () => {
    const other = await delegation(['food_safety'], ['READ', 'UPDATE']);
    const notCovered = await call('GET', `/grants/${other}/winery`, org.caa, people.caa);
    expect(notCovered.status).toBe(403);
    expect(notCovered.body.error?.code).toBe('WINERY_NOT_DELEGATED');

    const reader = await delegation(['winery'], ['READ']);
    const read = await call('GET', `/grants/${reader}/winery`, org.caa, people.caa);
    expect(read.status).toBe(200);
    expect(data<WineryOverview>(read).access.canManage).toBe(false);
    const denied = await call('POST', `/grants/${reader}/winery/products`, org.caa, people.caa, {
      name: 'Merlot',
      category: 'WINE',
    });
    expect(denied.status).toBe(403);

    const writer = await delegation(['winery'], ['READ', 'UPDATE']);
    const product = await call('POST', `/grants/${writer}/winery/products`, org.caa, people.caa, {
      name: 'Merlot 2026 (dato di prova)',
      category: 'WINE',
    });
    expect(product.status).toBe(201);
    const stock = await call(
      'POST',
      `/grants/${writer}/winery/wineries/${ids.winery}/opening-stocks`,
      org.caa,
      people.caa,
      { productId: data<{ id: string }>(product).id, liters: 100, onDate: '2026-08-01' },
    );
    expect(stock.status).toBe(201);
    const packaged = (await overview()).wineries[0].packaged;
    expect(packaged.find((s) => s.liters === '100.00')?.viaDelegation).toBe(true);

    // Another company's cellar is not reached by id.
    const foreign = await call(
      'POST',
      `/winery/wineries/${ids.winery}/vessels`,
      org.plain,
      people.plain,
      { code: 'X', kind: 'TANK', capacityLiters: 10 },
    );
    expect(foreign.status).toBe(403);
  });

  it('gives a delegation «Cantina» only where the function is foreseen', async () => {
    const issued = await call('POST', '/grants', org.farm, people.farm, {
      grantee: { orgId: org.caa },
      operations: ['READ'],
      validUntil: iso(Date.now() + 30 * DAY),
      winery: true,
    });
    expect(issued.status, JSON.stringify(issued.body)).toBe(201);
    const id = data<{ id: string }>(issued).id;
    const mine = data<Array<{ id: string; winery: boolean }>>(await farm('GET', '/grants/issued'));
    expect(mine.find((g) => g.id === id)?.winery).toBe(true);
    const received = data<Array<{ id: string; winery: boolean }>>(
      await call('GET', '/grants/received', org.caa, people.caa),
    );
    expect(received.find((g) => g.id === id)?.winery).toBe(true);
    const craft = await call('POST', '/grants', org.craft, people.craft, {
      grantee: { orgId: org.caa },
      operations: ['READ'],
      validUntil: iso(Date.now() + 30 * DAY),
      winery: true,
    });
    expect(craft.status).toBe(400);
    expect(craft.body.error?.message).toMatch(/cantina/);
  });
});
