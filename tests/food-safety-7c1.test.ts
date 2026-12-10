/**
 * Fase 7C-1 (AGR-07): food safety and self-control. The plants, the self-control plan as its
 * responsible approved it (never changed once approved, only replaced; its review in the
 * calendar), the control points with the limits the responsible wrote and their history, and the
 * delegation «HACCP» for a CAA or a consultant.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type {
  FoodSafetyOverview,
  PointEventView,
} from '../src/core/food-safety/food-safety.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

describe.runIf(Boolean(DATABASE_URL))('food safety and self-control (Fase 7C-1)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', caa: '', plain: '' };
  const people = { farm: '', member: '', caa: '', plain: '' };
  const ids = { est: '', plan: '', point: '' };
  const docs = { plan: '', plan2: '' };

  type Res = {
    status: number;
    body: { data?: unknown; error?: { code: string; message: string } };
  };
  const call = (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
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
  const farm = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) =>
    call(method, url, org.farm, people.farm, body);
  const overview = async () => data<FoodSafetyOverview>(await farm('GET', '/food-safety'));
  const delegation = async (types: string[], operations: string[]) => {
    const g = await prisma.accessGrant.create({
      data: {
        grantorOrgId: org.farm,
        granteeType: 'ORGANIZATION',
        granteeOrgId: org.caa,
        scope: { types },
        operations: operations as never,
        validUntil: new Date(Date.now() + 30 * DAY),
      },
    });
    await prisma.accessGrantBeneficiary.create({
      data: { grantId: g.id, userId: people.caa, status: 'ACTIVE' },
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
      (await users.createUser(orgId, { email: `${name}-${run}@food7c1.local`, role })).id;
    org.farm = await tenant('Caseificio aziendale', 'agri', ['food_safety']);
    org.plain = await tenant('Azienda senza HACCP', 'generic', []);
    org.caa = await tenant('CAA HACCP', 'generic', []);
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    people.farm = await user(org.farm, 'farm');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.caa = await user(org.caa, 'caa');
    people.plain = await user(org.plain, 'plain');
    const document = async (title: string) =>
      (
        await prisma.companyDocument.create({
          data: { orgId: org.farm, title, category: 'other', source: 'dashboard' },
        })
      ).id;
    docs.plan = await document('Piano HACCP v1 (dato di prova)');
    docs.plan2 = await document('Piano HACCP v2 (dato di prova)');

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3039',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-food-7c1',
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

  it('opens only where the function is on, and a member only reads', async () => {
    const off = await call('GET', '/food-safety', org.plain, people.plain);
    expect(off.status).toBe(403);
    expect(off.body.error?.code).toBe('FOOD_SAFETY_FEATURE_OFF');

    const r = await farm('POST', '/food-safety/establishments', {
      name: 'Caseificio (dato di prova)',
      municipality: 'Udine',
      province: 'ud',
      activities: ['PROCESSING', 'DIRECT_SALE'],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    ids.est = data<{ id: string }>(r).id;

    const bad = await farm('POST', '/food-safety/establishments', {
      name: 'Altro',
      activities: ['NUCLEAR'],
    });
    expect(bad.status).toBe(400);

    const read = await call('GET', '/food-safety', org.farm, people.member, undefined, 'MEMBER');
    expect(read.status).toBe(200);
    const write = await call(
      'POST',
      '/food-safety/establishments',
      org.farm,
      people.member,
      { name: 'Dal socio' },
      'MEMBER',
    );
    expect(write.status).toBe(403);

    const view = await overview();
    const est = view.establishments.find((e) => e.id === ids.est);
    expect(est?.province).toBe('UD');
    expect(est?.warnings).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/numero di registrazione/),
        expect.stringMatching(/Nessun piano/),
        expect.stringMatching(/Nessun punto/),
      ]),
    );
    expect(view.limits).toMatch(/non genera piani HACCP/);
  });

  it('records the plan as the responsible approved it, frozen once approved', async () => {
    const draft = await farm('POST', `/food-safety/establishments/${ids.est}/plans`, {});
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    ids.plan = data<{ id: string; version: number }>(draft).id;
    expect(data<{ version: number }>(draft).version).toBe(1);

    const twice = await farm('POST', `/food-safety/establishments/${ids.est}/plans`, {});
    expect(twice.status).toBe(409);
    expect(twice.body.error?.code).toBe('FOOD_PLAN_DRAFT_EXISTS');

    const missing = await farm('POST', `/food-safety/plans/${ids.plan}/approve`);
    expect(missing.status).toBe(400);
    expect(missing.body.error?.message).toMatch(/documento.*responsabile/);

    const future = await farm('PUT', `/food-safety/plans/${ids.plan}`, {
      documentId: docs.plan,
      responsibleName: 'Maria Rossi (dato di prova)',
      responsibleRole: 'Responsabile qualità',
      approvedOn: iso(Date.now() + 5 * DAY),
    });
    expect(future.status).toBe(200);
    const notYet = await farm('POST', `/food-safety/plans/${ids.plan}/approve`);
    expect(notYet.status).toBe(400);
    expect(notYet.body.error?.message).toMatch(/futuro/);

    const review = iso(Date.now() + 300 * DAY);
    await farm('PUT', `/food-safety/plans/${ids.plan}`, {
      documentId: docs.plan,
      responsibleName: 'Maria Rossi (dato di prova)',
      responsibleRole: 'Responsabile qualità',
      approvedOn: iso(Date.now() - 2 * DAY),
      reviewDueOn: review,
    });
    const approved = await farm('POST', `/food-safety/plans/${ids.plan}/approve`);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);

    const frozen = await farm('PUT', `/food-safety/plans/${ids.plan}`, { notes: 'cambio' });
    expect(frozen.status).toBe(409);
    expect(frozen.body.error?.code).toBe('FOOD_PLAN_FROZEN');
    // The database itself refuses it, and refuses to delete it.
    await expect(
      prisma.foodSafetyPlan.update({ where: { id: ids.plan }, data: { notes: 'di nascosto' } }),
    ).rejects.toThrow(/never changes/);
    await expect(prisma.foodSafetyPlan.delete({ where: { id: ids.plan } })).rejects.toThrow(
      /never deleted/,
    );

    const deadline = await prisma.complianceDeadline.findUnique({
      where: { foodPlanId: ids.plan },
    });
    expect(deadline).toMatchObject({ category: 'HACCP', status: 'OPEN' });
    expect(iso(deadline!.dueDate.getTime())).toBe(review);
    expect(deadline?.notes).toMatch(/non è una scadenza di legge/);

    // A new version replaces it; the old review is no longer awaited.
    const second = await farm('POST', `/food-safety/establishments/${ids.est}/plans`, {
      documentId: docs.plan2,
      responsibleName: 'Maria Rossi (dato di prova)',
      responsibleRole: 'Responsabile qualità',
      approvedOn: iso(Date.now() - DAY),
    });
    const secondId = data<{ id: string; version: number }>(second).id;
    expect(data<{ version: number }>(second).version).toBe(2);
    expect((await farm('POST', `/food-safety/plans/${secondId}/approve`)).status).toBe(200);
    const old = await prisma.foodSafetyPlan.findUniqueOrThrow({ where: { id: ids.plan } });
    expect(old.state).toBe('SUPERSEDED');
    const closed = await prisma.complianceDeadline.findUnique({
      where: { foodPlanId: ids.plan },
    });
    expect(closed?.status).toBe('CLOSED');

    const est = (await overview()).establishments.find((e) => e.id === ids.est);
    expect(est?.currentPlan).toMatchObject({ version: 2, state: 'APPROVED' });
    expect(est?.currentPlan?.document?.id).toBe(docs.plan2);
    expect(est?.plans.map((p) => p.state)).toEqual(['APPROVED', 'SUPERSEDED']);

    // A draft can be thrown away; an approved one cannot.
    const third = await farm('POST', `/food-safety/establishments/${ids.est}/plans`, {});
    const thirdId = data<{ id: string }>(third).id;
    expect((await farm('DELETE', `/food-safety/plans/${thirdId}`)).status).toBe(200);
    expect((await farm('DELETE', `/food-safety/plans/${secondId}`)).status).toBe(409);
  });

  it('keeps the limits the responsible wrote, and every change in the history', async () => {
    const noLimit = await farm('POST', '/food-safety/points', {
      establishmentId: ids.est,
      name: 'Temperatura cella (dato di prova)',
      kind: 'TEMPERATURE',
      frequency: 'DAILY',
      unit: '°C',
    });
    expect(noLimit.status).toBe(400);
    expect(noLimit.body.error?.message).toMatch(/almeno un limite/);

    const ccpWithout = await farm('POST', '/food-safety/points', {
      establishmentId: ids.est,
      name: 'Pastorizzazione (dato di prova)',
      kind: 'TEMPERATURE',
      ccp: true,
      minValue: '72',
      unit: '°C',
      frequency: 'BATCH',
    });
    expect(ccpWithout.status).toBe(400);
    expect(ccpWithout.body.error?.message).toMatch(/azione correttiva/);

    const swapped = await farm('POST', '/food-safety/points', {
      establishmentId: ids.est,
      name: 'Temperatura cella (dato di prova)',
      kind: 'TEMPERATURE',
      minValue: '8',
      maxValue: '0',
      unit: '°C',
      frequency: 'DAILY',
    });
    expect(swapped.status).toBe(400);

    const r = await farm('POST', '/food-safety/points', {
      establishmentId: ids.est,
      name: 'Temperatura cella (dato di prova)',
      kind: 'TEMPERATURE',
      minValue: '0',
      maxValue: '4',
      unit: '°C',
      frequency: 'DAILY',
      assigneeId: people.member,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    ids.point = data<{ id: string }>(r).id;

    const stranger = await farm('POST', '/food-safety/points', {
      establishmentId: ids.est,
      name: 'Pulizia banco (dato di prova)',
      kind: 'CLEANING',
      frequency: 'DAILY',
      assigneeId: people.caa,
    });
    expect(stranger.status).toBe(400);

    // A unit with no limit is not kept (the form used to send «°C» for every kind).
    const cleaning = await farm('POST', '/food-safety/points', {
      establishmentId: ids.est,
      name: 'Pulizia banco (dato di prova)',
      kind: 'CLEANING',
      unit: '°C',
      frequency: 'WEEKLY',
    });
    expect(cleaning.status, JSON.stringify(cleaning.body)).toBe(201);
    const cleaningPoint = await prisma.foodControlPoint.findUniqueOrThrow({
      where: { id: data<{ id: string }>(cleaning).id },
    });
    expect(cleaningPoint.unit).toBeNull();

    const base = {
      establishmentId: ids.est,
      name: 'Temperatura cella (dato di prova)',
      kind: 'TEMPERATURE',
      minValue: '0',
      maxValue: '3',
      unit: '°C',
      frequency: 'DAILY',
      assigneeId: people.member,
    };
    const noReason = await farm('PUT', `/food-safety/points/${ids.point}`, base);
    expect(noReason.status).toBe(400);
    expect(noReason.body.error?.message).toMatch(/motivo/);
    // The same limits written differently are not a change.
    const same = await farm('PUT', `/food-safety/points/${ids.point}`, {
      ...base,
      maxValue: '4.00',
      notes: 'Cella del caseificio',
    });
    expect(same.status, JSON.stringify(same.body)).toBe(200);
    const changed = await farm('PUT', `/food-safety/points/${ids.point}`, {
      ...base,
      reason: 'Piano v2',
    });
    expect(data<{ version: number }>(changed).version).toBe(3);

    const point = (await overview()).establishments
      .find((e) => e.id === ids.est)
      ?.points.find((p) => p.id === ids.point);
    expect(point).toMatchObject({ minValue: '0', maxValue: '3', unit: '°C', version: 3 });
    expect(point?.assignee?.id).toBe(people.member);

    const history = data<PointEventView[]>(
      await farm('GET', `/food-safety/points/${ids.point}/history`),
    );
    expect(history.map((h) => h.eventType)).toEqual(['UPDATED', 'UPDATED', 'CREATED']);
    expect(history[0]).toMatchObject({ version: 3, reason: 'Piano v2', viaDelegation: false });
    expect(history[0]?.by).toMatch(/farm-/);
    const event = await prisma.foodControlPointEvent.findFirstOrThrow({
      where: { pointId: ids.point },
    });
    await expect(
      prisma.foodControlPointEvent.update({ where: { id: event.id }, data: { reason: 'x' } }),
    ).rejects.toThrow(/never changes|permission denied/);

    const archive = await farm('POST', `/food-safety/points/${ids.point}/archive`, {
      reason: '',
    });
    expect(archive.status).toBe(400);
  });

  it('lets a CAA read with READ and change with UPDATE, without the people', async () => {
    const elsewhere = await delegation(['waste'], ['READ']);
    const none = await call('GET', `/grants/${elsewhere}/food-safety`, org.caa, people.caa);
    expect(none.status).toBe(403);
    expect(none.body.error?.code).toBe('FOOD_SAFETY_NOT_DELEGATED');

    const reading = await delegation(['food_safety'], ['READ']);
    const read = await call('GET', `/grants/${reading}/food-safety`, org.caa, people.caa);
    expect(read.status).toBe(200);
    const seen = data<FoodSafetyOverview>(read);
    expect(seen.people).toEqual([]);
    expect(seen.establishments.find((e) => e.id === ids.est)?.points[0]?.assignee).toBeNull();
    const denied = await call(
      'POST',
      `/grants/${reading}/food-safety/establishments`,
      org.caa,
      people.caa,
      { name: 'Dal CAA' },
    );
    expect(denied.status).toBe(403);

    const writing = await delegation(['food_safety'], ['READ', 'UPDATE']);
    const base = `/grants/${writing}/food-safety`;
    const withPerson = await call('POST', `${base}/points`, org.caa, people.caa, {
      establishmentId: ids.est,
      name: 'Pulizia banco (dato di prova)',
      kind: 'CLEANING',
      frequency: 'DAILY',
      assigneeId: people.member,
    });
    expect(withPerson.status).toBe(400);
    const made = await call('POST', `${base}/points`, org.caa, people.caa, {
      establishmentId: ids.est,
      name: 'Pulizia banco (dato di prova)',
      kind: 'CLEANING',
      frequency: 'DAILY',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    // Changing a point keeps the person the company chose.
    const kept = await call('PUT', `${base}/points/${ids.point}`, org.caa, people.caa, {
      name: 'Temperatura cella (dato di prova)',
      kind: 'TEMPERATURE',
      minValue: '0',
      maxValue: '3',
      unit: '°C',
      frequency: 'SHIFT',
    });
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    const point = await prisma.foodControlPoint.findUniqueOrThrow({ where: { id: ids.point } });
    expect(point.assigneeId).toBe(people.member);
    expect(point.frequency).toBe('SHIFT');

    const history = data<PointEventView[]>(
      await call('GET', `${base}/points/${ids.point}/history`, org.caa, people.caa),
    );
    expect(history[0]).toMatchObject({ viaDelegation: true, by: null });
    expect(history.every((h) => h.by === null)).toBe(true);

    const logged = await prisma.auditLog.count({
      where: { tenantId: org.farm, eventType: 'food_safety.point.created' },
    });
    expect(logged).toBeGreaterThanOrEqual(2);
  });

  it('issues a delegation with «HACCP» only to a company that has the section', async () => {
    const ok = await call('POST', '/grants', org.farm, people.farm, {
      grantee: { orgId: org.caa },
      operations: ['READ'],
      validUntil: iso(Date.now() + 30 * DAY),
      foodSafety: true,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const issued = data<Array<{ id: string; foodSafety: boolean }>>(
      await call('GET', '/grants/issued', org.farm, people.farm),
    );
    expect(issued.find((g) => g.id === data<{ id: string }>(ok).id)?.foodSafety).toBe(true);
    const received = data<Array<{ id: string; foodSafety: boolean }>>(
      await call('GET', '/grants/received', org.caa, people.caa),
    );
    expect(received.find((g) => g.id === data<{ id: string }>(ok).id)?.foodSafety).toBe(true);
    const refused = await call('POST', '/grants', org.plain, people.plain, {
      grantee: { orgId: org.caa },
      operations: ['READ'],
      validUntil: iso(Date.now() + 30 * DAY),
      foodSafety: true,
    });
    expect(refused.status).toBe(400);
    expect(refused.body.error?.message).toMatch(/HACCP/);
  });
});
