/**
 * Fase 2C-2: reminders on the days an organization chose, «solleciti» while a deadline stays open
 * after its date (operators too, when chosen), the chat a person prefers for notices, and the send
 * log kept for a limited time.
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
  cleanDays,
  overdueThresholdFor,
  REMINDER_DAY_CHOICES,
  reminderThresholdFor,
} from '../src/core/compliance/compliance.dates.js';
import { formatReminderMessage } from '../src/core/compliance/compliance.messages.js';
import { ComplianceService } from '../src/core/compliance/compliance.service.js';
import { chatRecipientsOf } from '../src/core/identity/membership.service.js';
import { deleteNotificationLogBefore } from '../src/core/notifications/notification-log.service.js';
import { ComplianceReminderHandler } from '../src/core/outbox/compliance-reminder.handler.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { upcomingRemindersText } from '../src/interface/telegram/compliance.command.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { ComplianceReminderPayload } from '../src/core/compliance/compliance.service.js';
import type { ClaimedOutboxMessage } from '../src/data/repositories/outbox.repository.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe('reminder and «sollecito» days (Fase 2C-2)', () => {
  it('reminds on the tightest chosen day reached, the day itself always', () => {
    expect(reminderThresholdFor(45, [60, 30])).toBe(60);
    expect(reminderThresholdFor(45, [30, 15])).toBeNull();
    expect(reminderThresholdFor(2, [60, 3])).toBe(3);
    expect(reminderThresholdFor(0, [])).toBe(0);
    expect(reminderThresholdFor(-4, [30])).toBe(0);
    // Without a choice: today's days.
    expect(reminderThresholdFor(20)).toBe(30);
  });

  it('sends the latest «sollecito» reached, as a negative threshold', () => {
    expect(overdueThresholdFor(2, [7])).toBeNull();
    expect(overdueThresholdFor(7, [7])).toBe(-7);
    expect(overdueThresholdFor(20, [3, 7, 15])).toBe(-15);
    expect(overdueThresholdFor(20, [])).toBeNull();
  });

  it('keeps only the allowed days, each once, from the farthest', () => {
    expect(cleanDays([1, 30, 30, 45, 7], REMINDER_DAY_CHOICES)).toEqual([30, 7, 1]);
  });

  it('writes a «sollecito» and the reminders to come on the chosen days', () => {
    const text = formatReminderMessage({
      deadlineId: '12345678-0000-0000-0000-000000000000',
      category: 'DURC',
      title: 'DURC',
      dueDate: '2026-11-20',
      daysLeft: -7,
      thresholdDays: -7,
      userId: null,
    });
    expect(text.split('\n')[0]).toBe(
      '⚠️ Sollecito: scadenza DURC è scaduta da 7 giorni e non è ancora chiusa',
    );
    expect(upcomingRemindersText(40, [60, 15, 3])).toBe(
      'Promemoria: 15 giorni, 3 giorni e il giorno della scadenza.',
    );
  });
});

type Json = { data: Record<string, unknown>; error?: { code: string; message: string } };

describe.runIf(Boolean(DATABASE_URL))('reminders and notices of Fase 2C-2 with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let compliance: ComplianceService;
  let org = '';
  const people = { admin: '', operator: '', member: '' };
  const chats = {
    admin: `8${Date.now() % 1_000_000_000}`,
    operator: `9${Date.now() % 1_000_000_000}`,
    memberTelegram: `6${Date.now() % 1_000_000_000}`,
    memberWhatsapp: `39${Date.now() % 1_000_000_000}`,
  };

  const as = (who: keyof typeof people) =>
    authHeaders(
      org,
      people[who],
      ({ admin: 'ADMIN', operator: 'OPERATOR', member: 'MEMBER' } as const)[who],
    );
  const call = async (
    method: 'GET' | 'PUT' | 'PATCH',
    url: string,
    headers: Record<string, string>,
    payload?: object,
  ) => {
    const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
    return { status: res.statusCode, body: res.json<Json>() };
  };
  const day = (days: number) => new Date(`${isoDay(days)}T00:00:00Z`);
  const isoDay = (days: number) =>
    new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const deadline = async (dueInDays: number, extra: { certainty?: 'INFORMATIONAL' } = {}) =>
    (
      await prisma.complianceDeadline.create({
        data: {
          tenantId: org,
          category: 'DURC',
          title: `DURC ${run} ${dueInDays}`,
          dueDate: day(dueInDays),
          ...extra,
        },
      })
    ).id;
  const thresholds = async (deadlineId: string) =>
    (await prisma.complianceReminder.findMany({ where: { deadlineId } }))
      .map((r) => r.thresholdDays)
      .sort((a, b) => b - a);

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org = (await tenants.createTenant({ name: `Azienda 2C-2 ${run}`, module: 'agri' })).id;
    const user = async (name: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
      (await users.createUser(org, { email: `${name}-${run}@pr2c2.local`, role })).id;
    people.admin = await user('admin', 'ADMIN');
    people.operator = await user('operator', 'OPERATOR');
    people.member = await user('member', 'MEMBER');
    await prisma.channelIdentity.createMany({
      data: [
        { userId: people.admin, channel: 'TELEGRAM', externalId: chats.admin },
        { userId: people.operator, channel: 'TELEGRAM', externalId: chats.operator },
        { userId: people.member, channel: 'TELEGRAM', externalId: chats.memberTelegram },
        { userId: people.member, channel: 'WHATSAPP', externalId: chats.memberWhatsapp },
      ],
    });
    compliance = new ComplianceService(prisma);
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3026',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-deadlines-2c2',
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
      complianceService: compliance,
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

  // --- settings ----------------------------------------------------------------------------------

  it('starts from today’s reminders and lets an administrator choose the days', async () => {
    const start = await call('GET', '/organization', as('admin'));
    expect(start.body.data.reminders).toEqual({
      days: [30, 15, 7, 1],
      overdueDays: [7],
      operators: false,
    });
    const saved = await call('PATCH', '/organization', as('admin'), {
      reminders: { days: [1, 60, 7], overdueDays: [3, 15], operators: true },
    });
    expect(saved.status).toBe(200);
    expect(saved.body.data.reminders).toEqual({
      days: [60, 7, 1],
      overdueDays: [15, 3],
      operators: true,
    });
    expect(saved.body.data.reminderDays).toEqual([60, 7, 1]);
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: org, eventType: 'ORGANIZATION_SETTINGS_CHANGED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.payload).toMatchObject({
      reminderDays: '60, 7, 1',
      overdueDays: '15, 3',
      remindOperators: true,
    });
  });

  it('refuses days that are not offered, and lets only administrators change them', async () => {
    const wrong = await call('PATCH', '/organization', as('admin'), {
      reminders: { days: [45], overdueDays: [7], operators: false },
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error?.message).toContain('60, 30, 15, 7, 3, 1');
    const late = await call('PATCH', '/organization', as('admin'), {
      reminders: { days: [30], overdueDays: [2], operators: false },
    });
    expect(late.status).toBe(400);
    const operator = await call('PATCH', '/organization', as('operator'), {
      reminders: { days: [30], overdueDays: [7], operators: false },
    });
    expect(operator.status).toBe(403);
  });

  // --- reminders and «solleciti» -----------------------------------------------------------------

  it('reminds on the chosen days only', async () => {
    await prisma.tenant.update({
      where: { id: org },
      data: { reminderDays: [60, 7], overdueReminderDays: [], remindOperators: false },
    });
    const far = await deadline(50); // within 60 days
    const mid = await deadline(20); // past 60, not yet 7: the 60-day one
    const near = await deadline(5); // 7
    await compliance.sendDueReminders({ tenantId: org });
    expect(await thresholds(far)).toEqual([60]);
    expect(await thresholds(mid)).toEqual([60]);
    expect(await thresholds(near)).toEqual([7]);
    // Run again: nothing more.
    const again = await compliance.sendDueReminders({ tenantId: org, deadlineId: near });
    expect(again.enqueued).toBe(0);
  });

  it('sends one «sollecito» per chosen day while a deadline stays open after its date', async () => {
    await prisma.tenant.update({
      where: { id: org },
      data: { overdueReminderDays: [3, 7], overdueRemindersFrom: day(-60) },
    });
    const late = await deadline(-4);
    await compliance.sendDueReminders({ tenantId: org, deadlineId: late });
    expect(await thresholds(late)).toEqual([-3]);
    // Three days later it is a week late: the second «sollecito».
    await compliance.sendDueReminders({
      tenantId: org,
      deadlineId: late,
      now: new Date(Date.now() + 3 * 86_400_000),
    });
    expect(await thresholds(late)).toEqual([-3, -7]);
    // Closed: no more.
    await prisma.complianceDeadline.update({ where: { id: late }, data: { status: 'CLOSED' } });
    const closed = await compliance.sendDueReminders({
      tenantId: org,
      deadlineId: late,
      now: new Date(Date.now() + 30 * 86_400_000),
    });
    expect(closed.checked).toBe(0);
  });

  it('sends no «sollecito» for deadlines due before they were introduced, nor informative ones', async () => {
    await prisma.tenant.update({
      where: { id: org },
      data: { overdueReminderDays: [3], overdueRemindersFrom: day(-5) },
    });
    const old = await deadline(-10);
    const informative = await deadline(-4, { certainty: 'INFORMATIONAL' });
    await compliance.sendDueReminders({ tenantId: org, deadlineId: old });
    await compliance.sendDueReminders({ tenantId: org, deadlineId: informative });
    // The old one keeps the reminder of the day itself, as before Fase 2C-2.
    expect(await thresholds(old)).toEqual([0]);
    expect(await thresholds(informative)).toEqual([]);
  });

  // --- who receives them -------------------------------------------------------------------------

  const sent: string[] = [];
  const telegram = {
    sendMessage: (chatId: string) => {
      sent.push(`telegram:${chatId}`);
      return Promise.resolve();
    },
    sendDocument: () => Promise.resolve(),
  };
  const whatsapp = {
    sendMessage: (phone: string) => {
      sent.push(`whatsapp:${phone}`);
      return Promise.resolve();
    },
    sendDocument: () => Promise.resolve(),
  };
  const message = (payload: Partial<ComplianceReminderPayload>): ClaimedOutboxMessage => ({
    id: randomUUID(),
    tenantId: org,
    eventType: 'COMPLIANCE_DEADLINE_REMINDER',
    payload: {
      deadlineId: randomUUID(),
      category: 'DURC',
      title: 'DURC',
      dueDate: isoDay(-7),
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
    (
      await new ComplianceReminderHandler(prisma, { telegram, whatsapp }).resolveDeliveries(
        message(payload),
      )
    )
      .map((d) => d.target)
      .sort();

  it('sends «solleciti» to the operators only when the organization chose so', async () => {
    await prisma.tenant.update({ where: { id: org }, data: { remindOperators: true } });
    expect(await targets({})).toEqual(
      [`telegram:${chats.admin}`, `telegram:${chats.operator}`].sort(),
    );
    // A reminder before the date: administrators (and the person) only.
    expect(await targets({ thresholdDays: 7, daysLeft: 7 })).toEqual([`telegram:${chats.admin}`]);
    await prisma.tenant.update({ where: { id: org }, data: { remindOperators: false } });
    expect(await targets({})).toEqual([`telegram:${chats.admin}`]);
  });

  it('reaches a person on the chat they prefer, and on the other when it is missing', async () => {
    const both = await targets({ userId: people.member, thresholdDays: 7, daysLeft: 7 });
    expect(both).toContain(`telegram:${chats.memberTelegram}`);
    expect(both).toContain(`whatsapp:${chats.memberWhatsapp}`);

    const chosen = await call('PUT', '/me/notice-channel', as('member'), { channel: 'WHATSAPP' });
    expect(chosen.status).toBe(200);
    expect((await call('GET', '/me/notice-channel', as('member'))).body.data.channel).toBe(
      'WHATSAPP',
    );
    const onlyWhatsapp = await targets({ userId: people.member, thresholdDays: 7, daysLeft: 7 });
    expect(onlyWhatsapp).toContain(`whatsapp:${chats.memberWhatsapp}`);
    expect(onlyWhatsapp).not.toContain(`telegram:${chats.memberTelegram}`);
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: org, userId: people.member, eventType: 'NOTICE_CHANNEL_CHANGED' },
    });
    expect(audit?.payload).toEqual({ from: 'ALL', to: 'WHATSAPP' });

    // WhatsApp no longer linked: back on Telegram, the notice is never lost.
    await prisma.channelIdentity.updateMany({
      where: { userId: people.member, channel: 'WHATSAPP' },
      data: { revokedAt: new Date() },
    });
    expect(await chatRecipientsOf(prisma, org, 'TELEGRAM', { userIds: [people.member] })).toEqual([
      chats.memberTelegram,
    ]);

    const invalid = await call('PUT', '/me/notice-channel', as('member'), { channel: 'EMAIL' });
    expect(invalid.status).toBe(400);
  });

  // --- the send log is kept for a limited time ---------------------------------------------------

  it('deletes the lines of the send log older than the time it is kept', async () => {
    const old = await prisma.notificationLog.create({
      data: {
        tenantId: org,
        outboxMessageId: randomUUID(),
        eventType: 'COMPLIANCE_DEADLINE_REMINDER',
        channel: 'telegram',
        outcome: 'SENT',
        createdAt: day(-400),
      },
    });
    const recent = await prisma.notificationLog.create({
      data: {
        tenantId: org,
        outboxMessageId: randomUUID(),
        eventType: 'COMPLIANCE_DEADLINE_REMINDER',
        channel: 'telegram',
        outcome: 'SENT',
      },
    });
    const deleted = await deleteNotificationLogBefore(prisma, day(-365));
    expect(deleted).toBeGreaterThanOrEqual(1);
    expect(await prisma.notificationLog.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await prisma.notificationLog.findUnique({ where: { id: recent.id } })).not.toBeNull();
  });
});
