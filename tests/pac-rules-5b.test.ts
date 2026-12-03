/**
 * Fase 5B (PAC-05, WF-E): the rules of the CAP. Deterministic conditions with three values (a
 * missing fact is «da verificare», never «non applicabile»); versions written by one person and
 * published by another; a version sent to review never changes; the sample cases are tried before
 * publishing; going back is a new version reviewed like the others.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { createPlatformIntervention } from '../src/core/pac/pac-interventions.js';
import {
  describeCondition,
  evalCondition,
  evaluateRule,
  parseCondition,
  parseFacts,
  PacRuleError,
  type RuleContent,
} from '../src/core/pac/pac-rule-engine.js';
import {
  changeRuleState,
  createCase,
  createRule,
  deleteDraft,
  getRule,
  listRules,
  newVersion,
  simulateVersion,
  updateDraft,
} from '../src/core/pac/pac-rules.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { AGRI_PROFILE } from '../src/modules/agri-profile.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

const BASE: RuleContent = {
  validFrom: null,
  validTo: null,
  fromYear: null,
  toYear: null,
  territory: [],
  interventionCodes: [],
  conditions: null,
  exceptions: [],
  certainty: 'CONFIRMED',
};

describe('conditions of the CAP rules (Fase 5B)', () => {
  const vine = { fact: 'profile.activities', op: 'has', value: 'vineyard_winery' } as const;
  const big = { fact: 'land.area', op: 'gte', value: 10 } as const;

  it('uses three values: a missing fact is unknown, not false', () => {
    expect(evalCondition(vine, { 'profile.activities': ['vineyard_winery'] })).toBe(true);
    expect(evalCondition(vine, { 'profile.activities': ['crops'] })).toBe(false);
    expect(evalCondition(vine, {})).toBeNull();
    // «tutte»: one false wins over unknown; «almeno una»: one true wins over unknown.
    expect(evalCondition({ all: [vine, big] }, { 'land.area': 5 })).toBe(false);
    expect(evalCondition({ all: [vine, big] }, { 'land.area': 12 })).toBeNull();
    expect(evalCondition({ any: [vine, big] }, { 'land.area': 12 })).toBe(true);
    expect(evalCondition({ any: [vine, big] }, { 'land.area': 5 })).toBeNull();
    expect(evalCondition({ not: vine }, {})).toBeNull();
    expect(evalCondition({ fact: 'land.area', op: 'known' }, {})).toBe(false);
  });

  it('refuses unknown facts, wrong operations and wrong values', () => {
    expect(() => parseCondition({ fact: 'tax.income', op: 'gte', value: 1 })).toThrow(PacRuleError);
    expect(() => parseCondition({ fact: 'land.area', op: 'has', value: 1 })).toThrow(/Operazione/);
    expect(() => parseCondition({ fact: 'land.area', op: 'gte', value: '10' })).toThrow(/Valore/);
    expect(() => parseCondition({ fact: 'company.region', op: 'eq', value: 'atlantide' })).toThrow(
      /Valore/,
    );
    expect(() => parseCondition({ all: [] })).toThrow(/almeno una/);
    let deep: object = big;
    for (let i = 0; i < 8; i += 1) deep = { not: deep };
    expect(() => parseCondition(deep)).toThrow(/annidata/);
    expect(() => parseFacts({ 'land.area': 'tanto' })).toThrow(PacRuleError);
    // Codes of interventions are kept in capitals.
    expect(parseFacts({ 'campaign.interventions': ['eco-4', 'ECO-4'] })).toEqual({
      'campaign.interventions': ['ECO-4'],
    });
  });

  it('reads the facts of the profile from its questionnaire, the region apart', () => {
    const node = parseCondition({
      fact: 'profile.brewery.regime',
      op: 'eq',
      value: 'agricultural',
    });
    expect(describeCondition(node)).toBe('Birrificio: Regime è «Birrificio agricolo»');
    expect(AGRI_PROFILE.common.some((f) => f.key === 'region')).toBe(true);
    expect(() => parseCondition({ fact: 'profile.common.region', op: 'known' })).toThrow(
      /sconosciuto/,
    );
  });

  it('says «da verificare» when a fact is missing, never «non applicabile»', () => {
    const rule: RuleContent = { ...BASE, territory: ['friuli_venezia_giulia'], conditions: vine };
    expect(evaluateRule(rule, {}, '2027-03-01')).toMatchObject({
      outcome: 'TO_VERIFY',
      missing: ['Regione della sede', 'Attività dell’azienda'],
    });
    expect(
      evaluateRule(
        rule,
        { 'company.region': 'veneto', 'profile.activities': ['vineyard_winery'] },
        '2027-03-01',
      ).outcome,
    ).toBe('NOT_APPLICABLE');
    expect(
      evaluateRule(
        rule,
        { 'company.region': 'friuli_venezia_giulia', 'profile.activities': ['vineyard_winery'] },
        '2027-03-01',
      ).outcome,
    ).toBe('APPLIES');
    // A rule not confirmed never says «si applica».
    expect(
      evaluateRule(
        { ...rule, certainty: 'PROBABLE' },
        { 'company.region': 'friuli_venezia_giulia', 'profile.activities': ['vineyard_winery'] },
        '2027-03-01',
      ).outcome,
    ).toBe('TO_VERIFY');
  });

  it('handles exceptions, campaigns and a validity that ends in the middle of the year', () => {
    const rule: RuleContent = {
      ...BASE,
      fromYear: 2023,
      toYear: 2027,
      validTo: '2027-06-30',
      interventionCodes: ['ECO-4'],
      exceptions: [
        { label: 'Aziende sotto i 2 ettari', when: { fact: 'land.area', op: 'lt', value: 2 } },
      ],
    };
    const facts = { 'campaign.year': 2027, 'campaign.interventions': ['ECO-4'], 'land.area': 5 };
    expect(evaluateRule(rule, facts, '2027-06-30').outcome).toBe('APPLIES');
    expect(evaluateRule(rule, facts, '2027-07-01').outcome).toBe('NOT_APPLICABLE');
    expect(evaluateRule(rule, { ...facts, 'campaign.year': 2028 }, '2027-03-01').outcome).toBe(
      'NOT_APPLICABLE',
    );
    // The exception that is true: the rule does not apply; unknown: «da verificare».
    expect(evaluateRule(rule, { ...facts, 'land.area': 1.5 }, '2027-03-01').outcome).toBe(
      'NOT_APPLICABLE',
    );
    const unknown = evaluateRule(rule, { ...facts, 'land.area': undefined }, '2027-03-01');
    expect(unknown.outcome).toBe('TO_VERIFY');
    expect(unknown.reasons.at(-1)).toEqual({
      text: 'Eccezione «Aziende sotto i 2 ettari»: Superficie degli appezzamenti in uso meno di 2 ha',
      value: null,
    });
    expect(
      evaluateRule(rule, { ...facts, 'campaign.interventions': ['BISS'] }, '2027-03-01').outcome,
    ).toBe('NOT_APPLICABLE');
  });
});

type Json = {
  data: Record<string, unknown> & Array<Record<string, unknown>>;
  error?: { code: string; message: string };
};

describe.runIf(Boolean(DATABASE_URL))('CAP rules of Fase 5B with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  const CODE = `R5B-${run}`;
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const people = { author: '', validator: '', admin: '' };
  let farm = '';
  let ruleId = '';
  let v1 = '';
  let caseFvg = '';

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    farm = (await tenants.createTenant({ name: `Azienda 5B ${run}`, module: 'agri' })).id;
    const user = async (name: string) =>
      (await users.createUser(farm, { email: `${name}-${run}@pac5b.local`, role: 'ADMIN' })).id;
    people.author = await user('author');
    people.validator = await user('validator');
    people.admin = await user('admin');
    await createPlatformIntervention(
      prisma,
      { userId: people.author },
      { code: `ECO-${run}`, name: 'Ecoschema di prova', type: 'ECOSCHEME' },
    );

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3030',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-pac-5b',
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

  it('is for the platform console only', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/platform/pac-rules',
      headers: authHeaders(farm, people.admin, 'ADMIN'),
    });
    expect([401, 403]).toContain(res.statusCode);
    expect(res.json<Json>().data).toBeUndefined();
  });

  it('creates a rule as a draft, with its history, and refuses what cannot be right', async () => {
    const author = { userId: people.author };
    await expect(
      createRule(prisma, author, { code: 'x', title: 'Codice sbagliato' }),
    ).rejects.toThrow(/codice/i);
    await expect(
      createRule(prisma, author, {
        code: `${CODE}-BAD`,
        title: 'Intervento inesistente',
        interventionCodes: ['NON-ESISTE'],
      }),
    ).rejects.toThrow(/non presenti nel catalogo/);

    const created = await createRule(prisma, author, {
      code: CODE.toLowerCase(),
      title: 'Ecoschema per i vigneti del Friuli',
      territory: ['friuli_venezia_giulia'],
      interventionCodes: [`eco-${run}`],
      conditions: { fact: 'profile.activities', op: 'has', value: 'vineyard_winery' },
      evidence: ['Fascicolo aziendale aggiornato'],
      certainty: 'CONFIRMED',
    });
    ruleId = created.id;
    v1 = created.versionId;
    await expect(createRule(prisma, author, { code: CODE, title: 'Doppia' })).rejects.toThrow(
      /Esiste già/,
    );

    const rule = await getRule(prisma, author, ruleId);
    expect(rule.code).toBe(CODE);
    expect(rule.versions[0]).toMatchObject({
      version: 1,
      state: 'DRAFT',
      interventionCodes: [`ECO-${run}`],
      conditionsText: 'Attività dell’azienda comprende «Viticoltura e cantina»',
      editable: true,
      createdBy: `author-${run}@pac5b.local`,
    });
    expect(rule.events).toHaveLength(1);
  });

  it('asks a source before review, then never changes the content again', async () => {
    const author = { userId: people.author };
    await expect(changeRuleState(prisma, author, v1, { to: 'IN_REVIEW' })).rejects.toThrow(
      /almeno una fonte/,
    );
    await updateDraft(prisma, v1, {
      title: 'Ecoschema per i vigneti del Friuli',
      territory: ['friuli_venezia_giulia'],
      interventionCodes: [`ECO-${run}`],
      conditions: { fact: 'profile.activities', op: 'has', value: 'vineyard_winery' },
      sources: [{ url: 'https://www.example.org/decreto', reference: 'DM di prova' }],
      certainty: 'CONFIRMED',
    });
    await changeRuleState(prisma, author, v1, { to: 'IN_REVIEW' });
    await expect(updateDraft(prisma, v1, { title: 'Cambiata' })).rejects.toThrow(/Solo una bozza/);
    await expect(deleteDraft(prisma, author, v1)).rejects.toThrow(/Solo una bozza/);
    // The database refuses it too.
    await expect(
      prisma.$executeRaw`UPDATE pac_rule_version SET title = 'x' WHERE id = ${v1}::uuid`,
    ).rejects.toThrow(/updates are not allowed outside a draft/);
    await expect(
      prisma.$executeRaw`DELETE FROM pac_rule_version WHERE id = ${v1}::uuid`,
    ).rejects.toThrow(/only a draft can be deleted/);
  });

  it('tries the sample cases and is published only by another person', async () => {
    const author = { userId: people.author };
    const validator = { userId: people.validator };
    caseFvg = (
      await createCase(prisma, author, {
        name: `Vigneto in Friuli ${run}`,
        facts: {
          'company.region': 'friuli_venezia_giulia',
          'profile.activities': ['vineyard_winery'],
          'campaign.interventions': [`ECO-${run}`],
        },
        expected: { [CODE]: 'NOT_APPLICABLE' },
      })
    ).id;
    await createCase(prisma, author, {
      name: `Senza regione ${run}`,
      facts: { 'profile.activities': ['vineyard_winery'] },
    });

    const sim = await simulateVersion(prisma, v1, '2027-03-01');
    const mine = sim.cases.filter((c) => c.name.endsWith(run));
    expect(mine.map((c) => [c.name, c.outcome, c.mismatch])).toEqual([
      [`Senza regione ${run}`, 'TO_VERIFY', false],
      [`Vigneto in Friuli ${run}`, 'APPLIES', true],
    ]);
    expect(mine[0].missing).toEqual([
      'Regione della sede',
      'Interventi richiesti nella campagna (codici)',
    ]);

    await expect(changeRuleState(prisma, author, v1, { to: 'PUBLISHED' })).rejects.toThrow(
      /un’altra persona/,
    );
    const view = await getRule(prisma, author, ruleId);
    expect(view.versions[0].next).toContainEqual(
      expect.objectContaining({ state: 'PUBLISHED', allowed: false }),
    );
    // A case expects another outcome: publishing needs a reason.
    await expect(
      changeRuleState(prisma, validator, v1, { to: 'PUBLISHED', onDate: '2027-03-01' }),
    ).rejects.toThrow(/non è quello atteso/);
    await changeRuleState(prisma, validator, v1, {
      to: 'PUBLISHED',
      onDate: '2027-03-01',
      reason: 'L’esito atteso del caso era sbagliato',
    });
    const published = await getRule(prisma, validator, ruleId);
    expect(published.versions[0]).toMatchObject({
      state: 'PUBLISHED',
      publishedBy: `validator-${run}@pac5b.local`,
    });
    // The database refuses a version published by its own author.
    await expect(
      prisma.$executeRaw`UPDATE pac_rule_version SET published_by = created_by WHERE id = ${v1}::uuid`,
    ).rejects.toThrow(/pac_rule_version_published_by_other/);
  });

  it('makes a new version, compares it with the published one and replaces it', async () => {
    const author = { userId: people.author };
    const validator = { userId: people.validator };
    const v2 = await newVersion(prisma, validator, ruleId);
    expect(v2.version).toBe(2);
    await expect(newVersion(prisma, author, ruleId)).rejects.toThrow(/già la versione 2/);
    await updateDraft(prisma, v2.id, {
      title: 'Ecoschema per i vigneti del Friuli (escluse le cantine sociali)',
      territory: ['friuli_venezia_giulia'],
      interventionCodes: [`ECO-${run}`],
      sources: [{ reference: 'DM di prova, art. 2' }],
      conditions: { fact: 'profile.activities', op: 'has', value: 'vineyard_winery' },
      exceptions: [
        {
          label: 'Conferisce le uve',
          when: { fact: 'profile.vineyard_winery.winery', op: 'eq', value: 'none' },
        },
      ],
      certainty: 'CONFIRMED',
    });
    await prisma.pacRuleCase.update({
      where: { id: caseFvg },
      data: {
        facts: {
          'company.region': 'friuli_venezia_giulia',
          'profile.activities': ['vineyard_winery'],
          'campaign.interventions': [`ECO-${run}`],
          'profile.vineyard_winery.winery': 'none',
        },
      },
    });
    const sim = await simulateVersion(prisma, v2.id, '2027-03-01');
    expect(sim.published?.version).toBe(1);
    const friuli = sim.cases.find((c) => c.id === caseFvg)!;
    expect(friuli).toMatchObject({
      outcome: 'NOT_APPLICABLE',
      publishedOutcome: 'APPLIES',
      changed: true,
      mismatch: false,
    });

    await changeRuleState(prisma, validator, v2.id, { to: 'IN_REVIEW' });
    // Back to draft with a reason, then again to review: the author still cannot publish.
    await expect(changeRuleState(prisma, author, v2.id, { to: 'DRAFT' })).rejects.toThrow(/motivo/);
    await changeRuleState(prisma, author, v2.id, { to: 'DRAFT', reason: 'Manca una fonte' });
    await changeRuleState(prisma, validator, v2.id, { to: 'IN_REVIEW' });
    await expect(changeRuleState(prisma, validator, v2.id, { to: 'PUBLISHED' })).rejects.toThrow(
      /un’altra persona/,
    );
    await changeRuleState(prisma, author, v2.id, { to: 'PUBLISHED', onDate: '2027-03-01' });

    const rule = await getRule(prisma, author, ruleId);
    expect(rule.versions.map((v) => [v.version, v.state])).toEqual([
      [2, 'PUBLISHED'],
      [1, 'SUPERSEDED'],
    ]);
    const summary = (await listRules(prisma)).find((r) => r.id === ruleId);
    expect(summary).toMatchObject({ published: { version: 2 }, latest: { state: 'PUBLISHED' } });
  });

  it('goes back to an older version only through a new one, and keeps every step', async () => {
    const author = { userId: people.author };
    const rule = await getRule(prisma, author, ruleId);
    const back = await newVersion(prisma, author, ruleId, rule.versions[1].id);
    const detail = await getRule(prisma, author, ruleId);
    expect(detail.versions[0]).toMatchObject({
      version: 3,
      state: 'DRAFT',
      copiedFrom: 1,
      exceptions: [],
    });
    // A draft nobody wants can be deleted; the history of the others stays.
    await deleteDraft(prisma, author, back.id);
    await changeRuleState(prisma, author, rule.versions[0].id, {
      to: 'RETIRED',
      reason: 'Norma abrogata',
    });
    const after = await getRule(prisma, author, ruleId);
    expect(after.versions.map((v) => v.state)).toEqual(['RETIRED', 'SUPERSEDED']);
    expect(after.events.map((e) => [e.version, e.toState])).toEqual(
      expect.arrayContaining([
        [2, 'RETIRED'],
        [1, 'SUPERSEDED'],
        [2, 'PUBLISHED'],
        [1, 'PUBLISHED'],
      ]),
    );

    const [{ app: appRole }] = await prisma.$queryRaw<Array<{ app: boolean }>>`
      SELECT NOT has_table_privilege(current_user, 'pac_rule_event', 'UPDATE') AS app`;
    const eventId = after.events[0].id;
    await expect(
      prisma.$executeRaw`UPDATE pac_rule_event SET reason = 'x' WHERE id = ${eventId}::uuid`,
    ).rejects.toThrow(appRole ? /permission denied/ : /updates are not allowed/);

    const logged = await prisma.platformAuditLog.findMany({
      where: { action: { startsWith: 'PAC_RULE_' }, actorUserId: { in: Object.values(people) } },
      select: { action: true },
    });
    expect(logged.map((l) => l.action)).toEqual(
      expect.arrayContaining([
        'PAC_RULE_CREATED',
        'PAC_RULE_SUBMITTED',
        'PAC_RULE_RETURNED',
        'PAC_RULE_PUBLISHED',
        'PAC_RULE_VERSION_CREATED',
        'PAC_RULE_DRAFT_DELETED',
        'PAC_RULE_RETIRED',
        'PAC_RULE_CASE_CREATED',
      ]),
    );
  });
});
