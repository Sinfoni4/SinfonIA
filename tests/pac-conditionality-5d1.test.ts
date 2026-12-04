/**
 * Fase 5D-1 (PAC-09): what a rule is about (conditionality, eco-schemes…), the questions the
 * company answers (a declaration, never a proof: an answer missing leaves the rule «da
 * verificare»), and the critical evidence without which a campaign cannot be «pronta».
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { blockersOf, describeBlockers } from '../src/core/pac/pac-blockers.js';
import { createPlatformIntervention } from '../src/core/pac/pac-interventions.js';
import {
  answerFacts,
  applyAnswers,
  evaluateRule,
  parseCondition,
  parseQuestions,
  shownQuestions,
  type PacQuestion,
  type RuleContent,
} from '../src/core/pac/pac-rule-engine.js';
import {
  changeRuleState,
  createRule,
  getRule,
  newVersion,
  updateDraft,
} from '../src/core/pac/pac-rules.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

const QUESTIONS = [
  { id: 'q1', text: 'L’interfila è inerbita?', type: 'boolean' },
  {
    id: 'q2',
    text: 'Per quanti mesi?',
    type: 'number',
    unit: 'mesi',
    showIf: { question: 'q1', equals: true },
  },
  {
    id: 'q3',
    text: 'Come si gestisce l’erba?',
    type: 'choice',
    options: ['Sfalcio', 'Trinciatura'],
  },
];

describe('questions of a CAP rule (Fase 5D-1)', () => {
  it('checks the questions: codes, kinds, answers allowed, «solo se» on an earlier one', () => {
    const qs = parseQuestions(QUESTIONS);
    expect(qs.map((q) => q.id)).toEqual(['q1', 'q2', 'q3']);
    expect(qs[1]).toMatchObject({ unit: 'mesi', showIf: { question: 'q1', equals: true } });
    expect(qs[0].unit).toBeNull();
    expect(parseQuestions(undefined)).toEqual([]);
    expect(() => parseQuestions([{ id: 'x1', text: 'A', type: 'boolean' }])).toThrow(/q1 a q10/);
    expect(() =>
      parseQuestions([
        { id: 'q1', text: 'A', type: 'boolean' },
        { id: 'q1', text: 'B', type: 'boolean' },
      ]),
    ).toThrow(/stesso codice/);
    expect(() =>
      parseQuestions([{ id: 'q1', text: 'A', type: 'choice', options: ['solo una'] }]),
    ).toThrow(/da 2 a 20/);
    expect(() =>
      parseQuestions([
        { id: 'q1', text: 'A', type: 'boolean', showIf: { question: 'q2', equals: true } },
        { id: 'q2', text: 'B', type: 'boolean' },
      ]),
    ).toThrow(/viene prima/);
    expect(() =>
      parseQuestions([
        { id: 'q1', text: 'A', type: 'boolean' },
        { id: 'q2', text: 'B', type: 'boolean', showIf: { question: 'q1', equals: 'sì' } },
      ]),
    ).toThrow(/Risposta non valida/);
    expect(() =>
      parseQuestions(Array.from({ length: 11 }, (_, i) => ({ id: `q${i + 1}`, text: 'A' }))),
    ).toThrow(/Al massimo 10/);
  });

  it('lets the conditions read the answers of the questions of the same version only', () => {
    const qs = parseQuestions(QUESTIONS);
    expect(parseCondition({ fact: 'answer.q1', op: 'is', value: true }, qs)).toEqual({
      fact: 'answer.q1',
      op: 'is',
      value: true,
    });
    expect(() => parseCondition({ fact: 'answer.q1', op: 'is', value: true })).toThrow(
      /Dato sconosciuto/,
    );
    expect(() => parseCondition({ fact: 'answer.q3', op: 'eq', value: 'Aratura' }, qs)).toThrow(
      /Valore non valido/,
    );
  });

  it('leaves a rule «da verificare» until the company answers, and only counts questions asked', () => {
    const questions = parseQuestions(QUESTIONS);
    const rule: RuleContent = {
      validFrom: null,
      validTo: null,
      fromYear: null,
      toYear: null,
      territory: [],
      interventionCodes: [],
      conditions: { all: [{ fact: 'answer.q1', op: 'is', value: true }] },
      exceptions: [],
      certainty: 'CONFIRMED',
      questions,
    };
    const none = evaluateRule(rule, answerFacts(questions, {}), '2027-03-01');
    expect(none.outcome).toBe('TO_VERIFY');
    expect(none.missing).toEqual(['Risposta a «L’interfila è inerbita?»']);
    expect(none.reasons.at(-1)?.text).toContain('Risposta a «L’interfila è inerbita?» è sì');
    expect(evaluateRule(rule, answerFacts(questions, { q1: true }), '2027-03-01').outcome).toBe(
      'APPLIES',
    );
    expect(evaluateRule(rule, answerFacts(questions, { q1: false }), '2027-03-01').outcome).toBe(
      'NOT_APPLICABLE',
    );

    // q2 is asked only when q1 is «sì»: kept but not counted otherwise; a wrong value is not counted.
    expect(answerFacts(questions, { q1: false, q2: 6 })).toEqual({ 'answer.q1': false });
    expect(answerFacts(questions, { q1: true, q2: 6 })).toEqual({
      'answer.q1': true,
      'answer.q2': 6,
    });
    expect(answerFacts(questions, { q1: 'sì', q3: 'Aratura' })).toEqual({});
    expect(answerFacts(questions, null)).toEqual({});
    expect([...shownQuestions(questions, { q1: true })]).toEqual(['q1', 'q2', 'q3']);
    expect([...shownQuestions(questions, {})]).toEqual(['q1', 'q3']);
  });

  it('checks the answers of a person; null takes one back', () => {
    const questions = parseQuestions(QUESTIONS);
    expect(applyAnswers(questions, { q1: true }, { q2: 4, q3: 'Sfalcio' })).toEqual({
      q1: true,
      q2: 4,
      q3: 'Sfalcio',
    });
    expect(applyAnswers(questions, { q1: true, q2: 4 }, { q2: null })).toEqual({ q1: true });
    expect(() => applyAnswers(questions, {}, { q9: true })).toThrow(/sconosciuta/);
    expect(() => applyAnswers(questions, {}, { q1: 'forse' })).toThrow(/Risposta non valida/);
    expect(() => applyAnswers(questions, {}, { q2: Number.NaN })).toThrow(/Risposta non valida/);
  });

  it('blocks «pronta» on a critical evidence without a verified document, except «non pertinente»', () => {
    const item = (over: object) => ({
      id: randomUUID(),
      outcome: 'APPLIES' as const,
      decision: null,
      status: 'TO_DO' as const,
      removedAt: null,
      rule: { code: 'ECO-B' },
      ruleVersion: { title: 'Inerbimento', criticalEvidence: ['Registro'] },
      evidence: [] as Array<{
        evidence: string;
        document: { verification: string; archivedAt: Date | null };
      }>,
      ...over,
    });
    const doc = (verification: string, archivedAt: Date | null = null) => ({
      evidence: 'Registro',
      document: { verification, archivedAt },
    });
    expect(blockersOf([item({})])).toHaveLength(1);
    expect(blockersOf([item({ outcome: 'TO_VERIFY' })])).toHaveLength(1);
    expect(blockersOf([item({ evidence: [doc('TO_REVIEW')] })])).toHaveLength(1);
    expect(blockersOf([item({ evidence: [doc('VERIFIED', new Date())] })])).toHaveLength(1);
    expect(blockersOf([item({ evidence: [doc('VERIFIED')] })])).toEqual([]);
    expect(blockersOf([item({ status: 'NOT_RELEVANT' })])).toEqual([]);
    expect(blockersOf([item({ outcome: 'NOT_APPLICABLE' })])).toEqual([]);
    expect(blockersOf([item({ outcome: 'TO_VERIFY', decision: 'NOT_APPLICABLE' })])).toEqual([]);
    expect(blockersOf([item({ removedAt: new Date() })])).toEqual([]);
    expect(describeBlockers(blockersOf([item({})]))).toContain('ECO-B («Registro»)');
  });
});

type Json = {
  data: Record<string, unknown> & Array<Record<string, unknown>>;
  error?: { code: string; message: string };
};

type Item = {
  id: string;
  ruleCode: string;
  outcome: string;
  effective: string;
  status: string;
  scope: string;
  scopeLabel: string;
  reference: string | null;
  missing: string[];
  change: { kind: string } | null;
  questions: Array<PacQuestion & { shown: boolean; answer: unknown; answerText: string | null }>;
  evidence: Array<{ label: string; critical: boolean; state: string }>;
};

describe.runIf(Boolean(DATABASE_URL))(
  'conditionality and eco-schemes of Fase 5D-1 with PostgreSQL',
  () => {
    const run = randomUUID().slice(0, 8).toUpperCase();
    const YEAR = 2028;
    const CODE = `D1-ECO-${run}`;
    const INTERVENTION = `ECO-D1-${run}`;
    let prisma: PrismaClient;
    let app: ReturnType<typeof buildServer>;
    const org = { farm: '', studio: '' };
    const people = { admin: '', member: '', consultant: '', author: '', validator: '' };
    const grants = { read: '', write: '' };
    let ruleId = '';
    let versionId = '';
    let interventionId = '';
    let campaign = '';
    let register = '';

    const as = (who: 'admin' | 'member' | 'consultant') => {
      const of = {
        admin: ['farm', 'ADMIN'],
        member: ['farm', 'MEMBER'],
        consultant: ['studio', 'ADMIN'],
      } as const;
      const [o, role] = of[who];
      return authHeaders(org[o], people[who], role);
    };
    const call = async (
      method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
      url: string,
      headers: Record<string, string>,
      payload?: object,
    ) => {
      const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json<Json>() };
    };
    const checklist = async () => {
      const res = await call('GET', `/pac/campaigns/${campaign}/checklist`, as('admin'));
      expect(res.status).toBe(200);
      const item = (res.body.data.items as Item[]).find((i) => i.ruleCode === CODE)!;
      const blocking = (
        res.body.data.blocking as Array<{ ruleCode: string; evidence: string[] }>
      ).filter((b) => b.ruleCode === CODE);
      return { item, blocking };
    };
    const state = (to: string, reason?: string) =>
      call('POST', `/pac/campaigns/${campaign}/state`, as('admin'), {
        to,
        ...(reason ? { reason } : {}),
      });

    beforeAll(async () => {
      prisma = createPrismaClient(DATABASE_URL!);
      await prisma.$connect();
      const tenants = new TenantRepository(prisma);
      const users = new UserRepository(prisma);
      org.farm = (await tenants.createTenant({ name: `Azienda 5D ${run}`, module: 'agri' })).id;
      org.studio = (await tenants.createTenant({ name: `CAA 5D ${run}`, module: 'generic' })).id;
      const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER') =>
        (await users.createUser(orgId, { email: `${name}-${run}@pac5d.local`, role })).id;
      people.admin = await user(org.farm, 'admin', 'ADMIN');
      people.member = await user(org.farm, 'member', 'MEMBER');
      people.consultant = await user(org.studio, 'consultant', 'ADMIN');
      people.author = await user(org.studio, 'author', 'ADMIN');
      people.validator = await user(org.studio, 'validator', 'ADMIN');
      await prisma.tenant.update({
        where: { id: org.farm },
        data: { enabledFeatures: ['land', 'pac_campaign'] },
      });
      register = (
        await prisma.companyDocument.create({
          data: {
            orgId: org.farm,
            title: `Registro inerbimento ${run} (dato dimostrativo)`,
            category: 'identity',
            source: 'dashboard',
          },
        })
      ).id;
      const until = new Date(Date.now() + 60 * 86_400_000);
      const grant = async (operations: Array<'READ' | 'UPDATE'>) =>
        (
          await prisma.accessGrant.create({
            data: {
              grantorOrgId: org.farm,
              granteeType: 'USER',
              granteeUserId: people.consultant,
              scope: { types: ['pac', 'documents'] },
              operations,
              validUntil: until,
            },
          })
        ).id;
      grants.read = await grant(['READ']);
      grants.write = await grant(['READ', 'UPDATE']);
      interventionId = (
        await createPlatformIntervention(
          prisma,
          { userId: people.author },
          {
            code: INTERVENTION,
            name: 'Ecoschema inerbimento (dato dimostrativo)',
            type: 'ECOSCHEME',
          },
        )
      ).id;

      const cfg = loadConfig({
        NODE_ENV: 'test',
        PORT: '3030',
        DATABASE_URL: DATABASE_URL!,
        SERVICE_NAME: 'sinfonia-pac-5d',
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
      // The rule leaves the published ones, so it never weighs on other campaigns of the test DB.
      if (ruleId) {
        const published = await prisma.pacRuleVersion.findMany({
          where: { ruleId, state: 'PUBLISHED' },
        });
        for (const v of published) {
          await changeRuleState(prisma, { userId: people.validator }, v.id, {
            to: 'RETIRED',
            reason: 'fine del test',
          });
        }
      }
      await app?.close();
      await prisma?.$disconnect();
    });

    it('keeps scope, reference, questions and critical evidence in a version, locked outside a draft', async () => {
      const content = {
        title: 'Inerbimento dell’interfila (dato dimostrativo)',
        scope: 'ECOSCHEME' as const,
        reference: 'ECO-2',
        interventionCodes: [INTERVENTION],
        questions: QUESTIONS,
        conditions: { fact: 'answer.q1', op: 'is', value: true },
        evidence: ['Registro dell’inerbimento', 'Foto dell’interfila'],
        criticalEvidence: ['Registro dell’inerbimento'],
        certainty: 'CONFIRMED' as const,
        sources: [{ reference: `DM di prova ${run} (dato dimostrativo)` }],
      };
      await expect(
        createRule(
          prisma,
          { userId: people.author },
          {
            ...content,
            code: `${CODE}-X`,
            criticalEvidence: ['Non richiesta'],
          },
        ),
      ).rejects.toThrow(/evidenza critica/);
      const created = await createRule(
        prisma,
        { userId: people.author },
        { ...content, code: CODE },
      );
      ruleId = created.id;
      versionId = created.versionId;
      const detail = await getRule(prisma, { userId: people.author }, ruleId);
      expect(detail.versions[0]).toMatchObject({
        scope: 'ECOSCHEME',
        scopeLabel: 'Ecoschema',
        reference: 'ECO-2',
        criticalEvidence: ['Registro dell’inerbimento'],
        conditionsText: 'Risposta a «L’interfila è inerbita?» è sì',
      });
      expect(detail.versions[0].questions.map((q) => q.id)).toEqual(['q1', 'q2', 'q3']);
      // The database refuses a critical evidence that is not asked.
      await expect(
        prisma.pacRuleVersion.update({
          where: { id: versionId },
          data: { criticalEvidence: ['Altro'] },
        }),
      ).rejects.toThrow();

      await changeRuleState(prisma, { userId: people.author }, versionId, { to: 'IN_REVIEW' });
      await expect(
        prisma.pacRuleVersion.update({
          where: { id: versionId },
          data: { scope: 'CONDITIONALITY' },
        }),
      ).rejects.toThrow(/outside a draft/);
      await expect(
        prisma.pacRuleVersion.update({ where: { id: versionId }, data: { questions: [] } }),
      ).rejects.toThrow(/outside a draft/);
      await changeRuleState(prisma, { userId: people.validator }, versionId, { to: 'PUBLISHED' });

      // A new version copies all of it.
      const next = await newVersion(prisma, { userId: people.author }, ruleId);
      const copy = await prisma.pacRuleVersion.findUniqueOrThrow({ where: { id: next.id } });
      expect(copy).toMatchObject({
        scope: 'ECOSCHEME',
        reference: 'ECO-2',
        criticalEvidence: ['Registro dell’inerbimento'],
      });
      expect(copy.questions).toEqual(detail.versions[0].questions);
      await updateDraft(prisma, next.id, { title: 'Bozza da buttare' });
      await prisma.pacRuleVersion.delete({ where: { id: next.id } });
    });

    it('asks the questions in the checklist, and the answers decide whether the rule applies', async () => {
      const created = await call('POST', '/pac/campaigns', as('admin'), { year: YEAR });
      expect(created.status).toBe(201);
      campaign = created.body.data.id as string;
      expect(
        (
          await call('POST', `/pac/campaigns/${campaign}/interventions`, as('admin'), {
            interventionId,
            status: 'REQUESTED',
          })
        ).status,
      ).toBe(201);

      let { item, blocking } = await checklist();
      expect(item).toMatchObject({
        outcome: 'TO_VERIFY',
        scope: 'ECOSCHEME',
        scopeLabel: 'Ecoschema',
        reference: 'ECO-2',
        missing: ['Risposta a «L’interfila è inerbita?»'],
      });
      expect(item.questions.map((q) => [q.id, q.shown, q.answer])).toEqual([
        ['q1', true, null],
        ['q2', false, null],
        ['q3', true, null],
      ]);
      expect(item.evidence.map((e) => [e.label, e.critical])).toEqual([
        ['Registro dell’inerbimento', true],
        ['Foto dell’interfila', false],
      ]);
      // «Da verificare» blocks too: nothing says the rule does not apply.
      expect(blocking).toEqual([
        expect.objectContaining({ ruleCode: CODE, evidence: ['Registro dell’inerbimento'] }),
      ]);

      const answer = (headers: Record<string, string>, answers: object, base = '/pac') =>
        call('POST', `${base}/checklist-items/${item.id}/answers`, headers, { answers });
      expect((await answer(as('member'), { q1: true })).status).toBe(403);
      expect(
        (await answer(as('consultant'), { q1: true }, `/grants/${grants.read}/pac`)).status,
      ).toBe(403);
      expect((await answer(as('admin'), { q1: 'forse' })).status).toBe(400);
      expect((await answer(as('admin'), { q9: true })).status).toBe(400);

      expect((await answer(as('admin'), { q1: true, q2: 8 })).status).toBe(200);
      ({ item } = await checklist());
      expect(item).toMatchObject({ outcome: 'APPLIES', missing: [], change: null });
      expect(item.questions.find((q) => q.id === 'q2')).toMatchObject({
        shown: true,
        answer: 8,
        answerText: '8 mesi',
      });

      // A delegate with «aggiornare» answers too; «no» makes the rule not apply.
      expect(
        (await answer(as('consultant'), { q1: false }, `/grants/${grants.write}/pac`)).status,
      ).toBe(200);
      ({ item, blocking } = await checklist());
      expect(item.outcome).toBe('NOT_APPLICABLE');
      expect(item.questions.find((q) => q.id === 'q2')).toMatchObject({ shown: false, answer: 8 });
      expect(blocking).toEqual([]);

      const events = await prisma.pacChecklistEvent.findMany({
        where: { campaignId: campaign, kind: 'ANSWERED' },
        orderBy: { createdAt: 'asc' },
      });
      expect(events.map((e) => [e.reason, e.fromValue, e.toValue, e.byDelegation])).toEqual([
        ['L’interfila è inerbita?', null, 'sì', false],
        ['Per quanti mesi?', null, '8 mesi', false],
        ['L’interfila è inerbita?', 'sì', 'no', true],
      ]);
      const changed = await prisma.pacChecklistEvent.findFirst({
        where: { campaignId: campaign, kind: 'CHANGED', reason: { contains: 'risposte' } },
      });
      expect(changed).not.toBeNull();
      const audit = await prisma.auditLog.count({
        where: { tenantId: org.farm, eventType: 'PAC_CHECKLIST_ANSWERED' },
      });
      expect(audit).toBe(3);
      expect((await answer(as('admin'), { q1: true })).status).toBe(200);
    });

    it('keeps the campaign from «pronta» until the critical evidence has a verified document', async () => {
      expect((await state('COLLECTING')).status).toBe(200);
      expect((await state('CHECKING')).status).toBe(200);
      const blocked = await state('READY');
      expect(blocked.status).toBe(409);
      expect(blocked.body.error?.code).toBe('PAC_CRITICAL_EVIDENCE');
      expect(blocked.body.error?.message).toContain(CODE);

      const { item } = await checklist();
      const link = await call('POST', `/pac/checklist-items/${item.id}/evidence`, as('admin'), {
        evidence: 'Registro dell’inerbimento',
        documentId: register,
      });
      expect(link.status).toBe(201);
      // A document still to be verified is not enough.
      expect((await state('READY')).status).toBe(409);
      await prisma.companyDocument.update({
        where: { id: register },
        data: { verification: 'VERIFIED' },
      });
      expect((await checklist()).blocking).toEqual([]);
      expect((await state('READY')).status).toBe(200);
      expect((await state('CHECKING', 'manca una foto')).status).toBe(200);

      // The document archived: blocked again, until the item is «non pertinente» with its reason.
      await prisma.companyDocument.update({
        where: { id: register },
        data: { archivedAt: new Date() },
      });
      expect((await state('READY')).status).toBe(409);
      expect(
        (
          await call('POST', `/pac/checklist-items/${item.id}/status`, as('admin'), {
            status: 'NOT_RELEVANT',
            reason: 'l’ecoschema non è richiesto quest’anno (dato dimostrativo)',
          })
        ).status,
      ).toBe(200);
      expect((await state('READY')).status).toBe(200);
    });
  },
);
