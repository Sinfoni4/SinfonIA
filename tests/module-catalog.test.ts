/**
 * Fase 1D: the catalog of the agricultural modules. Every module has its real state, nothing is
 * «disponibile» or verified yet; the profile suggests modules with why, and a suggestion never
 * switches anything on; only the company's administrators, or a delegate through a delegation
 * covering the profile, read it; the console sees the suggestions, not the details.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { buildModuleCatalog } from '../src/core/organization/module-catalog.service.js';
import { getOrganization } from '../src/core/platform/platform.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import {
  AGRI_CATALOG,
  AGRI_PROFILE,
  ALWAYS_TO_EVALUATE,
  isSectorFeature,
  suggestModules,
} from '../src/modules/registry.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

const codes = (activities: string[]) => suggestModules(activities).map((s) => s.code);

describe('catalog of the agricultural modules', () => {
  it('lists AGR-01…AGR-15 once each, with known functions only', () => {
    expect(AGRI_CATALOG.modules.map((m) => m.code)).toEqual(
      Array.from({ length: 15 }, (_, i) => `AGR-${String(i + 1).padStart(2, '0')}`),
    );
    const features = [
      ...AGRI_CATALOG.modules.flatMap((m) => m.features),
      ...AGRI_CATALOG.extraFeatures,
    ];
    expect(features.every(isSectorFeature)).toBe(true);
    expect(new Set(features).size).toBe(features.length);
  });

  it('never says a module is available or verified', () => {
    for (const m of AGRI_CATALOG.modules) {
      expect(m.technical).not.toBe('AVAILABLE');
      expect(m.compliance).toBe('NOT_VERIFIED');
      expect(m.limits.length).toBeGreaterThan(0);
    }
  });

  it('suggests from the declared activities only (spec, acceptance test 4)', () => {
    // Crops + brewery → AGR-01/02/03/06/07/12, plus the ones always to evaluate.
    expect(codes(['crops', 'brewery'])).toEqual([
      'AGR-01',
      'AGR-02',
      'AGR-03',
      'AGR-06',
      'AGR-07',
      'AGR-09',
      'AGR-11',
      'AGR-12',
      'AGR-14',
      'AGR-15',
    ]);
    expect(codes([])).toEqual([]);
    expect(codes(['direct_sales'])).toEqual(ALWAYS_TO_EVALUATE);
    const twelve = suggestModules(['vineyard_winery', 'livestock']).find(
      (s) => s.code === 'AGR-12',
    );
    expect(twelve?.becauseOf).toEqual(['vineyard_winery', 'livestock']);
  });

  it('every activity of the profile is known to the suggestions or suggests nothing on purpose', () => {
    const silent = AGRI_PROFILE.activities
      .map((a) => a.id)
      .filter((id) => codes([id]).length === ALWAYS_TO_EVALUATE.length);
    expect(silent).toEqual(['direct_sales']);
  });

  it('marks functions on, of another sector or still in preparation', () => {
    const view = buildModuleCatalog(
      {
        module: 'agri',
        type: 'COMPANY',
        enabledFeatures: ['field_book', 'waste_records'],
        miniAppFeatures: ['training_safety'],
      },
      ['crops'],
    )!;
    const byCode = new Map(view.modules.map((m) => [m.code, m]));
    expect(byCode.get('AGR-01')).toMatchObject({ on: true, suggested: true });
    expect(byCode.get('AGR-01')?.becauseOf).toEqual([
      { id: 'crops', label: AGRI_PROFILE.activities.find((a) => a.id === 'crops')!.label },
    ]);
    expect(byCode.get('AGR-10')).toMatchObject({ on: true, suggested: false });
    // Fase 7B-1: waste and RENTRI are shared by farms and crafts, so a farm can turn them on.
    expect(byCode.get('AGR-09')).toMatchObject({ on: true, suggested: true, becauseOf: [] });
    expect(byCode.get('AGR-09')?.features[0]).toMatchObject({ inSector: true, on: true });
    expect(view.extraFeatures.map((f) => f.id)).toEqual(['farm_fuel']);
    // Not a company or cooperative, or not agriculture: no catalog.
    const base = { enabledFeatures: [], miniAppFeatures: [] };
    expect(buildModuleCatalog({ ...base, module: 'agri', type: 'NETWORK' }, null)).toBeUndefined();
    expect(buildModuleCatalog({ ...base, module: 'music', type: 'COMPANY' }, null)).toBeUndefined();
  });
});

type Json = { data: Record<string, unknown>; error?: { code: string } };
type ModuleRow = { code: string; suggested: boolean; on: boolean };

describe.runIf(Boolean(DATABASE_URL))('module catalog with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', studio: '', other: '' };
  const people = { admin: '', member: '', consultant: '', stranger: '' };

  const admin = () => authHeaders(org.farm, people.admin, 'ADMIN');
  const consultant = () => authHeaders(org.studio, people.consultant, 'ADMIN');
  const call = async (
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    headers: Record<string, string>,
    payload?: object,
  ) => {
    const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
    return {
      status: res.statusCode,
      body: res.headers['content-type']?.includes('json') ? res.json<Json>() : null,
    };
  };
  const isoDay = (days: number) =>
    new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const modules = (body: Json | null) => body!.data.modules as ModuleRow[];

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: `Azienda ${run}`, module: 'agri' })).id;
    org.studio = (await tenants.createTenant({ name: `Studio ${run}`, module: 'generic' })).id;
    org.other = (await tenants.createTenant({ name: `Musica ${run}`, module: 'music' })).id;
    people.admin = (
      await users.createUser(org.farm, { email: `admin-${run}@catalog.local`, role: 'ADMIN' })
    ).id;
    people.member = (
      await users.createUser(org.farm, { email: `member-${run}@catalog.local`, role: 'MEMBER' })
    ).id;
    people.consultant = (
      await users.createUser(org.studio, { email: `studio-${run}@catalog.local`, role: 'ADMIN' })
    ).id;
    people.stranger = (
      await users.createUser(org.other, { email: `music-${run}@catalog.local`, role: 'ADMIN' })
    ).id;
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3023',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-module-catalog',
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

  it('suggests nothing before the profile, only to the administrators', async () => {
    const empty = await call('GET', '/organization/modules', admin());
    expect(empty.status).toBe(200);
    expect(empty.body!.data).toMatchObject({ profiled: false, activities: [] });
    expect(modules(empty.body).some((m) => m.suggested)).toBe(false);
    expect(modules(empty.body)).toHaveLength(15);
    const member = await call(
      'GET',
      '/organization/modules',
      authHeaders(org.farm, people.member, 'MEMBER'),
    );
    expect(member.status).toBe(403);
    const music = await call(
      'GET',
      '/organization/modules',
      authHeaders(org.other, people.stranger, 'ADMIN'),
    );
    expect(music.status).toBe(404);
    expect(music.body!.error?.code).toBe('CATALOG_NOT_AVAILABLE');
  });

  it('suggests from the profile and never switches anything on', async () => {
    const before = await prisma.tenant.findUniqueOrThrow({
      where: { id: org.farm },
      select: { enabledFeatures: true, miniAppFeatures: true },
    });
    const saved = await call('PUT', '/organization/profile', admin(), {
      activities: ['crops', 'brewery'],
      data: { common: { units: `Udine ${run}` }, activities: { crops: { area: 4 } } },
      expectedVersion: 0,
    });
    expect(saved.status).toBe(200);

    const catalog = await call('GET', '/organization/modules', admin());
    expect(catalog.body!.data).toMatchObject({ profiled: true });
    const suggested = modules(catalog.body).filter((m) => m.suggested);
    expect(suggested.map((m) => m.code)).toEqual(
      expect.arrayContaining(['AGR-01', 'AGR-02', 'AGR-03', 'AGR-06', 'AGR-07', 'AGR-12']),
    );
    expect(suggested.every((m) => !m.on)).toBe(true);
    const after = await prisma.tenant.findUniqueOrThrow({
      where: { id: org.farm },
      select: { enabledFeatures: true, miniAppFeatures: true },
    });
    expect(after).toEqual(before);

    // The console: suggestions by activity label, never the details of the profile.
    const detail = await getOrganization(prisma, org.farm);
    expect(detail.moduleSuggestions?.map((m) => m.code)).toEqual(suggested.map((m) => m.code));
    expect(JSON.stringify(detail.moduleSuggestions)).not.toContain(`Udine ${run}`);
    const music = await getOrganization(prisma, org.other);
    expect(music.moduleSuggestions).toBeNull();
  });

  it('is read by a delegate only through a delegation covering the profile', async () => {
    const covered = await call('POST', '/grants', admin(), {
      grantee: { email: `studio-${run}@catalog.local` },
      operations: ['READ'],
      validUntil: isoDay(30),
      profile: true,
    });
    const plain = await call('POST', '/grants', admin(), {
      grantee: { email: `studio-${run}@catalog.local` },
      operations: ['READ'],
      validUntil: isoDay(30),
    });
    const ok = await call(
      'GET',
      `/grants/${covered.body!.data.id as string}/modules`,
      consultant(),
    );
    expect(ok.status).toBe(200);
    expect(ok.body!.data).toMatchObject({ profiled: true, delegation: { operations: ['READ'] } });
    const refused = await call(
      'GET',
      `/grants/${plain.body!.data.id as string}/modules`,
      consultant(),
    );
    expect(refused.status).toBe(403);
    expect(refused.body!.error?.code).toBe('PROFILE_NOT_DELEGATED');
    // Someone else's delegation is not reachable by changing the id.
    const stranger = await call(
      'GET',
      `/grants/${covered.body!.data.id as string}/modules`,
      authHeaders(org.other, people.stranger, 'ADMIN'),
    );
    expect([403, 404]).toContain(stranger.status);
  });
});
