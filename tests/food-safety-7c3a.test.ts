/**
 * Fase 7C-3a (AGR-07): lots of a plant, what went into them and where they went, never changed
 * (voided with a reason), the traceability one step back and one step forward (also from a lot of
 * a supplier), the checks that never block, the readings of the points checked «a ogni lotto», and
 * the delegation «HACCP».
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

import type {
  LotDetail,
  LotSummary,
  SupplierTrace,
  TraceNode,
} from '../src/core/food-safety/food-lots.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

describe.runIf(Boolean(DATABASE_URL))('food lots and traceability (Fase 7C-3a)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', caa: '' };
  const people = { farm: '', member: '', caa: '' };
  const ids = {
    est: '',
    est2: '',
    batch: '',
    daily: '',
    flour: '',
    bread: '',
    crumbs: '',
    other: '',
  };

  type Res = {
    status: number;
    raw: Buffer;
    headers: Record<string, unknown>;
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
      .then((res) => {
        let parsed: Res['body'] = {};
        try {
          parsed = res.json();
        } catch {
          parsed = {};
        }
        return {
          status: res.statusCode,
          raw: res.rawPayload,
          headers: res.headers,
          body: parsed,
        };
      });
  const data = <T>(r: Res) => r.body.data as T;
  const farm = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) =>
    call(method, url, org.farm, people.farm, body);
  const member = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) =>
    call(method, url, org.farm, people.member, body, 'MEMBER');
  const delegation = async (operations: string[]) => {
    const g = await prisma.accessGrant.create({
      data: {
        grantorOrgId: org.farm,
        granteeType: 'ORGANIZATION',
        granteeOrgId: org.caa,
        scope: { types: ['food_safety'] },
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
    org.farm = (await tenants.createTenant({ name: `Forno lotti ${run}`, module: 'agri' })).id;
    await prisma.tenant.update({
      where: { id: org.farm },
      data: { enabledFeatures: ['food_safety'] },
    });
    org.caa = (await tenants.createTenant({ name: `CAA lotti 7C3A ${run}`, module: 'generic' })).id;
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER' = 'ADMIN') =>
      (await users.createUser(orgId, { email: `${name}-${run}@food7c3a.local`, role })).id;
    people.farm = await user(org.farm, 'farm');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.caa = await user(org.caa, 'caa');

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3041',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-food-7c3a',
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

    // A bakery with a point checked at every batch and a daily one, and a second plant.
    ids.est = data<{ id: string }>(
      await farm('POST', '/food-safety/establishments', {
        name: 'Forno (dato di prova)',
        activities: ['BAKERY'],
      }),
    ).id;
    ids.est2 = data<{ id: string }>(
      await farm('POST', '/food-safety/establishments', {
        name: 'Spaccio (dato di prova)',
        activities: ['DIRECT_SALE'],
      }),
    ).id;
    const batch = await farm('POST', '/food-safety/points', {
      establishmentId: ids.est,
      code: 'C1',
      name: 'Cottura a cuore (dato di prova)',
      kind: 'TEMPERATURE',
      ccp: true,
      minValue: '75',
      unit: '°C',
      frequency: 'BATCH',
      correctiveAction: 'Ricuocere e bloccare il lotto',
      assigneeId: people.member,
    });
    expect(batch.status, JSON.stringify(batch.body)).toBe(201);
    ids.batch = data<{ id: string }>(batch).id;
    ids.daily = data<{ id: string }>(
      await farm('POST', '/food-safety/points', {
        establishmentId: ids.est,
        code: 'T1',
        name: 'Cella (dato di prova)',
        kind: 'TEMPERATURE',
        maxValue: '4',
        unit: '°C',
        frequency: 'DAILY',
      }),
    ).id;
  });

  afterAll(async () => {
    await app?.close();
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });

  it('creates lots with a code unique in the company, and refuses what does not hold', async () => {
    const flour = await farm('POST', '/food-safety/lots', {
      establishmentId: ids.est,
      code: `F-${run}`,
      product: 'Impasto (dato di prova)',
      producedOn: today(),
      quantity: '100',
      unit: 'KG',
    });
    expect(flour.status, JSON.stringify(flour.body)).toBe(201);
    ids.flour = data<{ id: string }>(flour).id;
    const bread = await farm('POST', '/food-safety/lots', {
      establishmentId: ids.est,
      code: `P-${run}`,
      product: 'Pane (dato di prova)',
      producedOn: today(),
      quantity: '80,5',
      unit: 'KG',
      bestBefore: iso(Date.now() + 3 * DAY),
      bestBeforeKind: 'EXPIRY',
    });
    expect(bread.status, JSON.stringify(bread.body)).toBe(201);
    ids.bread = data<{ id: string }>(bread).id;

    const twice = await farm('POST', '/food-safety/lots', {
      establishmentId: ids.est,
      code: `p-${run}`,
      product: 'Altro',
      producedOn: today(),
      quantity: '1',
      unit: 'PIECES',
    });
    expect(twice.status).toBe(409);
    expect(twice.body.error?.code).toBe('FOOD_LOT_CODE_TAKEN');
    const future = await farm('POST', '/food-safety/lots', {
      establishmentId: ids.est,
      code: `X-${run}`,
      product: 'Altro',
      producedOn: iso(Date.now() + 3 * DAY),
      quantity: '1',
      unit: 'PIECES',
    });
    expect(future.status).toBe(400);
    const noKind = await farm('POST', '/food-safety/lots', {
      establishmentId: ids.est,
      code: `Y-${run}`,
      product: 'Altro',
      producedOn: today(),
      quantity: '1',
      unit: 'PIECES',
      bestBefore: iso(Date.now() + DAY),
    });
    expect(noKind.status).toBe(400);
    const zero = await farm('POST', '/food-safety/lots', {
      establishmentId: ids.est,
      code: `Z-${run}`,
      product: 'Altro',
      producedOn: today(),
      quantity: '0',
      unit: 'PIECES',
    });
    expect(zero.status).toBe(400);

    // A member does not write lots, but sees the list (to record a reading), without balances.
    const byMember = await member('POST', '/food-safety/lots', {
      establishmentId: ids.est,
      code: `M-${run}`,
      product: 'Altro',
      producedOn: today(),
      quantity: '1',
      unit: 'PIECES',
    });
    expect(byMember.status).toBe(403);
    const seen = data<LotSummary[]>(
      await member('GET', `/food-safety/lots?establishmentId=${ids.est}`),
    );
    expect(seen.map((l) => l.code).sort()).toEqual([`F-${run}`, `P-${run}`]);
    expect(seen.every((l) => l.left === null && l.warnings.length === 0)).toBe(true);
    expect((await member('GET', `/food-safety/lots/${ids.bread}`)).status).toBe(403);
  });

  it('records what went in and where it went, and warns without blocking', async () => {
    const supplier = await farm('POST', `/food-safety/lots/${ids.flour}/inputs`, {
      kind: 'SUPPLIER',
      supplierName: 'Molino (dato di prova)',
      supplierVat: '01234 567890',
      supplierLot: `M-${run}`,
      receivedOn: today(),
      quantity: '100',
      unit: 'KG',
    });
    expect(supplier.status, JSON.stringify(supplier.body)).toBe(201);
    const fromFlour = await farm('POST', `/food-safety/lots/${ids.bread}/inputs`, {
      kind: 'LOT',
      sourceLotId: ids.flour,
      receivedOn: today(),
      quantity: '60',
    });
    expect(fromFlour.status, JSON.stringify(fromFlour.body)).toBe(201);
    // A loop is refused: the bread already contains the flour.
    const loop = await farm('POST', `/food-safety/lots/${ids.flour}/inputs`, {
      kind: 'LOT',
      sourceLotId: ids.bread,
      receivedOn: today(),
      quantity: '1',
    });
    expect(loop.status).toBe(400);
    const self = await farm('POST', `/food-safety/lots/${ids.flour}/inputs`, {
      kind: 'LOT',
      sourceLotId: ids.flour,
      receivedOn: today(),
      quantity: '1',
    });
    expect(self.status).toBe(400);

    const shop = await farm('POST', `/food-safety/lots/${ids.bread}/outputs`, {
      kind: 'CUSTOMER',
      customerName: 'Bottega (dato di prova)',
      customerVat: '09876543210',
      shippedOn: today(),
      quantity: '50',
    });
    expect(shop.status, JSON.stringify(shop.body)).toBe(201);
    expect(data<{ warnings: string[] }>(shop).warnings).toEqual([]);
    // More out than produced: only a warning.
    const over = await farm('POST', `/food-safety/lots/${ids.bread}/outputs`, {
      kind: 'DIRECT_SALE',
      shippedOn: today(),
      quantity: '40',
    });
    expect(over.status, JSON.stringify(over.body)).toBe(201);
    expect(data<{ warnings: string[] }>(over).warnings.join(' ')).toMatch(
      /Uscito più del prodotto: 90 kg su 80.5 kg/,
    );

    const lot = data<LotDetail>(await farm('GET', `/food-safety/lots/${ids.bread}`));
    expect(lot.left).toBe('-9.5');
    expect(lot.inputs).toHaveLength(1);
    expect(lot.outputs.map((o) => o.kind)).toEqual(['CUSTOMER', 'DIRECT_SALE']);
    const flour = data<LotDetail>(await farm('GET', `/food-safety/lots/${ids.flour}`));
    expect(flour.usedInLots).toBe('60');
    expect(flour.left).toBe('40');
    expect(flour.inputs[0].supplierVat).toBe('01234567890');

    // The direct sale was a mistake: voided once, with its reason, and still visible.
    const overId = data<{ id: string }>(over).id;
    expect(
      (await farm('POST', `/food-safety/lot-outputs/${overId}/void`, { reason: 'x' })).status,
    ).toBe(400);
    expect(
      (
        await farm('POST', `/food-safety/lot-outputs/${overId}/void`, {
          reason: 'Registrata due volte',
        })
      ).status,
    ).toBe(200);
    expect(
      (await farm('POST', `/food-safety/lot-outputs/${overId}/void`, { reason: 'Di nuovo' }))
        .status,
    ).toBe(409);
    const after = data<LotDetail>(await farm('GET', `/food-safety/lots/${ids.bread}`));
    expect(after.left).toBe('30.5');
    expect(after.outputs.find((o) => o.id === overId)?.voided?.reason).toBe('Registrata due volte');
    expect(after.warnings.join(' ')).not.toMatch(/Uscito più/);

    // A lot with its inputs has no warning; the supplier and the customer are suggested.
    const lonely = data<LotSummary[]>(await farm('GET', `/food-safety/lots?q=F-${run}`));
    expect(lonely[0].warnings).toEqual([]);
    const partners = data<{
      suppliers: Array<{ name: string; vat: string | null }>;
      customers: unknown[];
    }>(await farm('GET', '/food-safety/lots/partners'));
    expect(partners.suppliers).toEqual([{ name: 'Molino (dato di prova)', vat: '01234567890' }]);
    expect(partners.customers).toHaveLength(1);
  });

  it('follows a lot one step back and one step forward, also from the lot of a supplier', async () => {
    const trace = data<TraceNode>(await farm('GET', `/food-safety/lots/${ids.flour}/trace`));
    expect(trace.from).toEqual([
      expect.objectContaining({ kind: 'SUPPLIER', supplierLot: `M-${run}` }),
    ]);
    const into = trace.to.find((t) => t.kind === 'LOT');
    expect(into && 'node' in into ? into.node.lot.code : null).toBe(`P-${run}`);
    // Each level carries the unit of its own lot.
    expect(trace.lot.unit).toBe('KG');
    expect(into && 'node' in into ? into.node.lot.unit : null).toBe('KG');
    const customers = into && 'node' in into ? into.node.to : [];
    expect(customers).toEqual([
      expect.objectContaining({ kind: 'CUSTOMER', customerName: 'Bottega (dato di prova)' }),
    ]);

    const recall = data<SupplierTrace>(
      await farm(
        'GET',
        `/food-safety/lots/supplier-trace?supplierLot=m-${run}&supplierVat=01234567890`,
      ),
    );
    expect(recall.matches).toHaveLength(1);
    expect(recall.matches[0].node.lot.code).toBe(`F-${run}`);
    const none = data<SupplierTrace>(
      await farm(
        'GET',
        `/food-safety/lots/supplier-trace?supplierLot=m-${run}&supplierVat=11111111111`,
      ),
    );
    expect(none.matches).toEqual([]);
    expect((await member('GET', `/food-safety/lots/${ids.flour}/trace`)).status).toBe(403);
  });

  it('asks the lot for a point checked at every batch, and proposes blocking it on a non-conformity', async () => {
    const noLot = await member('POST', '/food-safety/readings', {
      pointId: ids.batch,
      value: '80',
    });
    expect(noLot.status).toBe(400);
    const otherPlant = data<{ id: string }>(
      await farm('POST', '/food-safety/lots', {
        establishmentId: ids.est2,
        code: `S-${run}`,
        product: 'Altro (dato di prova)',
        producedOn: today(),
        quantity: '1',
        unit: 'PIECES',
      }),
    ).id;
    ids.other = otherPlant;
    const wrongPlant = await member('POST', '/food-safety/readings', {
      pointId: ids.batch,
      value: '80',
      lotId: otherPlant,
    });
    expect(wrongPlant.status).toBe(400);
    const notBatch = await farm('POST', '/food-safety/readings', {
      pointId: ids.daily,
      value: '3',
      lotId: ids.bread,
    });
    expect(notBatch.status).toBe(400);

    const ok = await member('POST', '/food-safety/readings', {
      pointId: ids.batch,
      value: '82',
      lotId: ids.bread,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(data<{ proposeBlock: boolean }>(ok).proposeBlock).toBe(false);
    const low = await member('POST', '/food-safety/readings', {
      pointId: ids.batch,
      value: '70',
      lotId: ids.bread,
    });
    expect(low.status, JSON.stringify(low.body)).toBe(201);
    const result = data<{
      nonConformity: { id: string } | null;
      lot: { code: string };
      proposeBlock: boolean;
    }>(low);
    expect(result.nonConformity).not.toBeNull();
    expect(result.proposeBlock).toBe(true);
    // Never blocked by itself.
    const still = data<LotDetail>(await farm('GET', `/food-safety/lots/${ids.bread}`));
    expect(still.state).toBe('ACTIVE');
    expect(still.readings).toHaveLength(2);
    expect(still.nonConformities).toHaveLength(1);
    expect(still.warnings.join(' ')).toMatch(/valuta se bloccarlo/);
    const nc = await prisma.foodNonConformity.findUniqueOrThrow({
      where: { id: result.nonConformity!.id },
    });
    expect(nc.lotId).toBe(ids.bread);
    expect(nc.description).toContain(`lotto P-${run}`);
  });

  it('blocks, releases and closes a lot with the reason; a blocked lot does not leave', async () => {
    expect(
      (await farm('POST', `/food-safety/lots/${ids.bread}/block`, { reason: '' })).status,
    ).toBe(400);
    const blocked = await farm('POST', `/food-safety/lots/${ids.bread}/block`, {
      reason: 'Cottura sotto il limite (dato di prova)',
    });
    expect(blocked.status, JSON.stringify(blocked.body)).toBe(200);
    const out = await farm('POST', `/food-safety/lots/${ids.bread}/outputs`, {
      kind: 'DIRECT_SALE',
      shippedOn: today(),
      quantity: '1',
    });
    expect(out.status).toBe(409);
    expect(out.body.error?.code).toBe('FOOD_LOT_BLOCKED');
    expect(
      (await farm('POST', `/food-safety/lots/${ids.bread}/block`, { reason: 'Ancora' })).status,
    ).toBe(409);
    expect(
      (
        await farm('POST', `/food-safety/lots/${ids.bread}/release`, {
          reason: 'Ricotto e verificato',
        })
      ).status,
    ).toBe(200);
    const fixed = await farm('PUT', `/food-safety/lots/${ids.bread}`, {
      code: `P-${run}`,
      product: 'Pane comune (dato di prova)',
      producedOn: today(),
      quantity: '80.5',
      unit: 'KG',
      bestBefore: iso(Date.now() + 3 * DAY),
      bestBeforeKind: 'EXPIRY',
      reason: 'Nome del prodotto',
    });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    expect(
      (await farm('POST', `/food-safety/lots/${ids.bread}/close`, { reason: 'Esaurito' })).status,
    ).toBe(200);
    const closed = await farm('POST', `/food-safety/lots/${ids.bread}/inputs`, {
      kind: 'SUPPLIER',
      supplierName: 'Altro',
      receivedOn: today(),
    });
    expect(closed.status).toBe(409);
    const lot = data<LotDetail>(await farm('GET', `/food-safety/lots/${ids.bread}`));
    expect(lot.events.map((e) => e.eventType)).toEqual([
      'CREATED',
      'BLOCKED',
      'RELEASED',
      'UPDATED',
      'CLOSED',
    ]);
    expect(lot.events[1].reason).toBe('Cottura sotto il limite (dato di prova)');
    // A reading on a closed lot is refused.
    const late = await member('POST', '/food-safety/readings', {
      pointId: ids.batch,
      value: '80',
      lotId: ids.bread,
    });
    expect(late.status).toBe(409);
  });

  it('never changes nor deletes a lot, its movements or its history', async () => {
    const input = await prisma.foodLotInput.findFirstOrThrow({ where: { lotId: ids.flour } });
    await expect(
      prisma.foodLotInput.update({ where: { id: input.id }, data: { supplierLot: 'altro' } }),
    ).rejects.toThrow(/never changes|permission denied/);
    await expect(prisma.foodLotInput.delete({ where: { id: input.id } })).rejects.toThrow(
      /never deleted|permission denied/,
    );
    const output = await prisma.foodLotOutput.findFirstOrThrow({ where: { lotId: ids.bread } });
    await expect(
      prisma.foodLotOutput.update({ where: { id: output.id }, data: { quantity: '1' } }),
    ).rejects.toThrow(/never changes|permission denied/);
    await expect(prisma.foodLot.delete({ where: { id: ids.flour } })).rejects.toThrow(
      /never deleted|permission denied/,
    );
    const event = await prisma.foodLotEvent.findFirstOrThrow({ where: { lotId: ids.flour } });
    await expect(
      prisma.foodLotEvent.update({ where: { id: event.id }, data: { reason: 'altro' } }),
    ).rejects.toThrow(/never changes|permission denied/);
    const reading = await prisma.foodReading.findFirstOrThrow({ where: { lotId: ids.bread } });
    await expect(
      prisma.foodReading.update({ where: { id: reading.id }, data: { lotId: null } }),
    ).rejects.toThrow(/never changes|permission denied/);
  });

  it('lets a delegation «HACCP» read with READ and write lots with UPDATE', async () => {
    const readOnly = await delegation(['READ']);
    const list = await call('GET', `/grants/${readOnly}/food-safety/lots`, org.caa, people.caa);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const detail = data<LotDetail>(
      await call('GET', `/grants/${readOnly}/food-safety/lots/${ids.flour}`, org.caa, people.caa),
    );
    expect(detail.code).toBe(`F-${run}`);
    expect(detail.inputs[0].by).toBeNull();
    const refused = await call(
      'POST',
      `/grants/${readOnly}/food-safety/lots`,
      org.caa,
      people.caa,
      {
        establishmentId: ids.est,
        code: `D-${run}`,
        product: 'Altro',
        producedOn: today(),
        quantity: '1',
        unit: 'PIECES',
      },
    );
    expect(refused.status).toBe(403);
    const writing = await delegation(['READ', 'UPDATE']);
    const made = await call('POST', `/grants/${writing}/food-safety/lots`, org.caa, people.caa, {
      establishmentId: ids.est,
      code: `D-${run}`,
      product: 'Biscotti (dato di prova)',
      producedOn: today(),
      quantity: '5',
      unit: 'PACKS',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const lot = await prisma.foodLot.findUniqueOrThrow({
      where: { id: data<{ id: string }>(made).id },
    });
    expect(lot.actorOrgId).toBe(org.caa);

    // Another company never reaches these lots.
    const stranger = await call('GET', `/food-safety/lots/${ids.flour}`, org.caa, people.caa);
    expect([403, 404]).toContain(stranger.status);
  });
});
