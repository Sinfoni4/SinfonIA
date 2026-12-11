/**
 * Fase 7D-3a (AGR-04): what leaves the cellar register. The register of a period as CSV or PDF
 * (at most 366 days, the voided operations kept with their reason), the stock at a date replayed
 * from the register, the harvest summary of a campaign; every file recorded with its SHA-256 and
 * checked by «Verifica un file»; a delegation needs EXPORT for the files.
 */
import { createHash, randomUUID } from 'node:crypto';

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
  HarvestView,
  StockView,
  WineExportRow,
} from '../src/core/winery/winery-export.service.js';
import type { WineryLedgerView } from '../src/core/winery/winery-operations.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;

describe.runIf(Boolean(DATABASE_URL))('cellar exports (Fase 7D-3a)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', caa: '', other: '' };
  const people = { farm: '', caa: '', other: '' };
  const ids = { winery: '', a: '', grapes: '', must: '', bottles: '', plot: '' };

  type Res = {
    status: number;
    headers: Record<string, unknown>;
    raw: Buffer;
    body: { data?: unknown; error?: { code: string; message: string } };
  };
  const call = (
    method: 'GET' | 'POST',
    url: string,
    orgId: string,
    userId: string,
    body?: unknown,
  ): Promise<Res> =>
    app
      .inject({
        method,
        url,
        headers: authHeaders(orgId, userId, 'ADMIN'),
        ...(body === undefined ? {} : { payload: body as object }),
      })
      .then((res) => {
        const json = String(res.headers['content-type'] ?? '').includes('json');
        return {
          status: res.statusCode,
          headers: res.headers,
          raw: res.rawPayload,
          body: json ? res.json() : {},
        };
      });
  const data = <T>(r: Res) => r.body.data as T;
  const farm = (method: 'GET' | 'POST', url: string, body?: unknown) =>
    call(method, url, org.farm, people.farm, body);
  const base = () => `/winery/wineries/${ids.winery}`;
  const op = async (body: object) => {
    const res = await farm('POST', `${base()}/operations`, { acceptWarnings: true, ...body });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  };
  const delegation = async (operations: string[]) => {
    const g = await prisma.accessGrant.create({
      data: {
        grantorOrgId: org.farm,
        granteeType: 'ORGANIZATION',
        granteeOrgId: org.caa,
        scope: { types: ['winery'] },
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
    const user = async (orgId: string, name: string) =>
      (await users.createUser(orgId, { email: `${name}-${run}@winery7d3a.local`, role: 'ADMIN' }))
        .id;
    org.farm = await tenant('Azienda vitivinicola export (dato di prova)', 'agri', [
      'winery',
      'land',
    ]);
    org.caa = await tenant('CAA export cantina', 'generic', []);
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    org.other = await tenant('Azienda senza cantina (dato di prova)', 'agri', ['land']);
    people.farm = await user(org.farm, 'farm');
    people.caa = await user(org.caa, 'caa');
    people.other = await user(org.other, 'other');

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3047',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-winery-7d3a',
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

    // A harvest: grapes from a plot and from a grower, a vinification over the threshold, a
    // bottling, and grapes written by mistake then voided.
    ids.winery = data<{ id: string }>(
      await farm('POST', '/winery/wineries', {
        name: 'Cantina export (dato di prova)',
        registerStartOn: '2026-08-01',
      }),
    ).id;
    ids.a = data<{ id: string }>(
      await farm('POST', `${base()}/vessels`, { code: 'A', kind: 'TANK', capacityLiters: '1000' }),
    ).id;
    const p = async (body: object) =>
      data<{ id: string }>(await farm('POST', '/winery/products', body)).id;
    ids.grapes = await p({ name: 'Uve Friulano (dato di prova)', category: 'GRAPES' });
    ids.must = await p({
      name: 'Mosto Friulano (dato di prova)',
      category: 'MUST',
      yieldThreshold: '70',
    });
    ids.bottles = await p({ name: 'Friulano in bottiglia (dato di prova)', category: 'WINE' });
    ids.plot = (
      await prisma.fieldPlot.create({
        data: { orgId: org.farm, name: 'Vigna Ronchi (dato di prova)' },
      })
    ).id;
    const grapes = { kind: 'GRAPES_IN', grapesProductId: ids.grapes };
    await op({ ...grapes, occurredOn: '2026-09-05', kg: '1000', fieldPlotId: ids.plot });
    await op({
      ...grapes,
      occurredOn: '2026-09-06',
      kg: '500',
      counterpartyName: 'Conferitore Rossi (dato di prova)',
      counterpartyVat: '01234567890',
      documentType: 'DDT',
      documentNumber: 'C-12',
    });
    await op({
      kind: 'VINIFICATION',
      occurredOn: '2026-09-07',
      grapesProductId: ids.grapes,
      productId: ids.must,
      kg: '1000',
      targets: [{ vesselId: ids.a, liters: '780' }],
    });
    await op({ ...grapes, occurredOn: '2026-09-08', kg: '10', vineyard: 'Vigna sbagliata' });
    await op({
      kind: 'BOTTLING',
      occurredOn: '2026-10-01',
      vesselId: ids.a,
      productId: ids.bottles,
      liters: '300',
      containers: 400,
      containerLiters: '0,75',
      lotCode: 'L26-7D3A',
    });
    const ledger = data<WineryLedgerView>(await farm('GET', `${base()}/ledger`));
    const wrong = ledger.operations.find((o) => o.vineyard === 'Vigna sbagliata')!;
    expect(
      (
        await farm('POST', `/winery/operations/${wrong.id}/void`, {
          reason: 'Uve scritte per errore (dato di prova)',
        })
      ).status,
    ).toBe(200);
  });

  afterAll(async () => {
    await app?.close();
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  it('replays the stock at a date from the register', async () => {
    const at = async (on: string) => data<StockView>(await farm('GET', `${base()}/stock?on=${on}`));
    const before = await at('2026-07-31');
    expect(before.beforeStart).toBe(true);
    expect(before.grapes).toEqual([]);

    const sixth = await at('2026-09-06');
    expect(sixth.beforeStart).toBe(false);
    expect(sixth.grapes).toEqual([{ productName: 'Uve Friulano (dato di prova)', kg: '1500.00' }]);
    expect(sixth.vessels[0]).toMatchObject({ code: 'A', productName: null, liters: '0.00' });

    // The voided grapes of the 8th never count.
    const oct = await at('2026-10-01');
    expect(oct.grapes).toEqual([{ productName: 'Uve Friulano (dato di prova)', kg: '500.00' }]);
    expect(oct.vessels[0]).toMatchObject({
      productName: 'Mosto Friulano (dato di prova)',
      liters: '480.00',
    });
    expect(oct.packaged).toEqual([
      { productName: 'Friulano in bottiglia (dato di prova)', liters: '300.00' },
    ]);

    expect((await farm('GET', `${base()}/stock?on=2999-01-01`)).status).toBe(400);
    expect((await farm('GET', `${base()}/stock?on=ieri`)).status).toBe(400);
    expect((await farm('GET', `/winery/wineries/${randomUUID()}/stock`)).status).toBe(404);

    const csv = await farm('GET', `${base()}/stock/export?on=2026-10-01&format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers['x-sha256']).toBe(createHash('sha256').update(csv.raw).digest('hex'));
    const text = csv.raw.toString('utf8');
    expect(text).toMatch(/Vaso A/);
    expect(text).toMatch(/480/);
    expect(text).toMatch(/Uve in carico/);
  });

  it('exports the register of a period, with the voided operations and their reason', async () => {
    const url = (q: string) => `${base()}/register/export?${q}`;
    const csv = await farm('GET', url('from=2026-09-01&to=2026-10-31&format=csv'));
    expect(csv.status, csv.raw.toString().slice(0, 300)).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.headers['x-sha256']).toBe(createHash('sha256').update(csv.raw).digest('hex'));
    const text = csv.raw.toString('utf8');
    expect(text).toMatch(/Entrata delle uve/);
    expect(text).toMatch(/Vigna Ronchi \(dato di prova\)/);
    expect(text).toMatch(/Conferitore Rossi \(dato di prova\)/);
    expect(text).toMatch(/DDT n\. C-12/);
    expect(text).toMatch(/Pigiatura o vinificazione/);
    expect(text).toMatch(/Resa 78 L\/q/);
    expect(text).toMatch(/lotto L26-7D3A/);
    expect(text).toMatch(/Uve scritte per errore \(dato di prova\)/);
    expect(text).toMatch(/Confezionato/);

    const pdf = await farm('GET', url('from=2026-08-01&to=2026-10-31&format=pdf'));
    expect(pdf.status).toBe(200);
    expect(pdf.raw.subarray(0, 5).toString()).toBe('%PDF-');

    // A whole campaign that holds a 29 February has 366 days: it is allowed; one day more is not.
    expect((await farm('GET', url('from=2023-08-01&to=2024-07-31&format=csv'))).status).toBe(200);
    expect((await farm('GET', url('from=2023-08-01&to=2024-08-01&format=csv'))).status).toBe(400);
    expect((await farm('GET', url('from=2026-10-31&to=2026-09-01'))).status).toBe(400);
    expect((await farm('GET', url('to=2999-01-01'))).status).toBe(400);
    expect((await farm('GET', url('format=xls'))).status).toBe(400);
  });

  it('sums the harvest of a campaign: grapes by origin, vinifications with their yield', async () => {
    const view = data<HarvestView>(await farm('GET', `${base()}/harvest?campaign=2026`));
    expect(view).toMatchObject({ campaign: 2026, from: '2026-08-01', to: '2027-07-31' });
    expect(view.grapes).toEqual([
      {
        origin: 'Conferitore Rossi (dato di prova)',
        kind: 'grower',
        productName: 'Uve Friulano (dato di prova)',
        kg: '500.00',
        operations: 1,
      },
      {
        origin: 'Vigna Ronchi (dato di prova)',
        kind: 'plot',
        productName: 'Uve Friulano (dato di prova)',
        kg: '1000.00',
        operations: 1,
      },
    ]);
    expect(view.grapesKg).toBe('1500.00');
    expect(view.vinifications).toEqual([
      {
        productName: 'Mosto Friulano (dato di prova)',
        kg: '1000.00',
        liters: '780.00',
        yieldPerQuintal: '78.00',
        threshold: '70.00',
        operations: 1,
        overThreshold: 1,
      },
    ]);
    expect(view.totals).toEqual({ kg: '1000.00', liters: '780.00', yieldPerQuintal: '78.00' });
    // Without a campaign: the current one.
    expect(data<HarvestView>(await farm('GET', `${base()}/harvest`)).campaign).toBe(2026);
    expect((await farm('GET', `${base()}/harvest?campaign=2099`)).status).toBe(400);

    const csv = await farm('GET', `${base()}/harvest/export?campaign=2026&format=csv`);
    expect(csv.status).toBe(200);
    const text = csv.raw.toString('utf8');
    expect(text).toMatch(/Uve entrate/);
    expect(text).toMatch(/Conferitore/);
    expect(text).toMatch(/78/);
    const pdf = await farm('GET', `${base()}/harvest/export?campaign=2026`);
    expect(pdf.status).toBe(200);
    expect(pdf.raw.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('lists the files and recognizes them, unchanged', async () => {
    const list = data<WineExportRow[]>(await farm('GET', '/winery/exports'));
    expect(new Set(list.map((x) => x.kind))).toEqual(new Set(['register', 'stock', 'harvest']));
    expect(list.every((x) => /^[0-9a-f]{64}$/.test(x.sha256))).toBe(true);

    const file = await farm('GET', `${base()}/stock/export?on=2026-09-06&format=csv`);
    const check = (content: Buffer) =>
      farm('POST', '/winery/exports/verify', {
        fileName: 'giacenza.csv',
        contentBase64: content.toString('base64'),
      });
    const same = await check(file.raw);
    expect(same.status).toBe(200);
    expect(data<{ match: { fileName: string } | null }>(same).match?.fileName).toMatch(
      /giacenza-della-cantina/,
    );
    const changed = await check(Buffer.concat([file.raw, Buffer.from('x')]));
    expect(data<{ match: unknown }>(changed).match).toBeNull();
    expect(
      await prisma.auditLog.count({
        where: {
          tenantId: org.farm,
          eventType: {
            in: ['WINE_REGISTER_EXPORTED', 'WINE_STOCK_EXPORTED', 'WINE_HARVEST_EXPORTED'],
          },
        },
      }),
    ).toBe(list.length + 1);
  });

  it('asks a delegation for EXPORT for the files, not for reading', async () => {
    const readOnly = await delegation(['READ']);
    const g = (grantId: string, path: string) =>
      call('GET', `/grants/${grantId}/winery${path}`, org.caa, people.caa);
    expect((await g(readOnly, `/wineries/${ids.winery}/stock?on=2026-10-01`)).status).toBe(200);
    expect((await g(readOnly, `/wineries/${ids.winery}/harvest`)).status).toBe(200);
    expect((await g(readOnly, `/wineries/${ids.winery}/register/export?format=csv`)).status).toBe(
      403,
    );

    const exporting = await delegation(['READ', 'EXPORT']);
    const file = await g(exporting, `/wineries/${ids.winery}/register/export?format=csv`);
    expect(file.status).toBe(200);
    const list = data<WineExportRow[]>(await g(exporting, '/exports'));
    expect(list[0].by).toBe('con una delega');

    // A company without the cellar function.
    expect((await call('GET', '/winery/exports', org.other, people.other)).status).toBe(403);
  });
});
