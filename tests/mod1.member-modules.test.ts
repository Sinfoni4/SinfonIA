/**
 * Fase MOD-1: a network or a CAA sees the modules of the companies it follows and switches their
 * functions on or off directly. Data in this file are «dato di prova».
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
  listMemberModules,
  setMemberFeature,
  type MemberModulesView,
} from '../src/core/network/member-modules.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe.runIf(Boolean(DATABASE_URL))('modules of the companies followed (MOD-1)', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org: Record<string, string> = {};
  const user: Record<string, string> = {};

  const feature = (view: MemberModulesView, module: string, id: string) => {
    const sector = view.sectors.find((s) => s.module === module)!;
    return [...sector.modules.flatMap((m) => m.features), ...sector.extraFeatures].find(
      (f) => f.id === id,
    )!;
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    const make = async (
      key: string,
      data: { type?: 'NETWORK' | 'CAA' | 'COMPANY'; module?: string; enabledFeatures?: string[] },
    ) => {
      org[key] = (await tenants.createTenant({ name: `${key} prova ${run}` })).id;
      await prisma.tenant.update({ where: { id: org[key] }, data });
    };
    await make('rete', { type: 'NETWORK' });
    await make('caa', { type: 'CAA' });
    await make('agricola', { module: 'agri', enabledFeatures: ['land', 'field_book'] });
    await make('artigiana', { module: 'artisan' });
    await make('invitata', { module: 'agri' });
    await make('estranea', { module: 'agri' });
    await make('delegante', { module: 'agri', enabledFeatures: ['field_book'] });
    await make('scaduta', { module: 'agri' });
    user.rete = (
      await users.createUser(org.rete, { email: `rete-${run}@mod1.local`, role: 'ADMIN' })
    ).id;
    user.reteOp = (
      await users.createUser(org.rete, { email: `rete-op-${run}@mod1.local`, role: 'OPERATOR' })
    ).id;
    user.caa = (
      await users.createUser(org.caa, { email: `caa-${run}@mod1.local`, role: 'ADMIN' })
    ).id;
    user.agricola = (
      await users.createUser(org.agricola, { email: `az-${run}@mod1.local`, role: 'ADMIN' })
    ).id;
    await prisma.organizationRelation.createMany({
      data: [
        {
          parentOrgId: org.rete,
          childOrgId: org.agricola,
          status: 'ACTIVE',
          requestedBy: user.rete,
          startedAt: new Date(),
        },
        {
          parentOrgId: org.rete,
          childOrgId: org.artigiana,
          status: 'ACTIVE',
          requestedBy: user.rete,
          startedAt: new Date(),
        },
        { parentOrgId: org.rete, childOrgId: org.invitata, requestedBy: user.rete },
      ],
    });
    const grant = (grantorOrgId: string, validUntil: Date) => ({
      grantorOrgId,
      granteeType: 'ORGANIZATION' as const,
      granteeOrgId: org.caa,
      scope: { pac: true },
      operations: ['READ' as const],
      validFrom: new Date(Date.now() - 86_400_000),
      validUntil,
    });
    await prisma.accessGrant.createMany({
      data: [
        grant(org.delegante, new Date(Date.now() + 30 * 86_400_000)),
        grant(org.scaduta, new Date(Date.now() - 3_600_000)),
      ],
    });

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3015',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-mod1',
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
      practiceService: practices,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService: practices }),
      contextService: new ContextService(practices),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  it('shows a network its active members, sector by sector, with the catalog and who has what on', async () => {
    const view = await listMemberModules(prisma, org.rete);
    expect(view.kind).toBe('network');
    expect(view.companies).toBe(2);
    expect(view.sectors.map((s) => s.module)).toEqual(['agri', 'artisan']);
    const agri = view.sectors[0];
    expect(agri.companies).toEqual([{ orgId: org.agricola, name: `agricola prova ${run}` }]);
    expect(agri.edition).not.toBeNull();
    expect(agri.modules.length).toBeGreaterThan(0);
    expect(feature(view, 'agri', 'land').dashboard).toEqual([org.agricola]);
    // «Terreni» belongs to no module of the catalog: it is listed apart, not left out.
    expect(agri.extraFeatures.map((f) => f.id)).toContain('land');
    const fieldBook = agri.modules.find((m) => m.features.some((f) => f.id === 'field_book'))!;
    expect(fieldBook.companiesOn).toBe(1);
    // A sector without a catalog lists its functions.
    const artisan = view.sectors[1];
    expect(artisan.modules).toEqual([]);
    expect(artisan.extraFeatures.map((f) => f.id)).toContain('business_startup');
    // No data of the companies beyond name and functions.
    expect(JSON.stringify(view)).not.toContain('invitata');
    expect(JSON.stringify(view)).not.toContain('estranea');
  });

  it('shows a CAA the companies that delegate it now', async () => {
    const view = await listMemberModules(prisma, org.caa);
    expect(view.kind).toBe('caa');
    expect(view.sectors[0].companies.map((c) => c.orgId)).toEqual([org.delegante]);
    expect(feature(view, 'agri', 'field_book').dashboard).toEqual([org.delegante]);
  });

  it('switches a function on and off, logs it on both sides and counts the activation', async () => {
    const on = await setMemberFeature(prisma, {
      managerOrgId: org.rete,
      actorUserId: user.rete,
      companyOrgId: org.agricola,
      feature: 'pac_campaign',
      channel: 'miniapp',
      enabled: true,
    });
    expect(on).toEqual({ dashboard: false, miniApp: true });
    const company = await prisma.tenant.findUniqueOrThrow({ where: { id: org.agricola } });
    expect(company.miniAppFeatures).toContain('pac_campaign');
    expect(company.enabledFeatures).toEqual(['land', 'field_book']);
    const companyLog = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId: org.agricola, eventType: 'MEMBER_FEATURE_CHANGED' },
    });
    expect(companyLog.payload).toMatchObject({
      organization: `rete prova ${run}`,
      by: 'network',
      channel: 'miniapp',
      action: 'enabled',
    });
    const networkLog = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId: org.rete, eventType: 'MEMBER_COMPANY_FEATURE_CHANGED' },
    });
    expect(companyLog.userId).toBeNull();
    expect(networkLog.payload).toMatchObject({ organization: `agricola prova ${run}` });
    expect(networkLog.userId).toBe(user.rete);
    const usage = await prisma.usageEvent.findMany({
      where: { tenantId: org.agricola, kind: 'MODULE_ACTIVATED' },
    });
    expect(usage).toHaveLength(1);
    expect(usage[0].actorOrgId).toBe(org.rete);

    // The same again changes nothing and logs nothing.
    await setMemberFeature(prisma, {
      managerOrgId: org.rete,
      actorUserId: user.rete,
      companyOrgId: org.agricola,
      feature: 'pac_campaign',
      channel: 'miniapp',
      enabled: true,
    });
    expect(
      await prisma.auditLog.count({
        where: { tenantId: org.agricola, eventType: 'MEMBER_FEATURE_CHANGED' },
      }),
    ).toBe(1);

    const off = await setMemberFeature(prisma, {
      managerOrgId: org.rete,
      actorUserId: user.rete,
      companyOrgId: org.agricola,
      feature: 'land',
      channel: 'dashboard',
      enabled: false,
    });
    expect(off).toEqual({ dashboard: false, miniApp: false });
    expect(
      await prisma.usageEvent.count({
        where: { tenantId: org.agricola, kind: 'MODULE_ACTIVATED' },
      }),
    ).toBe(1);
  });

  it('refuses companies not followed, functions of another sector or still in preparation', async () => {
    const set = (managerOrgId: string, companyOrgId: string, feat: string, enabled = true) =>
      setMemberFeature(prisma, {
        managerOrgId,
        actorUserId: user.rete,
        companyOrgId,
        feature: feat,
        channel: 'dashboard',
        enabled,
      });
    await expect(set(org.rete, org.invitata, 'land')).rejects.toThrow("non è un'aderente attiva");
    await expect(set(org.rete, org.estranea, 'land')).rejects.toThrow("non è un'aderente attiva");
    await expect(set(org.caa, org.scaduta, 'land')).rejects.toThrow('delega attiva');
    await expect(set(org.caa, org.agricola, 'land')).rejects.toThrow('delega attiva');
    await expect(set(org.rete, org.agricola, 'excise_refund')).rejects.toThrow('non è del settore');
    await expect(set(org.rete, org.artigiana, 'business_startup')).rejects.toThrow(
      'in preparazione',
    );
    await expect(set(org.rete, org.agricola, 'non_esiste')).rejects.toThrow('not found');
    // A company is not a manager.
    await expect(set(org.agricola, org.agricola, 'land')).rejects.toThrow('solo per reti');
  });

  it('is open to the administrators of a network or a CAA only', async () => {
    const get = (headers: Record<string, string>) =>
      app.inject({ method: 'GET', url: '/network/member-modules', headers });
    expect((await get(authHeaders(org.rete, user.rete, 'ADMIN'))).statusCode).toBe(200);
    expect((await get(authHeaders(org.caa, user.caa, 'ADMIN'))).statusCode).toBe(200);
    expect((await get(authHeaders(org.rete, user.reteOp, 'OPERATOR'))).statusCode).toBe(403);
    expect((await get(authHeaders(org.agricola, user.agricola, 'ADMIN'))).statusCode).toBe(403);

    const post = (headers: Record<string, string>, payload: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url: `/network/member-modules/${org.delegante}/features`,
        headers,
        payload,
      });
    const body = { feature: 'waste_records', channel: 'dashboard', enabled: true };
    const ok = await post(authHeaders(org.caa, user.caa, 'ADMIN'), body);
    expect(ok.statusCode).toBe(200);
    expect(ok.json<{ data: unknown }>().data).toEqual({ dashboard: true, miniApp: false });
    expect((await post(authHeaders(org.rete, user.rete, 'ADMIN'), body)).statusCode).toBe(403);
    expect(
      (await post(authHeaders(org.caa, user.caa, 'ADMIN'), { ...body, channel: 'sms' })).statusCode,
    ).toBe(400);
  });
});
