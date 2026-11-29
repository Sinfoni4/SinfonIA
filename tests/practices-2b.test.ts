/**
 * Fase 2B: practices in the words of the specification. A draft is opened later; a practice is
 * cancelled with a reason and kept; the priority orders the list; «in attesa dell'azienda» is
 * computed from the open requests. Comments are read by whoever reaches the practice, internal
 * notes only by staff and delegates; another company never reaches any of it. A comment is never
 * edited, only withdrawn, and its text never goes into the activity log.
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
import { parsePracticeCommand } from '../src/core/practice/practice.commands.js';
import {
  allowedNextStates,
  canCancel,
  practiceStateLabel,
} from '../src/core/workflow/state-machine.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import {
  formatPracticeCommandResult,
  stateText,
} from '../src/interface/telegram/practice.command.formatter.js';
import { getModule } from '../src/modules/registry.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe('states of a practice (Fase 2B)', () => {
  it('opens a draft and cancels only through the cancellation', () => {
    expect(allowedNextStates('DRAFT')).toEqual(['CREATED']);
    // A cancellation asks for a reason: it is never a plain transition.
    for (const state of ['DRAFT', 'CREATED', 'VALIDATED', 'SUBMITTED'] as const) {
      expect(allowedNextStates(state)).not.toContain('CANCELLED');
      expect(canCancel(state)).toBe(true);
    }
    for (const state of ['COMPLETED', 'FAILED', 'CANCELLED'] as const) {
      expect(canCancel(state)).toBe(false);
      expect(allowedNextStates(state)).toEqual([]);
    }
  });

  it('speaks the words of the specification', () => {
    expect(practiceStateLabel('DRAFT')).toBe('bozza');
    expect(practiceStateLabel('CREATED')).toBe('aperta');
    expect(practiceStateLabel('SUBMITTED')).toBe('in verifica (inviata)');
    expect(practiceStateLabel('CANCELLED')).toBe('annullata');
    expect(stateText({ status: 'SUBMITTED', waitingOnCompany: true })).toBe(
      "in verifica (inviata), in attesa dell'azienda",
    );
  });

  it('reads «annulla pratica» with its reason, and asks for one when missing', () => {
    expect(parsePracticeCommand('annulla pratica PAC 2026: domanda ritirata')).toEqual({
      type: 'CANCEL_PRACTICE',
      payload: { name: 'PAC 2026', reason: 'domanda ritirata' },
    });
    expect(parsePracticeCommand('annulla pratica Bando perché non ammessi')).toEqual({
      type: 'CANCEL_PRACTICE',
      payload: { name: 'Bando', reason: 'non ammessi' },
    });
    expect(parsePracticeCommand('annulla pratica Bando')).toEqual({
      type: 'CANCEL_PRACTICE',
      payload: { name: 'Bando', reason: null },
    });
    // «annulla» alone still answers a pending question, it is not a command.
    expect(parsePracticeCommand('annulla')).toBeNull();
  });

  it('offers the agricultural types with their checklists', () => {
    const kinds = getModule('agri').practiceTypes.map((t) => t.kind);
    expect(kinds).toEqual(['generic', 'agri', 'agri_cap', 'agri_grant', 'agri_cert']);
    const cap = getModule('agri').practiceTypes.find((t) => t.kind === 'agri_cap')!;
    expect(cap.expectedDocuments.filter((d) => d.required).map((d) => d.key)).toEqual([
      'farm_file',
      'identity',
      'land_titles',
    ]);
    // Only agriculture has them.
    expect(getModule('music').practiceTypes.map((t) => t.kind)).not.toContain('agri_cap');
  });
});

type Json = { data: Record<string, unknown>; error?: { code: string; message: string } };

describe.runIf(Boolean(DATABASE_URL))('practices of Fase 2B with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let service: PracticeApplicationService;
  const org = { farm: '', studio: '', other: '' };
  const people = { admin: '', operator: '', member: '', consultant: '', stranger: '' };
  const ids = { draft: '', mine: '', urgent: '', comment: '', note: '' };

  const as = (who: keyof typeof people) => {
    const orgOf = {
      admin: 'farm',
      operator: 'farm',
      member: 'farm',
      consultant: 'studio',
      stranger: 'other',
    } as const;
    const roleOf = {
      admin: 'ADMIN',
      operator: 'OPERATOR',
      member: 'MEMBER',
      consultant: 'ADMIN',
      stranger: 'ADMIN',
    } as const;
    return authHeaders(org[orgOf[who]], people[who], roleOf[who]);
  };
  const call = async (
    method: 'GET' | 'POST',
    url: string,
    headers: Record<string, string>,
    payload?: object,
  ) => {
    const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
    return { status: res.statusCode, body: res.json<Json>() };
  };
  const isoDay = (days: number) =>
    new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: `Azienda ${run}`, module: 'agri' })).id;
    org.studio = (await tenants.createTenant({ name: `Studio ${run}`, module: 'generic' })).id;
    org.other = (await tenants.createTenant({ name: `Altra ${run}`, module: 'agri' })).id;
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@pr2b.local`, role })).id;
    people.admin = await user(org.farm, 'admin', 'ADMIN');
    people.operator = await user(org.farm, 'operator', 'OPERATOR');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.consultant = await user(org.studio, 'studio', 'ADMIN');
    people.stranger = await user(org.other, 'stranger', 'ADMIN');
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3024',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-practices-2b',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      ...TEST_AUTH_ENV,
    });
    service = new PracticeApplicationService(prisma);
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

  it('saves a draft, counts it as opened only when opened', async () => {
    const res = await call('POST', '/practices', as('operator'), {
      name: `Bozza ${run}`,
      kind: 'agri_cap',
      fields: { campaignYear: 2026 },
      draft: true,
    });
    expect(res.status).toBe(201);
    ids.draft = res.body.data.id as string;
    expect(res.body.data).toMatchObject({ status: 'DRAFT', kind: 'agri_cap', priority: 'NORMAL' });
    const opened = () =>
      prisma.usageEvent.count({ where: { practiceId: ids.draft, kind: 'PRACTICE_OPENED' } });
    expect(await opened()).toBe(0);

    const detail = await call('GET', `/practices/${ids.draft}`, as('operator'));
    expect(detail.body.data.allowedTransitions).toEqual(['CREATED']);
    const open = await call('POST', `/practices/${ids.draft}/transition`, as('operator'), {
      nextState: 'CREATED',
    });
    expect(open.status).toBe(200);
    expect(await opened()).toBe(1);
  });

  it('refuses a cancellation as a plain transition', async () => {
    const res = await call('POST', `/practices/${ids.draft}/transition`, as('admin'), {
      nextState: 'CANCELLED',
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it('sets the priority and sorts the most urgent first', async () => {
    ids.urgent = (
      await call('POST', '/practices', as('admin'), { name: `Urgente ${run}`, kind: 'agri_grant' })
    ).body.data.id as string;
    // A member may not set it.
    ids.mine = (await call('POST', '/practices', as('member'), { name: `Mia ${run}` })).body.data
      .id as string;
    const denied = await call('POST', `/practices/${ids.mine}/priority`, as('member'), {
      priority: 'URGENT',
    });
    expect(denied.status).toBe(403);

    const set = await call('POST', `/practices/${ids.urgent}/priority`, as('operator'), {
      priority: 'URGENT',
    });
    expect(set.status).toBe(200);
    expect(set.body.data.priority).toBe('URGENT');
    const list = await call('GET', '/practices?sortBy=priority&sortOrder=desc', as('admin'));
    const items = list.body.data.items as Array<{ id: string; priority: string }>;
    expect(items[0]).toMatchObject({ id: ids.urgent, priority: 'URGENT' });
    const only = await call('GET', '/practices?priority=URGENT', as('admin'));
    expect((only.body.data.items as Array<{ id: string }>).map((p) => p.id)).toEqual([ids.urgent]);
    // The audit says from what to what, nothing else.
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: org.farm, eventType: 'PRACTICE_PRIORITY_CHANGED' },
    });
    expect(audit?.payload).toMatchObject({ practiceId: ids.urgent, from: 'NORMAL', to: 'URGENT' });
  });

  it("shows «in attesa dell'azienda» while a request is open", async () => {
    const before = await call('GET', `/practices/${ids.mine}`, as('member'));
    expect(before.body.data.waitingOnCompany).toBe(false);
    const asked = await call('POST', `/practices/${ids.mine}/document-requests`, as('operator'), {
      message: 'Serve la visura camerale',
    });
    expect(asked.status).toBe(201);
    const after = await call('GET', `/practices/${ids.mine}`, as('member'));
    expect(after.body.data.waitingOnCompany).toBe(true);
    const waiting = await call('GET', '/practices?waiting=true', as('admin'));
    expect((waiting.body.data.items as Array<{ id: string }>).map((p) => p.id)).toEqual([ids.mine]);
    // It ends by itself when the request is cancelled.
    await call(
      'POST',
      `/practices/${ids.mine}/document-requests/${asked.body.data.id as string}/cancel`,
      as('operator'),
    );
    const done = await call('GET', `/practices/${ids.mine}`, as('member'));
    expect(done.body.data.waitingOnCompany).toBe(false);
  });

  it('keeps comments to whoever reaches the practice, notes to staff', async () => {
    const comment = await call('POST', `/practices/${ids.mine}/comments`, as('member'), {
      body: 'Ho chiesto la visura al commercialista',
    });
    expect(comment.status).toBe(201);
    ids.comment = comment.body.data.id as string;
    // A member writes no internal note.
    const noNote = await call('POST', `/practices/${ids.mine}/comments`, as('member'), {
      body: 'Nota',
      internal: true,
    });
    expect(noNote.status).toBe(403);
    const note = await call('POST', `/practices/${ids.mine}/comments`, as('operator'), {
      body: 'Sollecitare a fine mese',
      internal: true,
    });
    expect(note.status).toBe(201);
    ids.note = note.body.data.id as string;

    const forMember = await call('GET', `/practices/${ids.mine}/comments`, as('member'));
    expect((forMember.body.data as unknown as Array<{ id: string }>).map((c) => c.id)).toEqual([
      ids.comment,
    ]);
    const forStaff = await call('GET', `/practices/${ids.mine}/comments`, as('admin'));
    expect(forStaff.body.data as unknown as Array<{ id: string; internal: boolean }>).toEqual([
      expect.objectContaining({ id: ids.comment, internal: false }),
      expect.objectContaining({ id: ids.note, internal: true }),
    ]);
    // A member does not reach the practices of others, nor their comments.
    const others = await call('GET', `/practices/${ids.urgent}/comments`, as('member'));
    expect(others.status).toBe(404);
    const write = await call('POST', `/practices/${ids.urgent}/comments`, as('member'), {
      body: 'x',
    });
    expect(write.status).toBe(404);
    // The text never goes into the activity log.
    const audit = await prisma.auditLog.findMany({
      where: {
        tenantId: org.farm,
        eventType: { in: ['PRACTICE_COMMENT_ADDED', 'PRACTICE_NOTE_ADDED'] },
      },
    });
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit.map((a) => a.payload))).not.toContain('visura');
  });

  it('withdraws a comment, never edits it', async () => {
    // Only its author among the members; the text is no longer shown.
    const byOperator = await call(
      'POST',
      `/practices/${ids.mine}/comments/${ids.note}/withdraw`,
      as('member'),
    );
    expect(byOperator.status).toBe(404);
    const res = await call(
      'POST',
      `/practices/${ids.mine}/comments/${ids.comment}/withdraw`,
      as('member'),
    );
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: ids.comment, body: null });
    const again = await call(
      'POST',
      `/practices/${ids.mine}/comments/${ids.comment}/withdraw`,
      as('member'),
    );
    expect(again.status).toBe(400);
    expect(again.body.error?.code).toBe('COMMENT_WITHDRAWN');
    const row = await prisma.practiceComment.findUnique({ where: { id: ids.comment } });
    expect(row?.body).toBe('Ho chiesto la visura al commercialista');
    expect(row?.withdrawnBy).toBe(people.member);
  });

  it('never lets another company reach the comments, even with the ids', async () => {
    const read = await call('GET', `/practices/${ids.mine}/comments`, as('stranger'));
    expect(read.status).toBe(404);
    const write = await call('POST', `/practices/${ids.mine}/comments`, as('stranger'), {
      body: 'intrusione',
    });
    expect(write.status).toBe(404);
    const cancel = await call('POST', `/practices/${ids.mine}/cancel`, as('stranger'), {
      reason: 'intrusione',
    });
    expect(cancel.status).toBe(404);
  });

  it('cancels with a reason, keeps the practice and tells its owner', async () => {
    const noReason = await call('POST', `/practices/${ids.mine}/cancel`, as('operator'), {
      reason: '',
    });
    expect(noReason.status).toBe(400);
    const member = await call('POST', `/practices/${ids.mine}/cancel`, as('member'), {
      reason: 'Non serve più',
    });
    expect(member.status).toBe(403);
    const res = await call('POST', `/practices/${ids.mine}/cancel`, as('operator'), {
      reason: 'Domanda ritirata dall’azienda',
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'Domanda ritirata dall’azienda',
    });
    const detail = await call('GET', `/practices/${ids.mine}`, as('member'));
    expect(detail.body.data).toMatchObject({ status: 'CANCELLED', allowedTransitions: [] });
    // The owner hears it in chat; the reason stays on the practice, not in the activity log.
    const notice = await prisma.outboxMessage.findFirst({
      where: { tenantId: org.farm, eventType: 'PRACTICE_STATUS_CHANGED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(notice?.payload).toMatchObject({ practiceId: ids.mine, to: 'CANCELLED' });
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: org.farm, eventType: 'PRACTICE_STATE_CHANGED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(JSON.stringify(audit?.payload)).not.toContain('ritirata');
    // Closed: no second cancellation.
    const again = await call('POST', `/practices/${ids.mine}/cancel`, as('operator'), {
      reason: 'di nuovo',
    });
    expect(again.status).toBeGreaterThanOrEqual(400);
    expect(again.status).toBeLessThan(500);
  });

  it('exports state and priority in the words of the specification', async () => {
    const res = await call('POST', '/practices/export', as('admin'), { filter: { type: 'all' } });
    const csv = res.body.data.csv as string;
    expect(csv.split('\n')[0]).toBe('Nome,Data Creazione,Stato,Priorità');
    expect(csv).toContain(`Urgente ${run}`);
    expect(csv).toMatch(new RegExp(`"Urgente ${run}","[^"]+","aperta","urgente"`));
    expect(csv).toMatch(new RegExp(`"Mia ${run}","[^"]+","annullata","normale"`));
  });

  it('cancels from the chat only after «sì», with its reason', async () => {
    const id = (await call('POST', '/practices', as('admin'), { name: `Chat ${run}` })).body.data
      .id as string;
    const actor = {
      tenantId: org.farm,
      userId: people.admin,
      role: 'ADMIN' as const,
      customPermissions: null,
      disabledFeatures: [],
    };
    const ask = await service.executeCommand(
      { type: 'CANCEL_PRACTICE', payload: { name: `Chat ${run}`, reason: null } },
      actor,
    );
    expect(ask.type).toBe('cancel_needs_reason');
    expect(formatPracticeCommandResult(ask)).toContain(`annulla pratica Chat ${run}: motivo`);
    const confirm = await service.executeCommand(
      { type: 'CANCEL_PRACTICE', payload: { name: `Chat ${run}`, reason: 'Doppione' } },
      actor,
    );
    expect(confirm.type).toBe('confirm_cancel');
    expect((await prisma.practice.findUnique({ where: { id } }))?.status).toBe('CREATED');
    const done = await service.executeCommand(
      { type: 'CONFIRM_CANCEL', payload: { practiceId: id, reason: 'Doppione' } },
      actor,
    );
    expect(done.type).toBe('cancelled');
    expect(await prisma.practice.findUnique({ where: { id } })).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'Doppione',
    });
    // A member may not cancel from the chat either.
    await expect(
      service.executeCommand(
        { type: 'CANCEL_PRACTICE', payload: { name: `Chat ${run}`, reason: 'x y z' } },
        { ...actor, userId: people.member, role: 'MEMBER' },
      ),
    ).rejects.toThrow();
  });

  it('lets a delegate read and write comments and notes, recorded as delegated', async () => {
    const issued = await call('POST', '/grants', as('admin'), {
      grantee: { email: `studio-${run}@pr2b.local` },
      operations: ['READ', 'UPDATE'],
      validUntil: isoDay(30),
    });
    expect(issued.status).toBe(201);
    const grantId = issued.body.data.id as string;
    const base = `/grants/${grantId}/practices/${ids.urgent}/comments`;
    const note = await call('POST', base, as('consultant'), {
      body: 'Verificare i preventivi',
      internal: true,
    });
    expect(note.status).toBe(201);
    expect(note.body.data).toMatchObject({ internal: true, delegated: true, mine: true });
    const staff = await call('POST', `/practices/${ids.urgent}/comments`, as('admin'), {
      body: 'Preventivi in arrivo',
    });
    expect(staff.status).toBe(201);
    const list = await call('GET', base, as('consultant'));
    const items = list.body.data as unknown as Array<{ author: unknown; mine: boolean }>;
    expect(items).toHaveLength(2);
    // The delegate does not see who of the company wrote.
    expect(items.find((c) => !c.mine)?.author).toBeNull();
    const used = await prisma.auditLog.findFirst({
      where: { tenantId: org.farm, eventType: 'DELEGATED_ACCESS' },
      orderBy: { createdAt: 'desc' },
    });
    expect(used?.payload).toMatchObject({ grantId, action: 'comments' });
  });
});
