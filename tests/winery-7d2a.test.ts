/**
 * Fase 7D-2a (AGR-04): the operations of the cellar in liters (purchase, transfer, blend, practice,
 * exit, loss), numbered per cellar and year, never changed and only voided with a reason; the
 * balances replayed from the opening stock; the warnings a person accepts; the product mixed into
 * a vessel refused; an operation with an earlier date that changes the ones after it.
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

describe.runIf(Boolean(DATABASE_URL))('the cellar operations (Fase 7D-2a)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', caa: '' };
  const people = { farm: '', member: '', caa: '' };
  const ids = {
    winery: '',
    blank: '',
    a: '',
    b: '',
    c: '',
    d: '',
    w1: '',
    w2: '',
    w3: '',
    bottles: '',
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
      (await users.createUser(orgId, { email: `${name}-${run}@winery7d2a.local`, role })).id;
    org.farm = await tenant('Azienda vitivinicola (dato di prova)', 'agri', ['winery']);
    org.caa = await tenant('CAA cantina', 'generic', []);
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    people.farm = await user(org.farm, 'farm');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.caa = await user(org.caa, 'caa');

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3045',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-winery-7d2a',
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

  it('needs the register start, and a date within the register', async () => {
    const created = async (body: object) =>
      data<{ id: string }>(await farm('POST', '/winery/wineries', body)).id;
    ids.blank = await created({ name: 'Cantina senza inizio (dato di prova)' });
    ids.winery = await created({
      name: 'Cantina del Collio (dato di prova)',
      icqrfCode: 'GO/123',
      registerStartOn: '2026-08-01',
    });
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
    ids.c = await v('C', '500');
    ids.d = await v('D', '1000');
    const p = async (name: string) =>
      data<{ id: string }>(await farm('POST', '/winery/products', { name, category: 'WINE' })).id;
    ids.w1 = await p('Friulano (dato di prova)');
    ids.w2 = await p('Ribolla (dato di prova)');
    ids.w3 = await p('Bianco del taglio (dato di prova)');
    ids.bottles = await p('Friulano in bottiglia (dato di prova)');
    expect(
      (
        await farm('POST', `/winery/wineries/${ids.winery}/opening-stocks`, {
          vesselId: ids.a,
          productId: ids.w1,
          liters: '800',
          onDate: '2026-08-01',
        })
      ).status,
    ).toBe(201);

    const loss = { kind: 'LOSS', vesselId: ids.a, liters: '1', reason: 'Prova' };
    const blank = await farm('POST', `/winery/wineries/${ids.blank}/operations`, {
      ...loss,
      occurredOn: '2026-08-02',
    });
    expect(blank.status).toBe(409);
    expect(blank.body.error?.message).toMatch(/inizio del registro/);
    expect((await op({ ...loss, occurredOn: '2026-07-31' })).status).toBe(400);
    expect((await op({ ...loss, occurredOn: '2999-01-01' })).status).toBe(400);
    expect((await op({ ...loss, occurredOn: '2026-08-02', reason: '' })).status).toBe(400);
  });

  it('records purchases and transfers, numbered, and refuses a product mixed into a vessel', async () => {
    const purchase = {
      kind: 'PURCHASE_IN',
      occurredOn: '2026-08-03',
      vesselId: ids.b,
      productId: ids.w2,
      liters: '300',
      counterpartyName: 'Cantina Fornitrice (dato di prova)',
      counterpartyVat: 'IT 01234567890',
      documentType: 'MVV_E',
      documentNumber: '26ITMVV0001',
    };
    expect((await op({ ...purchase, counterpartyName: '' })).status).toBe(400);
    expect((await op({ ...purchase, documentType: null })).status).toBe(400);
    const first = await op(purchase);
    expect(first.status).toBe(201);
    expect(data<{ number: number; year: number; warnings: string[] }>(first)).toMatchObject({
      number: 1,
      year: 2026,
      warnings: [],
    });
    // B holds Ribolla: Friulano does not enter it.
    const mixed = await op({ ...purchase, productId: ids.w1 });
    expect(mixed.status).toBe(409);
    expect(mixed.body.error?.message).toMatch(/un prodotto alla volta/);

    const transfer = await op({
      kind: 'TRANSFER',
      occurredOn: '2026-08-10',
      fromVesselId: ids.a,
      toVesselId: ids.c,
      liters: '400',
    });
    expect(transfer.status).toBe(201);
    expect(data<{ number: number }>(transfer).number).toBe(2);

    const view = await ledger();
    expect(vessel(view, ids.a)).toMatchObject({ liters: '400.00', productId: ids.w1 });
    expect(vessel(view, ids.c)).toMatchObject({
      liters: '400.00',
      productName: 'Friulano (dato di prova)',
    });
    expect(vessel(view, ids.b)).toMatchObject({ liters: '300.00', productId: ids.w2 });
    expect(view.operations.map((o) => o.number)).toEqual([2, 1]);
    expect(view.operations[0]?.movements).toHaveLength(2);
  });

  it('asks to accept the warnings, keeps them, and voids an operation with a reason', async () => {
    const over = {
      kind: 'TRANSFER',
      occurredOn: '2026-08-11',
      fromVesselId: ids.a,
      toVesselId: ids.c,
      liters: '500',
    };
    const asked = await op(over);
    expect(asked.status).toBe(409);
    expect(asked.body.error?.code).toBe('WINERY_OPERATION_WARNINGS');
    expect(asked.body.error?.message).toMatch(/La giacenza del vaso A va sotto zero \(-100 L\)/);
    expect(asked.body.error?.message).toMatch(
      /Il vaso C supera la sua capacità \(900 L su 500 L\)/,
    );
    const saved = await op({ ...over, acceptWarnings: true });
    expect(saved.status).toBe(201);
    const { id, number, warnings } = data<{ id: string; number: number; warnings: string[] }>(
      saved,
    );
    expect(number).toBe(3);
    expect(warnings).toHaveLength(2);

    expect((await farm('POST', `/winery/operations/${id}/void`, { reason: '' })).status).toBe(400);
    const voided = await farm('POST', `/winery/operations/${id}/void`, {
      reason: 'Litri sbagliati (dato di prova)',
    });
    expect(voided.status).toBe(200);
    expect((await farm('POST', `/winery/operations/${id}/void`, { reason: 'Ancora' })).status).toBe(
      409,
    );
    const view = await ledger();
    expect(vessel(view, ids.a).liters).toBe('400.00');
    const gone = view.operations.find((o) => o.id === id)!;
    expect(gone.voidReason).toBe('Litri sbagliati (dato di prova)');
    expect(gone.acceptedWarnings).toHaveLength(2);
    expect(gone.warnings).toEqual([]);
  });

  it('replays an operation with an earlier date and warns about the ones after it', async () => {
    const loss = {
      kind: 'LOSS',
      occurredOn: '2026-08-05',
      vesselId: ids.a,
      liters: '450',
      reason: 'Perdita dalla valvola (dato di prova)',
    };
    const asked = await op(loss);
    expect(asked.status).toBe(409);
    expect(asked.body.error?.message).toMatch(
      /Op\. 2\/2026 del 10\/08\/2026: La giacenza del vaso A va sotto zero \(-50 L\)/,
    );
    const saved = await op({ ...loss, acceptWarnings: true });
    expect(saved.status).toBe(201);
    expect(data<{ number: number }>(saved).number).toBe(4);

    const view = await ledger();
    expect(vessel(view, ids.a).liters).toBe('-50.00');
    const transfer = view.operations.find((o) => o.number === 2)!;
    expect(transfer.warnings.join(' ')).toMatch(/va sotto zero/);
    // In order of date: the loss of 5 August comes before the transfer of 10 August.
    expect(view.operations.filter((o) => !o.voidedAt).map((o) => o.number)).toEqual([2, 4, 1]);
    const byVessel = await ledger(`?vesselId=${ids.b}`);
    expect(byVessel.operations.map((o) => o.number)).toEqual([1]);
    const byKind = await ledger('?kind=LOSS&from=2026-08-01&to=2026-08-31');
    expect(byKind.operations.map((o) => o.number)).toEqual([4]);
    expect(byKind.operations[0]?.recordedOn).not.toBeNull();
  });

  it('blends, writes the practices, and records exits and the daily direct sale', async () => {
    const blend = await op({
      kind: 'BLEND',
      occurredOn: '2026-09-01',
      sources: [
        { vesselId: ids.b, liters: '300' },
        { vesselId: ids.c, liters: '400' },
      ],
      toVesselId: ids.d,
      productId: ids.w3,
    });
    expect(blend.status).toBe(201);
    let view = await ledger();
    expect(vessel(view, ids.d)).toMatchObject({ liters: '700.00', productId: ids.w3 });
    expect(vessel(view, ids.b)).toMatchObject({ liters: '0.00', productId: null });
    expect(vessel(view, ids.c)).toMatchObject({ liters: '0.00', productId: null });

    const practice = await op({
      kind: 'PRACTICE',
      occurredOn: '2026-09-02',
      vesselId: ids.d,
      practiceSubstance: 'Anidride solforosa',
      practiceQuantity: '10 g/hl',
    });
    expect(practice.status).toBe(201);
    const empty = await op({
      kind: 'PRACTICE',
      occurredOn: '2026-09-02',
      vesselId: ids.b,
      practiceSubstance: 'Acqua',
      practiceDirection: 'IN',
      liters: '5',
    });
    expect(empty.status).toBe(409);

    const exit = {
      kind: 'EXIT',
      occurredOn: '2026-09-03',
      vesselId: ids.d,
      liters: '100',
      counterpartyName: 'Enoteca (dato di prova)',
      documentType: 'DDT',
      documentNumber: '15',
    };
    expect((await op({ ...exit, documentNumber: '' })).status).toBe(400);
    expect((await op(exit)).status).toBe(201);

    expect(
      (
        await op({
          kind: 'PURCHASE_IN',
          occurredOn: '2026-09-04',
          productId: ids.bottles,
          liters: '75',
          counterpartyName: 'Imbottigliatore (dato di prova)',
          documentType: 'DDT',
          documentNumber: '7',
        })
      ).status,
    ).toBe(201);
    const sale = {
      kind: 'EXIT',
      occurredOn: '2026-09-05',
      productId: ids.bottles,
      liters: '7,5',
      documentType: 'DIRECT_SALE',
    };
    expect((await op(sale)).status).toBe(201);
    const again = await op(sale);
    expect(again.status).toBe(409);
    expect(again.body.error?.message).toMatch(/una riga per giorno/);

    view = await ledger();
    expect(vessel(view, ids.d).liters).toBe('600.00');
    expect(view.balances.packaged).toEqual([
      {
        productId: ids.bottles,
        productName: 'Friulano in bottiglia (dato di prova)',
        liters: '67.50',
      },
    ]);
    const written = view.operations.find((o) => o.kind === 'PRACTICE')!;
    expect(written).toMatchObject({ practiceSubstance: 'Anidride solforosa', movements: [] });

    // A vessel that holds wine is not retired; an empty one is.
    expect(
      (await farm('POST', `/winery/vessels/${ids.d}/retire`, { reason: 'Rotto' })).status,
    ).toBe(409);
    expect(
      (await farm('POST', `/winery/vessels/${ids.c}/retire`, { reason: 'Venduto' })).status,
    ).toBe(200);
    const retired = await op({
      kind: 'TRANSFER',
      occurredOn: '2026-09-06',
      fromVesselId: ids.d,
      toVesselId: ids.c,
      liters: '10',
    });
    expect(retired.status).toBe(409);
  });

  it('never changes an operation nor its movements, and logs every one', async () => {
    const one = await prisma.wineOperation.findFirstOrThrow({
      where: { wineryId: ids.winery, number: 1 },
      include: { movements: true },
    });
    await expect(
      prisma.wineOperation.update({ where: { id: one.id }, data: { notes: 'cambiata' } }),
    ).rejects.toThrow(/never changes|permission denied/);
    await expect(
      prisma.wineMovement.update({ where: { id: one.movements[0].id }, data: { liters: '1' } }),
    ).rejects.toThrow(/never changes|permission denied/);
    await expect(prisma.wineOperation.delete({ where: { id: one.id } })).rejects.toThrow(
      /never deleted|permission denied/,
    );
    const logs = await prisma.auditLog.findMany({
      where: { tenantId: org.farm, eventType: { startsWith: 'winery.operation' } },
      select: { eventType: true },
    });
    expect(logs.filter((l) => l.eventType === 'winery.operation.recorded').length).toBe(9);
    expect(logs.filter((l) => l.eventType === 'winery.operation.voided').length).toBe(1);
  });

  it('lets a member read, and a delegate with «Modificare» write', async () => {
    const member = await call(
      'GET',
      `/winery/wineries/${ids.winery}/ledger`,
      org.farm,
      people.member,
      undefined,
      'MEMBER',
    );
    expect(member.status).toBe(200);
    const memberWrite = await call(
      'POST',
      `/winery/wineries/${ids.winery}/operations`,
      org.farm,
      people.member,
      { kind: 'LOSS', occurredOn: '2026-09-07', vesselId: ids.d, liters: '1', reason: 'x' },
      'MEMBER',
    );
    expect(memberWrite.status).toBe(403);

    const loss = {
      kind: 'LOSS',
      occurredOn: '2026-09-07',
      vesselId: ids.d,
      liters: '2',
      reason: 'Evaporazione (dato di prova)',
    };
    const reader = await delegation(['winery'], ['READ']);
    const url = (g: string, tail: string) => `/grants/${g}/winery/wineries/${ids.winery}/${tail}`;
    expect((await call('GET', url(reader, 'ledger'), org.caa, people.caa)).status).toBe(200);
    expect((await call('POST', url(reader, 'operations'), org.caa, people.caa, loss)).status).toBe(
      403,
    );
    const writer = await delegation(['winery'], ['READ', 'UPDATE']);
    const done = await call('POST', url(writer, 'operations'), org.caa, people.caa, loss);
    expect(done.status).toBe(201);
    const view = await ledger();
    expect(
      view.operations.find((o) => o.kind === 'LOSS' && o.occurredOn === '2026-09-07')
        ?.viaDelegation,
    ).toBe(true);
    const other = await delegation(['waste'], ['READ', 'UPDATE']);
    expect((await call('GET', url(other, 'ledger'), org.caa, people.caa)).status).toBe(403);
  });
});
