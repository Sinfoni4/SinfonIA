/**
 * Fase 6C-1 (PAC-10): the dashboard of the work on the assisted companies. Only the companies
 * whose delegation the person can use; the packages of that delegation only; the requests
 * waiting for an answer, the open anomaly cases and the CAP deadlines overdue or within 30 days;
 * reading it is a use of each delegation, recorded once a day.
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
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { WorkDashboard } from '../src/core/pac/pac-dashboard.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;

describe.runIf(Boolean(DATABASE_URL))('the work dashboard of a CAA (Fase 6C-1)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  const YEAR = Number(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric' }).format(
      new Date(),
    ),
  );
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', quiet: '', other: '', caa: '', otherCaa: '' };
  const people = { farmAdmin: '', operator: '', outsider: '', otherOperator: '' };
  const grants = { farm: '', quiet: '', other: '', farmToOther: '' };
  let campaign = '';

  const dashboard = async (userId: string, orgId = org.caa) => {
    const res = await app.inject({
      method: 'GET',
      url: '/grants/work-dashboard',
      headers: authHeaders(orgId, userId, 'OPERATOR'),
    });
    expect(res.statusCode).toBe(200);
    return res.json<{ data: WorkDashboard }>().data;
  };
  const isoDay = (offset: number) => new Date(Date.now() + offset * DAY);

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    const company = async (name: string, pac: boolean) => {
      const id = (await tenants.createTenant({ name: `${name} ${run}`, module: 'agri' })).id;
      if (pac) {
        await prisma.tenant.update({ where: { id }, data: { enabledFeatures: ['pac_campaign'] } });
      }
      return id;
    };
    org.farm = await company('Azienda Uno', true);
    org.quiet = await company('Azienda senza PAC', false);
    org.other = await company('Azienda di un altro CAA', true);
    org.caa = (await tenants.createTenant({ name: `CAA ${run}`, module: 'generic' })).id;
    org.otherCaa = (await tenants.createTenant({ name: `Altro CAA ${run}`, module: 'generic' })).id;
    for (const id of [org.caa, org.otherCaa]) {
      await prisma.tenant.update({ where: { id }, data: { type: 'CAA' } });
    }
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR') =>
      (await users.createUser(orgId, { email: `${name}-${run}@caa6c1.local`, role })).id;
    people.farmAdmin = await user(org.farm, 'farm-admin', 'ADMIN');
    people.operator = await user(org.caa, 'operator', 'OPERATOR');
    people.outsider = await user(org.caa, 'outsider', 'OPERATOR');
    people.otherOperator = await user(org.otherCaa, 'other-operator', 'OPERATOR');
    const until = new Date(Date.now() + 60 * DAY);
    const grant = async (grantorOrgId: string, granteeOrgId: string, beneficiary: string) => {
      const g = await prisma.accessGrant.create({
        data: {
          grantorOrgId,
          granteeType: 'ORGANIZATION',
          granteeOrgId,
          scope: { types: ['practices', 'pac'] },
          operations: ['READ', 'UPDATE', 'EXPORT'],
          validUntil: until,
        },
      });
      await prisma.accessGrantBeneficiary.create({
        data: { grantId: g.id, userId: beneficiary, status: 'ACTIVE' },
      });
      return g.id;
    };
    grants.farm = await grant(org.farm, org.caa, people.operator);
    grants.quiet = await grant(org.quiet, org.caa, people.operator);
    grants.other = await grant(org.other, org.otherCaa, people.otherOperator);
    grants.farmToOther = await grant(org.farm, org.otherCaa, people.otherOperator);

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3031',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-caa-6c1',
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
    const created = await app.inject({
      method: 'POST',
      url: '/pac/campaigns',
      headers: authHeaders(org.farm, people.farmAdmin, 'ADMIN'),
      payload: { year: YEAR },
    });
    expect(created.statusCode).toBe(201);
    campaign = created.json<{ data: { id: string } }>().data.id;

    // The work on the campaign of the farm (dato di prova).
    const request = (message: string, state: 'OPEN' | 'ANSWERED', due: Date | null) =>
      prisma.pacCampaignRequest.create({
        data: {
          orgId: org.farm,
          campaignId: campaign,
          message,
          state,
          dueDate: due,
          openerOrgId: org.caa,
          grantId: grants.farm,
          byDelegation: true,
          createdAt: new Date(Date.now() - 5 * DAY),
        },
      });
    await request(`Manca il contratto di affitto ${run}`, 'OPEN', isoDay(-2));
    await request(`Già risposta ${run}`, 'ANSWERED', null);
    await prisma.pacAnomalyCase.create({
      data: {
        orgId: org.farm,
        campaignId: campaign,
        kind: 'AMS_SIGNAL',
        source: 'app AGEA',
        receivedOn: isoDay(-10),
        description: `Descrizione riservata ${run}`,
        dueDate: isoDay(-1),
        openerOrgId: org.farm,
      },
    });
    const pkg = (grantId: string, state: 'PREPARED' | 'APPROVED', byDelegation: boolean) =>
      prisma.pacPackage.create({
        data: {
          orgId: org.farm,
          campaignId: campaign,
          grantId,
          recipientName: 'CAA',
          state,
          fileName: 'pacchetto.zip',
          storagePath: `prova/${randomUUID()}.zip`,
          sha256: '0'.repeat(64),
          fileSize: 1,
          files: 0,
          manifest: {},
          byDelegation,
        },
      });
    await pkg(grants.farm, 'PREPARED', true);
    await pkg(grants.farm, 'APPROVED', false);
    // Prepared by the company and not approved: not the delegate's to see.
    await pkg(grants.farm, 'PREPARED', false);
    // For another CAA: never shown here.
    await pkg(grants.farmToOther, 'APPROVED', false);
    const deadline = (title: string, offset: number, status: 'OPEN' | 'CLOSED' = 'OPEN') =>
      prisma.complianceDeadline.create({
        data: {
          tenantId: org.farm,
          category: 'PAC',
          title: `${title} ${run}`,
          dueDate: isoDay(offset),
          status,
        },
      });
    await deadline('Scaduta', -3);
    await deadline('Tra dieci giorni', 10);
    await deadline('Tra due mesi', 60);
    await deadline('Chiusa', 5, 'CLOSED');
  });

  afterAll(async () => {
    await app?.close();
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  it('shows only the companies of the usable delegations, with their work', async () => {
    const data = await dashboard(people.operator);
    expect(data.companies.map((c) => c.orgId).sort()).toEqual([org.farm, org.quiet].sort());
    const farm = data.companies.find((c) => c.orgId === org.farm)!;
    expect(farm.campaign).toMatchObject({ id: campaign, year: YEAR, state: 'DRAFT' });
    expect(farm.requests).toMatchObject({ waiting: 1, oldestWaitingDays: 5 });
    expect(farm.packages).toEqual({ toApprove: 1, toDownload: 1 });
    expect(farm.anomalies).toEqual({ open: 1, overdue: 1 });
    expect(farm.nextDeadline?.title).toBe(`Scaduta ${run}`);
    const quiet = data.companies.find((c) => c.orgId === org.quiet)!;
    expect(quiet).toMatchObject({ pac: true, pacOff: true, campaign: null });

    expect(data.summary).toMatchObject({
      companies: 2,
      withPac: 1,
      requestsWaiting: 1,
      packagesToApprove: 1,
      packagesToDownload: 1,
      anomaliesOpen: 1,
      anomaliesOverdue: 1,
      deadlinesOverdue: 1,
      deadlinesNext: 1,
    });
    expect(data.summary.campaigns).toEqual([{ state: 'DRAFT', label: 'Bozza', count: 1 }]);
    expect(data.queues.requests).toEqual([
      expect.objectContaining({
        company: `Azienda Uno ${run}`,
        message: `Manca il contratto di affitto ${run}`,
        overdue: true,
        ageDays: 5,
      }),
    ]);
    expect(data.queues.packages.map((p) => p.state).sort()).toEqual(['APPROVED', 'PREPARED']);
    expect(data.queues.packages.every((p) => p.grantId === grants.farm)).toBe(true);
    // The anomaly: kind, source and deadline, never the description.
    expect(data.queues.anomalies).toEqual([
      expect.objectContaining({ source: 'app AGEA', overdue: true }),
    ]);
    expect(JSON.stringify(data)).not.toContain('Descrizione riservata');
    expect(data.deadlines.map((d) => d.title)).toEqual([
      `Scaduta ${run}`,
      `Tra dieci giorni ${run}`,
    ]);
  });

  it('shows nothing of the companies a person cannot follow', async () => {
    // Not a beneficiary of the delegations of the CAA.
    const outsider = await dashboard(people.outsider);
    expect(outsider.companies).toEqual([]);
    expect(outsider.summary.companies).toBe(0);
    // Another CAA sees its own companies and only its own package of the farm.
    const other = await dashboard(people.otherOperator, org.otherCaa);
    expect(other.companies.map((c) => c.orgId).sort()).toEqual([org.farm, org.other].sort());
    expect(other.queues.packages.map((p) => p.grantId)).toEqual([grants.farmToOther]);
  });

  it('records the reading in the log of each company once a day', async () => {
    await dashboard(people.operator);
    await dashboard(people.operator);
    const readings = await prisma.auditLog.findMany({
      where: {
        tenantId: org.farm,
        userId: people.operator,
        eventType: 'DELEGATED_ACCESS',
        payload: { path: ['action'], equals: 'pac.dashboard' },
      },
    });
    expect(readings).toHaveLength(1);
    expect(readings[0]?.payload).toMatchObject({ grantId: grants.farm });
    // A delegation without the campaigns turned on is not read: nothing recorded there.
    const quiet = await prisma.auditLog.count({
      where: {
        tenantId: org.quiet,
        eventType: 'DELEGATED_ACCESS',
        payload: { path: ['action'], equals: 'pac.dashboard' },
      },
    });
    expect(quiet).toBe(0);
  });

  it('is empty for an organization that received no delegation', async () => {
    const data = await dashboard(people.farmAdmin, org.farm);
    expect(data.companies).toEqual([]);
    expect(data.queues).toEqual({ requests: [], packages: [], anomalies: [] });
  });
});
