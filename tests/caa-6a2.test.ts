/**
 * Fase 6A-2: the overdue CAP deadlines of a company reach the delegates it chose, and a CAA writes
 * to the companies it assists, which can refuse its informative communications.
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
  listTargets,
  openReceived,
  replyToCommunication,
  sendCommunication,
} from '../src/core/communications/communication.service.js';
import { formatDelegateReminderMessage } from '../src/core/compliance/compliance.messages.js';
import { issueGrant, overdueReminderDelegates } from '../src/core/delegation/delegation.service.js';
import { ComplianceReminderHandler } from '../src/core/outbox/compliance-reminder.handler.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { ComplianceReminderPayload } from '../src/core/compliance/compliance.service.js';
import type { ClaimedOutboxMessage } from '../src/data/repositories/outbox.repository.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe('the delegate reminder text (Fase 6A-2)', () => {
  it('names the company and the deadline, without commands to close it', () => {
    const text = formatDelegateReminderMessage(
      {
        deadlineId: 'd-1',
        category: 'PAC',
        title: 'Domanda unica 2026',
        dueDate: '2026-05-15',
        daysLeft: -7,
        thresholdDays: -7,
        userId: null,
      },
      'Azienda Carso',
    );
    expect(text).toContain('Sollecito per Azienda Carso');
    expect(text).toContain('Domanda unica 2026');
    expect(text).toContain('15/05/2026');
    expect(text).toContain('ti ha delegato le campagne PAC');
    expect(text.toLowerCase()).not.toContain('chiudi');
  });
});

describe.runIf(Boolean(DATABASE_URL))('CAA reminders and communications (Fase 6A-2)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', other: '', caa: '', stranger: '' };
  const people = { farmAdmin: '', caaAdmin: '', operator: '', outsider: '', otherAdmin: '' };
  const chats = { farmAdmin: '', operator: '', outsider: '' };
  const grants = { farm: '', other: '', noPac: '' };

  const call = (
    method: 'GET' | 'POST',
    url: string,
    headers: Record<string, string>,
    payload: Record<string, unknown>,
  ) => app.inject({ method, url, headers, payload });
  const farmAdmin = () => authHeaders(org.farm, people.farmAdmin, 'ADMIN');

  const sent: string[] = [];
  const texts: string[] = [];
  const telegram = {
    sendMessage: (chatId: string, text: string) => {
      sent.push(`telegram:${chatId}`);
      texts.push(text);
      return Promise.resolve();
    },
    sendDocument: () => Promise.resolve(),
  };
  const message = (payload: Partial<ComplianceReminderPayload>): ClaimedOutboxMessage => ({
    id: randomUUID(),
    tenantId: org.farm,
    eventType: 'COMPLIANCE_DEADLINE_REMINDER',
    payload: {
      deadlineId: randomUUID(),
      category: 'PAC',
      title: 'Domanda unica',
      dueDate: '2026-05-15',
      daysLeft: -7,
      thresholdDays: -7,
      userId: null,
      ...payload,
    },
    attempts: 1,
    claimToken: randomUUID(),
    deliveredTargets: [],
    createdAt: new Date(),
  });
  const targets = async (payload: Partial<ComplianceReminderPayload>) =>
    (await new ComplianceReminderHandler(prisma, { telegram }).resolveDeliveries(message(payload)))
      .map((d) => d.target)
      .sort();

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: `Azienda A ${run}`, module: 'agri' })).id;
    org.other = (await tenants.createTenant({ name: `Azienda B ${run}`, module: 'agri' })).id;
    org.stranger = (await tenants.createTenant({ name: `Azienda C ${run}`, module: 'agri' })).id;
    org.caa = (await tenants.createTenant({ name: `CAA prova ${run}`, module: 'generic' })).id;
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    const user = async (
      orgId: string,
      name: string,
      role: 'ADMIN' | 'OPERATOR' | 'MEMBER',
      telegramId?: string,
    ) =>
      (
        await users.createUser(orgId, {
          email: `${name}-${run}@caa6a2.local`,
          role,
          telegramId: telegramId ?? null,
        })
      ).id;
    chats.farmAdmin = `fa-${run}`;
    chats.operator = `op-${run}`;
    chats.outsider = `out-${run}`;
    people.farmAdmin = await user(org.farm, 'farm-admin', 'ADMIN', chats.farmAdmin);
    people.otherAdmin = await user(org.other, 'other-admin', 'ADMIN');
    people.caaAdmin = await user(org.caa, 'caa-admin', 'ADMIN');
    people.operator = await user(org.caa, 'operator', 'OPERATOR', chats.operator);
    people.outsider = await user(org.caa, 'outsider', 'OPERATOR', chats.outsider);

    const until = new Date(Date.now() + 60 * 86_400_000);
    const grant = async (grantorOrgId: string, types: string[]) => {
      const g = await prisma.accessGrant.create({
        data: {
          grantorOrgId,
          granteeType: 'ORGANIZATION',
          granteeOrgId: org.caa,
          scope: { types },
          operations: ['READ'],
          validUntil: until,
        },
      });
      await prisma.accessGrantBeneficiary.create({
        data: { grantId: g.id, userId: people.operator, status: 'ACTIVE' },
      });
      return g.id;
    };
    grants.farm = await grant(org.farm, ['practices', 'pac']);
    grants.noPac = await grant(org.farm, ['practices', 'documents']);
    grants.other = await grant(org.other, ['practices', 'pac']);

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3030',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-caa-6a2',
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

  it('asks for the CAP campaigns before reminding the delegate', async () => {
    await expect(
      issueGrant(prisma, {
        grantorOrgId: org.farm,
        actorUserId: people.farmAdmin,
        grantee: { orgId: org.caa },
        operations: ['READ'],
        validUntil: new Date(Date.now() + 30 * 86_400_000),
        documents: true,
        remindOverdue: true,
      }),
    ).rejects.toThrow(/comprende le campagne PAC/);
    const refused = await call('POST', `/grants/${grants.noPac}/overdue-reminders`, farmAdmin(), {
      enabled: true,
    });
    expect(refused.statusCode).toBe(400);
  });

  it('reminds nobody of the CAA until the company turns it on', async () => {
    expect((await overdueReminderDelegates(prisma, org.farm)).userIds).toEqual([]);
    sent.length = 0;
    expect(await targets({})).toEqual([`telegram:${chats.farmAdmin}`]);

    const on = await call('POST', `/grants/${grants.farm}/overdue-reminders`, farmAdmin(), {
      enabled: true,
    });
    expect(on.statusCode).toBe(200);
    expect(on.json<{ data: unknown }>().data).toEqual({ remindOverdue: true });
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: org.farm, eventType: 'GRANT_OVERDUE_REMINDERS_CHANGED' },
    });
    expect(audit?.payload).toEqual({ grantId: grants.farm, enabled: true });
    // Only the approved person of the CAA, not the other operator.
    expect(await overdueReminderDelegates(prisma, org.farm)).toEqual({
      grantorName: `Azienda A ${run}`,
      userIds: [people.operator],
    });
  });

  it('sends the «sollecito» of a CAP deadline to the delegate, with the name of the company', async () => {
    sent.length = 0;
    texts.length = 0;
    const deliveries = await new ComplianceReminderHandler(prisma, { telegram }).resolveDeliveries(
      message({}),
    );
    expect(deliveries.map((d) => d.target).sort()).toEqual(
      [`telegram:${chats.farmAdmin}`, `telegram:${chats.operator}`].sort(),
    );
    for (const d of deliveries) await d.send();
    const toOperator = texts[sent.indexOf(`telegram:${chats.operator}`)];
    expect(toOperator).toContain(`Sollecito per Azienda A ${run}`);
    // Not before the date, nor another category.
    expect(await targets({ thresholdDays: 7, daysLeft: 7 })).toEqual([
      `telegram:${chats.farmAdmin}`,
    ]);
    expect(await targets({ category: 'DURC' })).toEqual([`telegram:${chats.farmAdmin}`]);
  });

  it('stops when the person leaves the CAA or the delegation is turned off', async () => {
    await prisma.membership.updateMany({
      where: { orgId: org.caa, userId: people.operator },
      data: { status: 'SUSPENDED' },
    });
    expect(await targets({})).toEqual([`telegram:${chats.farmAdmin}`]);
    await prisma.membership.updateMany({
      where: { orgId: org.caa, userId: people.operator },
      data: { status: 'ACTIVE' },
    });
    const off = await call('POST', `/grants/${grants.farm}/overdue-reminders`, farmAdmin(), {
      enabled: false,
    });
    expect(off.statusCode).toBe(200);
    expect(await targets({})).toEqual([`telegram:${chats.farmAdmin}`]);
  });

  it('lets the CAA write to the companies with an active delegation only', async () => {
    const list = await listTargets(prisma, org.caa);
    expect(list.map((t) => t.orgId)).toEqual([org.farm, org.other]);
    await expect(
      sendCommunication(prisma, {
        networkId: org.caa,
        actorUserId: people.caaAdmin,
        kind: 'SERVICE',
        title: 'Prova',
        body: 'Testo',
        recipients: { orgIds: [org.stranger] },
      }),
    ).rejects.toThrow();
    // An ordinary company writes to nobody.
    await expect(listTargets(prisma, org.stranger)).rejects.toThrow(/CAA/);
  });

  it('skips the companies that refused its informative communications', async () => {
    const refused = await call(
      'POST',
      `/grants/${grants.other}/info-communications`,
      authHeaders(org.other, people.otherAdmin, 'ADMIN'),
      { enabled: false },
    );
    expect(refused.statusCode).toBe(200);
    expect(refused.json<{ data: unknown }>().data).toEqual({ infoCommunications: false });
    const both = await prisma.auditLog.findMany({
      where: {
        eventType: 'CAA_INFO_COMMUNICATIONS_CHANGED',
        tenantId: { in: [org.other, org.caa] },
      },
      select: { tenantId: true },
    });
    expect(both.map((a) => a.tenantId).sort()).toEqual([org.other, org.caa].sort());

    const info = await sendCommunication(prisma, {
      networkId: org.caa,
      actorUserId: people.caaAdmin,
      kind: 'INFO',
      title: 'Novità',
      body: 'Testo informativo',
      recipients: { all: true },
    });
    expect(info).toMatchObject({ recipients: 1, skipped: 1 });
    const service = await sendCommunication(prisma, {
      networkId: org.caa,
      actorUserId: people.caaAdmin,
      kind: 'SERVICE',
      title: 'Documenti mancanti',
      body: 'Testo di servizio',
      recipients: { all: true },
    });
    expect(service).toMatchObject({ recipients: 2, skipped: 0 });

    // Only for a delegation to a CAA.
    const plain = await call('POST', `/grants/${randomUUID()}/info-communications`, farmAdmin(), {
      enabled: false,
    });
    expect(plain.statusCode).toBe(404);
  });

  it('closes the replies when the delegation is revoked', async () => {
    const c = await sendCommunication(prisma, {
      networkId: org.caa,
      actorUserId: people.caaAdmin,
      kind: 'SERVICE',
      title: 'Rispondi',
      body: 'Serve una risposta',
      recipients: { orgIds: [org.farm] },
    });
    const opened = await openReceived(prisma, {
      orgId: org.farm,
      id: c.id,
      userId: people.farmAdmin,
    });
    expect(opened.canReply).toBe(true);
    await prisma.accessGrant.updateMany({
      where: { id: { in: [grants.farm, grants.noPac] } },
      data: { status: 'REVOKED', revokedAt: new Date() },
    });
    expect(
      (await openReceived(prisma, { orgId: org.farm, id: c.id, userId: people.farmAdmin }))
        .canReply,
    ).toBe(false);
    await expect(
      replyToCommunication(prisma, {
        orgId: org.farm,
        id: c.id,
        userId: people.farmAdmin,
        body: 'Ecco',
      }),
    ).rejects.toThrow(/delega attiva al CAA/);
    expect((await listTargets(prisma, org.caa)).map((t) => t.orgId)).toEqual([org.other]);
  });
});
