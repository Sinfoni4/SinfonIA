/**
 * FE7 backend (docs/PROGETTO_FRONTEND_V2.md §5-§6; G1-G4, G9): the platform console has a token
 * of its own, only for platform administrators with a recent login; creating and suspending need
 * a fresh code; it shows counts and administrator contacts, never the data of organizations; every
 * action is in the platform audit log and in the organization's own log.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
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
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, TEST_AUTH_SECRET, testPrincipals } from './helpers/auth.js';
import { factorCode, giveFactor, TEST_FACTOR_KEY } from './helpers/second-factor.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe('platform console boundaries (G3)', () => {
  it('reads no practice content, attachment or deadline across organizations', () => {
    const source = readFileSync(
      path.resolve(__dirname, '../src/core/platform/platform.service.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/practiceAttachment|complianceDeadline|payload: true|ocrResult/);
  });
});

describe.runIf(Boolean(DATABASE_URL))('platform console (FE7)', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const mail = new SimulatedEmailSender();
  const storageDir = path.join(os.tmpdir(), `sinfonia-fe7-${run}`);
  let orgId: string;
  let adminId: string;
  let platformAdminId: string;
  let memberId: string;
  const platformEmail = `gestore-${run}@fe7.local`;
  const otherPlatformEmail = `gestore2-${run}@fe7.local`;
  const memberEmail = `membro-${run}@fe7.local`;

  const post = (url: string, payload: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url, payload: payload as object, headers });
  const get = (url: string, headers: Record<string, string> = {}) =>
    app.inject({ method: 'GET', url, headers });
  const refreshOf = (res: { headers: Record<string, unknown> }) => {
    const h = res.headers['set-cookie'];
    const all = Array.isArray(h) ? h.join('\n') : typeof h === 'string' ? h : '';
    return /sinfonia_refresh=([^;]*)/.exec(all)?.[1] ?? '';
  };

  /** Whether the last login offered the console (the dashboard shows it as a choice). */
  let lastLoginPlatform: unknown;

  /** Logs in with the development code and returns the refresh cookie. */
  async function login(email: string): Promise<string> {
    const start = await post('/auth/login/start', { email });
    const { challengeId, devCode } = start.json<{
      data: { challengeId: string; devCode: string };
    }>().data;
    const verify = await post('/auth/login/verify', { challengeId, code: devCode });
    expect(verify.statusCode).toBe(200);
    lastLoginPlatform = verify.json<{ data: { platform: unknown } }>().data.platform;
    return refreshOf(verify);
  }

  /** A console token and the rotated cookie, or the refusal. */
  async function platformToken(refresh: string) {
    // A3-2: the second factor first; who has none is refused by the token below.
    const { userId } = await prisma.session.findUniqueOrThrow({
      where: { id: refresh.split('.')[0] },
      select: { userId: true },
    });
    await post(
      '/auth/platform-factor/verify',
      { code: await factorCode(prisma, userId) },
      { cookie: `sinfonia_refresh=${refresh}` },
    );
    const res = await post('/auth/platform-token', {}, { cookie: `sinfonia_refresh=${refresh}` });
    return {
      res,
      token:
        res.statusCode === 200
          ? res.json<{ data: { accessToken: string } }>().data.accessToken
          : '',
      refresh: refreshOf(res) || refresh,
    };
  }

  /** A new code of the app of the technician these tests work as. */
  const verification = async () => ({ code: await factorCode(prisma, platformAdminId) });

  let token = '';
  const bearer = () => ({ authorization: `Bearer ${token}` });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    orgId = (await new TenantRepository(prisma).createTenant({ name: `fe7-${run}` })).id;
    const users = new UserRepository(prisma);
    adminId = (await users.createUser(orgId, { email: `admin-${run}@fe7.local`, role: 'ADMIN' }))
      .id;
    memberId = (await users.createUser(orgId, { email: memberEmail, role: 'MEMBER' })).id;
    await users.createUser(orgId, { email: `chat-${run}@local.invalid`, role: 'ADMIN' });
    // Two technicians, with accounts of their own (A3-1): the owner has the tests of
    // platform-staff.a3.test.ts.
    const technician = async (email: string) =>
      (await prisma.user.create({ data: { email, platformRole: 'PLATFORM_ADMIN' } })).id;
    platformAdminId = await technician(platformEmail);
    await giveFactor(prisma, platformAdminId);
    await giveFactor(prisma, await technician(otherPlatformEmail));
    await prisma.practice.create({
      data: {
        tenantId: orgId,
        userId: adminId,
        payload: { schemaVersion: 2, name: `Segreto industriale ${run}` },
      },
    });

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3009',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-fe7',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      RATE_LIMIT_AUTH_PER_MINUTE: '100000',
      AUTH_EMAIL_LOGIN: 'true',
      ...TEST_AUTH_ENV,
    });
    const practices = new PracticeApplicationService(prisma);
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    app = buildServer(cfg, createLogger(cfg), {
      principals: testPrincipals(prisma),
      prisma,
      // exposeCodes is set here directly: the configuration allows it only in development.
      login: new LoginService(prisma, mail, TEST_AUTH_SECRET, {
        exposeCodes: true,
        platformFactorKey: TEST_FACTOR_KEY,
      }),
      practiceService: practices,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService: practices }),
      contextService: new ContextService(practices),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
      storage: new LocalStorageService(storageDir),
    });
    await app.ready();
    token = (await platformToken(await login(platformEmail))).token;
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  it('takes the file of the Ministry, of its real size, for a preview (SPE F6b)', async () => {
    const header =
      'num_registrazione;denominazione_prodotto;ragione_sociale;data_scadenza_autorizzazione;descrizione_formulazione;sostanze_attive;contenuto_per_100g_di_prodotto;stato_amministrativo;data_decorrenza_revoca;altro';
    const row = `990001;PRODOTTO DI PROVA ${run};TITOLARE;31/07/2099;POLVERE;ZOLFO;80.0 g;Autorizzato;-;`;
    const body = {
      fileName: 'PROD_FTS_6_20261221.csv',
      // As large as the real one, in a column that is not used.
      contentBase64: Buffer.from(`${header}\n${row}${'x'.repeat(6 * 1024 * 1024)}`).toString(
        'base64',
      ),
    };
    const url = '/platform/products/import-official';
    const res = await post(url, body, bearer());
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: unknown }>().data).toMatchObject({
      fileDate: '2026-12-21',
      counts: { ERROR: 0 },
    });
    expect([401, 403]).toContain(
      (await post(url, body, authHeaders(orgId, adminId, 'ADMIN'))).statusCode,
    );
    const wrong = await post(url, { ...body, fileName: 'x.csv' }, bearer());
    expect(wrong.json<{ error: { code: string } }>().error.code).toBe('PRODUCT_INVALID');
  }, 60_000);

  describe('access (G1, G2)', () => {
    it('gives a console token only to platform administrators', async () => {
      expect(token).not.toBe('');
      const me = await get('/platform/me', bearer());
      expect(me.json<{ data: { email: string } }>().data.email).toBe(platformEmail);
      await login(platformEmail);
      expect(lastLoginPlatform).toBe(true);
      const refused = await platformToken(await login(memberEmail));
      expect(lastLoginPlatform).toBe(false);
      expect(refused.res.statusCode).toBe(401);
      expect(refused.res.json<{ error: { code: string } }>().error.code).toBe('PLATFORM_FORBIDDEN');
    });

    it('never mixes console and organization tokens', async () => {
      expect((await get('/platform/me', authHeaders(orgId, adminId, 'ADMIN'))).statusCode).toBe(
        401,
      );
      expect((await get('/members', bearer())).statusCode).toBe(401);
      expect((await get('/practices', bearer())).statusCode).toBe(401);
      expect((await get('/platform/organizations')).statusCode).toBe(401);
    });

    it('asks for the second factor again after 8 hours, and drops a removed role at once', async () => {
      const own = await platformToken(await login(otherPlatformEmail));
      const headers = { authorization: `Bearer ${own.token}` };
      expect((await get('/platform/me', headers)).statusCode).toBe(200);
      const sessionId = JSON.parse(
        Buffer.from(own.token.split('.')[1], 'base64url').toString(),
      ) as { sid: string };
      await prisma.session.update({
        where: { id: sessionId.sid },
        data: { secondFactorAt: new Date(Date.now() - 9 * 60 * 60_000) },
      });
      const old = await get('/platform/me', headers);
      expect(old.statusCode).toBe(401);
      expect(old.json<{ error: { code: string } }>().error.code).toBe('PLATFORM_FACTOR_REQUIRED');
      // A code of the app opens it again, without another login.
      expect((await platformToken(own.refresh)).res.statusCode).toBe(200);

      const fresh = await platformToken(await login(otherPlatformEmail));
      await prisma.user.updateMany({
        where: { email: otherPlatformEmail },
        data: { platformRole: 'NONE' },
      });
      expect(
        (await get('/platform/me', { authorization: `Bearer ${fresh.token}` })).statusCode,
      ).toBe(401);
      await prisma.user.updateMany({
        where: { email: otherPlatformEmail },
        data: { platformRole: 'PLATFORM_ADMIN' },
      });
    });
  });

  describe('organizations (A1-A3, G3)', () => {
    let createdId = '';

    it('creates an organization only with a fresh code of the same administrator', async () => {
      const body = {
        name: `  Cooperativa   FE7 ${run} `,
        type: 'COOPERATIVE',
        firstAdminEmail: `primo-${run}@fe7.local`,
      };
      expect(
        (
          await post(
            '/platform/organizations',
            { ...body, verification: { code: '000000' } },
            bearer(),
          )
        ).statusCode,
      ).toBe(403);
      const code = await verification();
      const res = await post('/platform/organizations', { ...body, verification: code }, bearer());
      expect(res.statusCode).toBe(201);
      createdId = res.json<{ data: { orgId: string } }>().data.orgId;
      // The same code cannot confirm a second action.
      expect(
        (
          await post(
            '/platform/organizations',
            { ...body, name: `Altra ${run}`, verification: code },
            bearer(),
          )
        ).statusCode,
      ).toBe(403);

      const org = await prisma.tenant.findUniqueOrThrow({ where: { id: createdId } });
      expect([org.name, org.type, org.status]).toEqual([
        `Cooperativa FE7 ${run}`,
        'COOPERATIVE',
        'ACTIVE',
      ]);
      // The first administrator gets an invitation, no account is created.
      expect(mail.lastTo(`primo-${run}@fe7.local`)?.text).toContain('Codice invito');
      const invitation = await prisma.invitation.findFirstOrThrow({ where: { orgId: createdId } });
      expect(invitation.role).toBe('ADMIN');
      const orgEvents = await prisma.auditLog.findMany({
        where: { tenantId: createdId },
        orderBy: { createdAt: 'asc' },
      });
      expect(orgEvents.map((e) => [e.eventType, e.userId])).toEqual([
        ['ORGANIZATION_CREATED', null],
        ['INVITATION_CREATED', null],
      ]);
      const platformEvents = await prisma.platformAuditLog.findMany({
        where: { orgId: createdId },
        orderBy: { createdAt: 'asc' },
      });
      expect(platformEvents.map((e) => [e.action, e.actorUserId])).toEqual([
        ['ORGANIZATION_CREATED', platformAdminId],
        ['FIRST_ADMIN_INVITED', platformAdminId],
      ]);
      const duplicate = await post(
        '/platform/organizations',
        { ...body, verification: await verification() },
        bearer(),
      );
      expect(duplicate.statusCode).toBe(409);
    });

    it('lists and shows counts and administrator contacts, never data of the organization', async () => {
      const list = await get(`/platform/organizations?search=fe7-${run}`, bearer());
      const items = list.json<{
        data: { items: Array<{ id: string; members: number; practices: number }> };
      }>().data.items;
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ id: orgId, members: 3, practices: 1, module: 'generic' });
      // A02: the list filters by sector module.
      const bySector = async (module: string) =>
        get(`/platform/organizations?search=fe7-${run}&module=${module}`, bearer());
      expect((await bySector('generic')).json<{ data: { total: number } }>().data.total).toBe(1);
      expect((await bySector('agri')).json<{ data: { total: number } }>().data.total).toBe(0);
      expect((await bySector('sport')).statusCode).toBe(400);
      const detail = await get(`/platform/organizations/${orgId}`, bearer());
      const d = detail.json<{ data: { administrators: Array<{ email: string | null }> } }>().data;
      expect(d.administrators.map((a) => a.email)).toEqual([`admin-${run}@fe7.local`, null]);
      for (const res of [list, detail]) {
        expect(res.body).not.toMatch(/Segreto industriale|membro-|local\.invalid/);
      }
      expect((await get(`/platform/organizations/${randomUUID()}`, bearer())).statusCode).toBe(404);
    });

    it('suspends with a reason and a code, blocking members at once (G9)', async () => {
      const member = authHeaders(orgId, adminId, 'ADMIN');
      expect((await get('/members', member)).statusCode).toBe(200);
      const res = await post(
        `/platform/organizations/${orgId}/suspend`,
        { reason: 'Contratto sospeso', verification: await verification() },
        bearer(),
      );
      expect(res.statusCode).toBe(200);
      expect([401, 403]).toContain((await get('/members', member)).statusCode);
      const again = await post(
        `/platform/organizations/${orgId}/suspend`,
        { reason: 'Di nuovo', verification: await verification() },
        bearer(),
      );
      expect(again.statusCode).toBe(409);

      const back = await post(
        `/platform/organizations/${orgId}/reactivate`,
        { verification: await verification() },
        bearer(),
      );
      expect(back.statusCode).toBe(200);
      expect((await get('/members', member)).statusCode).toBe(200);
      const events = await prisma.auditLog.findMany({
        where: { tenantId: orgId, eventType: { startsWith: 'ORGANIZATION_' } },
        orderBy: { createdAt: 'asc' },
      });
      expect(events.map((e) => [e.eventType, e.userId, e.payload])).toEqual([
        ['ORGANIZATION_SUSPENDED', null, { byPlatform: true }],
        ['ORGANIZATION_REACTIVATED', null, { byPlatform: true }],
      ]);
    });
  });

  describe('platform audit log (A6)', () => {
    it('shows who did what to which organization', async () => {
      const res = await get(`/platform/audit?orgId=${orgId}`, bearer());
      const items = res.json<{
        data: {
          items: Array<{
            action: string;
            actorEmail: string | null;
            organization: { name: string | null } | null;
            details: Record<string, string>;
          }>;
        };
      }>().data.items;
      expect(items.map((i) => i.action)).toEqual([
        'ORGANIZATION_REACTIVATED',
        'ORGANIZATION_SUSPENDED',
      ]);
      expect(items[1]).toMatchObject({
        actorEmail: platformEmail,
        organization: { name: `fe7-${run}` },
        details: { reason: 'Contratto sospeso' },
      });
    });

    it('cannot be changed or deleted', async () => {
      await expect(prisma.platformAuditLog.deleteMany({ where: { orgId } })).rejects.toThrow();
      await expect(
        prisma.platformAuditLog.updateMany({ where: { orgId }, data: { action: 'X' } }),
      ).rejects.toThrow();
    });
  });

  describe('state of the system and use of the AI (A5, FE8)', () => {
    it('reports database, deliveries, scheduler and configured services', async () => {
      const res = await get('/platform/health', bearer());
      expect(res.statusCode).toBe(200);
      const h = res.json<{
        data: {
          database: { reachable: boolean; latencyMs: number };
          outbox: Record<string, number | null>;
          services: Record<string, unknown>;
        };
      }>().data;
      expect(h.database.reachable).toBe(true);
      expect(h.database.latencyMs).toBeGreaterThanOrEqual(0);
      expect(Object.keys(h.outbox).sort()).toEqual(
        [
          'deadLetter',
          'deadLetterLast24h',
          'failed',
          'oldestPendingMinutes',
          'pending',
          'processing',
        ].sort(),
      );
      expect(h.services).toEqual({ telegram: false, whatsapp: false, webhook: false, ai: null });
      // Documents to read, storage and backup: counts and dates, never paths or file names.
      const extra = res.json<{
        data: {
          documents: Record<string, number | null>;
          storage: { driver: string; disk: Record<string, unknown> | null };
          backup: { configured: boolean };
        };
      }>().data;
      expect(Object.keys(extra.documents).sort()).toEqual(
        ['failedLast24h', 'oldestPendingMinutes', 'pending', 'processing'].sort(),
      );
      expect(extra.storage.driver).toBe('local');
      expect(Object.keys(extra.storage.disk ?? {}).sort()).toEqual(
        ['checkedAt', 'files', 'missingFiles', 'orphanFiles'].sort(),
      );
      expect(extra.backup).toEqual({
        configured: false,
        reachable: false,
        last: null,
        restoreCheck: null,
        nightly: null,
      });
      expect(res.body).not.toMatch(/runtime|storage-|SinfonIA-backup/);
    });

    it('counts the use of the AI by organization, without any error text', async () => {
      const trace = (outcome: string, tokens: number | null, error: string | null = null) =>
        prisma.aiTrace.create({
          data: {
            tenantId: orgId,
            requestId: `fe8-${run}-${randomUUID()}`,
            model: 'mistral-small-latest',
            provider: 'mistral',
            outcome,
            latencyMs: 400,
            totalTokens: tokens,
            error,
          },
        });
      await trace('SUCCESS', 120);
      await trace('SUCCESS', 80);
      await trace('ERROR', null, `dati riservati ${run}`);
      const res = await get('/platform/ai-usage?days=1', bearer());
      expect(res.statusCode).toBe(200);
      expect(res.body).not.toContain(`dati riservati ${run}`);
      const usage = res.json<{
        data: {
          byOrganization: Array<{
            orgId: string;
            requests: number;
            tokens: number;
            errors: number;
          }>;
        };
      }>().data;
      expect(usage.byOrganization.find((o) => o.orgId === orgId)).toMatchObject({
        requests: 3,
        tokens: 200,
        errors: 1,
      });
      expect((await get('/platform/ai-usage?days=3', bearer())).statusCode).toBe(400);
    });

    it('is refused with an organization token', async () => {
      const res = await get('/platform/health', authHeaders(orgId, adminId, 'ADMIN'));
      expect([401, 403]).toContain(res.statusCode);
    });
  });

  describe('module and functions of an organization (A02, A03)', () => {
    const patch = async (url: string, payload: object, headers: Record<string, string>) =>
      app.inject({
        method: 'PATCH',
        url,
        payload: { ...payload, verification: await verification() },
        headers,
      });
    let farmId = '';
    let farmAdmin = '';
    const farm = () => authHeaders(farmId, farmAdmin, 'ADMIN');

    beforeAll(async () => {
      farmId = (await new TenantRepository(prisma).createTenant({ name: `fe7-farm-${run}` })).id;
      farmAdmin = (
        await new UserRepository(prisma).createUser(farmId, {
          email: `farm-${run}@fe7.local`,
          role: 'ADMIN',
        })
      ).id;
    });

    it('is changed only from the console, with known modules and functions', async () => {
      const url = `/platform/organizations/${farmId}/modules`;
      const body = { module: 'agri', disabledFeatures: ['assistance'] };
      expect([401, 403]).toContain((await patch(url, body, farm())).statusCode);
      expect(
        (await patch(url, { module: 'agri', disabledFeatures: ['teleport'] }, bearer())).statusCode,
      ).toBe(400);
      expect(
        (await patch(url, { module: 'space', disabledFeatures: [] }, bearer())).statusCode,
      ).toBe(400);
      const res = await patch(url, body, bearer());
      expect(res.statusCode).toBe(200);
      const detail = await get(`/platform/organizations/${farmId}`, bearer());
      expect(
        detail.json<{ data: { module: string; disabledFeatures: string[] } }>().data,
      ).toMatchObject({ module: 'agri', disabledFeatures: ['assistance'] });
      // Recorded for the platform and, without the administrator's name, for the organization.
      expect(
        await prisma.platformAuditLog.count({
          where: { orgId: farmId, action: 'ORGANIZATION_MODULES_CHANGED' },
        }),
      ).toBe(1);
      expect(
        await prisma.auditLog.count({
          where: { tenantId: farmId, eventType: 'ORGANIZATION_MODULES_CHANGED', userId: null },
        }),
      ).toBe(1);
      // The same choice again changes nothing and records nothing.
      expect((await patch(url, body, bearer())).statusCode).toBe(200);
      expect(
        await prisma.platformAuditLog.count({
          where: { orgId: farmId, action: 'ORGANIZATION_MODULES_CHANGED' },
        }),
      ).toBe(1);
    });

    it('refuses a function turned off in the backend, whatever the role, and says so', async () => {
      const res = await get('/assistance', farm());
      expect(res.statusCode).toBe(403);
      expect(res.json<{ error: { code: string } }>().error.code).toBe('FEATURE_DISABLED');
      const me = await get('/auth/me', farm());
      expect(
        me.json<{ data: { current: { disabledFeatures: string[] } } }>().data.current
          .disabledFeatures,
      ).toEqual(['assistance']);
      // Turned on again, it works at the next request.
      await patch(
        `/platform/organizations/${farmId}/modules`,
        { module: 'agri', disabledFeatures: [] },
        bearer(),
      );
      expect((await get('/assistance', farm())).statusCode).toBe(200);
    });

    it('turns single functions on and off from the table, those of a sector only for it', async () => {
      /** One change of the table; when it is saved, the organization as it is now. */
      const put = async (
        feature: string,
        enabled: unknown,
        headers = bearer(),
        channel?: string,
      ) => {
        const change = { orgId: farmId, feature, enabled, ...(channel ? { channel } : {}) };
        const res = await patch('/platform/features', { changes: [change] }, headers);
        return res.statusCode === 204 ? get(`/platform/organizations/${farmId}`, bearer()) : res;
      };
      const catalog = await get('/platform/features', bearer());
      expect(catalog.statusCode).toBe(200);
      const { common, sector } = catalog.json<{
        data: { common: Array<{ id: string }>; sector: Array<{ id: string; modules: string[] }> };
      }>().data;
      expect(common.map((f) => f.id)).toContain('assistance');
      expect(sector.find((f) => f.id === 'field_book')?.modules).toEqual(['agri']);
      expect([401, 403]).toContain((await get('/platform/features', farm())).statusCode);

      // A function of the sector: off at first, on only from the console and only for its sector.
      expect([401, 403]).toContain((await put('field_book', true, farm())).statusCode);
      expect((await put('teleport', true)).statusCode).toBe(400);
      expect((await put('field_book', 'yes')).statusCode).toBe(400);
      const wrongSector = await put('business_startup', true);
      expect(wrongSector.statusCode).toBe(409);
      const on = await put('field_book', true);
      expect(on.statusCode).toBe(200);
      expect(on.json<{ data: { enabledFeatures: string[] } }>().data.enabledFeatures).toEqual([
        'field_book',
      ]);
      const me = await get('/auth/me', farm());
      expect(
        me
          .json<{
            data: { current: { sectorFeatures: Array<{ id: string; ready: boolean }> } };
          }>()
          .data.current.sectorFeatures.map((f) => [f.id, f.ready]),
      ).toEqual([['field_book', true]]);
      const where = async () =>
        (await get('/auth/me', farm())).json<{
          data: { current: { sectorFeatures: Array<{ dashboard: boolean; miniApp: boolean }> } };
        }>().data.current.sectorFeatures;
      // Only in the dashboard at first; the Mini App is chosen apart.
      expect(await where()).toMatchObject([{ dashboard: true, miniApp: false }]);
      expect((await put('field_book', true, bearer(), 'telegram')).statusCode).toBe(400);
      expect((await put('assistance', true, bearer(), 'miniapp')).statusCode).toBe(409);
      const inApp = await put('field_book', true, bearer(), 'miniapp');
      expect(inApp.json<{ data: { miniAppFeatures: string[] } }>().data.miniAppFeatures).toEqual([
        'field_book',
      ]);
      await put('field_book', false, bearer(), 'dashboard');
      expect(await where()).toMatchObject([{ id: 'field_book', dashboard: false, miniApp: true }]);
      await put('field_book', false, bearer(), 'miniapp');
      expect(await where()).toEqual([]);
      await put('field_book', true);
      // Every change recorded, for the platform and for the organization; the same again, not.
      const records = async () => [
        await prisma.platformAuditLog.count({
          where: { orgId: farmId, action: 'ORGANIZATION_FEATURE_CHANGED' },
        }),
        await prisma.auditLog.count({
          where: { tenantId: farmId, eventType: 'ORGANIZATION_FEATURE_CHANGED', userId: null },
        }),
      ];
      expect(await records()).toEqual([5, 5]);
      await put('field_book', true);
      expect(await records()).toEqual([5, 5]);
      // The name of this run: earlier runs leave organizations with the same prefix.
      const list = await get(`/platform/organizations?search=fe7-farm-${run}`, bearer());
      expect(
        list
          .json<{ data: { items: Array<{ id: string; enabledFeatures: string[] }> } }>()
          .data.items.find((o) => o.id === farmId)?.enabledFeatures,
      ).toEqual(['field_book']);

      // A common function: on unless turned off, refused by the backend when off.
      expect((await put('assistance', false)).statusCode).toBe(200);
      expect((await get('/assistance', farm())).statusCode).toBe(403);
      const back = await put('assistance', true);
      expect(back.json<{ data: { disabledFeatures: string[] } }>().data.disabledFeatures).toEqual(
        [],
      );
      expect((await get('/assistance', farm())).statusCode).toBe(200);

      // Another sector drops the functions of the old one; back to agriculture, nothing is on.
      const url = `/platform/organizations/${farmId}/modules`;
      const artisan = await patch(url, { module: 'artisan', disabledFeatures: [] }, bearer());
      expect(artisan.json<{ data: { enabledFeatures: string[] } }>().data.enabledFeatures).toEqual(
        [],
      );
      expect((await put('trade_licenses', true)).statusCode).toBe(200);
      const agri = await patch(
        url,
        {
          module: 'agri',
          disabledFeatures: [],
          enabledFeatures: ['risk_assessment', 'business_startup'],
          miniAppFeatures: ['business_startup', 'field_book'],
        },
        bearer(),
      );
      expect(agri.json<{ data: { miniAppFeatures: string[] } }>().data.miniAppFeatures).toEqual([
        'field_book',
      ]);
      // risk_assessment is of both sectors; business_startup only of crafts.
      expect(agri.json<{ data: { enabledFeatures: string[] } }>().data.enabledFeatures).toEqual([
        'risk_assessment',
      ]);
      await patch(
        url,
        { module: 'agri', disabledFeatures: [], enabledFeatures: [], miniAppFeatures: [] },
        bearer(),
      );
    });

    it('offers the kinds and fields of the module and checks them', async () => {
      const current = await get('/modules/current', farm());
      expect(current.statusCode).toBe(200);
      const module = current.json<{
        data: { id: string; defaultKind: string; practiceTypes: Array<{ kind: string }> };
      }>().data;
      expect(module.id).toBe('agri');
      expect(module.practiceTypes.map((t) => t.kind)).toEqual([
        'generic',
        'agri',
        // Fase 2B: the agricultural types.
        'agri_cap',
        'agri_grant',
        'agri_cert',
      ]);

      const created = await post(
        '/practices',
        { name: 'PAC 2027', kind: 'agri', fields: { procedure: 'pac', campaignYear: 2027 } },
        farm(),
      );
      expect(created.statusCode).toBe(201);
      const practice = created.json<{
        data: { id: string; kind: string; payload: { fields: object } };
      }>().data;
      expect(practice.kind).toBe('agri');
      expect(practice.payload.fields).toEqual({ procedure: 'pac', campaignYear: 2027 });

      // Without a kind: the module's default one.
      const plain = await post('/practices', { name: 'Senza tipo' }, farm());
      expect(plain.json<{ data: { kind: string } }>().data.kind).toBe('agri');

      const refused = [
        { name: 'Altro settore', kind: 'music' },
        { name: 'Campo ignoto', kind: 'agri', fields: { secret: 'x' } },
        { name: 'Valore errato', kind: 'agri', fields: { procedure: 'lottery' } },
        { name: 'Anno errato', kind: 'agri', fields: { campaignYear: 1800 } },
      ];
      for (const body of refused) {
        const res = await post('/practices', body, farm());
        expect(res.statusCode, body.name).toBe(400);
      }
      // Free metadata cannot smuggle fields past the module's checks.
      const smuggled = await post(
        '/practices',
        { name: 'Metadati', kind: 'agri', metadata: { fields: { secret: 'x' }, type: 'x' } },
        farm(),
      );
      expect(smuggled.statusCode).toBe(201);
      const payload = smuggled.json<{ data: { payload: Record<string, unknown> } }>().data.payload;
      expect(payload.fields).toBeUndefined();
      expect(payload.type).toBe('agri_practice');
    });

    it('sets a sub-state only of the type and in its common states', async () => {
      const created = await post('/practices', { name: 'Istruttoria', kind: 'agri' }, farm());
      const id = created.json<{ data: { id: string } }>().data.id;
      const set = (subState: string | null) =>
        post(`/practices/${id}/sub-state`, { subState }, farm());
      // «In istruttoria» is for SUBMITTED; the practice is CREATED.
      expect((await set('under_review')).statusCode).toBe(400);
      expect((await set('not_a_step')).statusCode).toBe(400);
      expect((await set('collecting_documents')).statusCode).toBe(200);
      const read = async () =>
        (await get(`/practices/${id}`, farm())).json<{ data: { subState: string | null } }>().data
          .subState;
      expect(await read()).toBe('collecting_documents');
      // A change of common state ends the step.
      expect(
        (await post(`/practices/${id}/transition`, { nextState: 'SUBMITTED' }, farm())).statusCode,
      ).toBe(200);
      expect(await read()).toBeNull();
      expect((await set('under_review')).statusCode).toBe(200);
      expect(await read()).toBe('under_review');
      expect(
        await prisma.auditLog.count({
          where: { tenantId: farmId, eventType: 'PRACTICE_SUB_STATE_CHANGED' },
        }),
      ).toBe(2);
    });
  });
  describe('logo of an organization (Telegram Mini App)', () => {
    const SVG =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><style>.a{fill:#fff}</style>' +
      '<path class="a" d="M0 0h10v10H0z"/></svg>';
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    const b64 = (text: string | Buffer) => Buffer.from(text).toString('base64');
    const put = (payload: unknown, headers: Record<string, string>) =>
      app.inject({
        method: 'POST',
        url: `/platform/organizations/${orgId}/logo`,
        payload: payload as object,
        headers,
      });
    const del = (headers: Record<string, string>) =>
      app.inject({ method: 'DELETE', url: `/platform/organizations/${orgId}/logo`, headers });
    const member = () => authHeaders(orgId, adminId, 'ADMIN');
    const logoOf = async () =>
      (await get('/organization/logo', member())).json<{
        data: { contentType: string; data: string } | null;
      }>().data;
    const pathOf = async () =>
      (await prisma.tenant.findUnique({ where: { id: orgId }, select: { logoPath: true } }))
        ?.logoPath ?? null;

    it('is set from the console (not with an organization token) and read by the members', async () => {
      expect(await logoOf()).toBeNull();
      const body = { contentType: 'image/svg+xml', data: b64(SVG) };
      expect([401, 403]).toContain((await put(body, member())).statusCode);
      const res = await put(body, bearer());
      expect(res.statusCode).toBe(200);
      expect(await logoOf()).toMatchObject({ contentType: 'image/svg+xml', data: b64(SVG) });
      const detail = await get(`/platform/organizations/${orgId}`, bearer());
      expect(detail.json<{ data: { logoUpdatedAt: string | null } }>().data.logoUpdatedAt).not.toBe(
        null,
      );
      expect(
        await prisma.platformAuditLog.count({
          where: { orgId, action: 'ORGANIZATION_LOGO_CHANGED' },
        }),
      ).toBe(1);
      expect(
        await prisma.auditLog.count({
          where: { tenantId: orgId, eventType: 'ORGANIZATION_LOGO_CHANGED', userId: null },
        }),
      ).toBe(1);
    });

    it('refuses active content, a wrong format and files too large', async () => {
      const refused = [
        { contentType: 'image/svg+xml', data: b64('<svg><script>alert(1)</script></svg>') },
        { contentType: 'image/svg+xml', data: b64('<svg><rect onload="x()"/></svg>') },
        {
          contentType: 'image/svg+xml',
          data: b64('<svg><image href="https://x.it/a.png"/></svg>'),
        },
        { contentType: 'image/svg+xml', data: b64('<!DOCTYPE svg [<!ENTITY a "b">]><svg/>') },
        { contentType: 'image/png', data: b64(SVG) },
        { contentType: 'image/gif', data: b64('GIF89a') },
        { contentType: 'image/png', data: b64(Buffer.concat([PNG, Buffer.alloc(210 * 1024)])) },
      ];
      for (const body of refused) {
        const res = await put(body, bearer());
        expect([400, 413], body.data.slice(0, 20)).toContain(res.statusCode);
      }
      expect((await logoOf())?.contentType).toBe('image/svg+xml');
    });

    it('replaces the file and removes it, with nothing left in the storage', async () => {
      const first = await pathOf();
      expect((await put({ contentType: 'image/png', data: b64(PNG) }, bearer())).statusCode).toBe(
        200,
      );
      const second = await pathOf();
      expect(second).not.toBe(first);
      expect(existsSync(path.join(storageDir, first!))).toBe(false);
      expect((await logoOf())?.contentType).toBe('image/png');
      expect((await del(bearer())).statusCode).toBe(200);
      expect(await logoOf()).toBeNull();
      expect(existsSync(path.join(storageDir, second!))).toBe(false);
      expect(
        await prisma.platformAuditLog.count({
          where: { orgId, action: 'ORGANIZATION_LOGO_REMOVED' },
        }),
      ).toBe(1);
    });

    it('is set and removed by an administrator of the organization from the settings', async () => {
      const own = (method: 'POST' | 'DELETE', headers: Record<string, string>, payload?: object) =>
        app.inject({ method, url: '/organization/logo', headers, ...(payload ? { payload } : {}) });
      const body = { contentType: 'image/svg+xml', data: b64(SVG) };
      // A member who is not an administrator: refused.
      const notAdmin = authHeaders(orgId, memberId, 'MEMBER');
      expect((await own('POST', notAdmin, body)).statusCode).toBe(403);
      expect(await logoOf()).toBeNull();

      expect((await own('POST', member(), body)).statusCode).toBe(200);
      expect(await logoOf()).toMatchObject({ contentType: 'image/svg+xml', data: b64(SVG) });
      // The same checks as the console.
      const bad = { contentType: 'image/svg+xml', data: b64('<svg><script>x()</script></svg>') };
      expect((await own('POST', member(), bad)).statusCode).toBe(400);
      const first = await pathOf();
      expect((await own('DELETE', notAdmin)).statusCode).toBe(403);
      expect((await own('DELETE', member())).statusCode).toBe(200);
      expect(await logoOf()).toBeNull();
      expect(existsSync(path.join(storageDir, first!))).toBe(false);
      // In the activity log of the organization, with who did it; not in the platform log.
      for (const eventType of ['ORGANIZATION_LOGO_CHANGED', 'ORGANIZATION_LOGO_REMOVED']) {
        expect(
          await prisma.auditLog.count({ where: { tenantId: orgId, eventType, userId: adminId } }),
        ).toBe(1);
      }
      expect(await prisma.platformAuditLog.count({ where: { actorUserId: adminId } })).toBe(0);
    });
  });

  describe('network and companies from the console (Cantiere 1, voce 17)', () => {
    let networkId = '';
    let companyId = '';
    let companyAdmin = '';

    beforeAll(async () => {
      const tenants = new TenantRepository(prisma);
      networkId = (await tenants.createTenant({ name: `fe7-rete-${run}` })).id;
      await prisma.tenant.update({ where: { id: networkId }, data: { type: 'NETWORK' } });
      companyId = (await tenants.createTenant({ name: `fe7-azienda-${run}` })).id;
      companyAdmin = (
        await new UserRepository(prisma).createUser(companyId, {
          email: `azienda-${run}@fe7.local`,
          role: 'ADMIN',
        })
      ).id;
    });

    it('invites a company into a network; the company still has to confirm', async () => {
      const url = `/platform/organizations/${networkId}/network-members`;
      // Not with an organization token, and only into a network.
      expect([401, 403]).toContain(
        (await post(url, { orgId: companyId }, authHeaders(companyId, companyAdmin, 'ADMIN')))
          .statusCode,
      );
      expect(
        (
          await post(
            `/platform/organizations/${companyId}/network-members`,
            { orgId: networkId },
            bearer(),
          )
        ).statusCode,
      ).toBe(403);
      const res = await post(url, { orgId: companyId }, bearer());
      expect(res.statusCode).toBe(201);
      expect((await post(url, { orgId: companyId }, bearer())).statusCode).toBe(409);

      const links = await get(`/platform/organizations/${networkId}/links`, bearer());
      expect(links.json<{ data: object }>().data).toMatchObject({
        isNetwork: true,
        members: [{ orgId: companyId, name: `fe7-azienda-${run}`, status: 'PENDING' }],
        networks: [],
      });
      const company = await get(`/platform/organizations/${companyId}/links`, bearer());
      expect(company.json<{ data: object }>().data).toMatchObject({
        isNetwork: false,
        networks: [{ orgId: networkId, status: 'PENDING' }],
      });

      // The company sees it and confirms it like any other invitation.
      const mine = await get('/memberships', authHeaders(companyId, companyAdmin, 'ADMIN'));
      const relationId = mine.json<{ data: Array<{ relationId: string }> }>().data[0].relationId;
      expect(
        (
          await post(
            `/memberships/${relationId}/confirm`,
            {},
            authHeaders(companyId, companyAdmin, 'ADMIN'),
          )
        ).statusCode,
      ).toBe(200);

      // Recorded for the platform, and in the network's log without the administrator's name.
      expect(
        await prisma.platformAuditLog.count({
          where: { orgId: networkId, action: 'NETWORK_INVITATION_SENT' },
        }),
      ).toBe(1);
      expect(
        await prisma.auditLog.count({
          where: { tenantId: networkId, eventType: 'NETWORK_INVITATION_SENT', userId: null },
        }),
      ).toBe(1);
    });
  });
});
