/**
 * Fase ART-A1-2b (ART-32): the vehicles and km of the excise refund of a haulier. The function is
 * on only for artisans; vehicles with normalized plates, periods of possession that never overlap,
 * whether they count (computed, or decided by the office with a reason), a confirmation that a
 * change takes away; the start and end readings of a quarter; the delegation «Rimborso accise».
 * Dati di prova.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { issueGrant } from '../src/core/delegation/delegation.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { ExciseOverview, VehicleView } from '../src/core/excise/excise-vehicles.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;

describe.runIf(Boolean(DATABASE_URL))('vehicles and km of the excise refund (ART-A1-2b)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { haulier: '', plain: '', farm: '', assoc: '' };
  const people = { haulier: '', member: '', assoc: '', plain: '', farm: '' };
  const ids = { tractor: '', old: '', trailer: '' };
  // Plates of this run only: the letters of the run make them unique.
  const plate = (n: number) => `T${run.slice(0, 5)}${n}`;

  type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
  type Res = {
    status: number;
    body: { data?: unknown; error?: { code: string; message: string } };
  };
  const call = (
    method: Method,
    url: string,
    orgId: string,
    userId: string,
    body?: unknown,
    role: 'ADMIN' | 'MEMBER' = 'ADMIN',
  ): Promise<Res> =>
    app
      .inject({
        method,
        url,
        headers: authHeaders(orgId, userId, role),
        ...(body === undefined ? {} : { payload: body as object }),
      })
      .then((res) => ({ status: res.statusCode, body: res.json() }));
  const data = <T>(r: Res) => r.body.data as T;
  const haulier = (method: Method, url: string, body?: unknown) =>
    call(method, url, org.haulier, people.haulier, body);
  const overview = async (quarter = '2026-Q3') =>
    data<ExciseOverview>(await haulier('GET', `/excise?quarter=${quarter}`));
  const delegation = async (types: string[], operations: string[]) => {
    const g = await prisma.accessGrant.create({
      data: {
        grantorOrgId: org.haulier,
        granteeType: 'ORGANIZATION',
        granteeOrgId: org.assoc,
        scope: { types },
        operations: operations as never,
        validUntil: new Date(Date.now() + 30 * DAY),
      },
    });
    await prisma.accessGrantBeneficiary.create({
      data: { grantId: g.id, userId: people.assoc, status: 'ACTIVE' },
    });
    return g.id;
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    const tenant = async (name: string, module: string, features: string[]) => {
      const id = (await tenants.createTenant({ name: `${name} ${run}`, module })).id;
      await prisma.tenant.update({ where: { id }, data: { enabledFeatures: features } });
      return id;
    };
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER' = 'ADMIN') =>
      (await users.createUser(orgId, { email: `${name}-${run}@accise2b.local`, role })).id;
    org.haulier = await tenant('Autotrasporti (dato di prova)', 'artisan', ['excise_refund']);
    org.plain = await tenant('Impresa senza rimborso accise', 'artisan', []);
    org.farm = await tenant('Azienda agricola', 'agri', ['excise_refund']);
    org.assoc = await tenant('Associazione di categoria', 'generic', []);
    people.haulier = await user(org.haulier, 'haulier');
    people.member = await user(org.haulier, 'member', 'MEMBER');
    people.assoc = await user(org.assoc, 'assoc');
    people.plain = await user(org.plain, 'plain');
    people.farm = await user(org.farm, 'farm');

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3045',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-excise-a1-2b',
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
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  it('opens only for an artisan with the function on, and a member only reads', async () => {
    const off = await call('GET', '/excise', org.plain, people.plain);
    expect(off.status).toBe(403);
    expect(off.body.error?.code).toBe('EXCISE_FEATURE_OFF');
    // The function is for artisans only: a farm with it in its list still cannot use it.
    const farm = await call('GET', '/excise', org.farm, people.farm);
    expect(farm.status).toBe(403);

    const first = await overview();
    expect(first).toMatchObject({
      quarter: '2026-Q3',
      quarterStart: '2026-07-01',
      quarterEnd: '2026-09-30',
      vehicles: [],
      readings: [],
      canManage: true,
    });
    const member = await call('GET', '/excise', org.haulier, people.member, undefined, 'MEMBER');
    expect(member.status).toBe(200);
    expect(data<ExciseOverview>(member).canManage).toBe(false);
    const denied = await call(
      'POST',
      '/excise/vehicles',
      org.haulier,
      people.member,
      { plate: plate(9), kind: 'TRUCK' },
      'MEMBER',
    );
    expect(denied.status).toBe(403);
  });

  it('keeps vehicles with a normalized plate, and says whether they count', async () => {
    const tractor = await haulier('POST', '/excise/vehicles', {
      plate: ` ${plate(1).slice(0, 3).toLowerCase()}-${plate(1).slice(3)} `,
      kind: 'TRACTOR',
      euroClass: 6,
      maxMassKg: '44.000',
    });
    expect(tractor.status).toBe(201);
    const t = data<VehicleView>(tractor);
    ids.tractor = t.id;
    expect(t).toMatchObject({
      plate: plate(1),
      maxMassKg: 44000,
      unit: 'KM',
      eligibilityState: 'OK',
      status: 'TO_CONFIRM',
    });
    const twice = await haulier('POST', '/excise/vehicles', { plate: plate(1), kind: 'TRUCK' });
    expect(twice.status).toBe(409);
    expect(twice.body.error?.message).toMatch(/Esiste già/);

    const old = await haulier('POST', '/excise/vehicles', {
      plate: plate(2),
      kind: 'TRUCK',
      euroClass: 4,
      maxMassKg: 18000,
    });
    ids.old = data<VehicleView>(old).id;
    expect(data<VehicleView>(old)).toMatchObject({
      eligibilityState: 'EXCLUDED',
      eligibilityText: expect.stringMatching(/Euro 4/) as unknown,
    });
    const trailer = await haulier('POST', '/excise/vehicles', {
      plate: plate(3),
      kind: 'SPECIAL_TRAILER',
    });
    ids.trailer = data<VehicleView>(trailer).id;
    expect(data<VehicleView>(trailer)).toMatchObject({
      special: true,
      unit: 'HOURS',
      eligibilityState: 'TO_CHECK',
    });
    const bad = await haulier('POST', '/excise/vehicles', { plate: 'A1', kind: 'TRUCK' });
    expect(bad.status).toBe(400);
    expect(bad.body.error?.message).toMatch(/Targa non valida/);
  });

  it('the office decides with a reason; a confirmation goes away when the data change', async () => {
    const noReason = await haulier('POST', `/excise/vehicles/${ids.old}/eligibility`, {
      eligibility: 'ELIGIBLE',
    });
    expect(noReason.status).toBe(400);
    const ok = await haulier('POST', `/excise/vehicles/${ids.old}/eligibility`, {
      eligibility: 'ELIGIBLE',
      reason: 'Libretto aggiornato dopo il retrofit (dato di prova)',
    });
    expect(data<VehicleView>(ok)).toMatchObject({
      eligibilityState: 'OK',
      eligibilityText: 'Ammesso dall’ufficio.',
    });

    const noData = await haulier('POST', `/excise/vehicles/${ids.trailer}/confirm`);
    expect(noData.status).toBe(400);
    expect(noData.body.error?.message).toMatch(/classe Euro e massa/);
    const confirmed = await haulier('POST', `/excise/vehicles/${ids.tractor}/confirm`);
    expect(data<VehicleView>(confirmed).status).toBe('CONFIRMED');
    const notes = await haulier('PUT', `/excise/vehicles/${ids.tractor}`, {
      plate: plate(1),
      kind: 'TRACTOR',
      euroClass: 6,
      maxMassKg: 44000,
      notes: 'Solo una nota',
    });
    expect(data<VehicleView>(notes).status).toBe('CONFIRMED');
    const mass = await haulier('PUT', `/excise/vehicles/${ids.tractor}`, {
      plate: plate(1),
      kind: 'TRACTOR',
      euroClass: 6,
      maxMassKg: 40000,
    });
    expect(data<VehicleView>(mass).status).toBe('TO_CONFIRM');
    await haulier('POST', `/excise/vehicles/${ids.tractor}/confirm`);
  });

  it('keeps periods of possession that never overlap', async () => {
    const first = await haulier('POST', `/excise/vehicles/${ids.tractor}/possession`, {
      from: '2026-01-01',
      to: '2026-08-15',
      basis: 'Leasing',
    });
    expect(first.status).toBe(201);
    const overlap = await haulier('POST', `/excise/vehicles/${ids.tractor}/possession`, {
      from: '2026-08-01',
    });
    expect(overlap.status).toBe(409);
    expect(overlap.body.error?.message).toMatch(/si sovrappone/);
    const backwards = await haulier('POST', `/excise/vehicles/${ids.tractor}/possession`, {
      from: '2026-09-10',
      to: '2026-09-01',
    });
    expect(backwards.status).toBe(400);
    const v = (await overview()).vehicles.find((x) => x.id === ids.tractor)!;
    expect(v.possession).toEqual([
      { id: expect.any(String) as unknown, from: '2026-01-01', to: '2026-08-15', basis: 'Leasing' },
    ]);
  });

  it('keeps the readings of a quarter, in hours for a special vehicle', async () => {
    const backwards = await haulier('POST', '/excise/km', {
      vehicleId: ids.tractor,
      quarter: '2026-Q3',
      start: '120500',
      end: '120000',
    });
    expect(backwards.status).toBe(400);
    expect(backwards.body.error?.message).toMatch(/più bassa/);
    const saved = await haulier('POST', '/excise/km', {
      vehicleId: ids.tractor,
      quarter: '2026-Q3',
      start: '120.500',
      end: '138300,5',
      source: 'Cronotachigrafo',
    });
    expect(saved.status).toBe(200);
    expect(data<{ total: string }>(saved).total).toBe('17800.5');
    // With the dot of a phone keyboard: a decimal, not ten times as much.
    const dotted = await haulier('POST', '/excise/km', {
      vehicleId: ids.tractor,
      quarter: '2026-Q3',
      start: '120.500',
      end: '138300.5',
      source: 'Mini App',
    });
    expect(data<{ total: string }>(dotted).total).toBe('17800.5');
    // Entered again, it replaces the previous one.
    await haulier('POST', '/excise/km', {
      vehicleId: ids.tractor,
      quarter: '2026-Q3',
      start: 120500,
      end: 138400,
    });
    await haulier('POST', '/excise/km', {
      vehicleId: ids.trailer,
      quarter: '2026-Q3',
      start: 2100,
      end: 2380,
    });
    const q3 = await overview();
    expect(q3.readings.map((r) => [r.plate, r.total, r.unit, r.partial])).toEqual([
      [plate(1), '17900.0', 'KM', true],
      [plate(3), '280.0', 'HOURS', false],
    ]);
    // The excluded vehicle was decided as eligible: its reading is missing.
    expect(q3.missingReadings).toEqual([plate(2)]);
    // In the 4th quarter the tractor was not the company's any more.
    expect((await overview('2026-Q4')).missingReadings).toEqual([plate(2), plate(3)]);

    const reading = q3.readings.find((r) => r.plate === plate(3))!;
    expect((await haulier('DELETE', `/excise/km/${reading.id}`)).status).toBe(200);
    expect((await overview()).readings).toHaveLength(1);
  });

  it('archives a vehicle, never deletes it, and an archived one does not change', async () => {
    const archived = await haulier('POST', `/excise/vehicles/${ids.trailer}/archive`);
    expect(data<VehicleView>(archived).archived).toBe(true);
    expect((await overview()).vehicles.map((v) => v.plate)).toEqual([plate(1), plate(2)]);
    const km = await haulier('POST', '/excise/km', {
      vehicleId: ids.trailer,
      quarter: '2026-Q3',
      start: 1,
      end: 2,
    });
    expect(km.status).toBe(409);
    await haulier('POST', `/excise/vehicles/${ids.trailer}/restore`);
    expect((await overview()).vehicles).toHaveLength(3);
    // The application cannot delete a vehicle (scripts/db/roles.ts); the owner can, but the
    // service never does: the activity log keeps every step.
    const events = await prisma.auditLog.findMany({
      where: { tenantId: org.haulier, eventType: { startsWith: 'excise.' } },
      select: { eventType: true },
    });
    expect(new Set(events.map((e) => e.eventType))).toEqual(
      new Set([
        'excise.vehicle.created',
        'excise.vehicle.eligibility',
        'excise.vehicle.confirmed',
        'excise.vehicle.updated',
        'excise.vehicle.possession_added',
        'excise.km.saved',
        'excise.km.deleted',
        'excise.vehicle.archived',
        'excise.vehicle.restored',
      ]),
    );
  });

  it('another company never reaches the vehicles', async () => {
    const other = await call(
      'POST',
      `/excise/vehicles/${ids.tractor}/archive`,
      org.plain,
      people.plain,
    );
    expect(other.status).toBe(403);
    await prisma.tenant.update({
      where: { id: org.plain },
      data: { enabledFeatures: ['excise_refund'] },
    });
    const notFound = await call(
      'POST',
      `/excise/vehicles/${ids.tractor}/archive`,
      org.plain,
      people.plain,
    );
    expect(notFound.status).toBe(404);
  });

  it('opens to a delegation that covers «Rimborso accise»: READ reads, UPDATE writes', async () => {
    const other = await delegation(['winery'], ['READ', 'UPDATE']);
    const notCovered = await call('GET', `/grants/${other}/excise`, org.assoc, people.assoc);
    expect(notCovered.status).toBe(403);
    expect(notCovered.body.error?.code).toBe('EXCISE_NOT_DELEGATED');

    const reader = await delegation(['excise_refund'], ['READ']);
    const read = await call('GET', `/grants/${reader}/excise`, org.assoc, people.assoc);
    expect(read.status).toBe(200);
    expect(data<ExciseOverview>(read).vehicles).toHaveLength(3);
    const denied = await call('POST', `/grants/${reader}/excise/km`, org.assoc, people.assoc, {
      vehicleId: ids.trailer,
      quarter: '2026-Q3',
      start: 1,
      end: 2,
    });
    expect(denied.status).toBe(403);

    const writer = await delegation(['excise_refund'], ['READ', 'UPDATE']);
    const saved = await call('POST', `/grants/${writer}/excise/km`, org.assoc, people.assoc, {
      vehicleId: ids.trailer,
      quarter: '2026-Q3',
      start: 2100,
      end: 2350,
    });
    expect(saved.status).toBe(200);
    const logged = await prisma.auditLog.findFirst({
      where: { tenantId: org.haulier, eventType: 'excise.km.saved' },
      orderBy: { createdAt: 'desc' },
    });
    expect(logged?.payload).toMatchObject({ actorOrgId: org.assoc, total: '250.0' });
  });

  it('a delegation covers it only for an organization that can have the function', async () => {
    const base = {
      grantorOrgId: org.farm,
      actorUserId: people.farm,
      grantee: { orgId: org.assoc },
      operations: ['READ' as const],
      validUntil: new Date(Date.now() + 30 * DAY),
    };
    await expect(issueGrant(prisma, { ...base, excise: true })).rejects.toThrow(
      /rimborso accise non è previsto/,
    );
  });

  it('a company delegates the approval of the declaration only with the excise refund', async () => {
    const base = {
      grantorOrgId: org.haulier,
      actorUserId: people.haulier,
      grantee: { orgId: org.assoc },
      operations: ['READ' as const, 'UPDATE' as const, 'APPROVE' as const],
      validUntil: new Date(Date.now() + 30 * DAY),
    };
    await expect(issueGrant(prisma, base)).rejects.toThrow(/solo per la dichiarazione/);
    const { id } = await issueGrant(prisma, { ...base, excise: true });
    const row = await prisma.accessGrant.findUniqueOrThrow({ where: { id } });
    expect(row.operations).toEqual(['READ', 'UPDATE', 'APPROVE']);
    await prisma.accessGrant.update({ where: { id }, data: { status: 'REVOKED' } });
  });
});
