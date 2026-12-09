/**
 * Fase 7A-2a (AGR-11): the application of a company for a call it follows: states with the
 * documents of the authority, the budget exact to the cent and frozen at the submission, the
 * contribution only estimated until the outcome, the reporting deadline «da verificare», who may
 * work on it (the company, a delegation that covers the calls) and the notice to the administrators.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { createCall, publishVersion, setSource } from '../src/core/calls/call.service.js';
import {
  centsOf,
  estimateGrant,
  euroOf,
  formatApplicationNotice,
  GRANT_APPLICATION_STATE_NOTICE,
} from '../src/core/calls/grant-application.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { ApplicationView } from '../src/core/calls/grant-application.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;
const isoDay = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
const PDF = Buffer.from('%PDF-1.4\n% bando di prova (dato di prova)\n%%EOF\n', 'latin1');

describe('the money of an application', () => {
  it('counts in cents, rounds half up and never goes above the maximum', () => {
    expect(centsOf('12345.67')).toBe(1234567n);
    expect(euroOf(1234567n)).toBe('12345.67');
    expect(euroOf(5n)).toBe('0.05');
    // 12.345,67 × 40% = 4.938,268 → 4.938,27
    expect(euroOf(estimateGrant(centsOf('12345.67'), '40.00', null)!)).toBe('4938.27');
    // 10.000,01 × 40% = 4.000,004 → 4.000,00
    expect(euroOf(estimateGrant(centsOf('10000.01'), '40.00', null)!)).toBe('4000.00');
    // 0,05 × 50% = 0,025 → 0,03 (half up)
    expect(euroOf(estimateGrant(5n, '50.00', null)!)).toBe('0.03');
    expect(euroOf(estimateGrant(centsOf('100000.00'), '40.00', '25000.50')!)).toBe('25000.50');
    expect(estimateGrant(centsOf('100.00'), null, '10.00')).toBeNull();
  });

  it('writes a notice with the state, never an amount', () => {
    const text = formatApplicationNotice({ title: 'Macchinari', to: 'ADMITTED', by: 'La delega' });
    expect(text).toContain('«Ammessa»');
    expect(text).not.toMatch(/€|\d+,\d\d/);
  });
});

describe.runIf(Boolean(DATABASE_URL))('the applications for grants (Fase 7A-2a)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const storage = new LocalStorageService(mkdtempSync(path.join(tmpdir(), 'applications-7a2a-')));
  const org = { farm: '', other: '', assisted: '', caa: '' };
  const people = { farm: '', other: '', assisted: '', caa: '', author: '', checker: '' };
  let callId = '';
  const docs = { receipt: '', outcome: '', assisted: '' };

  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    orgId: string,
    userId: string,
    body?: unknown,
  ) =>
    app
      .inject({
        method,
        url,
        headers: authHeaders(orgId, userId, 'ADMIN'),
        ...(body === undefined ? {} : { payload: body as object }),
      })
      .then((res) => ({
        status: res.statusCode,
        body: res.json<{ data?: unknown; error?: { code: string; message: string } }>(),
      }));
  const view = (r: { body: { data?: unknown } }) => r.body.data as ApplicationView;

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    const tenant = async (name: string, module: string, features: string[] = ['grants']) => {
      const id = (await tenants.createTenant({ name: `${name} ${run}`, module })).id;
      await prisma.tenant.update({ where: { id }, data: { enabledFeatures: features } });
      return id;
    };
    const user = async (orgId: string, name: string) =>
      (await users.createUser(orgId, { email: `${name}-${run}@apps7a2a.local`, role: 'ADMIN' })).id;
    org.farm = await tenant('Azienda domande', 'agri');
    org.other = await tenant('Azienda altra', 'agri');
    org.assisted = await tenant('Azienda assistita', 'agri');
    org.caa = await tenant('CAA domande', 'generic', []);
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    people.farm = await user(org.farm, 'farm');
    people.other = await user(org.other, 'other');
    people.assisted = await user(org.assisted, 'assisted');
    people.caa = await user(org.caa, 'caa');
    people.author = await user(org.caa, 'platform-author');
    people.checker = await user(org.caa, 'platform-checker');

    const document = async (orgId: string, title: string) =>
      (
        await prisma.companyDocument.create({
          data: { orgId, title, category: 'other', source: 'dashboard' },
        })
      ).id;
    docs.receipt = await document(org.farm, 'Ricevuta di presentazione (dato di prova)');
    docs.outcome = await document(org.farm, 'Decreto di ammissione (dato di prova)');
    docs.assisted = await document(org.assisted, 'Ricevuta assistita (dato di prova)');

    const author = { orgId: null, userId: people.author };
    const created = await createCall(prisma, author, {
      title: `Bando domande ${run} (dato di prova)`,
      sectors: ['agri'],
      closesOn: isoDay(60),
      ratePercent: '40',
      maxGrant: '25000.50',
      expenseCategories: [{ label: 'Macchinari' }, { label: 'Spese tecniche' }],
      requirements: [{ text: 'Impresa attiva' }],
      sourceUrl: 'https://www.example.org/bando-domande.pdf',
    });
    callId = created.callId;
    await setSource(prisma, storage, author, created.versionId, {
      fileName: 'bando.pdf',
      content: PDF,
    });
    await publishVersion(prisma, { orgId: null, userId: people.checker }, created.versionId);

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3034',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-applications-7a2a',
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

  const notices = (orgId: string) =>
    prisma.outboxMessage.count({
      where: { tenantId: orgId, eventType: GRANT_APPLICATION_STATE_NOTICE },
    });

  it('takes an application from the interest to the closing, with the documents of the authority', async () => {
    const base = '/grant-applications';
    const refused = await call('POST', base, org.farm, people.farm, { callId });
    expect(refused.status).toBe(409);
    expect(refused.body.error?.code).toBe('CALL_NOT_FOLLOWED');
    expect((await call('POST', `/calls/${callId}/follow`, org.farm, people.farm)).status).toBe(201);
    const created = await call('POST', base, org.farm, people.farm, { callId });
    expect(created.status).toBe(201);
    const id = view(created).id;
    expect(view(created).state).toBe('INTEREST');
    expect(view(created).categories.map((c) => c.key)).toEqual(['macchinari', 'spese_tecniche']);
    const twice = await call('POST', base, org.farm, people.farm, { callId });
    expect(twice.body.error?.code).toBe('APPLICATION_EXISTS');
    // Another company does not see it.
    expect((await call('GET', `${base}/${id}`, org.other, people.other)).status).toBe(404);

    // The budget: a category of the call, amounts exact to the cent.
    const wrong = await call('PUT', `${base}/${id}/budget`, org.farm, people.farm, {
      lines: [{ categoryKey: 'viaggi', description: 'Viaggio', amount: '10' }],
    });
    expect(wrong.status).toBe(400);
    const budget = await call('PUT', `${base}/${id}/budget`, org.farm, people.farm, {
      lines: [
        {
          categoryKey: 'macchinari',
          description: 'Trattore',
          amount: '12.345,67',
          vatAmount: '2716,05',
        },
      ],
    });
    expect(budget.status).toBe(200);
    expect(view(budget).budget.totalAmount).toBe('12345.67');
    expect(view(budget).budget.eligibleTotal).toBe('12345.67');
    expect(view(budget).contribution).toEqual({
      kind: 'ESTIMATE',
      amount: '4938.27',
      capped: false,
    });

    // VAT only with a reason; then it counts in the estimate.
    expect(
      (await call('PATCH', `${base}/${id}`, org.farm, people.farm, { vatEligible: true })).status,
    ).toBe(400);
    const vat = await call('PATCH', `${base}/${id}`, org.farm, people.farm, {
      vatEligible: true,
      vatNote: 'Art. 5 del bando: IVA non recuperabile',
    });
    expect(view(vat).budget.eligibleTotal).toBe('15061.72');
    expect(view(vat).contribution).toMatchObject({ kind: 'ESTIMATE', amount: '6024.69' });

    // The call stays followed while the application is in progress.
    const unfollow = await call('DELETE', `/calls/${callId}/follow`, org.farm, people.farm);
    expect(unfollow.body.error?.code).toBe('APPLICATION_IN_PROGRESS');

    // No skipping: interest → preparing → submitted.
    const skip = await call('POST', `${base}/${id}/state`, org.farm, people.farm, {
      to: 'SUBMITTED',
    });
    expect(skip.body.error?.code).toBe('APPLICATION_BAD_STATE');
    expect(
      (await call('POST', `${base}/${id}/state`, org.farm, people.farm, { to: 'PREPARING' }))
        .status,
    ).toBe(200);
    const noReceipt = await call('POST', `${base}/${id}/state`, org.farm, people.farm, {
      to: 'SUBMITTED',
      date: isoDay(-1),
      protocolNumber: '42',
    });
    expect(noReceipt.status).toBe(400);
    const future = await call('POST', `${base}/${id}/state`, org.farm, people.farm, {
      to: 'SUBMITTED',
      date: isoDay(3),
      protocolNumber: '42',
      documentId: docs.receipt,
    });
    expect(future.body.error?.message).toMatch(/futura/);
    const submitted = await call('POST', `${base}/${id}/state`, org.farm, people.farm, {
      to: 'SUBMITTED',
      date: isoDay(-1),
      protocolNumber: '42',
      documentId: docs.receipt,
    });
    expect(submitted.status).toBe(200);
    expect(view(submitted).receiptDocument?.id).toBe(docs.receipt);
    expect(view(submitted).budget.frozen?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(view(submitted).budgetEditable).toBe(false);

    // The budget as submitted no longer changes: neither here nor in the database.
    const late = await call('PUT', `${base}/${id}/budget`, org.farm, people.farm, { lines: [] });
    expect(late.body.error?.code).toBe('APPLICATION_BUDGET_FROZEN');
    await expect(
      prisma.grantBudgetSnapshot.update({
        where: { applicationId: id },
        data: { eligibleTotal: '1.00' },
      }),
    ).rejects.toThrow(/not allowed|permission denied/);
    const someEvent = await prisma.grantApplicationEvent.findFirstOrThrow({
      where: { applicationId: id },
    });
    await expect(
      prisma.grantApplicationEvent.update({ where: { id: someEvent.id }, data: { note: 'x' } }),
    ).rejects.toThrow(/not allowed|permission denied/);

    // The outcome needs the document of the authority and the admitted amount.
    const noAmount = await call('POST', `${base}/${id}/state`, org.farm, people.farm, {
      to: 'PARTIALLY_ADMITTED',
      date: isoDay(0),
      documentId: docs.outcome,
    });
    expect(noAmount.status).toBe(400);
    const admitted = await call('POST', `${base}/${id}/state`, org.farm, people.farm, {
      to: 'PARTIALLY_ADMITTED',
      date: isoDay(0),
      documentId: docs.outcome,
      admittedAmount: '5.000,00',
      reportingDueOn: isoDay(200),
    });
    expect(admitted.status).toBe(200);
    expect(view(admitted).contribution).toEqual({ kind: 'ADMITTED', amount: '5000.00' });
    const deadline = await prisma.complianceDeadline.findUniqueOrThrow({
      where: { grantApplicationId: id },
    });
    expect(deadline.category).toBe('BANDO');
    expect(deadline.certainty).toBe('TO_VERIFY');
    expect(deadline.dueDate.toISOString().slice(0, 10)).toBe(isoDay(200));

    // A person confirms it; a new date makes it «da verificare» again.
    await prisma.complianceDeadline.update({
      where: { id: deadline.id },
      data: { certainty: 'CONFIRMED' },
    });
    await call('PATCH', `${base}/${id}`, org.farm, people.farm, { reportingDueOn: isoDay(210) });
    const moved = await prisma.complianceDeadline.findUniqueOrThrow({ where: { id: deadline.id } });
    expect(moved.dueDate.toISOString().slice(0, 10)).toBe(isoDay(210));
    expect(moved.certainty).toBe('TO_VERIFY');

    for (const to of ['REPORTING', 'REPORTED', 'CLOSED']) {
      const r = await call('POST', `${base}/${id}/state`, org.farm, people.farm, {
        to,
        ...(to === 'REPORTED' ? { date: isoDay(0) } : {}),
      });
      expect(r.status).toBe(200);
    }
    const closed = await prisma.complianceDeadline.findUniqueOrThrow({
      where: { id: deadline.id },
    });
    expect(closed.status).toBe('CLOSED');
    const final = view(await call('GET', `${base}/${id}`, org.farm, people.farm));
    expect(final.next).toEqual([]);
    expect(final.events.filter((e) => e.kind === 'STATE').map((e) => e.to)).toEqual([
      'PREPARING',
      'SUBMITTED',
      'PARTIALLY_ADMITTED',
      'REPORTING',
      'REPORTED',
      'CLOSED',
    ]);
    // The administrators changed it themselves: no notice to them.
    expect(await notices(org.farm)).toBe(0);
    // The publisher of the call sees nothing of it: there is no route for it, and the console
    // still counts only who follows the call.
  });

  it('lets a delegate work on it only with the scope «bandi», and tells the administrators', async () => {
    const grant = async (types: string[], operations: string[]) => {
      const g = await prisma.accessGrant.create({
        data: {
          grantorOrgId: org.assisted,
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
    const revoke = (id: string) =>
      prisma.accessGrant.update({
        where: { id },
        data: { status: 'REVOKED', revokedAt: new Date() },
      });
    expect(
      (await call('POST', `/calls/${callId}/follow`, org.assisted, people.assisted)).status,
    ).toBe(201);

    // The profile alone shows the calls, not the applications.
    const profileOnly = await grant(['profile'], ['READ']);
    const refused = await call(
      'GET',
      `/grants/${profileOnly}/grant-applications`,
      org.caa,
      people.caa,
    );
    expect(refused.body.error?.code).toBe('CALLS_NOT_DELEGATED');
    await revoke(profileOnly);

    // Reading only: no new application.
    const readOnly = await grant(['calls'], ['READ']);
    expect(
      (await call('GET', `/grants/${readOnly}/grant-applications`, org.caa, people.caa)).status,
    ).toBe(200);
    expect(
      (
        await call('POST', `/grants/${readOnly}/grant-applications`, org.caa, people.caa, {
          callId,
        })
      ).status,
    ).toBeGreaterThanOrEqual(403);
    await revoke(readOnly);

    const update = await grant(['calls'], ['READ', 'UPDATE']);
    const base = `/grants/${update}/grant-applications`;
    const created = await call('POST', base, org.caa, people.caa, { callId });
    expect(created.status).toBe(201);
    const id = view(created).id;
    const preparing = await call('POST', `${base}/${id}/state`, org.caa, people.caa, {
      to: 'PREPARING',
    });
    expect(preparing.status).toBe(200);
    expect(view(preparing).events.at(-1)?.byDelegation).toBe(true);
    // The administrators hear it.
    expect(await notices(org.assisted)).toBe(1);
    // Without the archive in the delegation, no document of the company can be chosen.
    await call('PUT', `${base}/${id}/budget`, org.caa, people.caa, {
      lines: [{ categoryKey: 'spese_tecniche', description: 'Progetto', amount: '1000' }],
    });
    const blind = await call('POST', `${base}/${id}/state`, org.caa, people.caa, {
      to: 'SUBMITTED',
      date: isoDay(0),
      protocolNumber: 'A-1',
      documentId: docs.assisted,
    });
    expect(blind.body.error?.message).toMatch(/Documento non trovato/);
    expect(
      await prisma.auditLog.count({
        where: {
          tenantId: org.assisted,
          eventType: 'DELEGATED_ACCESS',
          payload: { path: ['action'], equals: 'grant_applications.update' },
        },
      }),
    ).toBeGreaterThan(0);

    // A withdrawal, with its reason, lets a new application start.
    const noReason = await call('POST', `${base}/${id}/state`, org.caa, people.caa, {
      to: 'WITHDRAWN',
    });
    expect(noReason.status).toBe(400);
    const withdrawn = await call('POST', `${base}/${id}/state`, org.caa, people.caa, {
      to: 'WITHDRAWN',
      reason: 'L’azienda rinuncia (dato di prova)',
    });
    expect(view(withdrawn).contribution.kind).toBe('NONE');
    expect((await call('POST', base, org.caa, people.caa, { callId })).status).toBe(201);
  });
});
