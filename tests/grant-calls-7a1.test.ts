/**
 * Fase 7A-1 (AGR-11): calls for grants with versions (a published version never changes), the
 * official source to publish, an indicative three-valued compatibility, «mi interessa» with the
 * closing date among the deadlines (to verify), the chat notice once per company and call, who
 * sees what (company, network, CAA by delegation, platform only the number).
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
import {
  compatibilityOf,
  formatCallNotice,
  GRANT_CALL_PUBLISHED,
} from '../src/core/calls/call-company.service.js';
import { parseCallContent } from '../src/core/calls/call-content.js';
import {
  createCall,
  getOwnedCall,
  newDraft,
  publishVersion,
  setSource,
  withdrawVersion,
} from '../src/core/calls/call.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { CompanyCallView } from '../src/core/calls/call-company.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;
const isoDay = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
const PDF = Buffer.from('%PDF-1.4\n% bando di prova (dato di prova)\n%%EOF\n', 'latin1');

const content = (over: Record<string, unknown> = {}) => ({
  title: 'Bando di prova (dato di prova)',
  funder: 'Regione di prova',
  summary: 'Contributi per macchinari.',
  region: 'friuli_venezia_giulia',
  sectors: ['agri'],
  opensOn: isoDay(-1),
  closesOn: isoDay(30),
  totalBudget: '1.000.000,00',
  ratePercent: '40',
  maxGrant: '25000.5',
  expenseCategories: [{ label: 'Macchinari' }, { label: 'Macchinari' }],
  documents: [{ label: 'Preventivi' }, { label: 'Visura', required: false }],
  requirements: [
    { text: 'Almeno 2 ettari in uso', condition: { fact: 'land.area', op: 'gte', value: 2 } },
    { text: 'Impresa attiva da almeno un anno' },
  ],
  sourceUrl: 'https://www.example.org/bando.pdf',
  ...over,
});

describe('the content of a call', () => {
  it('keeps amounts exact and refuses what cannot be right', () => {
    const c = parseCallContent(content());
    expect(c.totalBudget).toBe('1000000.00');
    expect(c.maxGrant).toBe('25000.50');
    expect(c.ratePercent).toBe('40.00');
    expect(c.expenseCategories.map((e) => e.key)).toEqual(['macchinari', 'macchinari_2']);
    expect(c.documents.map((d) => d.required)).toEqual([true, false]);
    expect(() => parseCallContent(content({ ratePercent: '140' }))).toThrow(/troppo alto/);
    expect(() => parseCallContent(content({ maxGrant: '10,555' }))).toThrow(/due decimali/);
    expect(() => parseCallContent(content({ closesOn: isoDay(-5) }))).toThrow(/precedere/);
    expect(() => parseCallContent(content({ region: 'atlantide' }))).toThrow(/Regione/);
    expect(() => parseCallContent(content({ sourceUrl: 'http://x.it' }))).toThrow(/https/);
    expect(() =>
      parseCallContent(
        content({
          requirements: [
            { text: 'Campagna', condition: { fact: 'campaign.year', op: 'eq', value: 2026 } },
          ],
        }),
      ),
    ).toThrow(/campagna PAC/);
  });

  it('says only «potenzialmente compatibile», «da verificare» or «non compatibile»', () => {
    const v = {
      region: 'friuli_venezia_giulia',
      requirements: [
        { id: 'a', text: 'Ettari', condition: { fact: 'land.area', op: 'gte', value: 2 } },
      ],
    };
    const met = compatibilityOf(v, { 'company.region': 'friuli_venezia_giulia', 'land.area': 3 });
    expect(met.outcome).toBe('COMPATIBLE');
    expect(met.label).toBe('Potenzialmente compatibile');
    const missing = compatibilityOf(v, { 'company.region': 'friuli_venezia_giulia' });
    expect(missing.outcome).toBe('TO_VERIFY');
    expect(missing.requirements[1].reason).toMatch(/Superficie/);
    const wrongRegion = compatibilityOf(v, { 'company.region': 'veneto', 'land.area': 3 });
    expect(wrongRegion.outcome).toBe('NOT_COMPATIBLE');
    // A requirement only a person can check keeps it «da verificare».
    const textOnly = compatibilityOf(
      { region: null, requirements: [{ id: 'b', text: 'Impresa attiva', condition: null }] },
      {},
    );
    expect(textOnly.outcome).toBe('TO_VERIFY');
  });

  it('writes a short notice without the requirements', () => {
    const text = formatCallNotice({ callId: 'x', title: 'Macchinari', closesOn: '2027-01-31' });
    expect(text).toContain('31/01/2027');
    expect(text).toContain('solo un’indicazione');
  });
});

describe.runIf(Boolean(DATABASE_URL))('the calls for grants (Fase 7A-1)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const storage = new LocalStorageService(mkdtempSync(path.join(tmpdir(), 'calls-7a1-')));
  const org = { network: '', caa: '', member: '', outsider: '', crafts: '', off: '' };
  const people = {
    network: '',
    caa: '',
    member: '',
    outsider: '',
    crafts: '',
    off: '',
    author: '',
    checker: '',
  };

  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    orgId: string,
    userId: string,
    body?: unknown,
    role: 'ADMIN' | 'OPERATOR' = 'ADMIN',
  ) =>
    app
      .inject({
        method,
        url,
        headers: authHeaders(orgId, userId, role),
        ...(body === undefined ? {} : { payload: body as object }),
      })
      .then((res) => ({
        status: res.statusCode,
        body: res.json<{ data?: unknown; error?: { code: string } }>(),
      }));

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
      (await users.createUser(orgId, { email: `${name}-${run}@calls7a1.local`, role: 'ADMIN' })).id;
    org.network = await tenant('Rete bandi', 'generic', []);
    org.caa = await tenant('CAA bandi', 'generic', []);
    await prisma.tenant.update({ where: { id: org.network }, data: { type: 'NETWORK' } });
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    org.member = await tenant('Azienda socia', 'agri');
    org.outsider = await tenant('Azienda esterna', 'agri');
    org.crafts = await tenant('Bottega socia', 'artisan');
    org.off = await tenant('Azienda senza bandi', 'agri', []);
    people.network = await user(org.network, 'network');
    people.caa = await user(org.caa, 'caa');
    people.member = await user(org.member, 'member');
    people.outsider = await user(org.outsider, 'outsider');
    people.off = await user(org.off, 'off');
    people.crafts = await user(org.crafts, 'crafts');
    people.author = await user(org.network, 'platform-author');
    people.checker = await user(org.network, 'platform-checker');
    for (const child of [org.member, org.crafts, org.off]) {
      await prisma.organizationRelation.create({
        data: {
          parentOrgId: org.network,
          childOrgId: child,
          status: 'ACTIVE',
          startedAt: new Date(),
        },
      });
    }
    const profile = (orgId: string, region: string) =>
      prisma.companyProfileVersion.create({
        data: { orgId, version: 1, data: { common: { region } }, source: 'ORGANIZATION' },
      });
    await profile(org.member, 'friuli_venezia_giulia');
    await profile(org.outsider, 'veneto');

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3033',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-calls-7a1',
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

  const notices = (orgId: string, callId: string) =>
    prisma.outboxMessage.count({
      where: {
        tenantId: orgId,
        eventType: GRANT_CALL_PUBLISHED,
        payload: { path: ['callId'], equals: callId },
      },
    });

  it('publishes a call of the platform only with its source and a second person', async () => {
    const author = { orgId: null, userId: people.author };
    const checker = { orgId: null, userId: people.checker };
    const { callId, versionId } = await createCall(prisma, author, content());
    await expect(publishVersion(prisma, checker, versionId)).rejects.toThrow(/documento ufficiale/);
    await expect(
      setSource(prisma, storage, author, versionId, {
        fileName: 'bando.txt',
        content: Buffer.from('non un pdf'),
      }),
    ).rejects.toThrow(/PDF/);
    const withSource = await setSource(prisma, storage, author, versionId, {
      fileName: 'bando.pdf',
      content: PDF,
    });
    expect(withSource.source?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(withSource.missing).toEqual([]);
    await expect(publishVersion(prisma, author, versionId)).rejects.toThrow(/persona diversa/);
    const done = await publishVersion(prisma, checker, versionId);
    expect(done.version.state).toBe('PUBLISHED');

    // Once to the companies it may suit: in the region (to verify, the hectares are not known),
    // never to the one outside the region nor to the one without the function.
    expect(await notices(org.member, callId)).toBe(1);
    expect(await notices(org.outsider, callId)).toBe(0);
    expect(await notices(org.off, callId)).toBe(0);
    expect(await notices(org.crafts, callId)).toBe(0);

    // What was published never changes: the database refuses it too.
    await expect(
      prisma.grantCallVersion.update({ where: { id: versionId }, data: { title: 'Altro' } }),
    ).rejects.toThrow(/outside a draft/);

    // A correction is a new version; the previous one is replaced; no second notice.
    const draft = await newDraft(prisma, author, callId);
    await expect(newDraft(prisma, author, callId)).rejects.toThrow(/già una bozza/);
    await publishVersion(prisma, checker, draft.versionId);
    const owned = await getOwnedCall(prisma, checker, callId);
    expect(owned.versions.map((v) => [v.version, v.state])).toEqual([
      [2, 'PUBLISHED'],
      [1, 'SUPERSEDED'],
    ]);
    expect(await notices(org.member, callId)).toBe(1);
    // The platform sees how many companies follow it, never which.
    expect(owned.companies).toBeNull();
  });

  it('lets only a network or a CAA publish its own calls, seen by its companies', async () => {
    const refused = await call('POST', '/managed-calls', org.member, people.member, content());
    expect(refused.status).toBe(403);
    expect(refused.body.error?.code).toBe('CALL_NOT_PUBLISHER');
    expect(
      (await call('GET', '/platform/calls', org.member, people.member)).status,
    ).toBeGreaterThanOrEqual(401);

    const created = await call(
      'POST',
      '/managed-calls',
      org.network,
      people.network,
      content({ title: `Bando della rete ${run}`, region: null, sectors: ['agri', 'artisan'] }),
    );
    expect(created.status).toBe(201);
    const { callId, versionId } = created.body.data as { callId: string; versionId: string };
    await setSource(prisma, storage, { orgId: org.network, userId: people.network }, versionId, {
      fileName: 'bando-rete.pdf',
      content: PDF,
    });
    // Another network cannot touch it.
    expect(
      (await call('POST', `/managed-calls/versions/${versionId}/publish`, org.caa, people.caa))
        .status,
    ).toBe(404);
    // The same person of the network publishes it, named in the history.
    const published = await call(
      'POST',
      `/managed-calls/versions/${versionId}/publish`,
      org.network,
      people.network,
    );
    expect(published.status).toBe(200);

    const member = await call('GET', '/calls', org.member, people.member);
    expect((member.body.data as CompanyCallView[]).map((c) => c.callId)).toContain(callId);
    const crafts = await call('GET', `/calls/${callId}`, org.crafts, people.crafts);
    expect(crafts.status).toBe(200);
    // Not a member: not seen.
    expect((await call('GET', `/calls/${callId}`, org.outsider, people.outsider)).status).toBe(404);
    // The function off: nothing.
    const off = await call('GET', '/calls', org.off, people.off);
    expect(off.status).toBe(403);
    expect(off.body.error?.code).toBe('CALLS_OFF');

    // «Mi interessa»: the closing date enters the deadlines, to verify; the network sees it.
    const followed = await call('POST', `/calls/${callId}/follow`, org.member, people.member);
    expect(followed.status).toBe(201);
    expect((followed.body.data as CompanyCallView).followed?.version).toBe(1);
    expect((await call('POST', `/calls/${callId}/follow`, org.member, people.member)).status).toBe(
      409,
    );
    const deadline = await prisma.complianceDeadline.findFirstOrThrow({
      where: { tenantId: org.member, category: 'BANDO', grantInterest: { callId } },
    });
    expect(deadline.certainty).toBe('TO_VERIFY');
    expect(deadline.dueDate.toISOString().slice(0, 10)).toBe(isoDay(30));
    const owned = await call('GET', `/managed-calls/${callId}`, org.network, people.network);
    expect((owned.body.data as { companies: Array<{ orgId: string }> }).companies).toEqual([
      expect.objectContaining({ orgId: org.member }),
    ]);

    // Withdrawn: the deadline closes, the company still sees it as closed.
    await withdrawVersion(
      prisma,
      { orgId: org.network, userId: people.network },
      versionId,
      'Bando annullato dall’ente',
    );
    const closed = await prisma.complianceDeadline.findUniqueOrThrow({
      where: { id: deadline.id },
    });
    expect(closed.status).toBe('CLOSED');
    const seen = await call('GET', `/calls/${callId}`, org.member, people.member);
    expect((seen.body.data as CompanyCallView).closed).toBe(true);

    // Not following any more: the deadline goes with it.
    expect(
      (await call('DELETE', `/calls/${callId}/follow`, org.member, people.member)).status,
    ).toBe(200);
    expect(await prisma.complianceDeadline.count({ where: { id: deadline.id } })).toBe(0);
  });

  it('shows the calls to a CAA only through a delegation that covers them', async () => {
    const grant = async (types: string[]) => {
      const g = await prisma.accessGrant.create({
        data: {
          grantorOrgId: org.outsider,
          granteeType: 'ORGANIZATION',
          granteeOrgId: org.caa,
          scope: { types },
          operations: ['READ'],
          validUntil: new Date(Date.now() + 30 * DAY),
        },
      });
      await prisma.accessGrantBeneficiary.create({
        data: { grantId: g.id, userId: people.caa, status: 'ACTIVE' },
      });
      return g.id;
    };
    const practicesOnly = await grant(['practices']);
    const refused = await call('GET', `/grants/${practicesOnly}/calls`, org.caa, people.caa);
    expect(refused.status).toBe(403);
    expect(refused.body.error?.code).toBe('CALLS_NOT_DELEGATED');
    await prisma.accessGrant.update({
      where: { id: practicesOnly },
      data: { status: 'REVOKED', revokedAt: new Date() },
    });
    const withCalls = await grant(['calls']);
    const seen = await call('GET', `/grants/${withCalls}/calls`, org.caa, people.caa);
    expect(seen.status).toBe(200);
    const list = seen.body.data as CompanyCallView[];
    // The platform call is outside the region of the company: «non compatibile», with the reason.
    const platform = list.find(
      (c) => c.publisher === 'SinfonIA' && c.version.title.includes('di prova'),
    );
    expect(platform?.compatibility.outcome).toBe('NOT_COMPATIBLE');
    expect(
      await prisma.auditLog.count({
        where: {
          tenantId: org.outsider,
          eventType: 'DELEGATED_ACCESS',
          payload: { path: ['action'], equals: 'calls.read' },
        },
      }),
    ).toBeGreaterThan(0);
  });
});
