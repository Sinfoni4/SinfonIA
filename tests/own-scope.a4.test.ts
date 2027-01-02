/**
 * «Only their own» in a role made by the company (B2): who may change only their own practices and
 * deadlines gets «not found» on those of the others, from the dashboard, the chat and the
 * assistant; what belongs to the whole organization cannot be given «only their own».
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { requestAssistance } from '../src/core/assistance/assistance.service.js';
import {
  customRoleProblems,
  serializeCustomPermissions,
  WHOLE_ONLY,
} from '../src/core/authz/permissions.js';
import { ComplianceService } from '../src/core/compliance/compliance.service.js';
import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import { LoginService } from '../src/core/identity/login.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { executeComplianceCommand } from '../src/interface/telegram/compliance.command.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, TEST_AUTH_SECRET, testPrincipals } from './helpers/auth.js';

import type { CustomPermissions } from '../src/core/authz/permissions.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe('what «only their own» may be chosen for', () => {
  it("refuses it where nothing is one's own", () => {
    for (const permission of WHOLE_ONLY)
      expect(customRoleProblems('ADMIN', { [permission]: 'own' }), permission).toContain(
        `«${permission}» vale per tutta l'organizzazione: non si può limitare alle proprie cose`,
      );
    expect(
      customRoleProblems('OPERATOR', {
        'practice.transition': 'own',
        'practice.assign': 'own',
        'compliance.manage': 'own',
        'assistance.manage': 'tenant',
      }),
    ).toEqual([]);
  });

  it('is not offered by the form of the role either', async () => {
    const form = await readFile(new URL('../web/src/api/members.ts', import.meta.url), 'utf8');
    const listed = /WHOLE_ONLY[^=]*= new Set\(\[([^\]]*)\]/.exec(form)?.[1] ?? '';
    expect([...listed.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()).toEqual(
      [...WHOLE_ONLY].sort(),
    );
  });
});

describe.runIf(Boolean(DATABASE_URL))("a role limited to one's own things", () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let practices: PracticeApplicationService;
  let compliance: ComplianceService;
  let orgId = '';
  let boss = '';
  let person = '';
  const PERMISSIONS: CustomPermissions = {
    'practice.read': 'tenant',
    'practice.transition': 'own',
    'practice.assign': 'own',
    'compliance.read': 'tenant',
    'compliance.manage': 'own',
    'assistance.manage': 'own',
  };

  const call = async (method: 'GET' | 'POST', url: string, payload?: object, who = person) =>
    app.inject({
      method,
      url,
      headers: authHeaders(orgId, who, who === boss ? 'ADMIN' : 'OPERATOR'),
      ...(payload ? { payload } : {}),
    });
  const practiceOf = async (userId: string, name: string) =>
    (await practices.createPractice({ tenantId: orgId, userId, name: `${name} ${run}` })).id;
  const deadlineOf = async (userId: string | null) =>
    (
      await compliance.createDeadline({
        tenantId: orgId,
        createdBy: boss,
        userId,
        category: 'ALTRO',
        title: `Scadenza ${run}`,
        dueDate: '2099-12-31',
      })
    ).id;
  const stateOf = async (id: string) =>
    (await prisma.practice.findUniqueOrThrow({ where: { id } })).status;
  const open = async (id: string) =>
    (await prisma.complianceDeadline.findUniqueOrThrow({ where: { id } })).status === 'OPEN';

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    const users = new UserRepository(prisma);
    orgId = (await new TenantRepository(prisma).createTenant({ name: `own-${run}` })).id;
    boss = (await users.createUser(orgId, { email: `capo-${run}@own.local`, role: 'ADMIN' })).id;
    person = (
      await users.createUser(orgId, { email: `persona-${run}@own.local`, role: 'OPERATOR' })
    ).id;
    const role = await prisma.orgRole.create({
      data: {
        orgId,
        name: 'Solo le sue',
        baseRole: 'OPERATOR',
        permissions: serializeCustomPermissions(PERMISSIONS),
      },
    });
    await prisma.membership.update({
      where: { userId_orgId: { userId: person, orgId } },
      data: { customRoleId: role.id },
    });
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3030',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-own',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      ...TEST_AUTH_ENV,
    });
    practices = new PracticeApplicationService(prisma);
    compliance = new ComplianceService(prisma);
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    app = buildServer(cfg, createLogger(cfg), {
      principals: testPrincipals(prisma),
      prisma,
      login: new LoginService(prisma, new SimulatedEmailSender(), TEST_AUTH_SECRET),
      practiceService: practices,
      complianceService: compliance,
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

  it('moves the state of their own practices only', async () => {
    const others = await practiceOf(boss, 'Altrui');
    const own = await practiceOf(person, 'Sua');
    const move = { nextState: 'VALIDATED' };
    expect((await call('POST', `/practices/${others}/transition`, move)).statusCode).toBe(404);
    expect(await stateOf(others)).toBe('CREATED');
    expect((await call('POST', `/practices/${own}/transition`, move)).statusCode).toBe(200);
    expect(await stateOf(own)).toBe('VALIDATED');
  });

  it('is offered no next state on the practices of the others', async () => {
    const moves = async (id: string) =>
      (await call('GET', `/practices/${id}`)).json<{ data: { allowedTransitions: string[] } }>()
        .data.allowedTransitions.length > 0;
    expect(await moves(await practiceOf(boss, 'Altrui'))).toBe(false);
    expect(await moves(await practiceOf(person, 'Sua'))).toBe(true);
  });

  it('assigns their own practices, and chooses their holder, only', async () => {
    const others = await practiceOf(boss, 'Altrui');
    const own = await practiceOf(person, 'Sua');
    for (const action of ['assign', 'holder']) {
      const to = { userId: person };
      expect((await call('POST', `/practices/${others}/${action}`, to)).statusCode).toBe(404);
      expect((await call('POST', `/practices/${own}/${action}`, to)).statusCode).toBe(200);
    }
    expect(await prisma.practice.findUniqueOrThrow({ where: { id: others } })).toMatchObject({
      assignedTo: null,
      holderUserId: null,
    });
  });

  it('closes and confirms the deadlines that refer to them only', async () => {
    const own = await deadlineOf(person);
    for (const id of [await deadlineOf(null), await deadlineOf(boss)]) {
      const certainty = { certainty: 'TO_VERIFY' };
      expect(
        (await call('POST', `/compliance/deadlines/${id}/certainty`, certainty)).statusCode,
      ).toBe(404);
      expect((await call('POST', `/compliance/deadlines/${id}/close`)).statusCode).toBe(404);
      expect(await open(id)).toBe(true);
    }
    expect((await call('POST', `/compliance/deadlines/${own}/close`)).statusCode).toBe(200);
    expect(await open(own)).toBe(false);
  });

  it('adds deadlines for themselves, not for the others', async () => {
    const add = (userId?: string) =>
      call('POST', '/compliance/deadlines', {
        category: 'ALTRO',
        title: 'Nuova',
        dueDate: '2099-12-31',
        ...(userId ? { userId } : {}),
      });
    expect((await add(boss)).statusCode).toBe(403);
    const made = await add();
    expect(made.statusCode).toBe(201);
    expect(made.json<{ data: { userId: string } }>().data.userId).toBe(person);
  });

  it('follows the same rule in the chat and with the assistant', async () => {
    const actor = {
      tenantId: orgId,
      userId: person,
      role: 'OPERATOR' as const,
      customPermissions: PERMISSIONS,
    };
    const others = await deadlineOf(boss);
    expect(
      await executeComplianceCommand(
        { type: 'CLOSE_DEADLINE', payload: { code: others } },
        { ...actor, complianceService: compliance },
      ),
    ).toContain('Scadenza non trovata');
    expect(await open(others)).toBe(true);
    await executeComplianceCommand(
      {
        type: 'CREATE_DEADLINE',
        payload: { category: 'ALTRO', title: `Dal bot ${run}`, dueDate: '2099-12-31' },
      },
      { ...actor, complianceService: compliance },
    );
    expect(
      await prisma.complianceDeadline.findFirstOrThrow({
        where: { tenantId: orgId, title: `Dal bot ${run}` },
      }),
    ).toMatchObject({ userId: person });

    const executor = new ExecutorService({ practiceService: practices });
    const move = (practiceId: string) =>
      executor.execute(
        { action: 'transition_practice', data: { practiceId, nextState: 'VALIDATED' } },
        actor,
      );
    const practice = await practiceOf(boss, 'Altrui');
    expect((await move(practice)).success).toBe(false);
    expect(await stateOf(practice)).toBe('CREATED');
    expect((await move(await practiceOf(person, 'Sua'))).success).toBe(true);
  });

  it('does not open the help requests, which are all of other people', async () => {
    const made = await requestAssistance(prisma, {
      tenantId: orgId,
      userId: boss,
      topic: 'PRACTICE',
      channel: 'TELEGRAM',
    });
    expect(made.created).toBe(true);
    const { id } = await prisma.assistanceRequest.findFirstOrThrow({ where: { tenantId: orgId } });
    expect((await call('GET', '/assistance')).statusCode).toBe(403);
    for (const action of ['take', 'close'])
      expect((await call('POST', `/assistance/${id}/${action}`)).statusCode).toBe(403);
    expect((await call('GET', '/assistance', undefined, boss)).statusCode).toBe(200);
  });

  it('changes nothing for who has the whole organization', async () => {
    const practice = await practiceOf(person, 'Di un collega');
    const deadline = await deadlineOf(person);
    expect(
      (await call('POST', `/practices/${practice}/transition`, { nextState: 'VALIDATED' }, boss))
        .statusCode,
    ).toBe(200);
    expect(
      (await call('POST', `/practices/${practice}/assign`, { userId: boss }, boss)).statusCode,
    ).toBe(200);
    expect(
      (await call('POST', `/compliance/deadlines/${deadline}/close`, undefined, boss)).statusCode,
    ).toBe(200);
  });
});
