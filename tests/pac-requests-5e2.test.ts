/**
 * Fase 5E-2: requests on a CAP campaign. The delegate (a CAA, with UPDATE) or a person of the
 * company opens one, with an item of the checklist and a date if wanted; the company answers with a
 * document of the archive or a note; only who opened it closes it. The administrators hear a
 * request of the delegate, and its date the day before and on the day; who asked hears the answer.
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
  formatRequestDue,
  formatRequestOpened,
  PacRequestAnsweredHandler,
  PacRequestDueTask,
  PacRequestOpenedHandler,
} from '../src/core/outbox/pac-request.handler.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { italianToday } from '../src/core/practice/request-reminders.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { SchedulerTaskContext } from '../src/core/scheduler/scheduler.tasks.js';
import type { ClaimedOutboxMessage } from '../src/data/repositories/outbox.repository.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY_MS = 86_400_000;

type RequestView = {
  id: string;
  message: string;
  item: { id: string; ruleCode: string } | null;
  dueDate: string | null;
  state: string;
  openedBy: string | null;
  byDelegation: boolean;
  openedByUs: boolean;
  canClose: boolean;
  closeNote: string | null;
  answers: Array<{
    document: { id: string; title: string | null } | null;
    note: string | null;
    answeredBy: string | null;
  }>;
};

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

describe.runIf(Boolean(DATABASE_URL))('requests on CAP campaigns (Fase 5E-2)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  // A year no published rule of other tests reaches.
  const YEAR = 2092;
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', caa: '' };
  const people = { admin: '', operator: '', member: '', delegate: '', outsider: '' };
  const docs = { open: '', admins: '' };
  let grantId = '';
  let campaign = '';
  let closedCampaign = '';
  const today = italianToday(new Date());
  const tomorrow = isoDay(new Date(today.getTime() + DAY_MS));

  const as = (who: keyof typeof people) => {
    const of = {
      admin: [org.farm, 'ADMIN'],
      operator: [org.farm, 'OPERATOR'],
      member: [org.farm, 'MEMBER'],
      delegate: [org.caa, 'OPERATOR'],
      outsider: [org.caa, 'OPERATOR'],
    } as const;
    const [o, role] = of[who];
    return authHeaders(o, people[who], role);
  };
  const call = (
    method: 'GET' | 'POST',
    url: string,
    headers: Record<string, string>,
    payload: object = {},
  ) => app.inject({ method, url, headers, ...(method === 'POST' ? { payload } : {}) });
  const own = (path = '') => `/pac/campaigns/${campaign}/requests${path}`;
  const viaGrant = (path = '') => `/grants/${grantId}/pac/campaigns/${campaign}/requests${path}`;
  const list = async (url: string, headers: Record<string, string>) =>
    (await call('GET', url, headers)).json<{ data: RequestView[] }>().data;
  const open = async (url: string, headers: Record<string, string>, payload: object) => {
    const res = await call('POST', url, headers, payload);
    expect(res.statusCode).toBe(201);
    return res.json<{ data: { id: string } }>().data.id;
  };
  const outbox = (tenantId: string, eventType: string) =>
    prisma.outboxMessage.findMany({
      where: { tenantId, eventType },
      orderBy: { createdAt: 'asc' },
    });
  const task = (now: Date) =>
    new PacRequestDueTask(prisma).run({
      tenant: { id: org.farm },
      now,
      payload: {},
    } as unknown as SchedulerTaskContext);

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (
      await tenants.createTenant({ name: `Azienda richieste ${run}`, module: 'agri' })
    ).id;
    org.caa = (await tenants.createTenant({ name: `CAA richieste ${run}`, module: 'generic' })).id;
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    await prisma.tenant.update({
      where: { id: org.farm },
      data: { enabledFeatures: ['land', 'pac_campaign'] },
    });
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@pac5e2.local`, role })).id;
    people.admin = await user(org.farm, 'admin', 'ADMIN');
    people.operator = await user(org.farm, 'operator', 'OPERATOR');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.delegate = await user(org.caa, 'delegate', 'OPERATOR');
    people.outsider = await user(org.caa, 'outsider', 'OPERATOR');

    const document = async (title: string, visibility: 'ORGANIZATION' | 'ADMINS') =>
      (
        await prisma.companyDocument.create({
          data: { orgId: org.farm, title, category: 'identity', source: 'dashboard', visibility },
        })
      ).id;
    docs.open = await document(`Registro ${run}`, 'ORGANIZATION');
    docs.admins = await document(`Contratto ${run}`, 'ADMINS');

    const grant = await prisma.accessGrant.create({
      data: {
        grantorOrgId: org.farm,
        granteeType: 'ORGANIZATION',
        granteeOrgId: org.caa,
        scope: { types: ['practices', 'pac', 'documents'] },
        operations: ['READ', 'UPDATE'],
        validUntil: new Date(Date.now() + 60 * DAY_MS),
      },
    });
    grantId = grant.id;
    await prisma.accessGrantBeneficiary.create({
      data: { grantId, userId: people.delegate, status: 'ACTIVE' },
    });

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3030',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-pac-5e2',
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

    const create = async (year: number) =>
      (await call('POST', '/pac/campaigns', as('admin'), { year })).json<{
        data: { id: string };
      }>().data.id;
    campaign = await create(YEAR);
    closedCampaign = await create(YEAR + 1);
    const closed = await call('POST', `/pac/campaigns/${closedCampaign}/state`, as('admin'), {
      to: 'CLOSED',
      reason: 'Prova (dato dimostrativo)',
    });
    expect(closed.statusCode).toBe(200);
  });

  afterAll(async () => {
    await app?.close();
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  it('lets the delegate open a request, which the administrators hear and the campaign shows', async () => {
    const id = await open(viaGrant(), as('delegate'), {
      message: 'Serve il registro dei trattamenti 2092 (dato dimostrativo)',
      dueDate: tomorrow,
    });
    const [seen] = await list(own(), as('admin'));
    expect(seen).toMatchObject({
      id,
      state: 'OPEN',
      dueDate: tomorrow,
      openedBy: `CAA richieste ${run}`,
      byDelegation: true,
      openedByUs: false,
      canClose: false,
    });
    const [theirs] = await list(viaGrant(), as('delegate'));
    expect(theirs).toMatchObject({ id, openedByUs: true, canClose: true });

    const notices = await outbox(org.farm, 'PAC_REQUEST_OPENED');
    expect(notices.map((n) => n.payload)).toEqual([{ requestId: id }]);
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: org.farm, eventType: 'PAC_REQUEST_OPENED' },
    });
    expect(audit?.payload).toMatchObject({
      campaignId: campaign,
      requestId: id,
      byDelegation: true,
    });
    // The text never enters the activity log.
    expect(JSON.stringify(audit?.payload)).not.toContain('registro');

    const view = (await call('GET', `/pac/campaigns/${campaign}`, as('admin'))).json<{
      data: { checks: Array<{ code: string; count?: number }> };
    }>().data;
    expect(view.checks).toContainEqual({ code: 'REQUEST_OPEN', count: 1 });

    // The chat notice names who asks and the date.
    const handler = new PacRequestOpenedHandler(
      prisma,
      {},
      'https://esempio.invalid/app/campagne-pac',
    );
    const deliveries = await handler.resolveDeliveries({
      tenantId: org.farm,
      payload: { requestId: id },
    } as unknown as ClaimedOutboxMessage);
    expect(Array.isArray(deliveries)).toBe(true);
  });

  it('refuses what is not a request, a past date, an item of another campaign and a closed campaign', async () => {
    expect((await call('POST', own(), as('admin'), { message: 'no' })).statusCode).toBe(400);
    const past = isoDay(new Date(today.getTime() - DAY_MS));
    expect(
      (await call('POST', own(), as('admin'), { message: 'Serve un documento', dueDate: past }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await call('POST', own(), as('admin'), {
          message: 'Serve un documento',
          itemId: randomUUID(),
        })
      ).statusCode,
    ).toBe(400);
    const closed = await call('POST', `/pac/campaigns/${closedCampaign}/requests`, as('admin'), {
      message: 'Serve un documento',
    });
    expect(closed.statusCode).toBe(409);
    expect(closed.json<{ error: { code: string } }>().error.code).toBe('PAC_CAMPAIGN_CLOSED');
  });

  it('keeps who may not ask out', async () => {
    // Not a beneficiary of the delegation: the delegation is not there for them.
    expect(
      (await call('POST', viaGrant(), as('outsider'), { message: 'Serve un documento' }))
        .statusCode,
    ).toBe(404);
    // A member reads the campaign but does not change it.
    expect((await call('GET', own(), as('member'))).statusCode).toBe(200);
    expect(
      (await call('POST', own(), as('member'), { message: 'Serve un documento' })).statusCode,
    ).toBe(403);
  });

  it('lets the company answer with a document or a note, and who asked hears it', async () => {
    const [request] = await list(own(), as('admin'));
    // Nothing to answer with.
    expect(
      (await call('POST', `/pac/campaign-requests/${request.id}/answers`, as('operator'), {}))
        .statusCode,
    ).toBe(400);
    // A document the operator may not see.
    expect(
      (
        await call('POST', `/pac/campaign-requests/${request.id}/answers`, as('operator'), {
          documentId: docs.admins,
        })
      ).statusCode,
    ).toBe(400);
    const first = await call(
      'POST',
      `/pac/campaign-requests/${request.id}/answers`,
      as('operator'),
      {
        documentId: docs.open,
        note: 'Eccolo (dato dimostrativo)',
      },
    );
    expect(first.statusCode).toBe(201);
    // An administrator adds a confidential document: the delegate sees only that there is one.
    const second = await call('POST', `/pac/campaign-requests/${request.id}/answers`, as('admin'), {
      documentId: docs.admins,
    });
    expect(second.statusCode).toBe(201);

    const [theirs] = await list(viaGrant(), as('delegate'));
    expect(theirs.state).toBe('ANSWERED');
    expect(theirs.answers).toEqual([
      {
        id: expect.any(String) as string,
        document: { id: docs.open, title: `Registro ${run}` },
        note: 'Eccolo (dato dimostrativo)',
        answeredBy: null,
        createdAt: expect.any(String) as string,
      },
      {
        id: expect.any(String) as string,
        document: { id: docs.admins, title: null },
        note: null,
        answeredBy: null,
        createdAt: expect.any(String) as string,
      },
    ]);
    const [ours] = await list(own(), as('admin'));
    expect(ours.answers[0].answeredBy).toBe(`operator-${run}@pac5e2.local`);

    const answered = await outbox(org.caa, 'PAC_REQUEST_ANSWERED');
    expect(answered.map((n) => n.payload)).toEqual([
      { requestId: request.id, userId: people.delegate },
      { requestId: request.id, userId: people.delegate },
    ]);
    const handler = new PacRequestAnsweredHandler(prisma, {}, 'https://esempio.invalid/app');
    expect(
      Array.isArray(
        await handler.resolveDeliveries({
          tenantId: org.caa,
          payload: { requestId: request.id, userId: people.delegate },
        } as unknown as ClaimedOutboxMessage),
      ),
    ).toBe(true);
    // The campaign no longer waits.
    const view = (await call('GET', `/pac/campaigns/${campaign}`, as('admin'))).json<{
      data: { checks: Array<{ code: string }> };
    }>().data;
    expect(view.checks.map((c) => c.code)).not.toContain('REQUEST_OPEN');
  });

  it('lets only who opened a request close it', async () => {
    const [request] = await list(own(), as('admin'));
    const byCompany = await call(
      'POST',
      `/pac/campaign-requests/${request.id}/close`,
      as('admin'),
      {
        note: null,
      },
    );
    expect(byCompany.statusCode).toBe(403);
    expect(byCompany.json<{ error: { code: string } }>().error.code).toBe('PAC_REQUEST_NOT_OPENER');
    const closed = await call(
      'POST',
      `/grants/${grantId}/pac/campaign-requests/${request.id}/close`,
      as('delegate'),
      { note: 'Ricevuto, grazie' },
    );
    expect(closed.statusCode).toBe(200);
    const [theirs] = await list(viaGrant(), as('delegate'));
    expect(theirs).toMatchObject({
      state: 'CLOSED',
      canClose: false,
      closeNote: 'Ricevuto, grazie',
    });
    // A closed request takes no more answers.
    const late = await call('POST', `/pac/campaign-requests/${request.id}/answers`, as('admin'), {
      note: 'Ancora',
    });
    expect(late.statusCode).toBe(409);
  });

  it('lets a person of the company open a request on an item and close it', async () => {
    const item = await prisma.pacChecklistItem.findFirst({ where: { campaignId: campaign } });
    const id = await open(own(), as('operator'), {
      message: 'Controllare il quaderno di campagna',
      ...(item ? { itemId: item.id } : {}),
    });
    // A person of the company asking does not need a notice: the request is on the page.
    expect((await outbox(org.farm, 'PAC_REQUEST_OPENED')).length).toBe(1);
    const mine = (await list(own(), as('operator'))).find((r) => r.id === id)!;
    expect(mine).toMatchObject({ byDelegation: false, openedByUs: true, canClose: true });
    expect(mine.openedBy).toBe(`operator-${run}@pac5e2.local`);
    // Another person of the company may not close it.
    expect(
      (await call('POST', `/pac/campaign-requests/${id}/close`, as('admin'), {})).statusCode,
    ).toBe(403);
    expect(
      (await call('POST', `/pac/campaign-requests/${id}/close`, as('operator'), {})).statusCode,
    ).toBe(200);
  });

  it('reminds the date the day before and on the day, each once, while nobody answered', async () => {
    const soon = await open(own(), as('admin'), {
      message: 'Serve la planimetria (dato dimostrativo)',
      dueDate: tomorrow,
    });
    const answered = await open(own(), as('admin'), {
      message: 'Serve la visura (dato dimostrativo)',
      dueDate: tomorrow,
    });
    await call('POST', `/pac/campaign-requests/${answered}/answers`, as('admin'), {
      note: 'Fatto',
    });
    const now = new Date();
    await task(now);
    await task(now);
    const due = () =>
      outbox(org.farm, 'PAC_REQUEST_DUE').then((rows) =>
        rows.map((r) => r.payload as { requestId: string; kind: string }),
      );
    expect(await due()).toEqual([{ requestId: soon, kind: 'before' }]);
    // The next day: the day's reminder, once.
    const next = new Date(now.getTime() + DAY_MS);
    await task(next);
    await task(next);
    expect(await due()).toEqual([
      { requestId: soon, kind: 'before' },
      { requestId: soon, kind: 'due' },
    ]);
  });

  it('writes the chat notices without anything but the request', () => {
    const dueDate = new Date('2026-12-10T00:00:00Z');
    expect(
      formatRequestOpened({
        year: 2026,
        from: 'CAA Friuli (dato dimostrativo)',
        ruleCode: 'BCAA-7',
        message: 'Serve il registro',
        dueDate,
      }),
    ).toBe(
      [
        '📨 CAA Friuli (dato dimostrativo) chiede qualcosa per la campagna PAC 2026 (BCAA-7):',
        '«Serve il registro»',
        'Entro il 10/12/2026.',
        'Rispondi in SinfonIA, alla pagina «Campagne PAC».',
      ].join('\n'),
    );
    const before = formatRequestDue({
      year: 2026,
      from: null,
      message: 'Serve il registro',
      dueDate,
      today: new Date('2026-12-09T00:00:00Z'),
      url: 'https://esempio.invalid/app/campagne-pac',
    });
    expect(before).toContain('si aspetta una risposta, entro domani, 10/12/2026.');
    expect(before).toContain('Rispondi in SinfonIA: https://esempio.invalid/app/campagne-pac');
    expect(
      formatRequestDue({
        year: 2026,
        from: 'CAA Friuli',
        message: 'x',
        dueDate,
        today: new Date('2026-12-12T00:00:00Z'),
      }),
    ).toContain('CAA Friuli aspetta una risposta, entro il 10/12/2026: la data è passata.');
  });
});
