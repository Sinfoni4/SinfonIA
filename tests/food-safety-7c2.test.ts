/**
 * Fase 7C-2 (AGR-07): the readings of the control points (never changed, voided with a reason),
 * the non-conformities a reading out of the limits opens by itself, the daily check of the
 * readings missed, the registers as CSV and PDF with their SHA-256, and the delegation «HACCP».
 */
import { createHash, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { todayInRome } from '../src/core/compliance/compliance.dates.js';
import { recordReading } from '../src/core/food-safety/food-readings.service.js';
import { verifyFoodFile } from '../src/core/food-safety/food-safety-export.service.js';
import { FoodReadingsDueTask } from '../src/core/outbox/food-safety.handler.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { NcView, ReadingView } from '../src/core/food-safety/food-readings.service.js';
import type { FoodExportRow } from '../src/core/food-safety/food-safety-export.service.js';
import type { FoodSafetyOverview } from '../src/core/food-safety/food-safety.service.js';
import type { SchedulerTaskContext } from '../src/core/scheduler/scheduler.tasks.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

describe.runIf(Boolean(DATABASE_URL))(
  'food safety readings and non-conformities (Fase 7C-2)',
  () => {
    const run = randomUUID().slice(0, 8).toUpperCase();
    let prisma: PrismaClient;
    let app: ReturnType<typeof buildServer>;
    const org = { farm: '', caa: '' };
    const people = { farm: '', member: '', caa: '' };
    const ids = { est: '', cold: '', clean: '', nc: '', reading: '' };

    type Res = {
      status: number;
      raw: Buffer;
      headers: Record<string, unknown>;
      body: { data?: unknown; error?: { code: string; message: string } };
    };
    const call = (
      method: 'GET' | 'POST' | 'PUT',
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
        .then((res) => {
          let parsed: Res['body'] = {};
          try {
            parsed = res.json();
          } catch {
            parsed = {};
          }
          return {
            status: res.statusCode,
            raw: res.rawPayload,
            headers: res.headers,
            body: parsed,
          };
        });
    const data = <T>(r: Res) => r.body.data as T;
    const farm = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) =>
      call(method, url, org.farm, people.farm, body);
    const member = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) =>
      call(method, url, org.farm, people.member, body, 'MEMBER');
    const delegation = async (operations: string[]) => {
      const g = await prisma.accessGrant.create({
        data: {
          grantorOrgId: org.farm,
          granteeType: 'ORGANIZATION',
          granteeOrgId: org.caa,
          scope: { types: ['food_safety'] },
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
      org.farm = (await tenants.createTenant({ name: `Cantina HACCP ${run}`, module: 'agri' })).id;
      await prisma.tenant.update({
        where: { id: org.farm },
        data: { enabledFeatures: ['food_safety'] },
      });
      org.caa = (
        await tenants.createTenant({ name: `CAA HACCP 7C2 ${run}`, module: 'generic' })
      ).id;
      await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
      const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER' = 'ADMIN') =>
        (await users.createUser(orgId, { email: `${name}-${run}@food7c2.local`, role })).id;
      people.farm = await user(org.farm, 'farm');
      people.member = await user(org.farm, 'member', 'MEMBER');
      people.caa = await user(org.caa, 'caa');

      const cfg = loadConfig({
        NODE_ENV: 'test',
        PORT: '3040',
        DATABASE_URL: DATABASE_URL!,
        SERVICE_NAME: 'sinfonia-food-7c2',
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

      // A plant with an approved plan, a cold room given to the member and a weekly cleaning.
      const est = await farm('POST', '/food-safety/establishments', {
        name: 'Cantina (dato di prova)',
        activities: ['PROCESSING'],
      });
      ids.est = data<{ id: string }>(est).id;
      const doc = await prisma.companyDocument.create({
        data: {
          orgId: org.farm,
          title: 'Piano HACCP (dato di prova)',
          category: 'other',
          source: 'dashboard',
        },
      });
      const plan = data<{ id: string }>(
        await farm('POST', `/food-safety/establishments/${ids.est}/plans`, {}),
      ).id;
      await farm('PUT', `/food-safety/plans/${plan}`, {
        documentId: doc.id,
        responsibleName: 'Maria Rossi (dato di prova)',
        responsibleRole: 'Responsabile qualità',
        approvedOn: iso(Date.now() - DAY),
      });
      const approved = await farm('POST', `/food-safety/plans/${plan}/approve`);
      expect(approved.status, JSON.stringify(approved.body)).toBe(200);
      const cold = await farm('POST', '/food-safety/points', {
        establishmentId: ids.est,
        code: 'T1',
        name: 'Cella frigo (dato di prova)',
        kind: 'TEMPERATURE',
        ccp: true,
        maxValue: '4',
        unit: '°C',
        frequency: 'DAILY',
        correctiveAction: 'Spostare il prodotto e chiamare il tecnico',
        assigneeId: people.member,
      });
      expect(cold.status, JSON.stringify(cold.body)).toBe(201);
      ids.cold = data<{ id: string }>(cold).id;
      const clean = await farm('POST', '/food-safety/points', {
        establishmentId: ids.est,
        code: 'P1',
        name: 'Pulizia locale (dato di prova)',
        kind: 'CLEANING',
        frequency: 'WEEKLY',
      });
      ids.clean = data<{ id: string }>(clean).id;
    });

    afterAll(async () => {
      await app?.close();
      // The organizations stay: the activity log they wrote is immutable.
      await prisma?.$disconnect();
    });

    it('lets the assignee record the readings of their point, and opens a non-conformity out of limits', async () => {
      const ok = await member('POST', '/food-safety/readings', { pointId: ids.cold, value: '3,5' });
      expect(ok.status, JSON.stringify(ok.body)).toBe(201);
      expect(data<{ conform: boolean; late: boolean }>(ok)).toMatchObject({
        conform: true,
        late: false,
        nonConformity: null,
      });
      ids.reading = data<{ id: string }>(ok).id;

      const notTheirs = await member('POST', '/food-safety/readings', {
        pointId: ids.clean,
        conform: true,
      });
      expect(notTheirs.status).toBe(403);

      const noValue = await farm('POST', '/food-safety/readings', { pointId: ids.cold });
      expect(noValue.status).toBe(400);
      const noOutcome = await farm('POST', '/food-safety/readings', { pointId: ids.clean });
      expect(noOutcome.status).toBe(400);
      const future = await farm('POST', '/food-safety/readings', {
        pointId: ids.cold,
        value: '2',
        measuredAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
      });
      expect(future.status).toBe(400);
      const tooOld = await farm('POST', '/food-safety/readings', {
        pointId: ids.cold,
        value: '2',
        measuredAt: new Date(Date.now() - 9 * DAY).toISOString(),
      });
      expect(tooOld.status).toBe(400);

      const warm = await member('POST', '/food-safety/readings', {
        pointId: ids.cold,
        value: '7,5',
      });
      expect(warm.status).toBe(201);
      const result = data<{ conform: boolean; nonConformity: { id: string; number: number } }>(
        warm,
      );
      expect(result.conform).toBe(false);
      expect(result.nonConformity).not.toBeNull();
      ids.nc = result.nonConformity.id;
      const notice = await prisma.outboxMessage.findFirst({
        where: { tenantId: org.farm, eventType: 'FOOD_NC_OPENED' },
      });
      expect(notice?.payload).toMatchObject({ ncId: ids.nc });
      // Numbers with the decimal comma, as people write them.
      const opened = await prisma.foodNonConformity.findUniqueOrThrow({ where: { id: ids.nc } });
      expect(opened.description).toContain('valore 7,5 °C fuori dai limiti (≤ 4 °C)');

      const dirty = await farm('POST', '/food-safety/readings', {
        pointId: ids.clean,
        conform: false,
        notes: 'Residui sul banco',
      });
      expect(data<{ nonConformity: unknown }>(dirty).nonConformity).not.toBeNull();
    });

    it('marks a reading recorded on a later day as late', async () => {
      const actor = {
        orgId: org.farm,
        userId: people.farm,
        documents: 'all' as const,
        canManage: true,
        seesAll: true,
      };
      const measured = new Date();
      const later = new Date(measured.getTime() + 2 * DAY);
      const r = await recordReading(
        prisma,
        actor,
        { pointId: ids.cold, value: '2', measuredAt: measured.toISOString() },
        later,
      );
      expect(r.late).toBe(true);
    });

    it('never changes a reading: it is voided with a reason, once', async () => {
      const other = await farm('POST', '/food-safety/readings', { pointId: ids.cold, value: '1' });
      const otherId = data<{ id: string }>(other).id;
      // The member voids their own reading, not one recorded by others.
      const notMine = await member('POST', `/food-safety/readings/${otherId}/void`, {
        reason: 'errore',
      });
      expect(notMine.status).toBe(403);
      const noReason = await member('POST', `/food-safety/readings/${ids.reading}/void`, {
        reason: ' ',
      });
      expect(noReason.status).toBe(400);
      const voided = await member('POST', `/food-safety/readings/${ids.reading}/void`, {
        reason: 'Termometro sbagliato',
      });
      expect(voided.status, JSON.stringify(voided.body)).toBe(200);
      const twice = await farm('POST', `/food-safety/readings/${ids.reading}/void`, {
        reason: 'ancora',
      });
      expect(twice.status).toBe(409);

      await expect(
        prisma.foodReading.update({ where: { id: otherId }, data: { notes: 'di nascosto' } }),
      ).rejects.toThrow(/never changes|permission denied/);
      await expect(prisma.foodReading.delete({ where: { id: otherId } })).rejects.toThrow(
        /never deleted|permission denied/,
      );

      const list = data<ReadingView[]>(
        await farm('GET', `/food-safety/readings?establishmentId=${ids.est}`),
      );
      const row = list.find((r) => r.id === ids.reading);
      expect(row?.voided?.reason).toBe('Termometro sbagliato');
    });

    it('shows the member only their points', async () => {
      const mine = data<ReadingView[]>(await member('GET', '/food-safety/readings'));
      expect(mine.length).toBeGreaterThan(0);
      expect(mine.every((r) => r.point.id === ids.cold)).toBe(true);
      const ncs = data<NcView[]>(await member('GET', '/food-safety/non-conformities'));
      expect(ncs.every((n) => n.point?.id === ids.cold)).toBe(true);
      const view = data<FoodSafetyOverview>(await member('GET', '/food-safety'));
      expect(view.access).toEqual({ canManage: false, seesAll: false });
      const point = view.establishments[0].points.find((p) => p.id === ids.cold);
      expect(point?.canRecord).toBe(true);
      expect(point?.lastReading).not.toBeNull();
    });

    it('takes a non-conformity from «da valutare» to closed, with the action and the product', async () => {
      const byMember = await member('POST', `/food-safety/non-conformities/${ids.nc}/progress`, {
        note: 'Chiamato il tecnico',
      });
      expect(byMember.status).toBe(403);
      const progress = await farm('POST', `/food-safety/non-conformities/${ids.nc}/progress`, {
        note: 'Chiamato il tecnico',
      });
      expect(progress.status, JSON.stringify(progress.body)).toBe(200);

      const noAction = await farm('POST', `/food-safety/non-conformities/${ids.nc}/close`, {
        actionTaken: ' ',
        productDecision: 'DISCARDED',
      });
      expect(noAction.status).toBe(400);
      const otherNoNotes = await farm('POST', `/food-safety/non-conformities/${ids.nc}/close`, {
        actionTaken: 'Riparata la cella',
        productDecision: 'OTHER',
      });
      expect(otherNoNotes.status).toBe(400);
      const closed = await farm('POST', `/food-safety/non-conformities/${ids.nc}/close`, {
        actionTaken: 'Riparata la cella',
        productDecision: 'RELEASED_AFTER_CHECK',
        productNotes: 'Temperatura del prodotto verificata',
      });
      expect(closed.status, JSON.stringify(closed.body)).toBe(200);
      const again = await farm('POST', `/food-safety/non-conformities/${ids.nc}/progress`, {
        note: 'altro',
      });
      expect(again.status).toBe(409);

      const nc = data<NcView[]>(
        await farm('GET', `/food-safety/non-conformities?establishmentId=${ids.est}&state=CLOSED`),
      ).find((n) => n.id === ids.nc);
      expect(nc?.events.map((e) => e.state)).toEqual(['OPEN', 'IN_PROGRESS', 'CLOSED']);
      expect(
        await prisma.outboxMessage.count({
          where: { tenantId: org.farm, eventType: 'FOOD_NC_CLOSED' },
        }),
      ).toBe(1);

      const manual = await farm('POST', '/food-safety/non-conformities', {
        establishmentId: ids.est,
        description: 'Fornitura arrivata senza documento (dato di prova)',
      });
      expect(manual.status, JSON.stringify(manual.body)).toBe(201);
      const byMemberOpen = await member('POST', '/food-safety/non-conformities', {
        establishmentId: ids.est,
        description: 'x',
      });
      expect(byMemberOpen.status).toBe(403);
    });

    it('exports the registers with their SHA-256, not to a member', async () => {
      const from = iso(Date.now() - 2 * DAY);
      // The day in Rome: right after midnight it is already tomorrow there, not yet in UTC.
      const to = todayInRome();
      const denied = await member(
        'GET',
        `/food-safety/readings/export?establishmentId=${ids.est}&format=csv`,
      );
      expect(denied.status).toBe(403);

      const csv = await farm(
        'GET',
        `/food-safety/readings/export?establishmentId=${ids.est}&from=${from}&to=${to}&format=csv`,
      );
      expect(csv.status, csv.raw.toString().slice(0, 300)).toBe(200);
      const sha = createHash('sha256').update(csv.raw).digest('hex');
      expect(csv.headers['x-sha256']).toBe(sha);
      const text = csv.raw.toString('utf8');
      expect(text).toMatch(/Termometro sbagliato/);
      expect(text).toMatch(/NON conforme/);
      expect(text).toMatch(/7,5 °C/);

      const pdf = await farm(
        'GET',
        `/food-safety/non-conformities/export?year=${new Date().getFullYear()}&format=pdf`,
      );
      expect(pdf.status).toBe(200);
      expect(pdf.raw.subarray(0, 5).toString()).toBe('%PDF-');

      const list = data<FoodExportRow[]>(await farm('GET', '/food-safety/exports'));
      expect(list.map((x) => x.kind).sort()).toEqual(['nc', 'readings']);
      const actor = {
        orgId: org.farm,
        userId: people.farm,
        documents: 'all' as const,
        seesAll: true,
      };
      expect((await verifyFoodFile(prisma, actor, csv.raw)).match).not.toBeNull();
      expect((await verifyFoodFile(prisma, actor, Buffer.from('altro'))).match).toBeNull();
      expect(
        await prisma.auditLog.count({
          where: { tenantId: org.farm, eventType: 'FOOD_READINGS_EXPORTED' },
        }),
      ).toBe(1);
    });

    it('through a delegation: UPDATE records and handles, EXPORT downloads', async () => {
      const readOnly = await delegation(['READ']);
      const viaRead = await call(
        'POST',
        `/grants/${readOnly}/food-safety/readings`,
        org.caa,
        people.caa,
        {
          pointId: ids.clean,
          conform: true,
        },
      );
      expect(viaRead.status).toBe(403);

      const writing = await delegation(['READ', 'UPDATE']);
      const rec = await call(
        'POST',
        `/grants/${writing}/food-safety/readings`,
        org.caa,
        people.caa,
        {
          pointId: ids.clean,
          conform: true,
        },
      );
      expect(rec.status, JSON.stringify(rec.body)).toBe(201);
      const noExport = await call(
        'GET',
        `/grants/${writing}/food-safety/readings/export?establishmentId=${ids.est}&format=csv`,
        org.caa,
        people.caa,
      );
      expect(noExport.status).toBe(403);
      const list = data<ReadingView[]>(
        await farm('GET', `/food-safety/readings?pointId=${ids.clean}`),
      );
      const viaGrant = list.find((r) => r.id === data<{ id: string }>(rec).id);
      expect(viaGrant).toMatchObject({ viaDelegation: true, by: null });

      const exporting = await delegation(['READ', 'EXPORT']);
      const file = await call(
        'GET',
        `/grants/${exporting}/food-safety/readings/export?establishmentId=${ids.est}&format=csv`,
        org.caa,
        people.caa,
      );
      expect(file.status).toBe(200);
    });

    it('notices once the readings missed in the period just closed', async () => {
      const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: org.farm } });
      const task = new FoodReadingsDueTask(prisma);
      // Three days on, yesterday had no reading of the daily cold room.
      const ctx = {
        tenant,
        payload: {},
        now: new Date(Date.now() + 3 * DAY),
      } as unknown as SchedulerTaskContext;
      const first = await task.run(ctx);
      expect(first.missed).toBeGreaterThanOrEqual(1);
      const rows = await prisma.foodMissedReading.findMany({ where: { orgId: org.farm } });
      expect(rows.some((r) => r.pointId === ids.cold)).toBe(true);
      const second = await task.run(ctx);
      expect(second.missed).toBe(0);
      expect(
        await prisma.outboxMessage.count({
          where: { tenantId: org.farm, eventType: 'FOOD_READINGS_MISSED' },
        }),
      ).toBe(1);
    });
  },
);
