/**
 * V4: every route of the platform console and of the delegate answers as it should also over HTTP.
 * The services behind them have tests of their own; here the routes are read from the server
 * itself, so a new one is checked without adding it to any list:
 * - the console refuses who has no console token, an administrator of an organization included;
 * - no route answers with a server error to an empty request or to an id that does not exist;
 * - who has a delegation on every section opens every list; who has none, or a revoked one, nothing.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import { LoginService } from '../src/core/identity/login.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';
import { issuePlatformToken } from '../src/interface/http/auth/token.js';
import { buildServer } from '../src/interface/http/server.js';
import { SECTOR_FEATURES, sectorFeatureApplies } from '../src/modules/sector-features.js';
import { createLogger } from '../src/shared/logger.js';

import {
  authHeaders,
  TEST_AUTH_CONFIG,
  TEST_AUTH_ENV,
  TEST_AUTH_SECRET,
  testPrincipals,
} from './helpers/auth.js';
import { giveFactor, TEST_FACTOR_KEY } from './helpers/second-factor.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY_MS = 24 * 60 * 60_000;
type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
type Route = { method: Method; url: string };
type Headers = Record<string, string>;

/** An invented Italian VAT number with its check digit. */
function vatNumber(): string {
  const ten = `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
  const sum = [...ten].reduce((tot, c, i) => {
    const n = Number(c) * (i % 2 ? 2 : 1);
    return tot + (n > 9 ? n - 9 : n);
  }, 0);
  return `${ten}${(10 - (sum % 10)) % 10}`;
}

const ONLY_OWNER = { platformRole: 'PLATFORM_OWNER' } as const;

describe.runIf(Boolean(DATABASE_URL))('every console and delegate route over HTTP (V4)', () => {
  const run = randomUUID().slice(0, 8);
  const routes: Route[] = [];
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let console_: Headers;
  let admin: Headers;
  let delegate: Headers;
  let stranger: Headers;
  const grants: Record<string, string> = {};

  const call = (r: Route, url: string, headers: Headers, body: object = {}) =>
    app.inject({
      method: r.method,
      url,
      headers,
      ...(['POST', 'PATCH', 'PUT'].includes(r.method) ? { payload: body } : {}),
    });
  /** Says «no limits» of an organization that does not exist, instead of refusing. */
  const EMPTY = new Set(['GET /platform/organizations/:id/quotas']);
  const nameOf = (r: Route) => `${r.method} ${r.url}`;
  const ofConsole = () => routes.filter((r) => r.url.startsWith('/platform/'));
  /** The routes of a delegation, the two spellings of its id included. */
  const GRANT = /^\/grants\/:(grantId|id)(?=\/)/;
  const ofGrant = () => routes.filter((r) => GRANT.test(r.url));
  /** Any other id is one that does not exist. */
  const fill = (url: string) =>
    url
      .replace(':feature', 'field_book')
      .replace(':campaign', '2027')
      .replace(':version', '1')
      .replace(/:[a-zA-Z]+/g, () => randomUUID());
  /** What some lists cannot do without. */
  const ask = (url: string) => {
    const [, query] =
      Object.entries({
        '/waste/summary': 'year=2026',
        '/waste/summary/export': 'year=2026&format=csv',
        '/waste/register/export': 'year=2026&format=csv',
        '/waste/dossier': 'year=2026',
        '/excise/refund/export': 'format=pdf',
        '/sector/:feature/records/export': 'format=csv',
        '/lots/supplier-trace': 'supplierLot=L1',
        '/recalls/candidates': `lotIds=${randomUUID()}`,
        '/readings/export': `establishmentId=${randomUUID()}&format=csv`,
        '/non-conformities/export': 'year=2026&format=csv',
        '/food-safety/dossier': `establishmentId=${randomUUID()}`,
      }).find(([end]) => url.endsWith(end)) ?? [];
    return query ? `?${query}` : '';
  };
  const onGrant = (r: Route, id: string) =>
    fill(r.url.replace(GRANT, `/grants/${id}`)) + (r.method === 'GET' ? ask(r.url) : '');

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    const person = async (org: string, name: string) =>
      (await users.createUser(org, { email: `${name}-${run}@sweep.local`, role: 'ADMIN' })).id;
    const studio = (await tenants.createTenant({ name: `Studio sweep ${run}` })).id;
    const consultant = await person(studio, 'consulente');
    delegate = authHeaders(studio, consultant);
    stranger = authHeaders(studio, await person(studio, 'estraneo'));

    // The owner of the platform, who opens every route of the console (A3-1): there is one in the
    // whole database, and no other file that runs with this one may need it.
    await prisma.user.updateMany({ where: ONLY_OWNER, data: { platformRole: 'NONE' } });
    const keeper = await person(studio, 'gestore');
    const { authVersion } = await prisma.user.update({
      where: { id: keeper },
      data: { platformRole: 'PLATFORM_OWNER' },
    });
    await giveFactor(prisma, keeper);
    const session = await prisma.session.create({
      data: {
        userId: keeper,
        refreshTokenHash: `sweep-${run}`,
        authVersion,
        codeVerifiedAt: new Date(),
        secondFactorAt: new Date(),
        expiresAt: new Date(Date.now() + DAY_MS),
      },
    });
    console_ = {
      authorization: `Bearer ${issuePlatformToken(
        { userId: keeper, sessionId: session.id, authVersion, ttlSeconds: 3600 },
        TEST_AUTH_CONFIG,
      )}`,
    };

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3041',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-sweep',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      ...TEST_AUTH_ENV,
    });
    const practices = new PracticeApplicationService(prisma);
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    app = buildServer(cfg, createLogger(cfg), {
      principals: testPrincipals(prisma),
      prisma,
      // The console is there only with the login by email.
      login: new LoginService(prisma, new SimulatedEmailSender(), TEST_AUTH_SECRET, {
        platformFactorKey: TEST_FACTOR_KEY,
      }),
      storage: new LocalStorageService(path.join(os.tmpdir(), `sinfonia-sweep-${run}`)),
      practiceService: practices,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService: practices }),
      contextService: new ContextService(practices),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
    });
    app.addHook('onRoute', (route) => {
      for (const method of [route.method].flat()) {
        if (method !== 'HEAD' && method !== 'OPTIONS') {
          routes.push({ method: method as Method, url: route.url });
        }
      }
    });
    await app.ready();

    // A farm and an artisan with every module they can have, each delegating all of it.
    for (const module of ['agri', 'artisan'] as const) {
      const org = (await tenants.createTenant({ name: `Azienda sweep ${module} ${run}`, module }))
        .id;
      const boss = authHeaders(org, await person(org, `capo-${module}`));
      if (module === 'agri') admin = boss;
      const on = SECTOR_FEATURES.map((f): string => f.id).filter((id) =>
        sectorFeatureApplies(id, module),
      );
      await prisma.tenant.update({ where: { id: org }, data: { enabledFeatures: on } });
      const has = (id: string) => (on.includes(id) ? true : undefined);
      const issue = async () => {
        const res = await app.inject({
          method: 'POST',
          url: '/grants',
          headers: boss,
          payload: {
            grantee: { email: `consulente-${run}@sweep.local` },
            // Voiding is for the registers, the approval for the declaration of the excise refund.
            operations: [
              ...['READ', 'CREATE', 'UPDATE', 'EXPORT'],
              ...(module === 'agri' ? ['DELETE'] : []),
              ...(has('excise_refund') ? ['APPROVE'] : []),
            ],
            validUntil: new Date(Date.now() + 60 * DAY_MS).toISOString().slice(0, 10),
            documents: true,
            ...(module === 'agri'
              ? { profile: true, land: true, pac: true, calls: true, registers: ['field_book'] }
              : {}),
            waste: has('waste_records'),
            foodSafety: has('food_safety'),
            winery: has('winery'),
            excise: has('excise_refund'),
          },
        });
        expect(res.statusCode, res.body).toBe(201);
        return res.json<{ data: { id: string } }>().data.id;
      };
      grants[module] = await issue();
      if (module === 'agri') {
        grants.revoked = await issue();
        const res = await app.inject({
          method: 'POST',
          url: `/grants/${grants.revoked}/revoke`,
          headers: boss,
          payload: {},
        });
        expect(res.statusCode).toBe(200);
      }
    }
  });

  afterAll(async () => {
    await prisma?.user.updateMany({ where: ONLY_OWNER, data: { platformRole: 'NONE' } });
    await app?.close();
    await prisma?.$disconnect();
  });

  it('opens the console only to a console token', async () => {
    expect(ofConsole().length).toBeGreaterThan(70);
    const open: string[] = [];
    for (const r of ofConsole()) {
      for (const headers of [{}, admin]) {
        const res = await call(r, fill(r.url), headers);
        if (res.statusCode !== 401) open.push(`${nameOf(r)} ${res.statusCode}`);
      }
    }
    expect(open).toEqual([]);
  }, 60_000);

  it('opens every list of the console', async () => {
    const wrong: string[] = [];
    for (const r of ofConsole().filter((x) => x.method === 'GET' && !x.url.includes(':'))) {
      const res = await call(r, r.url, console_);
      if (res.statusCode !== 200) wrong.push(`${nameOf(r)} ${res.statusCode} ${res.body}`);
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  it('never answers with a server error to an empty request or an unknown id', async () => {
    const wrong: string[] = [];
    for (const r of ofConsole().filter((x) => x.method !== 'GET' || x.url.includes(':'))) {
      const res = await call(r, fill(r.url), console_);
      if (
        res.statusCode >= 500 ||
        (r.url.includes(':') && res.statusCode < 400 && !EMPTY.has(nameOf(r)))
      ) {
        wrong.push(`${nameOf(r)} ${res.statusCode} ${res.body.slice(0, 200)}`);
      }
    }
    for (const r of ofGrant()) {
      for (const id of [grants.agri, grants.artisan]) {
        const res = await call(r, onGrant(r, id), delegate);
        if (res.statusCode >= 500) {
          wrong.push(`${nameOf(r)} ${res.statusCode} ${res.body.slice(0, 200)}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  it('keeps suppliers, rates, rules, cases and products from the console', async () => {
    const send = async (method: Method, url: string, body: object = {}) => {
      const res = await call({ method, url }, `/platform${url}`, console_, body);
      expect([200, 201], `${method} ${url} ${res.body}`).toContain(res.statusCode);
      return res.json<{ data: { id: string; versionId: string } }>().data;
    };
    const supplier = { name: `Fornitore ${run}`, vatNumber: vatNumber(), plantType: 'ROAD' };
    const { id: supplierId } = await send('POST', '/excise/suppliers', supplier);
    await send('PATCH', `/excise/suppliers/${supplierId}`, { ...supplier, plantType: 'PRIVATE' });
    await send('POST', `/excise/suppliers/${supplierId}/archive`);
    await send('POST', `/excise/suppliers/${supplierId}/restore`);
    expect(await prisma.exciseSupplier.findUnique({ where: { id: supplierId } })).toMatchObject({
      plantType: 'PRIVATE',
      archivedAt: null,
    });

    const year = String(3000 + Math.floor(Math.random() * 6000));
    const rates = JSON.parse(
      readFileSync(
        path.resolve(__dirname, 'fixtures/excise/rates-2026-q3.json'),
        'utf8',
      ).replaceAll('2026-', `${year}-`),
    ) as object;
    const { id: tableId } = await send('POST', '/excise/rate-tables', rates);
    await send('GET', `/excise/rate-tables/${tableId}`);
    await send('DELETE', `/excise/rate-tables/${tableId}`);

    const rule = { title: 'Regola di prova', certainty: 'PROBABLE' };
    const { id: ruleId, versionId } = await send('POST', '/pac-rules', {
      ...rule,
      code: `SWEEP-${run}`,
    });
    await send('GET', `/pac-rules/${ruleId}`);
    await send('PATCH', `/pac-rule-versions/${versionId}`, { ...rule, title: 'Altro titolo' });
    await send('GET', `/pac-rule-versions/${versionId}/simulation`);
    await send('DELETE', `/pac-rule-versions/${versionId}`);
    const { id: caseId } = await send('POST', '/pac-rule-cases', { name: `Caso ${run}` });
    await send('PATCH', `/pac-rule-cases/${caseId}`, { name: `Caso bis ${run}` });
    await send('POST', `/pac-rule-cases/${caseId}/archive`);

    const product = { name: `Prodotto di prova ${run}`, kind: 'FITOSANITARIO' };
    const { id: productId } = await send('POST', '/products', product);
    await send('PATCH', `/products/${productId}`, { ...product, holder: 'Titolare di prova' });
    await send('GET', `/products/${productId}`);
    await send('POST', `/products/${productId}/labels`, { source: 'Etichetta di prova' });
    await send('POST', `/products/${productId}/archive`);
  });

  it('opens every list of a delegation to the delegate, and none to others', async () => {
    const lists = ofGrant().filter(
      (r) =>
        r.method === 'GET' &&
        !r.url
          .replace(GRANT, '')
          .replace(/:(feature|campaign)/, '')
          .includes(':'),
    );
    expect(lists.length).toBeGreaterThan(40);
    const closed: string[] = [];
    const open: string[] = [];
    for (const r of lists) {
      const answers = [];
      for (const id of [grants.agri, grants.artisan]) {
        answers.push(await call(r, onGrant(r, id), delegate));
      }
      // Past the delegation: also «no such establishment» (404) or «no rates published yet» (409),
      // never the 404 of the delegation itself.
      const opened = answers.some(
        (a) =>
          a.statusCode === 200 || a.statusCode === 409 || a.body.includes('FOOD_SAFETY_NOT_FOUND'),
      );
      if (!opened) {
        closed.push(`${nameOf(r)} ${answers.map((a) => a.body.slice(0, 160)).join(' | ')}`);
      }
      const others = [
        await call(r, onGrant(r, grants.agri), stranger),
        await call(r, onGrant(r, grants.revoked), delegate),
      ];
      if (others.some((a) => a.statusCode !== 403 && a.statusCode !== 404)) {
        open.push(`${nameOf(r)} ${others.map((a) => a.statusCode).join(' ')}`);
      }
    }
    expect(open).toEqual([]);
    expect(closed).toEqual([]);
  }, 120_000);
});
