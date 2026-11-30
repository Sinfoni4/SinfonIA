/**
 * Fase 2E-2 (spec §2.9, §2.11): notices, communications and activations are counted once; the space
 * of the files is summed when read; monthly quotas give a warning at 80% and 100%, once per month,
 * and never block; the home of a network shows only what the network owns.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { NotificationLogService } from '../src/core/notifications/notification-log.service.js';
import { UsageQuotaHandler } from '../src/core/outbox/usage-quota.handler.js';
import { setOrganizationFeature } from '../src/core/platform/platform.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import {
  checkQuotas,
  formatQuotaNotice,
  monthOf,
  setQuotas,
  storageOf,
  UsageQuotaError,
} from '../src/core/usage/usage-quotas.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe('quota notices (Fase 2E-2)', () => {
  it('says the threshold, the month and that nothing stops', () => {
    const at80 = formatQuotaNotice(
      { kind: 'OCR_PAGES', period: '2026-11', threshold: 80, used: 160, quota: 200 },
      'https://app.test/app/attivita/consumi',
    );
    expect(at80).toContain(
      "Avete usato l'80% della quota di pagine lette con OCR prevista per novembre (160 su 200).",
    );
    expect(at80).toContain('il servizio continua a funzionare');
    expect(at80).toContain('https://app.test/app/attivita/consumi');
    expect(
      formatQuotaNotice({
        kind: 'AI_CALL',
        period: '2026-12',
        threshold: 100,
        used: 52,
        quota: 50,
      }),
    ).toContain(
      "Avete raggiunto la quota di richieste all'assistente prevista per dicembre (52 su 50).",
    );
    expect(monthOf(new Date('2026-11-30T10:00:00Z'))).toBe('2026-11');
  });
});

type Json = { data: Record<string, unknown>; error?: { code: string; message: string } };

describe.runIf(Boolean(DATABASE_URL))('usage and homes of Fase 2E-2 with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', network: '' };
  const people = { admin: '', member: '', netAdmin: '', netOperator: '', platform: '' };
  const adminChat = `4${Date.now() % 1_000_000_000}`;

  const call = async (
    method: 'GET' | 'PUT',
    url: string,
    headers: Record<string, string>,
    payload?: object,
  ) => {
    const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
    return { status: res.statusCode, body: res.json<Json>() };
  };
  const usageOf = async (kind: string) =>
    (
      await prisma.usageEvent.aggregate({
        where: { tenantId: org.farm, kind: kind as never },
        _sum: { quantity: true },
      })
    )._sum.quantity ?? 0;

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: `Azienda 2E2 ${run}`, module: 'agri' })).id;
    org.network = (await tenants.createTenant({ name: `Rete 2E2 ${run}`, module: 'agri' })).id;
    await prisma.tenant.update({ where: { id: org.network }, data: { type: 'NETWORK' } });
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@pr2e2.local`, role })).id;
    people.admin = await user(org.farm, 'admin', 'ADMIN');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.netAdmin = await user(org.network, 'netadmin', 'ADMIN');
    people.netOperator = await user(org.network, 'netop', 'OPERATOR');
    people.platform = await user(org.network, 'platform', 'ADMIN');
    await prisma.user.update({
      where: { id: people.platform },
      data: { platformRole: 'PLATFORM_ADMIN' },
    });
    await prisma.channelIdentity.create({
      data: { userId: people.admin, channel: 'TELEGRAM', externalId: adminChat },
    });
    await prisma.organizationRelation.create({
      data: {
        parentOrgId: org.network,
        childOrgId: org.farm,
        status: 'ACTIVE',
        startedAt: new Date(),
      },
    });
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3028',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-usage-2e2',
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

  // --- new counters ------------------------------------------------------------------------------

  it('counts each notice delivered once, never the deferred or failed ones', async () => {
    const log = new NotificationLogService(prisma);
    const message = randomUUID();
    const entry = (target: string, outcome: 'SENT' | 'RETRY' | 'FAILED' | 'DEFERRED') => ({
      tenantId: org.farm,
      outboxMessageId: message,
      eventType: 'COMPLIANCE_DEADLINE_REMINDER',
      target,
      outcome,
    });
    await log.record([entry('telegram:1', 'SENT'), entry('telegram:2', 'DEFERRED')]);
    await log.record([entry('telegram:2', 'RETRY'), entry('webhook', 'FAILED')]);
    // A retry that reaches both: the first is not counted twice.
    await log.record([entry('telegram:1', 'SENT'), entry('telegram:2', 'SENT')]);
    expect(await usageOf('NOTIFICATION_SENT')).toBe(2);
  });

  it('counts a function turned on, not one turned off', async () => {
    const actor = { userId: people.platform, email: 'p@x' };
    await setOrganizationFeature(prisma, org.farm, { feature: 'deadlines', enabled: false }, actor);
    await setOrganizationFeature(prisma, org.farm, { feature: 'deadlines', enabled: true }, actor);
    await setOrganizationFeature(prisma, org.farm, { feature: 'deadlines', enabled: true }, actor);
    expect(await usageOf('MODULE_ACTIVATED')).toBe(1);
  });

  it('sums the space of the files when read', async () => {
    const before = await storageOf(prisma, org.farm);
    const practice = await prisma.practice.create({
      data: { tenantId: org.farm, userId: people.admin, payload: { name: 'Prova' } },
    });
    await prisma.practiceAttachment.create({
      data: {
        tenantId: org.farm,
        practiceId: practice.id,
        fileName: 'a.pdf',
        mimeType: 'application/pdf',
        fileSize: 1500,
        storagePath: `x/${run}/a.pdf`,
      } as never,
    });
    const after = await storageOf(prisma, org.farm);
    expect(after.practices - before.practices).toBe(1500);
    expect(after.total).toBe(after.practices + after.archive + after.registers);
  });

  // --- quotas -------------------------------------------------------------------------------------

  it('lets only the platform set quotas, and shows them to the organization', async () => {
    const denied = await call(
      'PUT',
      `/platform/organizations/${org.farm}/quotas`,
      authHeaders(org.farm, people.admin, 'ADMIN'),
      {
        quotas: [{ kind: 'NOTIFICATION_SENT', monthlyLimit: 2 }],
      },
    );
    // The platform routes do not exist for who is not of the platform.
    expect([401, 403]).toContain(denied.status);
    // The console (a platform session) goes through the service; its checks are the same.
    await expect(
      setQuotas(prisma, {
        orgId: org.farm,
        quotas: [{ kind: 'NOTIFICATION_SENT', monthlyLimit: 0 }],
        actorUserId: people.platform,
      }),
    ).rejects.toBeInstanceOf(UsageQuotaError);
    await setQuotas(prisma, {
      orgId: org.farm,
      quotas: [
        { kind: 'NOTIFICATION_SENT', monthlyLimit: 2 },
        { kind: 'OCR_PAGES', monthlyLimit: 100 },
      ],
      actorUserId: people.platform,
    });
    const usage = await call(
      'GET',
      '/usage?period=month',
      authHeaders(org.farm, people.admin, 'ADMIN'),
    );
    expect(usage.body.data.quotas).toEqual(
      expect.arrayContaining([
        { kind: 'NOTIFICATION_SENT', monthlyLimit: 2, used: 2, percent: 100 },
        { kind: 'OCR_PAGES', monthlyLimit: 100, used: 0, percent: 0 },
      ]),
    );
    expect(typeof (usage.body.data.storage as { practices: unknown }).practices).toBe('number');
    // Removing one.
    await setQuotas(prisma, {
      orgId: org.farm,
      quotas: [{ kind: 'OCR_PAGES', monthlyLimit: null }],
      actorUserId: people.platform,
    });
    expect(await prisma.usageQuota.count({ where: { tenantId: org.farm } })).toBe(1);
    expect(
      await prisma.auditLog.count({
        where: { tenantId: org.farm, eventType: 'USAGE_QUOTAS_CHANGED' },
      }),
    ).toBe(2);
  });

  it('warns once at the highest threshold reached this month, then never again', async () => {
    const first = await checkQuotas(prisma, org.farm);
    expect(first.warned).toBe(1);
    const warnings = await prisma.usageQuotaWarning.findMany({
      where: { tenantId: org.farm },
      select: { threshold: true },
    });
    expect(warnings.map((w) => w.threshold).sort()).toEqual([100, 80]);
    expect((await checkQuotas(prisma, org.farm)).warned).toBe(0);
    const notices = await prisma.outboxMessage.findMany({
      where: { tenantId: org.farm, eventType: 'USAGE_QUOTA_REACHED' },
    });
    expect(notices).toHaveLength(1);
    expect(notices[0].payload).toMatchObject({ kind: 'NOTIFICATION_SENT', threshold: 100 });
    const sent: string[] = [];
    const deliveries = await new UsageQuotaHandler(prisma, {
      telegram: {
        sendMessage: (chatId: string, text: string) => {
          sent.push(`${chatId}|${text}`);
          return Promise.resolve();
        },
        sendDocument: () => Promise.resolve(),
      },
    }).resolveDeliveries({ ...notices[0], claimToken: randomUUID(), deliveredTargets: [] });
    expect(deliveries.map((d) => d.target)).toEqual([`telegram:${adminChat}`]);
    await deliveries[0].send();
    expect(sent[0]).toContain('Avete raggiunto la quota di avvisi inviati');
  });

  // --- homes -------------------------------------------------------------------------------------

  it('gives the home of a company its archive, communications and functions within grants', async () => {
    await prisma.companyDocument.create({
      data: {
        orgId: org.farm,
        title: 'Visura',
        category: 'other',
        source: 'dashboard',
        uploadedBy: people.admin,
        expiresOn: new Date(Date.now() + 10 * 86_400_000),
      } as never,
    });
    const admin = await call(
      'GET',
      '/dashboard/overview',
      authHeaders(org.farm, people.admin, 'ADMIN'),
    );
    expect(admin.body.data).toMatchObject({
      archive: { toVerify: 1, expiring: 1 },
      communicationsUnread: 0,
    });
    // A member sees only what they sent to the archive.
    const member = await call(
      'GET',
      '/dashboard/overview',
      authHeaders(org.farm, people.member, 'MEMBER'),
    );
    expect(member.body.data).toMatchObject({ archive: { toVerify: 0, expiring: 0 } });
  });

  it('gives a network its own numbers only, to its staff', async () => {
    const box = await call(
      'GET',
      '/network/dashboard',
      authHeaders(org.network, people.netOperator, 'OPERATOR'),
    );
    expect(box.status).toBe(200);
    expect(box.body.data).toMatchObject({
      members: { active: 1, pending: 0 },
      requests: { open: 0, overdue: 0 },
      communications: { sent: 0, reached: 0, read: 0 },
    });
    // Not a network; not staff.
    expect(
      (await call('GET', '/network/dashboard', authHeaders(org.farm, people.admin, 'ADMIN')))
        .status,
    ).toBe(403);
  });
});
