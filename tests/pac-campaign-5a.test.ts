/**
 * Fase 5A (PAC-01, PAC-02, PAC-03): the CAP campaign of a company. The platform keeps the catalog
 * of the interventions (unverified until checked); a campaign has a paying agency, interventions,
 * surfaces of the plots, a state with its history (never changed) and the proof of the delivery;
 * what may be wrong is shown «da verificare» and never blocks.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { reasonRequired } from '../src/core/pac/pac-campaign.service.js';
import {
  appliesTo,
  cleanIntervention,
  createPlatformIntervention,
  PacError,
  updatePlatformIntervention,
  verifyPlatformInterventions,
} from '../src/core/pac/pac-interventions.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe('rules of a CAP campaign (Fase 5A)', () => {
  it('asks a reason to go back, to ask an integration and to close a draft', () => {
    expect(reasonRequired('DRAFT', 'COLLECTING')).toBe(false);
    expect(reasonRequired('CHECKING', 'READY')).toBe(false);
    expect(reasonRequired('READY', 'DELIVERED')).toBe(false);
    expect(reasonRequired('DELIVERED', 'CLOSED')).toBe(false);
    expect(reasonRequired('TO_INTEGRATE', 'CHECKING')).toBe(false);
    expect(reasonRequired('TO_INTEGRATE', 'DELIVERED')).toBe(false);
    expect(reasonRequired('READY', 'CHECKING')).toBe(true);
    expect(reasonRequired('COLLECTING', 'DRAFT')).toBe(true);
    expect(reasonRequired('DELIVERED', 'TO_INTEGRATE')).toBe(true);
    expect(reasonRequired('DRAFT', 'CLOSED')).toBe(true);
  });

  it('reads the campaigns an intervention applies to, open ends included', () => {
    expect(appliesTo({ fromYear: null, toYear: null }, 2027)).toBe(true);
    expect(appliesTo({ fromYear: 2023, toYear: 2027 }, 2027)).toBe(true);
    expect(appliesTo({ fromYear: 2028, toYear: null }, 2027)).toBe(false);
    expect(appliesTo({ fromYear: null, toYear: 2026 }, 2027)).toBe(false);
  });

  it('refuses an intervention that cannot be right', () => {
    const base = { code: 'ECO-1', name: 'Ecoschema 1', type: 'ECOSCHEME' as const };
    expect(cleanIntervention({ ...base, code: '  ECO-1 ' }).code).toBe('ECO-1');
    expect(() => cleanIntervention({ ...base, code: ' ' })).toThrow(PacError);
    expect(() => cleanIntervention({ ...base, fromYear: 2028, toYear: 2027 })).toThrow(
      /prima della prima/,
    );
    expect(() => cleanIntervention({ ...base, fromYear: 1990 })).toThrow(PacError);
    expect(() => cleanIntervention({ ...base, sourceUrl: 'javascript:alert(1)' })).toThrow(/https/);
  });
});

type Json = {
  data: Record<string, unknown> & Array<Record<string, unknown>>;
  error?: { code: string; message: string };
};

describe.runIf(Boolean(DATABASE_URL))('CAP campaigns of Fase 5A with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  const YEAR = 2027;
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', other: '', studio: '', off: '' };
  const people = {
    admin: '',
    operator: '',
    member: '',
    stranger: '',
    consultant: '',
    offAdmin: '',
    platform: '',
  };
  const grants = { land: '', read: '', write: '' };
  const docs = { receipt: '', foreign: '' };
  const catalog = { eco: '', direct: '', old: '', foreign: '' };

  const as = (who: Exclude<keyof typeof people, 'platform'>) => {
    const of = {
      admin: ['farm', 'ADMIN'],
      operator: ['farm', 'OPERATOR'],
      member: ['farm', 'MEMBER'],
      stranger: ['other', 'ADMIN'],
      consultant: ['studio', 'ADMIN'],
      offAdmin: ['off', 'ADMIN'],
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

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: `Azienda 5A ${run}`, module: 'agri' })).id;
    org.other = (await tenants.createTenant({ name: `Altra 5A ${run}`, module: 'agri' })).id;
    org.studio = (await tenants.createTenant({ name: `CAA 5A ${run}`, module: 'generic' })).id;
    org.off = (await tenants.createTenant({ name: `Spenta 5A ${run}`, module: 'agri' })).id;
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@pac5a.local`, role })).id;
    people.admin = await user(org.farm, 'admin', 'ADMIN');
    people.operator = await user(org.farm, 'operator', 'OPERATOR');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.stranger = await user(org.other, 'stranger', 'ADMIN');
    people.consultant = await user(org.studio, 'consultant', 'ADMIN');
    people.offAdmin = await user(org.off, 'off', 'ADMIN');
    people.platform = await user(org.studio, 'platform', 'ADMIN');
    await prisma.tenant.updateMany({
      where: { id: { in: [org.farm, org.other] } },
      data: { enabledFeatures: ['land', 'pac_campaign'] },
    });
    await prisma.tenant.update({ where: { id: org.off }, data: { enabledFeatures: ['land'] } });

    const document = async (orgId: string, title: string) =>
      (
        await prisma.companyDocument.create({
          data: { orgId, title, category: 'identity', source: 'dashboard' },
        })
      ).id;
    docs.receipt = await document(org.farm, `Ricevuta domanda PAC ${run}`);
    docs.foreign = await document(org.other, `Ricevuta altrui ${run}`);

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
    grants.land = await grant(['practices', 'land'], ['READ', 'UPDATE']);
    grants.read = await grant(['practices', 'pac'], ['READ']);
    grants.write = await grant(['practices', 'pac', 'documents'], ['READ', 'UPDATE']);

    const platform = { userId: people.platform };
    catalog.eco = (
      await createPlatformIntervention(prisma, platform, {
        code: `ECO-4-${run}`,
        name: 'Ecoschema 4 – Sistemi foraggeri estensivi',
        type: 'ECOSCHEME',
        fromYear: 2023,
        toYear: 2027,
        sourceUrl: 'https://www.example.org/psp',
      })
    ).id;
    catalog.direct = (
      await createPlatformIntervention(prisma, platform, {
        code: `BISS-${run}`,
        name: 'Sostegno di base al reddito',
        type: 'DIRECT_PAYMENT',
      })
    ).id;
    catalog.old = (
      await createPlatformIntervention(prisma, platform, {
        code: `OLD-${run}`,
        name: 'Intervento finito',
        type: 'OTHER',
        toYear: 2022,
      })
    ).id;
    catalog.foreign = (
      await prisma.pacIntervention.create({
        data: { orgId: org.other, code: `MIO-${run}`, name: 'Solo dell’altra', type: 'OTHER' },
      })
    ).id;

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3030',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-pac-5a',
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

  let campaign = '';
  let ecoLine = '';
  let directLine = '';
  let plot = '';

  it('is there only when «Campagne PAC» is on, and changed only by staff', async () => {
    const off = await call('GET', '/pac/campaigns', as('offAdmin'));
    expect(off.status).toBe(403);
    expect(off.body.error?.code).toBe('PAC_OFF');

    const byMember = await call('POST', '/pac/campaigns', as('member'), { year: YEAR });
    expect(byMember.status).toBe(403);
    // A member reads the campaigns of the company.
    expect((await call('GET', '/pac/campaigns', as('member'))).status).toBe(200);

    const created = await call('POST', '/pac/campaigns', as('admin'), {
      year: YEAR,
      payingAgency: null,
    });
    expect(created.status).toBe(201);
    campaign = created.body.data.id as string;
    const twice = await call('POST', '/pac/campaigns', as('operator'), { year: YEAR });
    expect(twice.status).toBe(409);
    expect(twice.body.error?.code).toBe('PAC_EXISTS');
    expect((await call('POST', '/pac/campaigns', as('admin'), { year: 1999 })).status).toBe(400);

    const [row] = (await call('GET', '/pac/campaigns', as('admin'))).body.data;
    expect(row).toMatchObject({ year: YEAR, state: 'DRAFT', stateLabel: 'Bozza', area: 0 });
    // Another company never sees it.
    expect((await call('GET', `/pac/campaigns/${campaign}`, as('stranger'))).status).toBe(404);
  });

  it('offers the catalog of the platform and the company’s own, never another company’s', async () => {
    const choices = (await call('GET', `/pac/interventions?year=${YEAR}`, as('admin'))).body
      .data as unknown as Array<{ id: string; verified: boolean }>;
    const ids = choices.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining([catalog.eco, catalog.direct]));
    expect(ids).not.toContain(catalog.old);
    expect(ids).not.toContain(catalog.foreign);
    expect(choices.find((c) => c.id === catalog.eco)?.verified).toBe(false);

    // The platform verifies; any change asks it again.
    expect(
      await verifyPlatformInterventions(prisma, { userId: people.platform }, [
        catalog.eco,
        catalog.direct,
        catalog.foreign,
      ]),
    ).toEqual({ verified: 2 });
    const changed = await updatePlatformIntervention(prisma, catalog.direct, {
      code: `BISS-${run}`,
      name: 'Sostegno di base al reddito per la sostenibilità',
      type: 'DIRECT_PAYMENT',
    });
    expect(changed.verified).toBe(false);

    // A company writes its own: unverified, and the database refuses to verify it.
    const own = await call('POST', '/pac/interventions', as('operator'), {
      code: 'SRA-x',
      name: 'Intervento regionale',
      type: 'RURAL_DEVELOPMENT',
    });
    expect(own.status).toBe(201);
    expect(own.body.data).toMatchObject({ own: true, verified: false });
    await expect(
      prisma.pacIntervention.update({
        where: { id: own.body.data.id as string },
        data: { verification: 'VERIFIED' },
      }),
    ).rejects.toThrow();
    // Not seen by the other company.
    const theirs = (await call('GET', '/pac/interventions', as('stranger'))).body
      .data as unknown as Array<{
      id: string;
    }>;
    expect(theirs.map((t) => t.id)).not.toContain(own.body.data.id);

    // The console is for the platform only.
    expect([401, 403]).toContain(
      (await call('GET', '/platform/pac-interventions', as('admin'))).status,
    );
  });

  it('adds interventions once, from the catalog the company sees', async () => {
    const eco = await call('POST', `/pac/campaigns/${campaign}/interventions`, as('admin'), {
      interventionId: catalog.eco,
      status: 'REQUESTED',
    });
    expect(eco.status).toBe(201);
    ecoLine = eco.body.data.id as string;
    const again = await call('POST', `/pac/campaigns/${campaign}/interventions`, as('admin'), {
      interventionId: catalog.eco,
    });
    expect(again.status).toBe(409);
    const foreign = await call('POST', `/pac/campaigns/${campaign}/interventions`, as('admin'), {
      interventionId: catalog.foreign,
    });
    expect(foreign.status).toBe(400);
    directLine = (
      await call('POST', `/pac/campaigns/${campaign}/interventions`, as('admin'), {
        interventionId: catalog.direct,
      })
    ).body.data.id as string;
    const old = await call('POST', `/pac/campaigns/${campaign}/interventions`, as('admin'), {
      interventionId: catalog.old,
    });
    expect(old.status).toBe(201);
    const removed = await call(
      'DELETE',
      `/pac/campaign-interventions/${old.body.data.id as string}`,
      as('admin'),
    );
    expect(removed.status).toBe(200);
  });

  it('takes surfaces from the plots and shows what to check', async () => {
    const parcel = (
      await call('POST', '/land/parcels', as('admin'), {
        municipality: 'Cormons',
        sheet: '7',
        number: '88',
        cadastralArea: 20_000,
      })
    ).body.data.id as string;
    plot = (await call('POST', '/land/plots', as('admin'), { name: `Prato ${run}` })).body.data
      .id as string;
    await call('POST', `/land/plots/${plot}/links`, as('admin'), {
      parcelId: parcel,
      area: 10_000,
      from: `${YEAR - 1}-01-01`,
    });
    const strangerPlot = (await call('POST', '/land/plots', as('stranger'), { name: 'Altro' })).body
      .data.id as string;

    const refused = await call(
      'POST',
      `/pac/campaign-interventions/${ecoLine}/surfaces`,
      as('admin'),
      { items: [{ plotId: strangerPlot, area: 1_000 }] },
    );
    expect(refused.status).toBe(400);
    const added = await call(
      'POST',
      `/pac/campaign-interventions/${ecoLine}/surfaces`,
      as('operator'),
      {
        items: [
          { plotId: plot, crop: 'Prato polifita', area: 8_000 },
          { plotId: plot, crop: 'Erba medica', area: 4_000 },
        ],
      },
    );
    expect(added.status).toBe(201);
    expect(added.body.data).toEqual({ added: 2 });

    const c = (await call('GET', `/pac/campaigns/${campaign}`, as('admin'))).body
      .data as unknown as {
      area: number;
      checks: Array<Record<string, unknown>>;
      lines: Array<{ id: string; area: number; verified: boolean }>;
    };
    expect(c.area).toBe(12_000);
    expect(c.lines.find((l) => l.id === ecoLine)).toMatchObject({ area: 12_000, verified: true });
    expect(c.checks).toEqual(
      expect.arrayContaining([
        { code: 'NO_PAYING_AGENCY' },
        expect.objectContaining({ code: 'INTERVENTION_UNVERIFIED', interventionId: directLine }),
        expect.objectContaining({
          code: 'SURFACE_OVER_PLOT',
          interventionId: ecoLine,
          plotId: plot,
          area: 12_000,
          plotArea: 10_000,
        }),
        {
          code: 'PLOT_WITHOUT_TENURE',
          plotId: plot,
          plotName: `Prato ${run}`,
          parcels: ['Cormons, foglio 7, particella 88'],
        },
      ]),
    );

    // A lease for the year takes the warning away; an agency too.
    await call('POST', `/land/parcels/${parcel}/tenures`, as('admin'), {
      kind: 'AFFITTO',
      from: `${YEAR}-01-01`,
      to: `${YEAR + 5}-12-31`,
    });
    await call('PATCH', `/pac/campaigns/${campaign}`, as('admin'), { payingAgency: 'AGEA' });
    const after = (await call('GET', `/pac/campaigns/${campaign}`, as('admin'))).body
      .data as unknown as {
      checks: Array<{ code: string }>;
    };
    const codes = after.checks.map((x) => x.code);
    expect(codes).not.toContain('PLOT_WITHOUT_TENURE');
    expect(codes).not.toContain('NO_PAYING_AGENCY');
  });

  it('proposes the surfaces of the approved crop plan of the year', async () => {
    const none = (await call('GET', `/pac/campaigns/${campaign}/crop-plan`, as('admin'))).body.data;
    expect(none).toEqual({ version: null, approvedAt: null, lines: [] });
    await call('POST', `/land/crop-plans/${YEAR}/lines`, as('admin'), {
      plotId: plot,
      crop: 'Mais',
      area: 9_000,
    });
    await call('POST', `/land/crop-plans/${YEAR}/approve`, as('admin'));
    const proposal = (await call('GET', `/pac/campaigns/${campaign}/crop-plan`, as('admin'))).body
      .data;
    expect(proposal).toMatchObject({
      version: 1,
      lines: [{ plotId: plot, plotName: `Prato ${run}`, crop: 'Mais', area: 9_000 }],
    });
  });

  it('moves through its states, with reasons, the receipt and a history never changed', async () => {
    const state = (to: string, extra: object = {}, who = as('admin')) =>
      call('POST', `/pac/campaigns/${campaign}/state`, who, { to, ...extra });

    const jump = await state('READY');
    expect(jump.status).toBe(409);
    expect(jump.body.error?.code).toBe('PAC_TRANSITION');
    expect((await state('COLLECTING')).status).toBe(200);
    expect((await state('CHECKING')).status).toBe(200);
    expect((await state('READY')).status).toBe(200);

    // Ready: nothing changes until it goes back to «verifica», with a reason.
    const locked = await call('PATCH', `/pac/campaigns/${campaign}`, as('admin'), { notes: 'x' });
    expect(locked.status).toBe(409);
    expect(locked.body.error?.code).toBe('PAC_LOCKED');
    expect(
      (await call('DELETE', `/pac/campaign-interventions/${directLine}`, as('admin'))).status,
    ).toBe(409);
    expect((await state('CHECKING')).status).toBe(400);
    expect((await state('CHECKING', { reason: 'Manca una superficie' })).status).toBe(200);
    expect((await state('READY')).status).toBe(200);

    // Delivered: only with a receipt of the archive of the company.
    expect((await state('DELIVERED')).status).toBe(400);
    expect((await state('DELIVERED', { documentId: docs.foreign })).status).toBe(400);
    const delivered = await state('DELIVERED', { documentId: docs.receipt });
    expect(delivered.status).toBe(200);

    const c = (await call('GET', `/pac/campaigns/${campaign}`, as('admin'))).body
      .data as unknown as {
      state: string;
      deliveredAt: string | null;
      delivery: { id: string } | null;
      editable: boolean;
      next: Array<{ state: string; reason: boolean; document: boolean }>;
      events: Array<{ fromState: string | null; toState: string; reason: string | null }>;
    };
    expect(c).toMatchObject({ state: 'DELIVERED', editable: false });
    expect(c.deliveredAt).not.toBeNull();
    expect(c.delivery?.id).toBe(docs.receipt);
    expect(c.next).toEqual([
      { state: 'TO_INTEGRATE', label: 'Da integrare', reason: true, document: false },
      { state: 'CLOSED', label: 'Chiusa', reason: false, document: false },
    ]);
    expect(c.events.map((e) => e.toState)).toEqual([
      'DELIVERED',
      'READY',
      'CHECKING',
      'READY',
      'CHECKING',
      'COLLECTING',
      'DRAFT',
    ]);
    expect(c.events[2]).toMatchObject({ fromState: 'READY', reason: 'Manca una superficie' });

    // A member reads the campaign but not the proof of the delivery (not their document).
    const byMember = (await call('GET', `/pac/campaigns/${campaign}`, as('member'))).body.data;
    expect(byMember).toMatchObject({ delivery: null, practices: null });

    const [event] = await prisma.pacCampaignEvent.findMany({
      where: { campaignId: campaign },
      take: 1,
    });
    const [{ app: appRole }] = await prisma.$queryRaw<Array<{ app: boolean }>>`
      SELECT NOT has_table_privilege(current_user, 'pac_campaign_event', 'UPDATE') AS app`;
    await expect(
      prisma.$executeRaw`UPDATE pac_campaign_event SET reason = 'x' WHERE id = ${event.id}::uuid`,
    ).rejects.toThrow(appRole ? /permission denied/ : /updates are not allowed/);

    const audit = await prisma.auditLog.findMany({
      where: { tenantId: org.farm, eventType: { startsWith: 'PAC_' } },
      select: { eventType: true },
    });
    expect(audit.map((a) => a.eventType)).toEqual(
      expect.arrayContaining([
        'PAC_CAMPAIGN_CREATED',
        'PAC_CAMPAIGN_STATE_CHANGED',
        'PAC_CAMPAIGN_INTERVENTION_ADDED',
        'PAC_CAMPAIGN_SURFACES_ADDED',
        'PAC_INTERVENTION_CREATED',
      ]),
    );
  });

  it('shows the CAP practices of the same year to who reads the practices', async () => {
    const practice = await prisma.practice.create({
      data: {
        tenantId: org.farm,
        userId: people.admin,
        payload: {
          schemaVersion: 1,
          type: 'agri_cap_practice',
          name: `Domanda PAC ${YEAR}`,
          fields: { campaignYear: YEAR },
        },
      },
    });
    await prisma.practice.create({
      data: {
        tenantId: org.farm,
        userId: people.admin,
        payload: {
          schemaVersion: 1,
          type: 'agri_cap_practice',
          name: 'Domanda PAC di un altro anno',
          fields: { campaignYear: YEAR - 1 },
        },
      },
    });
    const c = (await call('GET', `/pac/campaigns/${campaign}`, as('operator'))).body
      .data as unknown as {
      practices: Array<{ id: string; name: string }>;
    };
    expect(c.practices).toEqual([
      expect.objectContaining({ id: practice.id, name: `Domanda PAC ${YEAR}` }),
    ]);
  });

  it('works through a delegation only when it covers the campaigns', async () => {
    const notCovered = await call('GET', `/grants/${grants.land}/pac/campaigns`, as('consultant'));
    expect(notCovered.status).toBe(403);
    expect(notCovered.body.error?.code).toBe('PAC_NOT_DELEGATED');

    const read = await call(
      'GET',
      `/grants/${grants.read}/pac/campaigns/${campaign}`,
      as('consultant'),
    );
    expect(read.status).toBe(200);
    // No documents in the delegation: the receipt is not shown; the practices are.
    expect(read.body.data.delivery).toBeNull();
    expect(read.body.data.practices).not.toBeNull();
    const cannot = await call(
      'POST',
      `/grants/${grants.read}/pac/campaigns/${campaign}/state`,
      as('consultant'),
      { to: 'TO_INTEGRATE', reason: 'Richiesta documenti' },
    );
    expect(cannot.status).toBe(403);

    const moved = await call(
      'POST',
      `/grants/${grants.write}/pac/campaigns/${campaign}/state`,
      as('consultant'),
      { to: 'TO_INTEGRATE', reason: 'Richiesta documenti dall’organismo pagatore' },
    );
    expect(moved.status).toBe(200);
    const after = (
      await call('GET', `/grants/${grants.write}/pac/campaigns/${campaign}`, as('consultant'))
    ).body.data as unknown as {
      state: string;
      editable: boolean;
      delivery: { id: string } | null;
      events: Array<{ byDelegation: boolean }>;
    };
    expect(after).toMatchObject({ state: 'TO_INTEGRATE', editable: true });
    expect(after.delivery?.id).toBe(docs.receipt);
    expect(after.events[0].byDelegation).toBe(true);
    const plots = (await call('GET', `/grants/${grants.write}/pac/plots`, as('consultant'))).body
      .data as unknown as Array<{ id: string; area: number }>;
    expect(plots).toContainEqual({ id: plot, name: `Prato ${run}`, area: 10_000 });
  });
});
