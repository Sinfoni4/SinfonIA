/**
 * Fase 2C-1: the clock of reminders and notices. The daily checks run from 8:00 in Rome; notices
 * to people born in the quiet hours of an organization wait until they end, while webhooks go at
 * once; every attempt to reach someone is logged, never with its text. Deadlines follow the expiry
 * of an archive document and the «termine di presentazione» of a practice.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { ComplianceService } from '../src/core/compliance/compliance.service.js';
import { reconcileLinkedDeadlines } from '../src/core/compliance/linked-deadlines.js';
import {
  channelOf,
  NotificationLogService,
  notificationLogCsv,
} from '../src/core/notifications/notification-log.service.js';
import {
  inQuietHours,
  quietHoursEnd,
  quietHoursResolver,
  romeClock,
  romeTimeOn,
} from '../src/core/notifications/quiet-hours.js';
import { DeliveryError } from '../src/core/outbox/outbox.delivery.js';
import { OutboxDispatcher } from '../src/core/outbox/outbox.dispatcher.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { SchedulerService } from '../src/core/scheduler/scheduler.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { OutboxRepository } from '../src/data/repositories/outbox.repository.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { OutboxEventHandler } from '../src/core/outbox/outbox.delivery.js';
import type { SchedulerTaskHandler } from '../src/core/scheduler/scheduler.tasks.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

const QUIET = { enabled: true, from: 21, to: 8 };

describe('the clock of Rome and the quiet hours (Fase 2C)', () => {
  it('reads the day and hour in Rome, in winter and in summer', () => {
    // 23:30 UTC on 30 November is already 1 December in Rome (UTC+1).
    expect(romeClock(new Date('2026-11-30T23:30:00Z'))).toMatchObject({
      day: '2026-12-01',
      hour: 0,
    });
    // In July Rome is UTC+2.
    expect(romeClock(new Date('2026-07-10T06:00:00Z'))).toMatchObject({
      day: '2026-07-10',
      hour: 8,
    });
    expect(romeTimeOn('2026-12-01', 8).toISOString()).toBe('2026-12-01T07:00:00.000Z');
    expect(romeTimeOn('2026-07-10', 8).toISOString()).toBe('2026-07-10T06:00:00.000Z');
  });

  it('is quiet from 21:00 to 8:00 and says when it ends', () => {
    expect(inQuietHours(QUIET, new Date('2026-12-01T19:59:00Z'))).toBe(false); // 20:59
    expect(inQuietHours(QUIET, new Date('2026-12-01T20:00:00Z'))).toBe(true); // 21:00
    expect(inQuietHours(QUIET, new Date('2026-12-02T06:59:00Z'))).toBe(true); // 7:59
    expect(inQuietHours(QUIET, new Date('2026-12-02T07:00:00Z'))).toBe(false); // 8:00
    // Late in the evening: the next morning; after midnight: the same morning.
    expect(quietHoursEnd(QUIET, new Date('2026-12-01T21:30:00Z'))?.toISOString()).toBe(
      '2026-12-02T07:00:00.000Z',
    );
    expect(quietHoursEnd(QUIET, new Date('2026-12-02T01:00:00Z'))?.toISOString()).toBe(
      '2026-12-02T07:00:00.000Z',
    );
    // The night summer time starts: 8:00 is 6:00 UTC.
    expect(quietHoursEnd(QUIET, new Date('2026-03-28T22:00:00Z'))?.toISOString()).toBe(
      '2026-03-29T06:00:00.000Z',
    );
    expect(quietHoursEnd(QUIET, new Date('2026-12-01T12:00:00Z'))).toBeNull();
  });

  it('is never quiet when off, empty, or with a window within the day', () => {
    const night = new Date('2026-12-01T23:00:00Z');
    expect(inQuietHours({ ...QUIET, enabled: false }, night)).toBe(false);
    expect(inQuietHours({ enabled: true, from: 8, to: 8 }, night)).toBe(false);
    const lunch = { enabled: true, from: 13, to: 14 };
    expect(inQuietHours(lunch, new Date('2026-12-01T12:30:00Z'))).toBe(true); // 13:30
    expect(inQuietHours(lunch, night)).toBe(false);
  });

  it('writes the send log as CSV without text nor chat identifiers', () => {
    expect(channelOf('telegram:123')).toBe('telegram');
    expect(channelOf('webhook')).toBe('webhook');
    const csv = notificationLogCsv([
      {
        id: 'x',
        eventType: 'COMPLIANCE_DEADLINE_REMINDER',
        channel: 'telegram',
        outcome: 'DEFERRED',
        error: null,
        createdAt: new Date('2026-12-01T21:30:00Z'),
        user: { id: 'u', email: 'anna@example.it' },
      },
      {
        id: 'y',
        eventType: 'PRACTICE_STATUS_CHANGED',
        channel: 'webhook',
        outcome: 'FAILED',
        error: '=HYPERLINK("x")',
        createdAt: new Date('2026-12-01T10:00:00Z'),
        user: null,
      },
    ]);
    const lines = csv.replace('﻿', '').trim().split('\r\n');
    expect(lines[0]).toBe('"Data";"Avviso";"Persona";"Canale";"Esito";"Errore"');
    expect(lines[1]).toContain('"Promemoria di una scadenza";"anna@example.it";"Telegram"');
    expect(lines[1]).toContain('"rimandato (fascia di silenzio)"');
    // Never read as a formula by a spreadsheet.
    expect(lines[2]).toContain(`"'=HYPERLINK(""x"")"`);
  });
});

type Json = { data: Record<string, unknown> & unknown[]; error?: { code: string } };

describe.runIf(Boolean(DATABASE_URL))('deadlines and notices of Fase 2C-1 with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', other: '' };
  const people = { admin: '', operator: '', member: '', stranger: '' };
  const chat = `7${Date.now() % 1_000_000_000}`;

  const as = (who: keyof typeof people) => {
    const orgOf = { admin: 'farm', operator: 'farm', member: 'farm', stranger: 'other' } as const;
    const roleOf = {
      admin: 'ADMIN',
      operator: 'OPERATOR',
      member: 'MEMBER',
      stranger: 'ADMIN',
    } as const;
    return authHeaders(org[orgOf[who]], people[who], roleOf[who]);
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
  const isoDay = (days: number) =>
    new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const deadlineOf = (link: { practiceId: string } | { companyDocumentId: string }) =>
    prisma.complianceDeadline.findFirst({ where: link });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: `Azienda 2C ${run}`, module: 'agri' })).id;
    org.other = (await tenants.createTenant({ name: `Altra 2C ${run}`, module: 'agri' })).id;
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@pr2c.local`, role })).id;
    people.admin = await user(org.farm, 'admin', 'ADMIN');
    people.operator = await user(org.farm, 'operator', 'OPERATOR');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.stranger = await user(org.other, 'stranger', 'ADMIN');
    await prisma.channelIdentity.create({
      data: { userId: people.admin, channel: 'TELEGRAM', externalId: chat },
    });
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3025',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-deadlines-2c1',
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
      complianceService: new ComplianceService(prisma),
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

  // --- the daily check ---------------------------------------------------------------------------

  it('runs the daily reminders once a day, from 8:00 in Rome', async () => {
    let runs = 0;
    const check: SchedulerTaskHandler = {
      type: 'CHECK_COMPLIANCE_DEADLINES',
      run: () => {
        runs++;
        return Promise.resolve({});
      },
    };
    const scheduler = new SchedulerService(
      prisma,
      { exportPractices: () => Promise.reject(new Error('not used')) },
      { handlers: [check] },
    );
    // 1:00 in Rome (where midnight UTC used to start it): nothing yet.
    await scheduler.tick(new Date('2031-01-15T00:00:00Z'), org.farm);
    await scheduler.tick(new Date('2031-01-15T06:30:00Z'), org.farm); // 7:30
    expect(runs).toBe(0);
    await scheduler.tick(new Date('2031-01-15T07:05:00Z'), org.farm); // 8:05
    await scheduler.tick(new Date('2031-01-15T15:00:00Z'), org.farm); // 16:00, same day
    expect(runs).toBe(1);
    // 23:30 UTC is already the 16th in Rome, but 0:30: it waits for 8:00.
    await scheduler.tick(new Date('2031-01-15T23:30:00Z'), org.farm);
    expect(runs).toBe(1);
    await scheduler.tick(new Date('2031-01-16T07:00:00Z'), org.farm);
    expect(runs).toBe(2);
  });

  // --- quiet hours and the send log --------------------------------------------------------------

  const eventType = `TEST_2C1_${run}`;
  const deliveries: string[] = [];
  let webhookFails = false;
  const handler: OutboxEventHandler = {
    eventType,
    resolveDeliveries: () =>
      Promise.resolve([
        {
          target: `telegram:${chat}`,
          send: () => {
            deliveries.push('telegram');
            return Promise.resolve();
          },
        },
        {
          target: 'webhook',
          send: () => {
            if (webhookFails) {
              return Promise.reject(new DeliveryError('HTTP 500', { permanent: false }));
            }
            deliveries.push('webhook');
            return Promise.resolve();
          },
        },
      ]),
  };
  const dispatcherAt = (now: Date) =>
    new OutboxDispatcher(prisma, {
      handlers: [handler],
      only: true,
      now: () => now,
      quietHours: quietHoursResolver(prisma),
      sendLog: new NotificationLogService(prisma),
    });

  it('holds the chats in the quiet hours, sends the webhook, logs both', async () => {
    const message = await new OutboxRepository(prisma).createMessage({
      tenantId: org.farm,
      eventType,
      payload: {},
    });
    // Whatever the hour of the test: 23:00 in Rome of a fixed day in the future.
    const late = new Date('2031-02-03T22:00:00Z');
    const stats = await dispatcherAt(late).dispatchOnce();
    expect(stats).toMatchObject({ held: 1, delivered: 0 });
    expect(deliveries).toEqual(['webhook']);
    const held = await prisma.outboxMessage.findUniqueOrThrow({ where: { id: message.id } });
    expect(held).toMatchObject({ status: 'PENDING', attempts: 0, deliveredTargets: ['webhook'] });
    expect(held.nextAttemptAt.toISOString()).toBe('2031-02-04T07:00:00.000Z');

    // At 8:00 the chat goes, the webhook is not sent again.
    const morning = new Date('2031-02-04T07:00:30Z');
    expect(await dispatcherAt(morning).dispatchOnce()).toMatchObject({ delivered: 1 });
    expect(deliveries).toEqual(['webhook', 'telegram']);

    const log = await prisma.notificationLog.findMany({
      where: { outboxMessageId: message.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(log.map((l) => [l.channel, l.outcome, l.userId])).toEqual([
      ['telegram', 'DEFERRED', people.admin],
      ['webhook', 'SENT', null],
      ['telegram', 'SENT', people.admin],
    ]);
    // The chat identifier is never stored.
    expect(JSON.stringify(log)).not.toContain(chat);
  });

  it('sends at once when the organization turned the quiet hours off', async () => {
    await prisma.tenant.update({ where: { id: org.farm }, data: { quietHoursEnabled: false } });
    deliveries.length = 0;
    await new OutboxRepository(prisma).createMessage({
      tenantId: org.farm,
      eventType,
      payload: {},
    });
    const stats = await dispatcherAt(new Date('2031-02-05T22:00:00Z')).dispatchOnce();
    expect(stats).toMatchObject({ delivered: 1, held: 0 });
    expect(deliveries.sort()).toEqual(['telegram', 'webhook']);
    await prisma.tenant.update({ where: { id: org.farm }, data: { quietHoursEnabled: true } });
  });

  it('logs a temporary error as to be retried', async () => {
    webhookFails = true;
    const message = await new OutboxRepository(prisma).createMessage({
      tenantId: org.farm,
      eventType,
      payload: {},
    });
    const stats = await dispatcherAt(new Date('2031-02-06T10:00:00Z')).dispatchOnce();
    expect(stats).toMatchObject({ retried: 1 });
    const outcomes = await prisma.notificationLog.findMany({
      where: { outboxMessageId: message.id },
      select: { channel: true, outcome: true, error: true },
    });
    expect(outcomes).toEqual(
      expect.arrayContaining([
        { channel: 'telegram', outcome: 'SENT', error: null },
        { channel: 'webhook', outcome: 'RETRY', error: 'HTTP 500' },
      ]),
    );
    webhookFails = false;
    await prisma.outboxMessage.update({
      where: { id: message.id },
      data: { status: 'PROCESSED' },
    });
  });

  it('shows the send log to staff only, within the organization', async () => {
    const admin = await call('GET', '/notifications/log', as('admin'));
    expect(admin.status).toBe(200);
    const rows = admin.body.data as unknown as Array<Record<string, unknown>>;
    expect(rows.length).toBeGreaterThanOrEqual(5);
    expect(rows[0]).toHaveProperty('notice');
    expect(rows.some((r) => (r.person as { id: string } | null)?.id === people.admin)).toBe(true);
    const deferred = await call('GET', '/notifications/log?outcome=DEFERRED', as('operator'));
    expect(deferred.status).toBe(200);
    expect(
      (deferred.body.data as unknown as Array<{ outcome: string }>).every(
        (r) => r.outcome === 'DEFERRED',
      ),
    ).toBe(true);
    expect((await call('GET', '/notifications/log', as('member'))).status).toBe(403);
    const other = await call('GET', '/notifications/log', as('stranger'));
    expect(other.status).toBe(200);
    expect(other.body.data).toEqual([]);
    const csv = await call('GET', '/notifications/log/export', as('admin'));
    expect(csv.status).toBe(200);
    expect(String(csv.body.data.csv)).toContain('Webhook');
  });

  it('keeps the quiet hours in the settings, checked and logged', async () => {
    const read = await call('GET', '/organization', as('admin'));
    expect(read.body.data.quietHours).toEqual({ enabled: true, from: 21, to: 8 });
    const bad = await call('PATCH', '/organization', as('admin'), {
      quietHours: { enabled: true, from: 9, to: 9 },
    });
    expect(bad.status).toBe(400);
    const ok = await call('PATCH', '/organization', as('admin'), {
      quietHours: { enabled: true, from: 22, to: 7 },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.data.quietHours).toEqual({ enabled: true, from: 22, to: 7 });
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: org.farm, eventType: 'ORGANIZATION_SETTINGS_CHANGED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.payload).toMatchObject({ quietFrom: 22, quietTo: 7 });
    expect(
      (await call('PATCH', '/organization', as('operator'), { quietHours: QUIET })).status,
    ).toBe(403);
    await call('PATCH', '/organization', as('admin'), { quietHours: QUIET });
  });

  // --- the deadline of a practice's term ---------------------------------------------------------

  it('turns the term of a practice into a deadline, closed once the practice is sent', async () => {
    const due = isoDay(20);
    const created = await call('POST', '/practices', as('operator'), {
      name: `PAC 2C ${run}`,
      kind: 'agri_cap',
      fields: { campaignYear: 2026, dueDate: due },
    });
    expect(created.status).toBe(201);
    const practiceId = created.body.data.id as string;
    const deadline = await deadlineOf({ practiceId });
    expect(deadline).toMatchObject({
      tenantId: org.farm,
      title: `Termine di presentazione: PAC 2C ${run}`,
      category: 'ALTRO',
      status: 'OPEN',
      certainty: 'CONFIRMED',
      userId: people.operator,
    });
    expect(deadline!.dueDate.toISOString().slice(0, 10)).toBe(due);

    const list = await call('GET', '/compliance/deadlines', as('admin'));
    const mine = (list.body.data as unknown as Array<{ id: string; source: unknown }>).find(
      (d) => d.id === deadline!.id,
    );
    expect(mine?.source).toEqual({ kind: 'practice', id: practiceId });

    const sent = await call('POST', `/practices/${practiceId}/transition`, as('operator'), {
      nextState: 'SUBMITTED',
    });
    expect(sent.status).toBe(200);
    expect(await deadlineOf({ practiceId })).toMatchObject({ status: 'CLOSED' });
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: org.farm, eventType: 'COMPLIANCE_DEADLINE_CLOSED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.payload).toMatchObject({ deadlineId: deadline!.id, source: 'practice' });
  });

  it('gives a draft its deadline when opened, and closes it when cancelled', async () => {
    const created = await call('POST', '/practices', as('operator'), {
      name: `Bozza 2C ${run}`,
      kind: 'agri_cap',
      fields: { campaignYear: 2026, dueDate: isoDay(40) },
      draft: true,
    });
    const practiceId = created.body.data.id as string;
    expect(await deadlineOf({ practiceId })).toBeNull();
    await call('POST', `/practices/${practiceId}/transition`, as('operator'), {
      nextState: 'CREATED',
    });
    expect(await deadlineOf({ practiceId })).toMatchObject({ status: 'OPEN' });
    const cancelled = await call('POST', `/practices/${practiceId}/cancel`, as('admin'), {
      reason: 'Prova 2C',
    });
    expect(cancelled.status).toBe(200);
    expect(await deadlineOf({ practiceId })).toMatchObject({ status: 'CLOSED' });
  });

  it('leaves a practice without a term out of the deadlines', async () => {
    const created = await call('POST', '/practices', as('operator'), {
      name: `Senza termine ${run}`,
      kind: 'agri_cap',
      fields: { campaignYear: 2026 },
    });
    expect(await deadlineOf({ practiceId: created.body.data.id as string })).toBeNull();
  });

  // --- the deadline of an archive document -------------------------------------------------------

  const documentWith = async (over: { expiresOn?: Date | null; visibility?: 'ADMINS' } = {}) => {
    const doc = await prisma.companyDocument.create({
      data: {
        orgId: org.farm,
        title: `Certificato BIO ${run}`,
        category: 'certifications',
        source: 'dashboard',
        uploadedBy: people.admin,
        ...(over.visibility ? { visibility: over.visibility } : {}),
      },
    });
    await prisma.companyDocumentVersion.create({
      data: {
        orgId: org.farm,
        documentId: doc.id,
        version: 1,
        fileName: 'bio.pdf',
        mimeType: 'application/pdf',
        fileSize: 10,
        storagePath: `test/${doc.id}`,
        contentHash: randomUUID(),
        ocrStatus: 'COMPLETED',
      },
    });
    return doc.id;
  };

  it('follows the expiry of a document: to check, confirmed, moved, closed', async () => {
    const documentId = await documentWith();
    const first = isoDay(60);
    const set = await call('PATCH', `/documents/${documentId}`, as('admin'), { expiresOn: first });
    expect(set.status).toBe(200);
    const deadline = await deadlineOf({ companyDocumentId: documentId });
    expect(deadline).toMatchObject({
      title: `Scadenza del documento: Certificato BIO ${run}`,
      certainty: 'TO_VERIFY',
      status: 'OPEN',
      userId: null,
    });

    // Verified by a person: confirmed.
    const verified = await call('POST', `/documents/${documentId}/verification`, as('admin'), {
      outcome: 'VERIFIED',
    });
    expect(verified.status).toBe(200);
    expect(await deadlineOf({ companyDocumentId: documentId })).toMatchObject({
      certainty: 'CONFIRMED',
      verifiedBy: people.admin,
    });

    // Closed by hand (renewed), then a new date: it opens again and its reminders start over.
    await prisma.complianceReminder.create({
      data: { tenantId: org.farm, deadlineId: deadline!.id, thresholdDays: 30 },
    });
    await prisma.complianceDeadline.update({
      where: { id: deadline!.id },
      data: { status: 'CLOSED', closedAt: new Date() },
    });
    await call('PATCH', `/documents/${documentId}`, as('admin'), { notes: 'nota' });
    expect(await deadlineOf({ companyDocumentId: documentId })).toMatchObject({
      status: 'CLOSED',
    });
    await call('PATCH', `/documents/${documentId}`, as('admin'), { expiresOn: isoDay(90) });
    expect(await deadlineOf({ companyDocumentId: documentId })).toMatchObject({ status: 'OPEN' });
    expect(await prisma.complianceReminder.count({ where: { deadlineId: deadline!.id } })).toBe(0);

    // Archived: closed.
    const archived = await call('POST', `/documents/${documentId}/archive`, as('admin'), {
      reason: 'Sostituito',
    });
    expect(archived.status).toBe(200);
    expect(await deadlineOf({ companyDocumentId: documentId })).toMatchObject({
      status: 'CLOSED',
    });
  });

  it('does not tell the title of a document for administrators only', async () => {
    const documentId = await documentWith({ visibility: 'ADMINS' });
    await call('PATCH', `/documents/${documentId}`, as('admin'), { expiresOn: isoDay(30) });
    expect(await deadlineOf({ companyDocumentId: documentId })).toMatchObject({
      title: 'Scadenza di un documento riservato',
    });
  });

  it('keeps an informative deadline informative', async () => {
    const documentId = await documentWith();
    await call('PATCH', `/documents/${documentId}`, as('admin'), { expiresOn: isoDay(30) });
    const deadline = await deadlineOf({ companyDocumentId: documentId });
    await prisma.complianceDeadline.update({
      where: { id: deadline!.id },
      data: { certainty: 'INFORMATIONAL' },
    });
    await call('POST', `/documents/${documentId}/verification`, as('admin'), {
      outcome: 'VERIFIED',
    });
    expect(await deadlineOf({ companyDocumentId: documentId })).toMatchObject({
      certainty: 'INFORMATIONAL',
    });
  });

  it('catches up in the daily check what was missed', async () => {
    // A document with an expiry written before Fase 2C, and a deadline whose practice was sent.
    const documentId = await documentWith();
    await prisma.companyDocument.update({
      where: { id: documentId },
      data: { expiresOn: new Date(`${isoDay(45)}T00:00:00Z`) },
    });
    const created = await call('POST', '/practices', as('operator'), {
      name: `Recupero ${run}`,
      kind: 'agri_cap',
      fields: { campaignYear: 2026, dueDate: isoDay(15) },
    });
    const practiceId = created.body.data.id as string;
    await prisma.practice.update({ where: { id: practiceId }, data: { status: 'SUBMITTED' } });

    const counts = await reconcileLinkedDeadlines(prisma, org.farm);
    expect(counts.created).toBeGreaterThanOrEqual(1);
    expect(counts.closed).toBeGreaterThanOrEqual(1);
    expect(await deadlineOf({ companyDocumentId: documentId })).toMatchObject({
      status: 'OPEN',
      certainty: 'TO_VERIFY',
    });
    expect(await deadlineOf({ practiceId })).toMatchObject({ status: 'CLOSED' });
    // Run again: nothing changes.
    const again = await reconcileLinkedDeadlines(prisma, org.farm);
    expect(again).toMatchObject({ created: 0, updated: 0, closed: 0 });
  });
});
