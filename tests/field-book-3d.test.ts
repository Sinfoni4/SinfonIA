/**
 * Fase 3D: the field book linked to the land. Entries name a plot of the company (its name is
 * written as it is that day) and a crop of the plan; what may be wrong is shown, never blocked;
 * older entries get the plot of the same name proposed and a person confirms it; the areas of a
 * campaign are summed per crop.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { sameText } from '../src/core/land/field-book-link.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe('crops written by people (Fase 3D)', () => {
  it('reads the same crop whatever the case and the spaces', () => {
    expect(sameText('Grano  tenero ', 'grano tenero')).toBe(true);
    expect(sameText('Grano', 'Grano duro')).toBe(false);
  });
});

type Json = {
  data: Record<string, unknown> & Array<Record<string, unknown>>;
  error?: { code: string; message: string };
};

describe.runIf(Boolean(DATABASE_URL))('field book and land of Fase 3D with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', other: '' };
  const people = { admin: '', member: '', stranger: '' };
  const plot = { vineyard: '', field: '', old: '', foreign: '' };
  let oldEntry = '';

  const as = (who: keyof typeof people) => {
    const of = {
      admin: ['farm', 'ADMIN'],
      member: ['farm', 'MEMBER'],
      stranger: ['other', 'ADMIN'],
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
  const entry = (kind: string, data: Record<string, unknown>) =>
    call('POST', '/sector/field_book/records', as('admin'), { kind, data });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: `Azienda 3D ${run}`, module: 'agri' })).id;
    org.other = (await tenants.createTenant({ name: `Altra 3D ${run}`, module: 'agri' })).id;
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@pr3d.local`, role })).id;
    people.admin = await user(org.farm, 'admin', 'ADMIN');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.stranger = await user(org.other, 'stranger', 'ADMIN');
    await prisma.tenant.updateMany({
      where: { id: { in: [org.farm, org.other] } },
      data: { enabledFeatures: ['land', 'field_book'] },
    });
    const makePlot = async (orgId: string, name: string, area: number) => {
      const p = await prisma.fieldPlot.create({ data: { orgId, name } });
      const parcel = await prisma.landParcel.create({
        data: { orgId, municipality: 'Cormons', sheet: '1', number: name, cadastralArea: area },
      });
      await prisma.plotParcelLink.create({
        data: {
          orgId,
          plotId: p.id,
          parcelId: parcel.id,
          area,
          validFrom: new Date('2024-01-01T00:00:00Z'),
        },
      });
      await prisma.landTenure.create({
        data: {
          orgId,
          parcelId: parcel.id,
          kind: 'PROPRIETA',
          validFrom: new Date('2020-01-01T00:00:00Z'),
        },
      });
      return p.id;
    };
    plot.vineyard = await makePlot(org.farm, 'Vigna alta', 10_000);
    plot.field = await makePlot(org.farm, 'Campo grande', 20_000);
    plot.old = (
      await prisma.fieldPlot.create({
        data: {
          orgId: org.farm,
          name: 'Prato vecchio',
          archivedAt: new Date('2025-02-01T12:00:00Z'),
        },
      })
    ).id;
    plot.foreign = await makePlot(org.other, 'Altrui', 5_000);
    // The approved plan of 2025: vine on the vineyard all year, wheat on the field until July.
    const plan = await prisma.cropPlan.create({ data: { orgId: org.farm, campaign: 2025 } });
    await prisma.cropPlanVersion.create({
      data: {
        orgId: org.farm,
        planId: plan.id,
        version: 1,
        approvedBy: people.admin,
        lines: [
          {
            id: 'a',
            plotId: plot.vineyard,
            plotName: 'Vigna alta',
            crop: 'Vite',
            variety: null,
            area: 10_000,
            start: null,
            startDate: null,
            harvestDate: null,
            notes: null,
          },
          {
            id: 'b',
            plotId: plot.field,
            plotName: 'Campo grande',
            crop: 'Grano tenero',
            variety: null,
            area: 20_000,
            start: 'SEMINA',
            startDate: '2024-10-20',
            harvestDate: '2025-07-05',
            notes: null,
          },
        ],
      },
    });
    // A draft line that is not approved: not what the plan says.
    await prisma.cropPlanLine.create({
      data: {
        orgId: org.farm,
        planId: plan.id,
        plotId: plot.field,
        crop: 'Soia',
        area: 5_000,
      },
    });
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3032',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-field-book-3d',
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

  it('gives the forms the plots with their crops, only with «Terreni»', async () => {
    const page = (await call('GET', '/sector/field_book/records', as('member'))).body.data;
    const plots = page.plots as Array<{ id: string; name: string; crops: object }>;
    expect(plots.map((p) => p.name).sort()).toEqual(['Campo grande', 'Vigna alta']);
    expect(plots.find((p) => p.id === plot.field)?.crops).toEqual({ '2025': ['Grano tenero'] });
    const miniapp = await call('GET', '/miniapp/sector/field_book/records', as('member'));
    // The Mini App needs the register on for it; then the same plots.
    expect([200, 403]).toContain(miniapp.status);
    await prisma.tenant.update({
      where: { id: org.farm },
      data: { enabledFeatures: ['field_book'] },
    });
    expect((await call('GET', '/sector/field_book/records', as('member'))).body.data.plots).toEqual(
      [],
    );
    await prisma.tenant.update({
      where: { id: org.farm },
      data: { enabledFeatures: ['land', 'field_book'] },
    });
  });

  it('writes the plot as it is named and refuses plots of others or archived before', async () => {
    const made = await entry('treatment', {
      date: '2025-03-10',
      plot: 'scritto male',
      plotId: plot.field,
      crop: 'Grano tenero',
      product: 'Prodotto di prova',
      area: 2,
    });
    expect(made.status).toBe(201);
    expect(made.body.data.data).toMatchObject({ plot: 'Campo grande', plotId: plot.field });

    const foreign = await entry('treatment', {
      date: '2025-03-10',
      plot: 'x',
      plotId: plot.foreign,
      crop: 'Vite',
      product: 'P',
    });
    expect(foreign.status).toBe(400);
    expect(foreign.body.error?.message).toContain('Appezzamento non trovato');
    const archived = await entry('harvest', {
      date: '2025-03-01',
      plot: 'x',
      plotId: plot.old,
      crop: 'Fieno',
    });
    expect(archived.body.error?.message).toContain('archiviato');
    // Before it was archived, it may be named.
    expect(
      (
        await entry('harvest', {
          date: '2025-01-15',
          plot: 'x',
          plotId: plot.old,
          crop: 'Fieno',
        })
      ).status,
    ).toBe(201);
    // A register without plots refuses the field.
    const course = await call('POST', '/sector/training_safety/records', as('admin'), {
      kind: 'course',
      data: { plotId: plot.field },
    });
    expect(course.status).not.toBe(201);
  });

  it('shows what does not match the plan or the plot, never blocking', async () => {
    await entry('treatment', {
      date: '2025-08-20',
      plot: 'x',
      plotId: plot.field,
      crop: 'Grano tenero',
      product: 'Dopo la raccolta',
    });
    await entry('fertilization', {
      date: '2025-04-02',
      plot: 'x',
      plotId: plot.vineyard,
      crop: 'vite',
      product: 'Letame',
      area: 1.5,
    });
    await entry('treatment', {
      date: '2025-04-03',
      plot: 'x',
      plotId: plot.vineyard,
      crop: 'Soia',
      product: 'P',
    });
    const anomalies = (await call('GET', '/land/anomalies', as('admin'))).body.data;
    const book = anomalies.filter((a) => String(a.kind).startsWith('FIELD_BOOK'));
    // Wheat after its harvest, soy on the vineyard, hay on a plot not in the plan; vine on the
    // vineyard (any case) and wheat before the harvest are as planned.
    expect(
      book
        .filter((a) => a.kind === 'FIELD_BOOK_CROP_NOT_IN_PLAN')
        .map((a) => a.crop)
        .sort(),
    ).toEqual(['Fieno', 'Grano tenero', 'Soia']);
    expect(book.filter((a) => a.kind === 'FIELD_BOOK_AREA_OVER_PLOT')).toMatchObject([
      { area: 15_000, plotArea: 10_000 },
    ]);
    // The entry on the archived plot was refused; the one before its archiving is fine.
    expect(book.some((a) => a.kind === 'FIELD_BOOK_PLOT_ARCHIVED')).toBe(false);
    // A member reads the land but not the whole field book: no entries in the checks.
    const member = (await call('GET', '/land/anomalies', as('member'))).body.data;
    expect(member.some((a) => String(a.kind).startsWith('FIELD_BOOK'))).toBe(false);
  });

  it('proposes the plot of the same name for old entries, and links it with a correction', async () => {
    oldEntry = (await entry('harvest', { date: '2025-06-30', plot: '  vigna ALTA ', crop: 'Vite' }))
      .body.data.id as string;
    const other = (await entry('harvest', { date: '2025-06-30', plot: 'Boh', crop: 'Vite' })).body
      .data.id as string;
    const proposals = (await call('GET', '/land/field-book/matches', as('admin'))).body.data;
    expect(proposals.find((p) => p.recordId === oldEntry)).toMatchObject({
      plotText: 'vigna ALTA',
      proposed: { id: plot.vineyard, name: 'Vigna alta' },
    });
    expect(proposals.find((p) => p.recordId === other)?.proposed).toBeNull();
    expect((await call('GET', '/land/field-book/matches', as('member'))).body.data).toEqual([]);
    expect(
      (
        await call('POST', `/land/field-book/matches/${oldEntry}/confirm`, as('member'), {
          plotId: plot.vineyard,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call('POST', `/land/field-book/matches/${oldEntry}/confirm`, as('stranger'), {
          plotId: plot.vineyard,
        })
      ).status,
    ).toBe(404);

    const done = await call('POST', `/land/field-book/matches/${oldEntry}/confirm`, as('admin'), {
      plotId: plot.vineyard,
    });
    expect(done.status).toBe(200);
    expect(done.body.data.plot).toBe('Vigna alta');
    const versions = await prisma.sectorRecordVersion.findMany({
      where: { recordId: oldEntry },
      orderBy: { version: 'asc' },
    });
    expect(versions.map((v) => v.reason)).toEqual([null, 'Abbinamento all’appezzamento']);
    expect((versions[0].data as { plot: string }).plot).toBe('vigna ALTA');
    const after = (await call('GET', '/land/field-book/matches', as('admin'))).body.data;
    expect(after.some((p) => p.recordId === oldEntry)).toBe(false);
  });

  it('sums the areas of a campaign from its approved version', async () => {
    const summary = (await call('GET', '/land/area-summary/2025', as('member'))).body.data;
    expect(summary).toMatchObject({
      campaign: 2025,
      source: { kind: 'version', version: 1 },
      crops: [
        { crop: 'Grano tenero', area: 20_000, plots: ['Campo grande'] },
        { crop: 'Vite', area: 10_000, plots: ['Vigna alta'] },
      ],
      totals: { held: 30_000, plots: 30_000, planned: 30_000 },
      heldWithoutArea: [],
    });
    const none = (await call('GET', '/land/area-summary/2030', as('admin'))).body.data;
    expect(none).toMatchObject({ source: null, crops: [], totals: { planned: 0 } });
    expect((await call('GET', '/land/area-summary/2025', as('stranger'))).body.data).toMatchObject({
      crops: [],
      totals: { held: 5_000 },
    });
  });
});
