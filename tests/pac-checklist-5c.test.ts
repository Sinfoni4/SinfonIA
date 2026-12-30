/**
 * Fase 5C (PAC-05, PAC-06, WF-E): the checklist of a CAP campaign from the published rules. Each
 * item says why, with the source and the certainty of the rule; «da verificare» is closed only by
 * a person with a reason; evidence counts only with a verified document; the deadline of a rule
 * becomes a deadline of the company, confirmed only when the rule is confirmed and applies; a new
 * version of a rule changes the checklist and tells the administrators once; a delivered campaign
 * stays as it was.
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
import {
  formatChecklistNotice,
  PAC_CHECKLIST_CHANGED,
  syncAllChecklists,
  syncCampaignChecklist,
  syncOrganizationChecklists,
} from '../src/core/pac/pac-checklist.service.js';
import { cleanDeadline, deadlineIso, describeDeadline } from '../src/core/pac/pac-deadline.js';
import { createPlatformIntervention } from '../src/core/pac/pac-interventions.js';
import {
  changeRuleState,
  createRule,
  newVersion,
  simulateVersion,
  updateDraft,
  type RuleContentInput,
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

describe('deadline of a CAP rule (Fase 5C)', () => {
  it('is a day of the year, never 29 February, in the year of the campaign or next to it', () => {
    const d = cleanDeadline({ label: '  Domanda   unica ', day: 15, month: 5 })!;
    expect(d).toEqual({ label: 'Domanda unica', day: 15, month: 5, yearShift: 0 });
    expect(deadlineIso(d, 2027)).toBe('2027-05-15');
    expect(describeDeadline(d)).toBe('Domanda unica: 15 maggio dell’anno della campagna');
    const before = cleanDeadline({ label: 'Impegno', day: 1, month: 11, yearShift: -1 })!;
    expect(deadlineIso(before, 2027)).toBe('2026-11-01');
    expect(describeDeadline(before)).toBe('Impegno: 1° novembre dell’anno prima della campagna');
    expect(cleanDeadline(null)).toBeNull();
    expect(() => cleanDeadline({ label: 'X', day: 29, month: 2 })).toThrow(/29 febbraio/);
    expect(() => cleanDeadline({ label: 'X', day: 31, month: 4 })).toThrow(/Giorno/);
    expect(() => cleanDeadline({ label: '', day: 1, month: 1 })).toThrow(/nome/);
    expect(() => cleanDeadline({ label: 'X', day: 1, month: 1, yearShift: 2 })).toThrow(/Anno/);
  });

  it('tells the administrators only the year and where to look', () => {
    const text = formatChecklistNotice({ campaignId: randomUUID(), year: 2027 }, 'https://x/app');
    expect(text).toContain('campagna PAC 2027');
    expect(text).toContain('https://x/app');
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
  missing: string[];
  deadline: { date: string; certainty: string } | null;
  evidence: Array<{ label: string; state: string; documents: Array<{ linkId: string }> }>;
  change: { kind: string } | null;
  removed: boolean;
  decision: { outcome: string; reason: string } | null;
};

describe.runIf(Boolean(DATABASE_URL))('CAP checklist of Fase 5C with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  const YEAR = 2027;
  const CODE = { vine: `C5-VINE-${run}`, land: `C5-LAND-${run}`, veneto: `C5-VEN-${run}` };
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', other: '', studio: '', off: '' };
  const people = { admin: '', member: '', stranger: '', consultant: '', author: '', validator: '' };
  const grants = { read: '', write: '' };
  const docs = { fascicolo: '', foreign: '', receipt: '' };
  const rules = { vine: '', land: '', veneto: '' };
  const versions = { vine: '', land: '', veneto: '' };
  let campaign = '';

  const as = (who: 'admin' | 'member' | 'stranger' | 'consultant') => {
    const of = {
      admin: ['farm', 'ADMIN'],
      member: ['farm', 'MEMBER'],
      stranger: ['other', 'ADMIN'],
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
  const checklist = async (headers = as('admin'), base = '/pac') => {
    const res = await call('GET', `${base}/campaigns/${campaign}/checklist`, headers);
    expect(res.status).toBe(200);
    const items = (res.body.data.items as Item[]).filter((i) =>
      Object.values(CODE).includes(i.ruleCode),
    );
    const by = (code: string) => items.find((i) => i.ruleCode === code)!;
    return {
      data: res.body.data,
      vine: by(CODE.vine),
      land: by(CODE.land),
      veneto: by(CODE.veneto),
    };
  };
  const deadlineOf = (itemId: string) =>
    prisma.complianceDeadline.findUnique({ where: { pacChecklistItemId: itemId } });
  const publishOnly = async (versionId: string) => {
    await changeRuleState(prisma, { userId: people.author }, versionId, { to: 'IN_REVIEW' });
    await changeRuleState(prisma, { userId: people.validator }, versionId, { to: 'PUBLISHED' });
  };
  const publish = async (versionId: string) => {
    await publishOnly(versionId);
    return syncAllChecklists(prisma, { notify: true });
  };
  const rule = async (key: keyof typeof CODE, content: Omit<RuleContentInput, 'sources'>) => {
    const created = await createRule(
      prisma,
      { userId: people.author },
      {
        code: CODE[key],
        ...content,
        sources: [{ reference: `DM di prova ${run} (dato dimostrativo)` }],
      },
    );
    rules[key] = created.id;
    versions[key] = created.versionId;
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: `Azienda 5C ${run}`, module: 'agri' })).id;
    org.other = (await tenants.createTenant({ name: `Altra 5C ${run}`, module: 'agri' })).id;
    org.studio = (await tenants.createTenant({ name: `CAA 5C ${run}`, module: 'generic' })).id;
    org.off = (await tenants.createTenant({ name: `Spenta 5C ${run}`, module: 'agri' })).id;
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@pac5c.local`, role })).id;
    people.admin = await user(org.farm, 'admin', 'ADMIN');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.stranger = await user(org.other, 'stranger', 'ADMIN');
    people.consultant = await user(org.studio, 'consultant', 'ADMIN');
    people.author = await user(org.studio, 'author', 'ADMIN');
    people.validator = await user(org.studio, 'validator', 'ADMIN');
    await prisma.tenant.updateMany({
      where: { id: { in: [org.farm, org.other] } },
      data: { enabledFeatures: ['land', 'pac_campaign'] },
    });
    await prisma.tenant.update({ where: { id: org.off }, data: { enabledFeatures: ['land'] } });

    // The profile of the company: a vineyard in Friuli Venezia Giulia (dato dimostrativo).
    await prisma.companyProfileVersion.create({
      data: {
        orgId: org.farm,
        version: 1,
        activities: ['vineyard_winery'],
        data: { common: { region: 'friuli_venezia_giulia' }, activities: {} },
        source: 'ORGANIZATION',
        createdBy: people.admin,
      },
    });
    const document = async (orgId: string, title: string) =>
      (
        await prisma.companyDocument.create({
          data: { orgId, title, category: 'identity', source: 'dashboard' },
        })
      ).id;
    docs.fascicolo = await document(org.farm, `Fascicolo aziendale ${run}`);
    docs.receipt = await document(org.farm, `Ricevuta domanda ${run}`);
    docs.foreign = await document(org.other, `Fascicolo altrui ${run}`);

    const until = new Date(Date.now() + 60 * 86_400_000);
    const grant = async (types: string[], operations: Array<'READ' | 'UPDATE'>) =>
      (
        await prisma.accessGrant.create({
          data: {
            grantorOrgId: org.farm,
            granteeType: 'USER',
            granteeUserId: people.consultant,
            scope: { types },
            operations,
            validUntil: until,
          },
        })
      ).id;
    grants.read = await grant(['practices', 'pac'], ['READ']);
    grants.write = await grant(['practices', 'pac', 'documents'], ['READ', 'UPDATE']);

    await createPlatformIntervention(
      prisma,
      { userId: people.author },
      { code: `ECO-5C-${run}`, name: 'Ecoschema di prova 5C', type: 'ECOSCHEME' },
    );

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3030',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-pac-5c',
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

    const created = await call('POST', '/pac/campaigns', as('admin'), { year: YEAR });
    expect(created.status).toBe(201);
    campaign = created.body.data.id as string;
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  it('keeps the deadline of a version and shows its date on the sample cases', async () => {
    await rule('vine', {
      title: 'Vigneti del Friuli (dato dimostrativo)',
      territory: ['friuli_venezia_giulia'],
      conditions: { fact: 'profile.activities', op: 'has', value: 'vineyard_winery' },
      evidence: ['Fascicolo aziendale aggiornato'],
      deadline: { label: 'Presentazione della domanda', day: 15, month: 5 },
      certainty: 'CONFIRMED',
    });
    await expect(
      updateDraft(prisma, versions.vine, {
        title: 'Data impossibile',
        deadline: { label: 'X', day: 29, month: 2 },
      }),
    ).rejects.toThrow(/29 febbraio/);
    // The database refuses it too.
    await expect(
      prisma.pacRuleVersion.update({
        where: { id: versions.vine },
        data: { deadlineDay: 29, deadlineMonth: 2 },
      }),
    ).rejects.toThrow();
    await prisma.pacRuleCase.create({
      data: {
        name: `Caso 5C ${run} (dato dimostrativo)`,
        facts: { 'campaign.year': YEAR },
        createdBy: people.author,
      },
    });
    const sim = await simulateVersion(prisma, versions.vine, '2027-03-01');
    const mine = sim.cases.find((c) => c.name === `Caso 5C ${run} (dato dimostrativo)`)!;
    expect(mine.dueDate).toBe('2027-05-15');

    await rule('land', {
      title: 'Aziende sopra i 10 ettari (dato dimostrativo)',
      conditions: { fact: 'land.area', op: 'gte', value: 10 },
      deadline: { label: 'Comunicazione', day: 30, month: 6 },
      certainty: 'CONFIRMED',
    });
    await rule('veneto', {
      title: 'Solo Veneto (dato dimostrativo)',
      territory: ['veneto'],
      deadline: { label: 'Altro', day: 1, month: 3 },
      certainty: 'CONFIRMED',
    });
    for (const k of ['vine', 'land', 'veneto'] as const) await publishOnly(versions[k]);
    await syncAllChecklists(prisma);

    // Outside a draft the deadline of a version never changes.
    await expect(
      prisma.pacRuleVersion.update({
        where: { id: versions.vine },
        data: { deadlineDay: 16 },
      }),
    ).rejects.toThrow(/outside a draft/);
    // The open campaigns of every other test file are evaluated too.
  }, 60_000);

  it('evaluates the published rules on the data of the company, with why', async () => {
    const { data, vine, land, veneto } = await checklist();
    expect(data).toMatchObject({ year: YEAR, frozen: false, editable: true });
    expect(vine).toMatchObject({
      outcome: 'APPLIES',
      effective: 'APPLIES',
      status: 'TO_DO',
      deadline: { date: '2027-05-15', certainty: 'CONFIRMED' },
      change: null,
    });
    expect(vine.evidence).toEqual([
      {
        label: 'Fascicolo aziendale aggiornato',
        critical: false,
        required: true,
        state: 'MISSING',
        documents: [],
      },
    ]);
    // No plots: the area is not known, so «da verificare», never «non si applica».
    expect(land).toMatchObject({
      outcome: 'TO_VERIFY',
      missing: ['Superficie degli appezzamenti in uso'],
      deadline: { date: '2027-06-30', certainty: 'TO_VERIFY' },
    });
    expect(veneto).toMatchObject({ outcome: 'NOT_APPLICABLE', deadline: { date: '2027-03-01' } });

    const vineDeadline = await deadlineOf(vine.id);
    expect(vineDeadline).toMatchObject({
      tenantId: org.farm,
      category: 'PAC',
      certainty: 'CONFIRMED',
      status: 'OPEN',
    });
    expect(vineDeadline!.title).toBe(`PAC ${YEAR} – Presentazione della domanda (${CODE.vine})`);
    expect((await deadlineOf(land.id))!.certainty).toBe('TO_VERIFY');
    expect(await deadlineOf(veneto.id)).toBeNull();

    // The campaign says what is still open, never blocking.
    const detail = await call('GET', `/pac/campaigns/${campaign}`, as('admin'));
    const codes = (detail.body.data.checks as Array<{ code: string }>).map((c) => c.code);
    expect(codes).toEqual(expect.arrayContaining(['CHECKLIST_OPEN', 'CHECKLIST_TO_VERIFY']));

    // Reading again changes nothing.
    const again = await checklist();
    expect(again.vine.change).toBeNull();
    const added = await prisma.pacChecklistEvent.count({
      where: { campaignId: campaign, kind: 'ADDED', itemId: { in: [vine.id, land.id, veneto.id] } },
    });
    expect(added).toBe(3);
  });

  it('lets only a person close «da verificare», with a reason', async () => {
    const { vine, land } = await checklist();
    const url = (id: string) => `/pac/checklist-items/${id}/decision`;
    expect(
      (await call('POST', url(land.id), as('member'), { decision: 'APPLIES', reason: 'x' })).status,
    ).toBe(403);
    expect([403, 404]).toContain(
      (await call('POST', url(land.id), as('stranger'), { decision: 'APPLIES', reason: 'x' }))
        .status,
    );
    expect((await call('POST', url(land.id), as('admin'), { decision: 'APPLIES' })).status).toBe(
      400,
    );
    expect(
      (await call('POST', url(vine.id), as('admin'), { decision: 'APPLIES', reason: 'x' })).status,
    ).toBe(409);
    const ok = await call('POST', url(land.id), as('admin'), {
      decision: 'NOT_APPLICABLE',
      reason: 'Superficie verificata sul fascicolo: 4 ettari',
    });
    expect(ok.status).toBe(200);
    const after = await checklist();
    expect(after.land).toMatchObject({
      outcome: 'TO_VERIFY',
      effective: 'NOT_APPLICABLE',
      decision: {
        outcome: 'NOT_APPLICABLE',
        reason: 'Superficie verificata sul fascicolo: 4 ettari',
      },
    });
    // No longer applying, its deadline closes.
    expect((await deadlineOf(land.id))!.status).toBe('CLOSED');
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: org.farm, eventType: 'PAC_CHECKLIST_DECIDED' },
    });
    expect(audit?.payload).toMatchObject({ rule: CODE.land });
  });

  it('counts an evidence only with a verified document of the company', async () => {
    const { vine } = await checklist();
    const url = `/pac/checklist-items/${vine.id}/evidence`;
    const evidence = 'Fascicolo aziendale aggiornato';
    expect(
      (await call('POST', url, as('admin'), { evidence: 'Altro', documentId: docs.fascicolo }))
        .status,
    ).toBe(400);
    expect(
      (await call('POST', url, as('admin'), { evidence, documentId: docs.foreign })).status,
    ).toBe(400);
    // A delegation that only reads cannot link.
    expect(
      (
        await call(
          'POST',
          `/grants/${grants.read}/pac/checklist-items/${vine.id}/evidence`,
          as('consultant'),
          {
            evidence,
            documentId: docs.fascicolo,
          },
        )
      ).status,
    ).toBe(403);
    const linked = await call(
      'POST',
      `/grants/${grants.write}/pac/checklist-items/${vine.id}/evidence`,
      as('consultant'),
      { evidence, documentId: docs.fascicolo },
    );
    expect(linked.status).toBe(201);
    expect(
      (await call('POST', url, as('admin'), { evidence, documentId: docs.fascicolo })).status,
    ).toBe(409);
    expect((await checklist()).vine.evidence[0].state).toBe('TO_VERIFY');
    await prisma.companyDocument.update({
      where: { id: docs.fascicolo },
      data: { verification: 'VERIFIED', verifiedAt: new Date(), verifiedBy: people.admin },
    });
    expect((await checklist()).vine.evidence[0].state).toBe('PRESENT');
    // The delegate reads the checklist too, and the history says it went through a delegation.
    const seen = await checklist(as('consultant'), `/grants/${grants.read}/pac`);
    expect(seen.vine.evidence[0].state).toBe('PRESENT');
    const event = await prisma.pacChecklistEvent.findFirst({
      where: { itemId: vine.id, kind: 'EVIDENCE_LINKED' },
    });
    expect(event).toMatchObject({ byDelegation: true, changedBy: people.consultant });
  });

  it('closes the deadline when the item is done and opens it again when taken up', async () => {
    const { vine } = await checklist();
    const url = `/pac/checklist-items/${vine.id}/status`;
    expect((await call('POST', url, as('admin'), { status: 'NOT_RELEVANT' })).status).toBe(400);
    expect((await call('POST', url, as('admin'), { status: 'DONE' })).status).toBe(200);
    expect((await deadlineOf(vine.id))!.status).toBe('CLOSED');
    expect((await call('POST', url, as('admin'), { status: 'TO_DO' })).status).toBe(200);
    expect((await deadlineOf(vine.id))!.status).toBe('OPEN');
    expect((await checklist()).vine.status).toBe('TO_DO');
  });

  it('leaves how sure a CAP deadline is to its rule, except «informativa»', async () => {
    const { vine } = await checklist();
    const id = (await deadlineOf(vine.id))!.id;
    const compliance = new ComplianceService(prisma);
    const set = (certainty: 'CONFIRMED' | 'TO_VERIFY' | 'INFORMATIONAL') =>
      compliance.setCertainty({ tenantId: org.farm, id, certainty, changedBy: people.admin });
    await expect(set('TO_VERIFY')).rejects.toThrow(/checklist della campagna/);
    expect((await set('INFORMATIONAL')).certainty).toBe('INFORMATIONAL');
    await expect(set('CONFIRMED')).rejects.toThrow(/checklist della campagna/);
    expect((await set('TO_VERIFY')).certainty).toBe('TO_VERIFY');
    // The next evaluation gives back the certainty of the rule.
    await checklist();
    expect((await deadlineOf(vine.id))!.certainty).toBe('CONFIRMED');
  });

  it('puts a deadline right again also when its item did not change (V4)', async () => {
    const { vine } = await checklist();
    const { id, title } = (await deadlineOf(vine.id))!;
    const change = (data: { title?: string; dueDate?: Date }) =>
      prisma.complianceDeadline.update({ where: { id }, data });
    await change({ title: 'Titolo cambiato' });
    await syncOrganizationChecklists(prisma, org.farm);
    expect((await deadlineOf(vine.id))!.title).toBe(title);
    await change({ dueDate: new Date('2027-05-20') });
    await syncOrganizationChecklists(prisma, org.farm);
    expect((await deadlineOf(vine.id))!.dueDate.toISOString().slice(0, 10)).toBe('2027-05-15');
  });

  it('follows a new version of a rule and tells the administrators once', async () => {
    const before = await prisma.outboxMessage.count({
      where: { tenantId: org.farm, eventType: PAC_CHECKLIST_CHANGED },
    });
    const next = await newVersion(prisma, { userId: people.author }, rules.vine);
    await updateDraft(prisma, next.id, {
      title: 'Vigneti del Friuli, proroga (dato dimostrativo)',
      sources: [{ reference: `DM di proroga ${run} (dato dimostrativo)` }],
      territory: ['friuli_venezia_giulia'],
      conditions: { fact: 'profile.activities', op: 'has', value: 'vineyard_winery' },
      evidence: ['Fascicolo aziendale aggiornato'],
      deadline: { label: 'Presentazione della domanda', day: 20, month: 5 },
      certainty: 'PROBABLE',
    });
    const result = await publish(next.id);
    expect(result.notified).toBeGreaterThanOrEqual(1);
    const { vine } = await checklist();
    expect(vine).toMatchObject({
      outcome: 'TO_VERIFY',
      change: { kind: 'RULE' },
      deadline: { date: '2027-05-20', certainty: 'TO_VERIFY' },
    });
    const deadline = await deadlineOf(vine.id);
    expect(deadline).toMatchObject({ certainty: 'TO_VERIFY', status: 'OPEN' });
    expect(deadline!.dueDate.toISOString().slice(0, 10)).toBe('2027-05-20');
    const notices = await prisma.outboxMessage.findMany({
      where: { tenantId: org.farm, eventType: PAC_CHECKLIST_CHANGED },
    });
    expect(notices).toHaveLength(before + 1);
    expect(notices.at(-1)!.payload).toEqual({ campaignId: campaign, year: YEAR });

    // Another change the same day: no second notice for the campaign.
    const land2 = await newVersion(prisma, { userId: people.author }, rules.land);
    await updateDraft(prisma, land2.id, {
      title: 'Aziende sopra i 5 ettari (dato dimostrativo)',
      sources: [{ reference: `DM di prova ${run} (dato dimostrativo)` }],
      conditions: { fact: 'land.area', op: 'gte', value: 5 },
      certainty: 'CONFIRMED',
    });
    await publish(land2.id);
    expect(
      await prisma.outboxMessage.count({
        where: { tenantId: org.farm, eventType: PAC_CHECKLIST_CHANGED },
      }),
    ).toBe(before + 1);
    // The decision was on another version: it is to be taken again.
    const { land } = await checklist();
    expect(land).toMatchObject({ effective: 'TO_VERIFY', decision: null, deadline: null });
    expect((await deadlineOf(land.id))!.status).toBe('CLOSED');

    // Seen: the mark goes away.
    expect((await call('POST', `/pac/checklist-items/${vine.id}/seen`, as('admin'))).status).toBe(
      200,
    );
    expect((await checklist()).vine.change).toBeNull();
  });

  it('follows the data of the company and leaves out a retired rule', async () => {
    await prisma.companyProfileVersion.create({
      data: {
        orgId: org.farm,
        version: 2,
        activities: ['vineyard_winery'],
        data: { common: { region: 'veneto' }, activities: {} },
        source: 'ORGANIZATION',
        createdBy: people.admin,
      },
    });
    const moved = await checklist();
    expect(moved.vine).toMatchObject({ outcome: 'NOT_APPLICABLE', change: { kind: 'DATA' } });
    expect(moved.veneto).toMatchObject({ outcome: 'APPLIES', change: { kind: 'DATA' } });
    expect((await deadlineOf(moved.vine.id))!.status).toBe('CLOSED');

    await changeRuleState(prisma, { userId: people.validator }, versions.veneto, {
      to: 'RETIRED',
      reason: 'Prova del ritiro',
    });
    await syncAllChecklists(prisma, { notify: true });
    const after = await checklist();
    expect(after.veneto).toMatchObject({ removed: true, change: { kind: 'RULE' } });
    expect((await deadlineOf(after.veneto.id))!.status).toBe('CLOSED');
    const removed = await call(
      'POST',
      `/pac/checklist-items/${after.veneto.id}/status`,
      as('admin'),
      { status: 'DONE' },
    );
    expect(removed.status).toBe(409);
  });

  it('stays as it was once delivered, and closes its deadlines when closed', async () => {
    for (const to of ['COLLECTING', 'CHECKING', 'READY'] as const) {
      expect(
        (await call('POST', `/pac/campaigns/${campaign}/state`, as('admin'), { to })).status,
      ).toBe(200);
    }
    const { vine: open } = await checklist();
    const delivered = await call('POST', `/pac/campaigns/${campaign}/state`, as('admin'), {
      to: 'DELIVERED',
      documentId: docs.receipt,
    });
    expect(delivered.status).toBe(200);
    const frozen = await checklist();
    expect(frozen.data).toMatchObject({ frozen: true, editable: false });
    expect((await call('POST', `/pac/checklist-items/${open.id}/seen`, as('admin'))).status).toBe(
      200,
    );
    expect(
      (
        await call('POST', `/pac/checklist-items/${frozen.land.id}/decision`, as('admin'), {
          decision: 'APPLIES',
          reason: 'x',
        })
      ).status,
    ).toBe(409);
    expect(await syncCampaignChecklist(prisma, org.farm, campaign)).toEqual({
      relevant: 0,
      frozen: true,
    });
    expect(
      (await call('POST', `/pac/campaigns/${campaign}/state`, as('admin'), { to: 'CLOSED' }))
        .status,
    ).toBe(200);
    const items = await prisma.pacChecklistItem.findMany({
      where: { campaignId: campaign },
      select: { id: true },
    });
    const open2 = await prisma.complianceDeadline.count({
      where: { pacChecklistItemId: { in: items.map((i) => i.id) }, status: 'OPEN' },
    });
    expect(open2).toBe(0);
  });

  it('keeps the history of the checklist unchanged, and skips companies without the function', async () => {
    const event = await prisma.pacChecklistEvent.findFirstOrThrow({
      where: { campaignId: campaign },
    });
    const [{ app: appRole }] = await prisma.$queryRaw<Array<{ app: boolean }>>`
      SELECT NOT has_table_privilege(current_user, 'pac_checklist_event', 'UPDATE') AS app`;
    await expect(
      prisma.pacChecklistEvent.update({ where: { id: event.id }, data: { reason: 'cambiato' } }),
    ).rejects.toThrow(appRole ? /permission denied/ : /updates are not allowed/);
    expect(await syncOrganizationChecklists(prisma, org.off)).toBe(0);
  });
});
