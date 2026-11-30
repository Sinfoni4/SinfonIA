/**
 * Fase 3A (PAC-04, QD-01): parcels and plots of a company. Areas in whole square metres; links
 * between plots and parcels keep their history; problems are shown, never blocked; the import
 * never duplicates; only the company (and who has a delegation with «Terreni») sees its land.
 */
import { randomUUID } from 'node:crypto';

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { templateCsv } from '../src/core/land/land-import.js';
import { formatHectares, parseDecimal, toSquareMetres } from '../src/core/land/land-units.js';
import { parcelKey } from '../src/core/land/land.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe('areas and parcels (Fase 3A)', () => {
  it('reads areas in hectares or square metres, whole and with the unit', () => {
    expect(toSquareMetres(parseDecimal('1,2345'), 'ha')).toBe(12_345);
    expect(toSquareMetres(parseDecimal('1.5'), 'ha')).toBe(15_000);
    expect(toSquareMetres(parseDecimal('850'), 'm2')).toBe(850);
    expect(() => toSquareMetres(parseDecimal('1,23456'), 'ha')).toThrow('4 decimali');
    expect(() => toSquareMetres(parseDecimal('10,5'), 'm2')).toThrow('intero');
    expect(() => toSquareMetres(0, 'ha')).toThrow('maggiore di zero');
    expect(() => parseDecimal('12.500,5')).toThrow('non è un numero');
    expect(formatHectares(12_345)).toBe('1,2345 ha');
  });

  it('tells the same parcel whatever the accents and the case of the Comune', () => {
    expect(
      parcelKey({ municipality: 'San Floriano del Collio', sheet: '3', number: '12', sub: null }),
    ).toBe(
      parcelKey({ municipality: 'san floriano  del collio', sheet: '3', number: '12', sub: null }),
    );
    expect(templateCsv()).toContain('Comune;Codice comune;Foglio;Particella');
  });
});

type Json = {
  data: Record<string, unknown> & Array<Record<string, unknown>>;
  error?: { code: string; message: string };
};

