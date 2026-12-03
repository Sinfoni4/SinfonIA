/**
 * Fase 4A-2 (QD-02): equipment and operators of the field book. The functional check of a piece
 * of equipment is a deadline linked to it; an operator's licence is an entry of the register
 * «Abilitazioni e patentini»; treatments name both, with their names of that day; what is
 * expired or written by hand is shown, never blocked.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { reconcileLinkedDeadlines } from '../src/core/compliance/linked-deadlines.js';
import { licenseValidOn } from '../src/core/field-book/equipment-operators.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe('licences of operators (Fase 4A-2)', () => {
  it('reads a licence as in force until its last day, or forever without one', () => {
    expect(licenseValidOn('2025-01-31', '2025-01-31')).toBe(true);
    expect(licenseValidOn('2025-01-31', '2025-02-01')).toBe(false);
    expect(licenseValidOn(null, '2030-01-01')).toBe(true);
  });
});

type Json = {
  data: Record<string, unknown> & Array<Record<string, unknown>>;
  error?: { code: string; message: string };
};

describe.runIf(Boolean(DATABASE_URL))(
  'equipment and operators of Fase 4A-2 with PostgreSQL',
  () => {
    const run = randomUUID().slice(0, 8);
    let prisma: PrismaClient;
    let app: ReturnType<typeof buildServer>;
    const org = { farm: '', other: '', studio: '' };
    const people = { admin: '', member: '', stranger: '', consultant: '' };
    const license = { valid: '', expired: '', tractor: '' };
    let grantBook = '';
    let grantLand = '';
    let sprayer = '';
    let anna = '';
    let bruno = '';

    const as = (who: keyof typeof people) => {
      const of = {
        admin: ['farm', 'ADMIN'],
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
    const deadlineOf = (equipmentId: string) =>
      prisma.complianceDeadline.findUnique({ where: { equipmentId } });

    beforeAll(async () => {
      prisma = createPrismaClient(DATABASE_URL!);
      await prisma.$connect();
      const tenants = new TenantRepository(prisma);
      const users = new UserRepository(prisma);
      org.farm = (await tenants.createTenant({ name: `Azienda 4A2 ${run}`, module: 'agri' })).id;
      org.other = (await tenants.createTenant({ name: `Altra 4A2 ${run}`, module: 'agri' })).id;
      org.studio = (
        await tenants.createTenant({ name: `Studio 4A2 ${run}`, module: 'generic' })
      ).id;
      const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER') =>
        (await users.createUser(orgId, { email: `${name}-${run}@pr4a2.local`, role })).id;
      people.admin = await user(org.farm, 'admin', 'ADMIN');
      people.member = await user(org.farm, 'member', 'MEMBER');
      people.stranger = await user(org.other, 'stranger', 'ADMIN');
      people.consultant = await user(org.studio, 'consultant', 'ADMIN');
      await prisma.tenant.updateMany({
        where: { id: { in: [org.farm, org.other] } },
        data: { enabledFeatures: ['field_book', 'land', 'trade_licenses'] },
      });
      const licence = async (title: string, type: string, expiresOn: string) =>
        (
          await prisma.sectorRecord.create({
            data: {
              orgId: org.farm,
              feature: 'trade_licenses',
              kind: 'license',
              title,
              data: { holder: title, licenseType: type, expiresOn },
              dueDate: new Date(`${expiresOn}T00:00:00Z`),
              createdBy: people.admin,
              updatedBy: people.admin,
            },
          })
        ).id;
      license.valid = await licence(`Anna ${run}`, 'plant_protection', '2030-12-31');
      license.expired = await licence(`Bruno ${run}`, 'plant_protection', '2025-01-31');
      license.tractor = await licence(`Carlo ${run}`, 'tractor', '2030-12-31');
      const grant = async (types: string[]) =>
        (
          await prisma.accessGrant.create({
            data: {
              grantorOrgId: org.farm,
              granteeType: 'USER',
              granteeUserId: people.consultant,
              scope: { types },
              operations: ['READ'],
              validUntil: new Date(Date.now() + 60 * 86_400_000),
            },
          })
        ).id;
      grantBook = await grant(['sector:field_book']);
      grantLand = await grant(['land']);
      const cfg = loadConfig({
        NODE_ENV: 'test',
        PORT: '3034',
        DATABASE_URL: DATABASE_URL!,
        SERVICE_NAME: 'sinfonia-equipment-4a2',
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

    it('keeps equipment with the deadline of its functional check', async () => {
      const made = await call('POST', '/equipment', as('admin'), {
        name: `Atomizzatore ${run}`,
        kind: 'IRRORATRICE',
        identifier: 'AB123',
        functionalCheckDue: '2025-03-31',
      });
      expect(made.status).toBe(201);
      sprayer = made.body.data.id as string;
      const deadline = await deadlineOf(sprayer);
      expect(deadline).toMatchObject({
        tenantId: org.farm,
        title: `Controllo funzionale: Atomizzatore ${run}`,
        status: 'OPEN',
        certainty: 'CONFIRMED',
      });
      expect(deadline?.dueDate.toISOString().slice(0, 10)).toBe('2025-03-31');

      await call('PATCH', `/equipment/${sprayer}`, as('admin'), {
        name: `Atomizzatore ${run}`,
        kind: 'IRRORATRICE',
      });
      expect((await deadlineOf(sprayer))?.status).toBe('CLOSED');
      await call('PATCH', `/equipment/${sprayer}`, as('admin'), {
        name: `Atomizzatore ${run}`,
        kind: 'IRRORATRICE',
        functionalCheckDue: '2025-04-30',
      });
      expect((await deadlineOf(sprayer))?.status).toBe('OPEN');

      // The daily check recovers a missing deadline.
      await prisma.complianceDeadline.delete({ where: { equipmentId: sprayer } });
      expect((await reconcileLinkedDeadlines(prisma, org.farm)).created).toBeGreaterThanOrEqual(1);
      expect((await deadlineOf(sprayer))?.status).toBe('OPEN');

      expect(
        (await call('POST', '/equipment', as('member'), { name: 'X', kind: 'ALTRO' })).status,
      ).toBe(403);
      const list = (await call('GET', '/equipment', as('member'))).body.data;
      expect(list.map((e) => e.name)).toEqual([`Atomizzatore ${run}`]);
      expect((await call('GET', '/equipment', as('stranger'))).body.data).toEqual([]);
      expect(
        (
          await call('PATCH', `/equipment/${sprayer}`, as('stranger'), {
            name: 'X',
            kind: 'ALTRO',
          })
        ).status,
      ).toBe(404);
      expect((await call('GET', `/grants/${grantBook}/equipment`, as('consultant'))).status).toBe(
        200,
      );
      expect((await call('GET', `/grants/${grantLand}/equipment`, as('consultant'))).status).toBe(
        403,
      );
    });

    it('links an operator to a plant protection licence and reads its state', async () => {
      const choices = (await call('GET', '/operators/choices', as('admin'))).body.data;
      const titles = (choices.licenses as Array<{ id: string }>).map((l) => l.id);
      expect(titles).toContain(license.valid);
      expect(titles).not.toContain(license.tractor);

      const bad = await call('POST', '/operators', as('admin'), {
        name: 'Carlo',
        licenseRecordId: license.tractor,
      });
      expect(bad.body.error?.message).toContain('Patentino non trovato');
      expect(
        (await call('POST', '/operators', as('admin'), { name: 'X', userId: people.stranger })).body
          .error?.message,
      ).toContain('non è tra le persone');

      anna = (
        await call('POST', '/operators', as('admin'), {
          name: `Anna ${run}`,
          userId: people.member,
          licenseRecordId: license.valid,
        })
      ).body.data.id as string;
      bruno = (
        await call('POST', '/operators', as('admin'), {
          name: `Bruno ${run}`,
          licenseRecordId: license.expired,
        })
      ).body.data.id as string;
      const list = (await call('GET', '/operators', as('member'))).body.data;
      expect(list.map((o) => [o.name, o.licenseState])).toEqual([
        [`Anna ${run}`, 'VALID'],
        // Dates in the past (Fase 4D: no entry after today): Bruno's licence is expired today too.
        [`Bruno ${run}`, 'EXPIRED'],
      ]);
      expect(list[0].license).toMatchObject({ id: license.valid, expiresOn: '2030-12-31' });
    });

    it('names operator and equipment in a treatment and shows what was not in order', async () => {
      const entry = (data: object) =>
        call('POST', '/sector/field_book/records', as('admin'), {
          kind: 'treatment',
          data: { plot: 'Vigna', crop: 'Vite', product: 'Rame', ...data },
        });
      const made = await entry({
        date: '2025-03-01',
        operator: 'scritto male',
        operatorId: anna,
        equipment: 'x',
        equipmentId: sprayer,
      });
      expect(made.status).toBe(201);
      expect(made.body.data.data).toMatchObject({
        operator: `Anna ${run}`,
        operatorId: anna,
        equipment: `Atomizzatore ${run}`,
        equipmentId: sprayer,
      });
      const foreign = await prisma.fieldEquipment.create({
        data: { orgId: org.other, name: 'Altrui', kind: 'ALTRO' },
      });
      expect(
        (await entry({ date: '2025-03-01', equipmentId: foreign.id })).body.error?.message,
      ).toContain('non trovato');
      expect(
        (
          await call('POST', '/sector/field_book/records', as('admin'), {
            kind: 'harvest',
            data: { date: '2025-03-01', plot: 'Vigna', crop: 'Vite', operatorId: anna },
          })
        ).status,
      ).toBe(400);

      // Bruno's licence had expired; the functional check was due in April; Gino is by hand.
      await entry({ date: '2025-06-01', operator: 'x', operatorId: bruno, equipmentId: sprayer });
      await entry({ date: '2025-03-02', operator: `Gino ${run}` });
      const checks = (await call('GET', '/land/anomalies', as('admin'))).body.data.filter((a) =>
        /FIELD_BOOK_(OPERATOR|EQUIPMENT)/.test(String(a.kind)),
      );
      expect(
        checks.map((c) => [c.kind, c.operator ?? c.equipment, c.expiresOn ?? c.due ?? null]).sort(),
      ).toEqual(
        [
          ['FIELD_BOOK_EQUIPMENT_CHECK', `Atomizzatore ${run}`, '2025-04-30'],
          ['FIELD_BOOK_OPERATOR_LICENSE', `Bruno ${run}`, '2025-01-31'],
          ['FIELD_BOOK_OPERATOR_UNKNOWN', `Gino ${run}`, null],
        ].sort(),
      );

      // Archived equipment is no longer reminded; entries keep its name.
      expect((await call('POST', `/equipment/${sprayer}/archive`, as('admin'))).status).toBe(200);
      expect((await deadlineOf(sprayer))?.status).toBe('CLOSED');
      const audit = await prisma.auditLog.findMany({
        where: { tenantId: org.farm, eventType: { startsWith: 'FIELD_' } },
        select: { eventType: true },
      });
      expect(new Set(audit.map((a) => a.eventType))).toEqual(
        new Set([
          'FIELD_EQUIPMENT_CREATED',
          'FIELD_EQUIPMENT_UPDATED',
          'FIELD_EQUIPMENT_ARCHIVED',
          'FIELD_OPERATOR_CREATED',
        ]),
      );
    });
  },
);
