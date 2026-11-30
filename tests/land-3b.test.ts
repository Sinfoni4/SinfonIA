/**
 * Fase 3B (PAC-04): conduct titles of parcels. Each has a kind, a period, a share and an area;
 * the end of a title that is not ownership is a deadline linked to it; what is missing, ended or
 * more than the whole is shown «da verificare»; the contract is a document the person can see.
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
  addDays,
  parseIsoDate,
  todayInRome,
  toIsoDate,
} from '../src/core/compliance/compliance.dates.js';
import { reconcileLinkedDeadlines } from '../src/core/compliance/linked-deadlines.js';
import { overShare } from '../src/core/land/land.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

const d = (iso: string) => parseIsoDate(iso)!;
/** An ISO day `days` from today (Rome). */
const day = (days: number) => toIsoDate(addDays(d(todayInRome()), days));

describe('shares of conduct titles (Fase 3B)', () => {
  it('finds the first day titles in force together hold more than the whole', () => {
    expect(
      overShare([
        { validFrom: d('2026-01-01'), validTo: null, share: 5_000 },
        { validFrom: d('2026-06-01'), validTo: null, share: 5_000 },
      ]),
    ).toBeNull();
    expect(
      overShare([
        { validFrom: d('2026-01-01'), validTo: d('2026-05-31'), share: null },
        { validFrom: d('2026-06-01'), validTo: null, share: null },
      ]),
    ).toBeNull();
    expect(
      overShare([
        { validFrom: d('2026-01-01'), validTo: null, share: 6_000 },
        { validFrom: d('2026-03-01'), validTo: null, share: 5_000 },
      ]),
    ).toEqual({ day: '2026-03-01', share: 11_000 });
    // The last day of a title («al») is still in force.
    expect(
      overShare([
        { validFrom: d('2026-01-01'), validTo: d('2026-03-01'), share: null },
        { validFrom: d('2026-03-01'), validTo: null, share: null },
      ]),
    ).toEqual({ day: '2026-03-01', share: 20_000 });
  });
});

type Json = {
  data: Record<string, unknown> & Array<Record<string, unknown>>;
  error?: { code: string; message: string };
};