describe.runIf(Boolean(DATABASE_URL))('land of Fase 3A with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', other: '', studio: '' };
  const people = { admin: '', operator: '', member: '', stranger: '', consultant: '' };
  let grantRead = '';
  let grantNoLand = '';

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
  const parcel = (over: Record<string, unknown> = {}) => ({
    municipality: 'Cormons',
    municipalityCode: 'd014',
    sheet: '012',
    number: '345',
    cadastralArea: 10_000,
    ...over,
  });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: `Azienda 3A ${run}`, module: 'agri' })).id;
    org.other = (await tenants.createTenant({ name: `Altra 3A ${run}`, module: 'agri' })).id;
    org.studio = (await tenants.createTenant({ name: `Studio 3A ${run}`, module: 'generic' })).id;
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@pr3a.local`, role })).id;
    people.admin = await user(org.farm, 'admin', 'ADMIN');
    people.operator = await user(org.farm, 'operator', 'OPERATOR');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.stranger = await user(org.other, 'stranger', 'ADMIN');
    people.consultant = await user(org.studio, 'consultant', 'ADMIN');
    await prisma.tenant.update({ where: { id: org.other }, data: { enabledFeatures: ['land'] } });
    const until = new Date(Date.now() + 60 * 86_400_000);
    grantRead = (
      await prisma.accessGrant.create({
        data: {
          grantorOrgId: org.farm,
          granteeType: 'USER',
          granteeUserId: people.consultant,
          scope: { types: ['practices', 'land'] },
          operations: ['READ'],
          validUntil: until,
        },
      })
    ).id;
    grantNoLand = (
      await prisma.accessGrant.create({
        data: {
          grantorOrgId: org.farm,
          granteeType: 'USER',
          granteeUserId: people.consultant,
          scope: { types: ['practices'] },
          operations: ['READ', 'UPDATE'],
          validUntil: until,
        },
      })
    ).id;
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3029',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-land-3a',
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

  let first = '';
  let vineyard = '';

  it('is closed until the platform turns «Terreni» on', async () => {
    const off = await call('GET', '/land/parcels', as('admin'));
    expect(off.status).toBe(403);
    expect(off.body.error?.code).toBe('LAND_OFF');
    await prisma.tenant.update({ where: { id: org.farm }, data: { enabledFeatures: ['land'] } });
    expect((await call('GET', '/land/parcels', as('admin'))).status).toBe(200);
  });

  it('keeps parcels in one form and lets only staff change them', async () => {
    const created = await call('POST', '/land/parcels', as('operator'), parcel());
    expect(created.status).toBe(201);
    first = created.body.data.id as string;
    const [row] = (await call('GET', '/land/parcels', as('member'))).body.data;
    expect(row).toMatchObject({
      municipalityCode: 'D014',
      sheet: '12',
      number: '345',
      label: 'Cormons, foglio 12, particella 345',
      cadastralArea: 10_000,
    });
    expect((await call('POST', '/land/parcels', as('member'), parcel())).status).toBe(403);
    const bad = await call(
      'POST',
      '/land/parcels',
      as('admin'),
      parcel({ municipalityCode: 'X1' }),
    );
    expect(bad.status).toBe(400);
    expect(bad.body.error?.message).toContain('Codice del Comune');
    // Another company never sees nor changes it.
    expect((await call('GET', '/land/parcels', as('stranger'))).body.data).toEqual([]);
    expect(
      (await call('PATCH', `/land/parcels/${first}`, as('stranger'), parcel({ sheet: '99' })))
        .status,
    ).toBe(404);
  });

  it('links parcels to plots with their history, and shows what to check', async () => {
    vineyard = (await call('POST', '/land/plots', as('admin'), { name: 'Vigna alta' })).body.data
      .id as string;
    expect((await call('POST', '/land/plots', as('admin'), { name: 'vigna ALTA' })).status).toBe(
      409,
    );
    const linked = await call('POST', `/land/plots/${vineyard}/links`, as('admin'), {
      parcelId: first,
      area: 6_000,
      from: '2026-01-01',
    });
    expect(linked.status).toBe(201);
    // The same parcel twice, and used for more than its area by a second plot.
    await call(
      'POST',
      '/land/parcels',
      as('admin'),
      parcel({ municipality: 'cormons', sheet: '12' }),
    );
    const field = (await call('POST', '/land/plots', as('admin'), { name: 'Campo basso' })).body
      .data.id as string;
    await call('POST', `/land/plots/${field}/links`, as('admin'), {
      parcelId: first,
      area: 5_000,
      from: '2026-02-01',
    });
    await call('POST', '/land/plots', as('admin'), { name: 'Prato vuoto' });
    const problems = (await call('GET', '/land/anomalies', as('member'))).body.data;
    const kinds = problems.map((p) => p.kind).sort();
    // Fase 3B: the parcel in use has no conduct title either.
    expect(kinds).toEqual(
      [
        'DUPLICATE_PARCEL',
        'PARCEL_OVERUSED',
        'PARCEL_WITHOUT_PLOT',
        'PARCEL_WITHOUT_TENURE',
        'PLOT_WITHOUT_PARCELS',
      ].sort(),
    );
    expect(problems.find((p) => p.kind === 'PARCEL_OVERUSED')).toMatchObject({
      usedArea: 11_000,
      cadastralArea: 10_000,
    });

    // A new area from a later day: the old link ends there, the history stays.
    const changed = await call('POST', `/land/plots/${vineyard}/links`, as('admin'), {
      parcelId: first,
      area: 4_000,
      from: '2026-06-01',
    });
    expect(changed.body.data).toMatchObject({ replaced: 1 });
    const history = (await call('GET', '/land/plots?history=true', as('admin'))).body.data.find(
      (p) => p.id === vineyard,
    ) as {
      links: Array<{ area: number; validFrom: string; validTo: string | null }>;
      area: number;
    };
    expect(history.links.map((l) => [l.area, l.validFrom, l.validTo])).toEqual([
      [6_000, '2026-01-01', '2026-06-01'],
      [4_000, '2026-06-01', null],
    ]);
    expect(history.area).toBe(4_000);
    // A link that starts later cannot be put before it.
    const before = await call('POST', `/land/plots/${vineyard}/links`, as('admin'), {
      parcelId: first,
      area: 3_000,
      from: '2026-03-01',
    });
    expect(before.status).toBe(409);
  });

  it('archives without deleting: open links end, nothing is lost', async () => {
    const archived = await call('POST', `/land/parcels/${first}/archive`, as('admin'));
    expect(archived.body.data).toMatchObject({ closedLinks: 2 });
    expect(await prisma.plotParcelLink.count({ where: { parcelId: first } })).toBe(3);
    const listed = (await call('GET', '/land/parcels?archived=true', as('admin'))).body.data;
    expect(listed.map((p) => p.id)).toContain(first);
    expect(
      await prisma.auditLog.count({
        where: { tenantId: org.farm, eventType: 'LAND_PARCEL_ARCHIVED' },
      }),
    ).toBe(1);
  });

  it('imports a file: preview first, never duplicates, errors per row', async () => {
    const csv = [
      'Comune;Codice comune;Foglio;Particella;Subalterno;Superficie catastale;Unità (ha o m2);Note',
      'Cormons;D014;12;345;;1;ha;già presente',
      'Capriva;B712;4;10;;0,5;ha;',
      'Capriva;B712;4;10;;0,5;ha;ripetuta',
      'Capriva;;4;11;;850;m2;',
      ';;4;12;;1;ha;senza comune',
      'Capriva;;4;13;;1,23456;ha;troppi decimali',
    ].join('\n');
    const file = {
      fileName: 'particelle.csv',
      contentBase64: Buffer.from(csv, 'utf8').toString('base64'),
    };
    // The archived «Cormons 12/345» does not count; the duplicate made earlier does.
    const preview = await call('POST', '/land/import', as('admin'), file);
    expect(preview.body.data.counts).toEqual({ NEW: 2, EXISTING: 1, REPEATED: 1, ERROR: 2 });
    expect(
      await prisma.landParcel.count({ where: { orgId: org.farm, municipality: 'Capriva' } }),
    ).toBe(0);
    const done = await call('POST', '/land/import', as('admin'), { ...file, confirm: true });
    expect((done.body.data.counts as { NEW: number }).NEW).toBe(2);
    expect(
      await prisma.landParcel.count({ where: { orgId: org.farm, municipality: 'Capriva' } }),
    ).toBe(2);
    // Again: nothing new.
    const again = await call('POST', '/land/import', as('admin'), { ...file, confirm: true });
    expect((again.body.data.counts as { NEW: number }).NEW).toBe(0);
  });

  it('reads an Excel file with the same columns', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Particelle');
    sheet.addRow(['Comune', 'Foglio', 'Particella', 'Superficie catastale', 'Unità (ha o m2)']);
    sheet.addRow(['Mossa', '7', '201', 2.5, 'ha']);
    const content = Buffer.from(await workbook.xlsx.writeBuffer());
    const res = await call('POST', '/land/import', as('admin'), {
      fileName: 'terreni.xlsx',
      contentBase64: content.toString('base64'),
    });
    expect(res.body.data.counts).toMatchObject({ NEW: 1, ERROR: 0 });
  });

  it('opens the land to a delegation only with «Terreni», and only as allowed', async () => {
    const read = await call('GET', `/grants/${grantRead}/land/parcels`, as('consultant'));
    expect(read.status).toBe(200);
    expect(read.body.data.length).toBeGreaterThan(0);
    const write = await call('POST', `/grants/${grantRead}/land/plots`, as('consultant'), {
      name: 'Dal consulente',
    });
    expect(write.status).toBe(403);
    const noLand = await call('GET', `/grants/${grantNoLand}/land/parcels`, as('consultant'));
    expect(noLand.status).toBe(403);
    expect(noLand.body.error?.code).toBe('LAND_NOT_DELEGATED');
    // Someone else cannot use the delegation of the consultant.
    expect((await call('GET', `/grants/${grantRead}/land/parcels`, as('stranger'))).status).toBe(
      404,
    );
    expect(
      await prisma.auditLog.count({
        where: {
          tenantId: org.farm,
          eventType: 'DELEGATED_ACCESS',
          payload: { path: ['action'], equals: 'land' },
        },
      }),
    ).toBeGreaterThan(0);
  });
});
