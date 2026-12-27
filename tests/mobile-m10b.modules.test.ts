/**
 * M10b-2: the administrator of an organization turns its functions on and off, among those the
 * platform allows (docs/mobile/PIANO_M10B.md). Data in this file are «dato di prova».
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { listMemberModules, setMemberFeature } from '../src/core/network/member-modules.service.js';
import { setOwnFeature, type OwnFeatures } from '../src/core/organization/own-features.service.js';
import {
  setFeatureAccess,
  setOrganizationFeature,
  setOrganizationModules,
} from '../src/core/platform/platform.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe.runIf(Boolean(DATABASE_URL))('own functions of an organization (M10b-2)', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org: Record<string, string> = {};
  const user: Record<string, string> = {};
  let platform: { userId: string };

  const lists = (key: string) =>
    prisma.tenant.findUniqueOrThrow({
      where: { id: org[key] },
      select: {
        enabledFeatures: true,
        miniAppFeatures: true,
        disabledFeatures: true,
        availableFeatures: true,
        lockedFeatures: true,
      },
    });
  const post = (payload: object, key = 'azienda', who = 'admin', role = 'ADMIN') =>
    app.inject({
      method: 'POST',
      url: '/organization/features',
      payload,
      headers: authHeaders(org[key], user[who], role as 'ADMIN'),
    });
  const read = async (key = 'azienda', who = 'admin') => {
    const res = await app.inject({
      method: 'GET',
      url: '/organization/features',
      headers: authHeaders(org[key], user[who], 'ADMIN'),
    });
    expect(res.statusCode).toBe(200);
    return res.json<{ data: OwnFeatures }>().data;
  };
  const code = (res: { json: <T>() => T }) => res.json<{ error: { code: string } }>().error.code;

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    for (const [key, data] of Object.entries({
      azienda: { module: 'agri', availableFeatures: ['land'] },
      altra: { module: 'agri' },
      rete: { type: 'NETWORK' as const },
      rete2: { type: 'NETWORK' as const },
    })) {
      org[key] = (await tenants.createTenant({ name: `${key} m10b ${run}` })).id;
      await prisma.tenant.update({ where: { id: org[key] }, data });
    }
    const person = async (key: string, orgKey: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') => {
      user[key] = (
        await users.createUser(org[orgKey], { email: `${key}-${run}@m10b.local`, role })
      ).id;
    };
    await person('admin', 'azienda', 'ADMIN');
    await person('operatore', 'azienda', 'OPERATOR');
    await person('membro', 'azienda', 'MEMBER');
    await person('altraAdmin', 'altra', 'ADMIN');
    await person('rete', 'rete', 'ADMIN');
    await person('rete2', 'rete2', 'ADMIN');
    platform = { userId: user.rete };
    await prisma.organizationRelation.createMany({
      data: ['rete', 'rete2'].map((k) => ({
        parentOrgId: org[k],
        childOrgId: org.azienda,
        status: 'ACTIVE' as const,
        requestedBy: user[k],
        startedAt: new Date(),
      })),
    });
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3015',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-m10b',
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

  it('turns on an available module, apart in the dashboard and on the phone', async () => {
    const res = await post({ feature: 'land', enabled: true, channel: 'dashboard' });
    expect(res.statusCode).toBe(200);
    const land = res.json<{ data: OwnFeatures }>().data.features.find((f) => f.id === 'land');
    expect(land).toMatchObject({
      available: true,
      dashboard: true,
      miniApp: false,
      lastChange: { by: 'organization', name: `admin-${run}@m10b.local` },
    });
    expect((await post({ feature: 'land', enabled: true, channel: 'miniapp' })).statusCode).toBe(
      200,
    );
    expect(await lists('azienda')).toMatchObject({
      enabledFeatures: ['land'],
      miniAppFeatures: ['land'],
    });
    // The same again records nothing.
    await post({ feature: 'land', enabled: true, channel: 'miniapp' });
    expect(
      await prisma.auditLog.count({
        where: { tenantId: org.azienda, eventType: 'OWN_FEATURE_CHANGED', userId: user.admin },
      }),
    ).toBe(2);
    expect(
      await prisma.usageEvent.count({ where: { tenantId: org.azienda, kind: 'MODULE_ACTIVATED' } }),
    ).toBe(2);
  });

  it('refuses what the platform did not make available, even called directly', async () => {
    const refused = await post({ feature: 'field_book', enabled: true, channel: 'dashboard' });
    expect(refused.statusCode).toBe(403);
    expect(code(refused)).toBe('FEATURE_NOT_AVAILABLE');
    const wrong = await post({ feature: 'excise_refund', enabled: true, channel: 'dashboard' });
    expect(wrong.statusCode).toBe(400);
    expect(code(wrong)).toBe('FEATURE_NOT_IN_SECTOR');
    for (const body of [
      { feature: 'teleport', enabled: true },
      { feature: 'land', enabled: true },
      { feature: 'documents', enabled: false, channel: 'dashboard' },
      { feature: 'land', enabled: true, channel: 'dashboard', orgId: org.altra },
    ]) {
      expect((await post(body)).statusCode).toBe(400);
    }
    expect((await lists('azienda')).enabledFeatures).toEqual(['land']);
  });

  it('is only for administrators, and only for their own organization', async () => {
    const body = { feature: 'land', enabled: false, channel: 'dashboard' };
    expect((await post(body, 'azienda', 'operatore', 'OPERATOR')).statusCode).toBe(403);
    expect((await post(body, 'azienda', 'membro', 'MEMBER')).statusCode).toBe(403);
    expect([401, 403]).toContain((await post(body, 'azienda', 'altraAdmin')).statusCode);
    expect((await lists('azienda')).enabledFeatures).toEqual(['land']);
  });

  it('turns a common function off and on, unless the platform locked it', async () => {
    const off = await post({ feature: 'assistance', enabled: false });
    expect(off.statusCode).toBe(200);
    const asked = () =>
      app.inject({
        method: 'GET',
        url: '/assistance',
        headers: authHeaders(org.azienda, user.admin, 'ADMIN'),
      });
    expect((await asked()).statusCode).toBe(403);
    expect((await post({ feature: 'assistance', enabled: true })).statusCode).toBe(200);
    expect((await asked()).statusCode).toBe(200);

    // What the platform turns off stays off: the administrator cannot send phrases to the AI.
    await setOrganizationFeature(
      prisma,
      org.azienda,
      { feature: 'ai_chat', enabled: false },
      platform,
    );
    const refused = await post({ feature: 'ai_chat', enabled: true });
    expect(refused.statusCode).toBe(403);
    expect(code(refused)).toBe('FEATURE_LOCKED');
    expect((await read()).common.find((f) => f.id === 'ai_chat')).toMatchObject({
      on: false,
      locked: true,
      lastChange: { by: 'platform', name: null },
    });
    // Unlocked without turning it on: then it is the administrator's choice.
    await setFeatureAccess(prisma, org.azienda, { feature: 'ai_chat', allowed: true }, platform);
    expect((await lists('azienda')).disabledFeatures).toEqual(['ai_chat']);
    expect((await post({ feature: 'ai_chat', enabled: true })).statusCode).toBe(200);
    expect((await lists('azienda')).disabledFeatures).toEqual([]);
  });

  it('keeps the home of the dashboard and of the phone when deadlines or documents are off', async () => {
    const practice = await prisma.practice.create({
      data: { tenantId: org.azienda, userId: user.admin, status: 'CREATED', payload: {} },
    });
    await prisma.documentRequest.create({
      data: {
        tenantId: org.azienda,
        practiceId: practice.id,
        requestedBy: user.admin,
        message: 'Documento di prova',
      },
    });
    const get = async (url: string) => {
      const res = await app.inject({
        method: 'GET',
        url,
        headers: authHeaders(org.azienda, user.admin, 'ADMIN'),
      });
      expect(res.statusCode).toBe(200);
      return res.json<{
        data: { requests: unknown[]; practices: unknown[]; deadlines: unknown };
      }>().data;
    };
    expect((await get('/miniapp/summary')).requests).toHaveLength(1);
    for (const feature of ['deadlines', 'documents']) {
      expect((await post({ feature, enabled: false })).statusCode).toBe(200);
    }
    expect(await get('/miniapp/summary')).toMatchObject({
      practices: [{ openRequests: 0 }],
      requests: [],
      toConfirm: [],
      deadlines: [],
    });
    expect(await get('/dashboard/summary')).toMatchObject({
      practices: { total: 1 },
      deadlines: { overdue: 0, dueSoon: 0, upcoming: [] },
      documents: { toReview: 0, unreadable: 0, items: [] },
    });
    for (const feature of ['deadlines', 'documents']) {
      expect((await post({ feature, enabled: true })).statusCode).toBe(200);
    }
    expect((await get('/miniapp/summary')).requests).toHaveLength(1);
  });

  it('keeps on what is no longer available: it can be turned off, not on again', async () => {
    await setFeatureAccess(prisma, org.azienda, { feature: 'land', allowed: false }, platform);
    expect(await lists('azienda')).toMatchObject({
      enabledFeatures: ['land'],
      availableFeatures: [],
    });
    const body = { feature: 'land', channel: 'dashboard' };
    expect((await post({ ...body, enabled: false })).statusCode).toBe(200);
    expect((await post({ ...body, enabled: true })).statusCode).toBe(403);
  });

  it('makes available what the platform or the network turns on; the last change wins', async () => {
    await setOrganizationFeature(
      prisma,
      org.azienda,
      { feature: 'winery', enabled: true },
      platform,
    );
    await setMemberFeature(prisma, {
      managerOrgId: org.rete,
      actorUserId: user.rete,
      companyOrgId: org.azienda,
      feature: 'field_book',
      channel: 'dashboard',
      enabled: true,
    });
    expect((await lists('azienda')).availableFeatures).toEqual(['winery', 'field_book']);
    const book = async () => (await read()).features.find((f) => f.id === 'field_book');
    expect((await book())?.lastChange).toMatchObject({ by: 'network', name: `rete m10b ${run}` });
    const seenBy = async (key: string) => {
      const view = await listMemberModules(prisma, org[key]);
      return view.sectors
        .flatMap((s) => [...s.modules.flatMap((m) => m.features), ...s.extraFeatures])
        .find((f) => f.id === 'field_book')?.lastChanges[org.azienda];
    };
    // Another network learns that someone else did it, never who.
    expect(await seenBy('rete')).toMatchObject({ by: 'self' });
    expect((await seenBy('rete2'))?.by).toBe('other');
    expect(JSON.stringify(await seenBy('rete2'))).not.toContain('rete m10b');
    // The company turns it off: the network sees that the company did, never which person.
    const off = await post({ feature: 'field_book', enabled: false, channel: 'dashboard' });
    expect(off.statusCode).toBe(200);
    const after = await seenBy('rete');
    expect(Object.keys(after!).sort()).toEqual(['at', 'by']);
    expect(after?.by).toBe('company');
    expect((await lists('azienda')).availableFeatures).toContain('field_book');
  });

  it('keeps the lists right when the console saves sector and functions together', async () => {
    const saved = await setOrganizationModules(
      prisma,
      org.altra,
      { module: 'agri', disabledFeatures: ['exports'], enabledFeatures: ['land'] },
      platform,
    );
    expect(saved).toMatchObject({ availableFeatures: ['land'], lockedFeatures: ['exports'] });
    await setOrganizationModules(
      prisma,
      org.altra,
      { module: 'agri', disabledFeatures: [], enabledFeatures: [] },
      platform,
    );
    expect(await lists('altra')).toMatchObject({
      disabledFeatures: [],
      lockedFeatures: [],
      enabledFeatures: [],
      availableFeatures: ['land'],
    });
    // Another sector: what was available for the first is not offered, nor turned on.
    await setOrganizationModules(
      prisma,
      org.altra,
      { module: 'artisan', disabledFeatures: [] },
      platform,
    );
    const view = await read('altra', 'altraAdmin');
    expect(view.sector.module).toBe('artisan');
    expect(view.features.some((f) => f.id === 'land')).toBe(false);
    expect(view.common.some((f) => f.id === 'network_stats')).toBe(false);
  });

  it('loses no change when two are made together', async () => {
    const features = ['grants', 'waste_records', 'training_safety', 'trade_licenses'];
    for (const feature of features) {
      await setFeatureAccess(prisma, org.altra, { feature, allowed: true }, platform);
    }
    await Promise.all(
      features.map((feature) =>
        setOwnFeature(prisma, {
          orgId: org.altra,
          userId: user.altraAdmin,
          feature,
          enabled: true,
          channel: 'dashboard',
        }),
      ),
    );
    expect([...(await lists('altra')).enabledFeatures].sort()).toEqual([...features].sort());
  });

  it('starts from what was on: the update of the migration, on organizations of before', async () => {
    const sql = readFileSync(
      'prisma/migrations/20270327100000_organization_own_modules/migration.sql',
      'utf8',
    );
    const update = /UPDATE "tenant"[\s\S]*?;/
      .exec(sql)![0]
      .replace(/;$/, ` AND id = '${org.rete}'::uuid`);
    await prisma.tenant.update({
      where: { id: org.rete },
      data: {
        enabledFeatures: ['land', 'grants'],
        miniAppFeatures: ['land', 'field_book'],
        disabledFeatures: ['ai_chat'],
      },
    });
    await prisma.$executeRawUnsafe(update);
    expect(await lists('rete')).toEqual({
      enabledFeatures: ['land', 'grants'],
      miniAppFeatures: ['land', 'field_book'],
      disabledFeatures: ['ai_chat'],
      availableFeatures: ['field_book', 'grants', 'land'],
      lockedFeatures: ['ai_chat'],
    });
  });
});
