/**
 * Fase 3C (QD-01): the crop plan of a campaign. Draft lines change; each approval makes a version
 * that nobody changes, not even directly in the database; what may be wrong is shown, never
 * blocked; the year before is next to each plot; only the company approves.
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
  campaignOf,
  cropChecks,
  type CropLineView,
  type CropPlanVersionView,
  type CropPlanView,
} from '../src/core/land/crop-plan.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

const line = (over: Partial<CropLineView>): CropLineView => ({
  id: randomUUID(),
  plotId: 'p1',
  plotName: 'Vigna',
  crop: 'Grano',
  variety: null,
  area: 5_000,
  start: null,
  startDate: null,
  harvestDate: null,
  notes: null,
  ...over,
});

describe('checks of a crop plan (Fase 3C)', () => {
  it('counts only the lines that are on the plot at the same time', () => {
    const areas = new Map([['p1', 10_000]]);
    // Two cycles one after the other fill the plot twice, never at once.
    expect(
      cropChecks(
        2027,
        [
          line({ area: 10_000, startDate: '2027-01-10', harvestDate: '2027-05-31' }),
          line({ crop: 'Soia', area: 10_000, startDate: '2027-06-10', harvestDate: '2027-10-01' }),
        ],
        areas,
      ),
    ).toEqual([]);
    expect(
      cropChecks(
        2027,
        [
          line({ area: 6_000, startDate: '2027-03-01', harvestDate: '2027-07-31' }),
          line({ crop: 'Mais', area: 6_000, startDate: '2027-04-01', harvestDate: '2027-09-30' }),
        ],
        areas,
      ),
    ).toEqual([
      { kind: 'AREA_OVER_PLOT', label: 'Vigna', plotId: 'p1', area: 12_000, plotArea: 10_000 },
    ]);
    const lonely = line({ plotId: 'p2', plotName: 'Prato', harvestDate: '2028-02-01' });
    expect(cropChecks(2027, [lonely], areas)).toEqual([
      { kind: 'PLOT_WITHOUT_PARCELS', label: 'Prato', plotId: 'p2' },
      {
        kind: 'HARVEST_OUTSIDE_CAMPAIGN',
        label: 'Grano su Prato',
        lineId: lonely.id,
        harvestDate: '2028-02-01',
      },
    ]);
    expect(campaignOf('2027')).toBe(2027);
    expect(() => campaignOf('27')).toThrow('Campagna non valida');
  });
});

type Json = {
  data: Record<string, unknown> & Array<Record<string, unknown>>;
  error?: { code: string; message: string };
};

describe.runIf(Boolean(DATABASE_URL))('crop plan of Fase 3C with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', other: '', studio: '' };
  const people = { admin: '', operator: '', member: '', stranger: '', consultant: '' };
  let grantUpdate = '';
  let vineyard = '';
  let field = '';
  let otherPlot = '';

  const as = (who: keyof typeof people) => {
    const of = {
      admin: ['farm', 'ADMIN'],
      operator: ['farm', 'OPERATOR'],
      member: ['farm', 'MEMBER'],
      stranger: ['other', 'ADMIN'],
      consultant: ['studio', 'ADMIN'],
    } as const;
    const [o, role] = of[who];
    return authHeaders(org[o], people[who], role);
  };
  const call = async (
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    headers: Record<string, string>,
    payload?: object,
  ) => {
    const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
    return { status: res.statusCode, body: res.json<Json>() };
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: `Azienda 3C ${run}`, module: 'agri' })).id;
    org.other = (await tenants.createTenant({ name: `Altra 3C ${run}`, module: 'agri' })).id;
    org.studio = (await tenants.createTenant({ name: `Studio 3C ${run}`, module: 'generic' })).id;
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@pr3c.local`, role })).id;
    people.admin = await user(org.farm, 'admin', 'ADMIN');
    people.operator = await user(org.farm, 'operator', 'OPERATOR');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.stranger = await user(org.other, 'stranger', 'ADMIN');
    people.consultant = await user(org.studio, 'consultant', 'ADMIN');
    await prisma.tenant.updateMany({
      where: { id: { in: [org.farm, org.other] } },
      data: { enabledFeatures: ['land'] },
    });
    const plot = async (orgId: string, name: string, area: number | null) => {
      const p = await prisma.fieldPlot.create({ data: { orgId, name } });
      if (area) {
        const parcel = await prisma.landParcel.create({
          data: { orgId, municipality: 'Cormons', sheet: '1', number: name, cadastralArea: area },
        });
        await prisma.plotParcelLink.create({
          data: {
            orgId,
            plotId: p.id,
            parcelId: parcel.id,
            area,
            validFrom: new Date('2026-01-01T00:00:00Z'),
          },
        });
      }
      return p.id;
    };
    vineyard = await plot(org.farm, 'Vigna', 10_000);
    field = await plot(org.farm, 'Campo', 20_000);
    otherPlot = await plot(org.other, 'Altrui', 5_000);
    grantUpdate = (
      await prisma.accessGrant.create({
        data: {
          grantorOrgId: org.farm,
          granteeType: 'USER',
          granteeUserId: people.consultant,
          scope: { types: ['land'] },
          operations: ['READ', 'UPDATE'],
          validUntil: new Date(Date.now() + 60 * 86_400_000),
        },
      })
    ).id;
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3031',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-crop-3c',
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

  let wheat = '';
  let first = '';

  it('keeps a draft the company and a delegate change, a member only reads', async () => {
    const empty = await call('GET', '/land/crop-plans/2027', as('member'));
    expect(empty.status).toBe(200);
    expect(empty.body.data).toMatchObject({
      campaign: 2027,
      draft: [],
      versions: [],
      changed: true,
    });

    const added = await call('POST', '/land/crop-plans/2027/lines', as('operator'), {
      plotId: field,
      crop: '  Grano   tenero ',
      variety: 'Bologna',
      area: 20_000,
      start: 'SEMINA',
      startDate: '2026-11-05',
      harvestDate: '2027-07-01',
    });
    expect(added.status).toBe(201);
    wheat = added.body.data.id as string;
    const delegated = await call(
      'POST',
      `/grants/${grantUpdate}/land/crop-plans/2027/lines`,
      as('consultant'),
      { plotId: vineyard, crop: 'Vite', area: 10_000 },
    );
    expect(delegated.status).toBe(201);

    const plan = (await call('GET', '/land/crop-plans/2027', as('member'))).body
      .data as unknown as CropPlanView;
    expect(plan.draft).toHaveLength(2);
    expect(plan.draft[0]).toMatchObject({
      plotName: 'Campo',
      crop: 'Grano tenero',
      variety: 'Bologna',
      start: 'SEMINA',
      startDate: '2026-11-05',
      harvestDate: '2027-07-01',
    });
    expect(plan.cropNames).toEqual(['Grano tenero', 'Vite']);
    expect(plan.checks).toEqual([]);

    expect(
      (
        await call('POST', '/land/crop-plans/2027/lines', as('member'), {
          plotId: field,
          crop: 'Orzo',
          area: 1,
        })
      ).status,
    ).toBe(403);
    const bad = async (body: object) =>
      (
        await call('POST', '/land/crop-plans/2027/lines', as('admin'), {
          plotId: field,
          crop: 'Orzo',
          area: 1_000,
          ...body,
        })
      ).body.error?.message;
    expect(await bad({ startDate: '2027-05-01', harvestDate: '2027-04-01' })).toContain(
      'prima della semina',
    );
    expect(await bad({ area: 0 })).toContain('Superficie');
    expect(await bad({ crop: ' ' })).toContain('Coltura');
    expect(await bad({ plotId: otherPlot })).toContain('Appezzamento non trovato');
    expect((await call('GET', '/land/crop-plans/27', as('admin'))).status).toBe(400);
  });

  it('approves versions that never change, and only the company approves', async () => {
    expect(
      (await call('POST', `/grants/${grantUpdate}/land/crop-plans/2027/approve`, as('consultant')))
        .status,
    ).toBe(404);
    expect((await call('POST', '/land/crop-plans/2027/approve', as('member'))).status).toBe(403);
    const approved = await call('POST', '/land/crop-plans/2027/approve', as('admin'));
    expect(approved.status).toBe(201);
    expect(approved.body.data.version).toBe(1);
    first = approved.body.data.id as string;
    const again = await call('POST', '/land/crop-plans/2027/approve', as('admin'));
    expect(again.status).toBe(409);
    expect(again.body.error?.message).toContain('Nessuna modifica dalla versione 1');

    // The draft goes on; the version stays as it was.
    await call('PATCH', `/land/crop-plan-lines/${wheat}`, as('admin'), {
      plotId: field,
      crop: 'Grano duro',
      area: 15_000,
    });
    const plan = (await call('GET', '/land/crop-plans/2027', as('admin'))).body
      .data as unknown as CropPlanView;
    expect(plan.changed).toBe(true);
    expect(plan.versions[0]).toMatchObject({ version: 1, approvedBy: `admin-${run}@pr3c.local` });
    const v1 = (await call('GET', `/land/crop-plan-versions/${first}`, as('member'))).body
      .data as unknown as CropPlanVersionView;
    expect(v1.lines.map((l) => l.crop).sort()).toEqual(['Grano tenero', 'Vite']);
    expect(
      (await call('POST', '/land/crop-plans/2027/approve', as('operator'))).body.data,
    ).toMatchObject({ version: 2 });

    const [{ app: appRole }] = await prisma.$queryRaw<Array<{ app: boolean }>>`
      SELECT NOT has_table_privilege(current_user, 'crop_plan_version', 'UPDATE') AS app`;
    await expect(
      prisma.$executeRaw`UPDATE crop_plan_version SET lines = '[]' WHERE id = ${first}::uuid`,
    ).rejects.toThrow(appRole ? /permission denied/ : /updates are not allowed/);
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: org.farm, eventType: 'CROP_PLAN_APPROVED' },
      orderBy: { createdAt: 'asc' },
    });
    expect(audit?.payload).toMatchObject({ campaign: 2027, version: 1, rows: 2 });
  });

  it('shows the year before and what to check, never blocking', async () => {
    await call('POST', '/land/crop-plans/2028/lines', as('admin'), {
      plotId: field,
      crop: 'Mais',
      area: 15_000,
      startDate: '2028-04-01',
      harvestDate: '2028-09-30',
    });
    await call('POST', '/land/crop-plans/2028/lines', as('admin'), {
      plotId: field,
      crop: 'Soia',
      area: 10_000,
      startDate: '2028-05-01',
      harvestDate: '2029-01-10',
    });
    const plan = (await call('GET', '/land/crop-plans/2028', as('admin'))).body
      .data as unknown as CropPlanView;
    // The year before: the latest approved version of 2027 (version 2: «Grano duro»).
    expect(plan.previous).toEqual({ [field]: ['Grano duro'], [vineyard]: ['Vite'] });
    expect(plan.checks).toEqual([
      { kind: 'AREA_OVER_PLOT', label: 'Campo', plotId: field, area: 25_000, plotArea: 20_000 },
      {
        kind: 'HARVEST_OUTSIDE_CAMPAIGN',
        label: 'Soia su Campo',
        lineId: plan.draft[1].id,
        harvestDate: '2029-01-10',
      },
    ]);
    expect((await call('POST', '/land/crop-plans/2028/approve', as('admin'))).status).toBe(201);
  });

  it('keeps the plan of a company to itself', async () => {
    expect((await call('GET', '/land/crop-plans/2027', as('stranger'))).body.data).toMatchObject({
      draft: [],
      versions: [],
    });
    expect((await call('GET', `/land/crop-plan-versions/${first}`, as('stranger'))).status).toBe(
      404,
    );
    expect(
      (
        await call('PATCH', `/land/crop-plan-lines/${wheat}`, as('stranger'), {
          plotId: otherPlot,
          crop: 'X',
          area: 1,
        })
      ).status,
    ).toBe(404);
    expect(
      (await call('POST', `/land/crop-plan-lines/${wheat}/remove`, as('stranger'))).status,
    ).toBe(404);
    // Removing from the draft leaves the versions as they were.
    expect((await call('POST', `/land/crop-plan-lines/${wheat}/remove`, as('admin'))).status).toBe(
      200,
    );
    const v1 = (await call('GET', `/land/crop-plan-versions/${first}`, as('admin'))).body
      .data as unknown as CropPlanVersionView;
    expect(v1.lines).toHaveLength(2);
  });
});
