/**
 * Fase 4B (QD-09): the review of the field book. An entry is never «verified» by itself: draft,
 * incomplete, in review, approved by a person with the review permission (or sent back with a
 * reason); a correction goes back to review. A register is closed up to a day once every entry
 * until then is approved, and reopened only by an administrator with a reason. The exports of the
 * register are recorded with their SHA-256, to check a file later.
 */
import { createHash, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import {
  inClosedPeriod,
  incompleteReasons,
  stateOnSave,
} from '../src/core/sector/register-review.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { FIELD_BOOK_RECORDS } from '../src/modules/sector-records.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

const kindOf = (kind: string) => FIELD_BOOK_RECORDS.find((k) => k.kind === kind)!;

describe('states of the review (Fase 4B)', () => {
  it('reads what keeps an entry from review', () => {
    const treatment = kindOf('treatment');
    expect(incompleteReasons(treatment, { product: 'Rame' })).toEqual([
      'Prodotto non scelto dal catalogo',
    ]);
    expect(incompleteReasons(treatment, { product: 'Rame', productId: 'x', quantity: 2 })).toEqual([
      'Quantità senza unità di misura',
    ]);
    expect(incompleteReasons(kindOf('harvest'), { unit: 'kg' })).toEqual([
      'Unità di misura senza quantità',
    ]);
    expect(incompleteReasons(kindOf('harvest'), { quantity: 3, unit: 'q' })).toEqual([]);
  });

  it('puts a saved entry in its state', () => {
    const harvest = kindOf('harvest');
    const ok = { quantity: 3, unit: 'q' };
    expect(stateOnSave(harvest, ok, true, null)).toBe('DRAFT');
    expect(stateOnSave(harvest, { quantity: 3 }, false, null)).toBe('INCOMPLETE');
    expect(stateOnSave(harvest, ok, false, null)).toBe('IN_REVIEW');
    expect(stateOnSave(harvest, ok, false, 'APPROVED')).toBe('CORRECTED');
    expect(stateOnSave(harvest, ok, false, 'DRAFT')).toBe('IN_REVIEW');
  });

  it('reads a day in a closed period up to its last day', () => {
    const day = new Date('2026-03-31T00:00:00Z');
    expect(inClosedPeriod(day, '2026-03-31')).toBe(true);
    expect(inClosedPeriod(day, '2026-03-30')).toBe(false);
    expect(inClosedPeriod(day, null)).toBe(false);
    expect(inClosedPeriod(null, '2026-03-31')).toBe(false);
  });
});

type Json = {
  data: Record<string, unknown> & Array<Record<string, unknown>>;
  error?: { code: string; message: string };
};
type Review = { state: string; reasons: string[]; by: string | null; note: string | null };

describe.runIf(Boolean(DATABASE_URL))('review of the field book (Fase 4B) with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', studio: '' };
  const people = { admin: '', operator: '', consultant: '' };
  let grantApprove = '';
  let grantRead = '';

  const as = (who: keyof typeof people) => {
    const of = {
      admin: ['farm', 'ADMIN'],
      operator: ['farm', 'OPERATOR'],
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
    const json = res.headers['content-type']?.toString().startsWith('application/json');
    return {
      status: res.statusCode,
      body: (json ? res.json<Json>() : {}) as Json,
      raw: res.rawPayload,
    };
  };
  const book = '/sector/field_book';
  const harvest = (date: string, extra: object = {}, who: keyof typeof people = 'admin') =>
    call('POST', `${book}/records`, as(who), {
      kind: 'harvest',
      data: { date, plot: `Vigna ${run}`, crop: 'Vite', quantity: 10, unit: 'q', ...extra },
    });
  const reviewOf = (body: Json) => body.data.review as Review;

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: `Azienda 4B ${run}`, module: 'agri' })).id;
    org.studio = (await tenants.createTenant({ name: `Studio 4B ${run}`, module: 'generic' })).id;
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR') =>
      (await users.createUser(orgId, { email: `${name}-${run}@pr4b.local`, role })).id;
    people.admin = await user(org.farm, 'admin', 'ADMIN');
    people.operator = await user(org.farm, 'operator', 'OPERATOR');
    people.consultant = await user(org.studio, 'consultant', 'ADMIN');
    await prisma.tenant.update({
      where: { id: org.farm },
      data: { enabledFeatures: ['field_book'] },
    });
    const grant = async (operations: Array<'READ' | 'APPROVE'>) =>
      (
        await prisma.accessGrant.create({
          data: {
            grantorOrgId: org.farm,
            granteeType: 'USER',
            granteeUserId: people.consultant,
            scope: { types: ['sector:field_book'] },
            operations,
            validUntil: new Date(Date.now() + 60 * 86_400_000),
          },
        })
      ).id;
    grantApprove = await grant(['READ', 'APPROVE']);
    grantRead = await grant(['READ']);
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3035',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-field-book-4b',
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

  it('writes entries in review, incomplete or as drafts, and approves them', async () => {
    const made = await harvest('2026-03-02');
    expect(made.status).toBe(201);
    expect(reviewOf(made.body)).toMatchObject({ state: 'IN_REVIEW', by: null });
    const partial = await harvest('2026-03-03', { unit: undefined });
    expect(reviewOf(partial.body)).toMatchObject({
      state: 'INCOMPLETE',
      reasons: ['Quantità senza unità di misura'],
    });
    const draft = await call('POST', `${book}/records`, as('operator'), {
      kind: 'harvest',
      draft: true,
      data: { date: '2026-03-04', plot: 'x', crop: 'Vite' },
    });
    expect(reviewOf(draft.body).state).toBe('DRAFT');

    // The page says who reviews; an operator does not, until an administrator allows it.
    const page = await call('GET', `${book}/records`, as('operator'));
    expect(page.body.data.review).toEqual({
      canReview: false,
      canReopen: false,
      closedUntil: null,
    });
    const id = String(made.body.data.id);
    expect((await call('POST', `${book}/records/${id}/approve`, as('operator'), {})).status).toBe(
      403,
    );
    expect(
      (
        await call(
          'POST',
          `${book}/records/${String(partial.body.data.id)}/approve`,
          as('admin'),
          {},
        )
      ).body.error?.code,
    ).toBe('NOT_IN_REVIEW');

    // An author may approve their own entry; the approval is a version of the entry.
    const approved = await call('POST', `${book}/records/${id}/approve`, as('admin'), {
      note: 'Controllata sul campo',
      expectedVersion: 1,
    });
    expect(approved.status).toBe(200);
    expect(reviewOf(approved.body)).toMatchObject({
      state: 'APPROVED',
      by: `admin-${run}@pr4b.local`,
      note: 'Controllata sul campo',
    });
    expect(approved.body.data.version).toBe(2);
    const versions = await call('GET', `${book}/records/${id}/versions`, as('admin'));
    expect(versions.body.data.map((v) => v.action)).toEqual(['CREATED', 'APPROVED']);

    // A correction of an approved entry goes back to review, without the approval.
    const corrected = await call('PATCH', `${book}/records/${id}`, as('admin'), {
      data: { date: '2026-03-02', plot: `Vigna ${run}`, crop: 'Vite', quantity: 12, unit: 'q' },
      reason: 'Pesata corretta',
    });
    expect(reviewOf(corrected.body)).toMatchObject({ state: 'CORRECTED', by: null, note: null });

    // The filter of the register.
    const approvedList = await call('GET', `${book}/records?review=CORRECTED`, as('admin'));
    expect(approvedList.body.data.items).toHaveLength(1);
  });

  it('sends an entry back with a reason, and to review again from the draft', async () => {
    const made = await harvest('2026-04-01');
    const id = String(made.body.data.id);
    expect(
      (await call('POST', `${book}/records/${id}/send-back`, as('admin'), { reason: '' })).status,
    ).toBe(400);
    const back = await call('POST', `${book}/records/${id}/send-back`, as('admin'), {
      reason: 'Manca la parcella giusta',
    });
    expect(reviewOf(back.body)).toMatchObject({ state: 'DRAFT', note: 'Manca la parcella giusta' });
    const versions = await call('GET', `${book}/records/${id}/versions`, as('admin'));
    expect(versions.body.data.at(-1)).toMatchObject({
      action: 'RETURNED',
      reason: 'Manca la parcella giusta',
    });
    const sent = await call('POST', `${book}/records/${id}/submit`, as('admin'));
    expect(reviewOf(sent.body).state).toBe('IN_REVIEW');
    expect((await call('POST', `${book}/records/${id}/submit`, as('admin'))).body.error?.code).toBe(
      'NOT_DRAFT',
    );
  });

  it('lets an operator review once an administrator allows it', async () => {
    const granted = await call('POST', `/members/${people.operator}/permissions`, as('admin'), {
      permission: 'field_book.review',
      granted: true,
    });
    expect(granted.status).toBe(200);
    const made = await harvest('2026-04-02');
    const done = await call(
      'POST',
      `${book}/records/${String(made.body.data.id)}/approve`,
      as('operator'),
      {},
    );
    expect(done.body.error).toBeUndefined();
    expect(reviewOf(done.body).state).toBe('APPROVED');
    const page = await call('GET', `${book}/records`, as('operator'));
    expect(page.body.data.review).toMatchObject({ canReview: true, canReopen: false });
  });

  it('reviews through a delegation only with its APPROVE operation', async () => {
    const made = await harvest('2026-04-03');
    const id = String(made.body.data.id);
    const by = (grant: string) =>
      call(
        'POST',
        `/grants/${grant}/sector/field_book/records/${id}/approve`,
        as('consultant'),
        {},
      );
    expect((await by(grantRead)).status).toBe(403);
    const done = await by(grantApprove);
    expect(done.body.error).toBeUndefined();
    expect(done.status).toBe(200);
    expect(reviewOf(done.body).state).toBe('APPROVED');
  });

  it('closes a period once every entry is approved, and reopens it with a reason', async () => {
    const closures = `${book}/closures`;
    expect(
      (await call('POST', closures, as('admin'), { until: '2099-01-01' })).body.error?.message,
    ).toContain('non è ancora finito');
    const pending = await call('POST', closures, as('admin'), { until: '2026-03-31' });
    expect(pending.body.error?.code).toBe('PENDING_ENTRIES');

    // Every entry until then approved or voided.
    const list = await call('GET', `${book}/records?to=2026-03-31&limit=100`, as('admin'));
    let inside = '';
    for (const r of list.body.data.items as Array<Record<string, unknown>>) {
      const state = (r.review as Review).state;
      const url = `${book}/records/${String(r.id)}`;
      if (state === 'IN_REVIEW' || state === 'CORRECTED') {
        await call('POST', `${url}/approve`, as('admin'), {});
        inside = String(r.id);
      } else {
        await call('POST', `${url}/void`, as('admin'), { reason: 'Voce di prova' });
      }
    }
    const closed = await call('POST', closures, as('admin'), {
      until: '2026-03-31',
      note: 'Primo trimestre',
    });
    expect(closed.body.data).toEqual({ closedUntil: '2026-03-31' });
    expect(
      (await call('POST', closures, as('admin'), { until: '2026-03-15' })).body.error?.code,
    ).toBe('ALREADY_CLOSED');

    // Nothing of the closed period changes: new entries, corrections, voiding.
    expect((await harvest('2026-03-10')).body.error?.code).toBe('PERIOD_CLOSED');
    expect(inside).not.toBe('');
    expect(
      (
        await call('POST', `${book}/records/${inside}/void`, as('admin'), {
          reason: 'Prova',
        })
      ).body.error?.code,
    ).toBe('PERIOD_CLOSED');
    // An entry moved into the closed period is refused as well.
    const later = await harvest('2026-05-01');
    expect(
      (
        await call('PATCH', `${book}/records/${String(later.body.data.id)}`, as('admin'), {
          data: { date: '2026-03-20', plot: 'x', crop: 'Vite' },
          reason: 'Data sbagliata',
        })
      ).body.error?.code,
    ).toBe('PERIOD_CLOSED');

    // Reopening: an administrator, with a reason.
    const reopen = `${closures}/reopen`;
    expect((await call('POST', reopen, as('operator'), { reason: 'Errore' })).status).toBe(403);
    expect((await call('POST', reopen, as('admin'), { reason: '' })).status).toBe(400);
    const reopened = await call('POST', reopen, as('admin'), { reason: 'Errore nella raccolta' });
    expect(reopened.body.data).toEqual({ closedUntil: null });
    const history = await call('GET', closures, as('admin'));
    expect(history.body.data[0]).toMatchObject({
      closedUntil: '2026-03-31',
      note: 'Primo trimestre',
      closedBy: `admin-${run}@pr4b.local`,
      reopenReason: 'Errore nella raccolta',
    });
    const audit = await prisma.auditLog.findMany({
      where: { tenantId: org.farm, eventType: { startsWith: 'REGISTER_PERIOD_' } },
      select: { eventType: true },
    });
    expect(audit.map((a) => a.eventType).sort()).toEqual([
      'REGISTER_PERIOD_CLOSED',
      'REGISTER_PERIOD_REOPENED',
    ]);
  });

  it('records the exports with their SHA-256 and checks a file', async () => {
    const file = await call('GET', `${book}/records/export?format=csv`, as('admin'));
    expect(file.status).toBe(200);
    const sha = createHash('sha256').update(file.raw).digest('hex');
    const exports = await call('GET', `${book}/exports`, as('admin'));
    expect(exports.body.data[0]).toMatchObject({ format: 'csv', sha256: sha });
    expect(String(file.raw)).toContain('Stato');

    const check = (content: Buffer) =>
      call('POST', `${book}/exports/verify`, as('admin'), {
        fileName: 'registro.csv',
        contentBase64: content.toString('base64'),
      });
    const same = await check(file.raw);
    expect(same.body.data).toMatchObject({
      sha256: sha,
      match: { rows: exports.body.data[0].rows },
    });
    const changed = await check(Buffer.concat([file.raw, Buffer.from('x')]));
    expect(changed.body.data.match).toBeNull();
  });
});