describe.runIf(Boolean(DATABASE_URL))('conduct titles of Fase 3B with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', other: '', studio: '' };
  const people = { admin: '', operator: '', member: '', stranger: '', consultant: '' };
  let grantRead = '';
  let grantDocs = '';
  const docs = { contract: '', reserved: '', foreign: '' };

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
  const document = async (orgId: string, title: string, visibility?: 'ADMINS') =>
    (
      await prisma.companyDocument.create({
        data: {
          orgId,
          title,
          category: 'identity',
          source: 'dashboard',
          uploadedBy: orgId === org.farm ? people.admin : people.stranger,
          ...(visibility ? { visibility } : {}),
        },
      })
    ).id;
  const deadlineOf = (tenureId: string) =>
    prisma.complianceDeadline.findUnique({ where: { landTenureId: tenureId } });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: `Azienda 3B ${run}`, module: 'agri' })).id;
    org.other = (await tenants.createTenant({ name: `Altra 3B ${run}`, module: 'agri' })).id;
    org.studio = (await tenants.createTenant({ name: `Studio 3B ${run}`, module: 'generic' })).id;
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@pr3b.local`, role })).id;
    people.admin = await user(org.farm, 'admin', 'ADMIN');
    people.operator = await user(org.farm, 'operator', 'OPERATOR');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.stranger = await user(org.other, 'stranger', 'ADMIN');
    people.consultant = await user(org.studio, 'consultant', 'ADMIN');
    await prisma.tenant.updateMany({
      where: { id: { in: [org.farm, org.other] } },
      data: { enabledFeatures: ['land'] },
    });
    docs.contract = await document(org.farm, `Contratto di affitto ${run}`);
    docs.reserved = await document(org.farm, `Atto riservato ${run}`, 'ADMINS');
    docs.foreign = await document(org.other, `Contratto altrui ${run}`);
    const until = new Date(Date.now() + 60 * 86_400_000);
    const grant = async (types: string[]) =>
      (
        await prisma.accessGrant.create({
          data: {
            grantorOrgId: org.farm,
            granteeType: 'USER',
            granteeUserId: people.consultant,
            scope: { types },
            operations: ['READ'],
            validUntil: until,
          },
        })
      ).id;
    grantRead = await grant(['land']);
    grantDocs = await grant(['land', 'documents']);
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3030',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-land-3b',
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

  let parcel = '';
  let lease = '';

  it('shows a parcel in use without a title, then takes a lease with its deadline', async () => {
    parcel = (
      await call('POST', '/land/parcels', as('admin'), {
        municipality: 'Cormons',
        sheet: '12',
        number: '345',
        cadastralArea: 10_000,
      })
    ).body.data.id as string;
    const plot = (await call('POST', '/land/plots', as('admin'), { name: 'Vigna' })).body.data
      .id as string;
    await call('POST', `/land/plots/${plot}/links`, as('admin'), { parcelId: parcel, area: 6_000 });
    const before = (await call('GET', '/land/anomalies', as('admin'))).body.data;
    expect(before).toContainEqual({
      kind: 'PARCEL_WITHOUT_TENURE',
      label: 'Cormons, foglio 12, particella 345',
      parcelId: parcel,
    });

    const end = day(400);
    const created = await call('POST', `/land/parcels/${parcel}/tenures`, as('operator'), {
      kind: 'AFFITTO',
      from: day(-30),
      to: end,
      share: null,
      area: 8_000,
      grantor: '  Mario   Rossi ',
      documentId: docs.contract,
      notes: 'Registrato',
    });
    expect(created.status).toBe(201);
    lease = created.body.data.id as string;
    const deadline = await deadlineOf(lease);
    expect(deadline).toMatchObject({
      tenantId: org.farm,
      title: 'Fine del titolo di conduzione: affitto, Cormons, foglio 12, particella 345',
      category: 'ALTRO',
      status: 'OPEN',
      certainty: 'CONFIRMED',
      userId: null,
    });
    expect(toIsoDate(deadline!.dueDate)).toBe(end);

    const [row] = (await call('GET', `/land/parcels/${parcel}/tenures`, as('admin'))).body.data;
    expect(row).toMatchObject({
      kind: 'AFFITTO',
      validTo: end,
      area: 8_000,
      grantor: 'Mario Rossi',
      document: { id: docs.contract, title: `Contratto di affitto ${run}` },
      state: 'CURRENT',
    });
    const parcels = (await call('GET', '/land/parcels', as('member'))).body.data;
    expect(parcels[0].tenures).toEqual([{ id: lease, kind: 'AFFITTO', validTo: end, share: null }]);
    const after = (await call('GET', '/land/anomalies', as('admin'))).body.data;
    expect(after.filter((a) => a.parcelId === parcel)).toEqual([]);
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: org.farm, eventType: 'LAND_TENURE_CREATED' },
    });
    expect(audit?.payload).toMatchObject({ name: 'affitto, Cormons, foglio 12, particella 345' });
  });

  it('checks what is written, and lets only staff of the company change it', async () => {
    const post = (who: keyof typeof people, body: object) =>
      call('POST', `/land/parcels/${parcel}/tenures`, as(who), {
        kind: 'COMODATO',
        from: day(0),
        ...body,
      });
    const message = async (body: object) => (await post('admin', body)).body.error?.message;
    expect(await message({ to: day(-1) })).toContain('prima dell’inizio');
    expect(await message({ share: 0 })).toContain('Quota');
    expect(await message({ share: 10_001 })).toContain('Quota');
    expect(await message({ area: 10_001 })).toContain('superficie catastale');
    expect(await message({ documentId: docs.foreign })).toContain('Documento non trovato');
    // An operator does not see the documents for administrators only, so cannot choose them.
    expect((await post('operator', { documentId: docs.reserved })).status).toBe(400);
    expect((await post('member', {})).status).toBe(403);
    // Another company sees and changes nothing.
    expect((await call('GET', `/land/parcels/${parcel}/tenures`, as('stranger'))).status).toBe(404);
    expect(
      (
        await call('PATCH', `/land/tenures/${lease}`, as('stranger'), {
          kind: 'AFFITTO',
          from: day(0),
        })
      ).status,
    ).toBe(404);
    expect((await call('POST', `/land/tenures/${lease}/archive`, as('stranger'))).status).toBe(404);
  });

  it('shows the contract only to who can see it', async () => {
    const member = (await call('GET', `/land/parcels/${parcel}/tenures`, as('member'))).body.data;
    expect(member[0].document).toEqual({ hidden: true });
    const withoutDocs = await call(
      'GET',
      `/grants/${grantRead}/land/parcels/${parcel}/tenures`,
      as('consultant'),
    );
    expect(withoutDocs.status).toBe(200);
    expect(withoutDocs.body.data[0].document).toEqual({ hidden: true });
    const withDocs = await call(
      'GET',
      `/grants/${grantDocs}/land/parcels/${parcel}/tenures`,
      as('consultant'),
    );
    expect(withDocs.body.data[0].document).toMatchObject({ id: docs.contract });
    // A delegation to read does not change.
    expect(
      (
        await call(
          'POST',
          `/grants/${grantRead}/land/parcels/${parcel}/tenures`,
          as('consultant'),
          {
            kind: 'AFFITTO',
            from: day(0),
          },
        )
      ).status,
    ).toBe(403);
  });

  it('moves the deadline with the end, keeps a document not sent back, closes on withdrawal', async () => {
    const deadline = (await deadlineOf(lease))!;
    await prisma.complianceReminder.create({
      data: { tenantId: org.farm, deadlineId: deadline.id, thresholdDays: 30 },
    });
    const later = day(500);
    const changed = await call('PATCH', `/land/tenures/${lease}`, as('admin'), {
      kind: 'AFFITTO',
      from: day(-30),
      to: later,
      grantor: 'Mario Rossi',
    });
    expect(changed.status).toBe(200);
    const moved = (await deadlineOf(lease))!;
    expect(toIsoDate(moved.dueDate)).toBe(later);
    expect(moved.status).toBe('OPEN');
    expect(await prisma.complianceReminder.count({ where: { deadlineId: moved.id } })).toBe(0);
    const stored = await prisma.landTenure.findUnique({ where: { id: lease } });
    expect(stored?.companyDocumentId).toBe(docs.contract);
    expect(stored?.area).toBeNull();

    // Without an end there is nothing to remind.
    await call('PATCH', `/land/tenures/${lease}`, as('admin'), { kind: 'AFFITTO', from: day(-30) });
    expect((await deadlineOf(lease))?.status).toBe('CLOSED');
    // A new end opens it again.
    await call('PATCH', `/land/tenures/${lease}`, as('admin'), {
      kind: 'AFFITTO',
      from: day(-30),
      to: day(501),
    });
    expect((await deadlineOf(lease))?.status).toBe('OPEN');

    expect((await call('POST', `/land/tenures/${lease}/archive`, as('admin'))).status).toBe(200);
    expect((await deadlineOf(lease))?.status).toBe('CLOSED');
    const history = (await call('GET', `/land/parcels/${parcel}/tenures`, as('admin'))).body.data;
    expect(history[0].archivedAt).not.toBeNull();
    expect(
      (
        await call('PATCH', `/land/tenures/${lease}`, as('admin'), {
          kind: 'AFFITTO',
          from: day(0),
        })
      ).status,
    ).toBe(404);
  });

  it('reminds no end of ownership, and shows titles ended or more than the whole', async () => {
    const add = async (body: object) =>
      (await call('POST', `/land/parcels/${parcel}/tenures`, as('admin'), body)).body.data
        .id as string;
    const ended = await add({ kind: 'COMODATO', from: day(-400), to: day(-10) });
    expect((await deadlineOf(ended))?.status).toBe('OPEN');
    const anomalies = (await call('GET', '/land/anomalies', as('admin'))).body.data;
    expect(anomalies).toContainEqual({
      kind: 'TENURE_EXPIRED',
      label: 'Cormons, foglio 12, particella 345',
      parcelId: parcel,
      validTo: day(-10),
    });

    const own = await add({ kind: 'PROPRIETA', from: day(-5), to: day(100), share: 6_000 });
    expect(await deadlineOf(own)).toBeNull();
    await add({ kind: 'PROPRIETA', from: day(-1), share: 5_000, grantor: 'non serve' });
    const stored = await prisma.landTenure.findFirst({
      where: { parcelId: parcel, share: 5_000 },
    });
    expect(stored?.grantor).toBeNull();
    const now = (await call('GET', '/land/anomalies', as('admin'))).body.data;
    expect(now).toContainEqual({
      kind: 'TENURE_OVER_SHARE',
      label: 'Cormons, foglio 12, particella 345',
      parcelId: parcel,
      day: day(-1),
      share: 11_000,
    });
    expect(now.some((a) => a.kind === 'TENURE_EXPIRED' && a.parcelId === parcel)).toBe(false);
  });

  it('recovers a missing deadline in the daily check, and closes them with the parcel', async () => {
    const tenure = (
      await call('POST', `/land/parcels/${parcel}/tenures`, as('admin'), {
        kind: 'USUFRUTTO',
        from: day(0),
        to: day(200),
      })
    ).body.data.id as string;
    await prisma.complianceDeadline.delete({ where: { landTenureId: tenure } });
    const counts = await reconcileLinkedDeadlines(prisma, org.farm);
    expect(counts.created).toBe(1);
    expect((await deadlineOf(tenure))?.status).toBe('OPEN');

    expect((await call('POST', `/land/parcels/${parcel}/archive`, as('admin'))).status).toBe(200);
    expect((await deadlineOf(tenure))?.status).toBe('CLOSED');
    const open = await prisma.complianceDeadline.count({
      where: { tenantId: org.farm, landTenureId: { not: null }, status: 'OPEN' },
    });
    expect(open).toBe(0);
  });
});
