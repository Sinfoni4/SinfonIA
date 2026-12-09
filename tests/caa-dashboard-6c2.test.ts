/**
 * Fase 6C-2 (PAC-10, second part): the processing times on the companies a person can follow,
 * shown only from 5 companies; the workloads of the people, only for who manages them; the CSV
 * of the progress, only of the delegations that allow exporting and recorded in each company;
 * the CAP campaigns of the year by state for a network (I8, rules D4).
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { median, percentile90 } from '../src/core/pac/pac-dashboard-team.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { NetworkStats } from '../src/core/network/network-stats.service.js';
import type {
  DashboardExport,
  DashboardTimes,
  TeamWorkload,
} from '../src/core/pac/pac-dashboard-team.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;

describe('median and 90th percentile', () => {
  it('take the middle and the nearest rank', () => {
    expect(median([])).toBeNull();
    expect(median([1, 2, 3])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(percentile90([1, 2, 3, 4, 5])).toBe(5);
    expect(percentile90([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toBe(9);
  });
});

describe.runIf(Boolean(DATABASE_URL))('the CAA dashboard, second part (Fase 6C-2)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  const YEAR = Number(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric' }).format(
      new Date(),
    ),
  );
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let caa = '';
  let network = '';
  const people = { caaAdmin: '', operator: '', networkAdmin: '' };
  // Five companies that allow exporting, one that does not.
  const companies: Array<{ orgId: string; grantId: string; campaignId: string; name: string }> = [];
  let closed = { orgId: '', grantId: '', name: '' };

  const get = <T>(url: string, orgId: string, userId: string, role: 'ADMIN' | 'OPERATOR') =>
    app.inject({ method: 'GET', url, headers: authHeaders(orgId, userId, role) }).then((res) => ({
      status: res.statusCode,
      data: res.statusCode === 200 ? res.json<{ data: T }>().data : (null as T | null),
    }));

  /** A request answered after `days` days and a package received after twice as many. */
  const work = async (c: (typeof companies)[number], days: number) => {
    const answeredAt = new Date(Date.now() - 60_000);
    const request = await prisma.pacCampaignRequest.create({
      data: {
        orgId: c.orgId,
        campaignId: c.campaignId,
        message: 'Documento mancante (dato di prova)',
        state: 'ANSWERED',
        openerOrgId: caa,
        openedBy: people.operator,
        grantId: c.grantId,
        byDelegation: true,
        createdAt: new Date(answeredAt.getTime() - days * DAY),
        answeredAt,
      },
    });
    await prisma.pacCampaignRequestAnswer.create({
      data: { orgId: c.orgId, requestId: request.id, note: 'Eccolo', createdAt: answeredAt },
    });
    await prisma.pacPackage.create({
      data: {
        orgId: c.orgId,
        campaignId: c.campaignId,
        grantId: c.grantId,
        recipientName: 'CAA',
        state: 'RECEIVED',
        fileName: 'pacchetto.zip',
        storagePath: `prova/${randomUUID()}.zip`,
        sha256: '0'.repeat(64),
        fileSize: 1,
        files: 0,
        manifest: {},
        createdAt: new Date(answeredAt.getTime() - 2 * days * DAY),
        receivedAt: answeredAt,
      },
    });
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    caa = (await tenants.createTenant({ name: `CAA 6C2 ${run}`, module: 'generic' })).id;
    network = (await tenants.createTenant({ name: `Rete 6C2 ${run}`, module: 'generic' })).id;
    await prisma.tenant.update({ where: { id: caa }, data: { type: 'CAA' } });
    await prisma.tenant.update({ where: { id: network }, data: { type: 'NETWORK' } });
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR') =>
      (await users.createUser(orgId, { email: `${name}-${run}@caa6c2.local`, role })).id;
    people.caaAdmin = await user(caa, 'caa-admin', 'ADMIN');
    people.operator = await user(caa, 'operator', 'OPERATOR');
    people.networkAdmin = await user(network, 'network-admin', 'ADMIN');
    const company = async (name: string, exporting: boolean) => {
      const orgId = (await tenants.createTenant({ name, module: 'agri' })).id;
      await prisma.tenant.update({
        where: { id: orgId },
        data: { enabledFeatures: ['pac_campaign'] },
      });
      const grant = await prisma.accessGrant.create({
        data: {
          grantorOrgId: orgId,
          granteeType: 'ORGANIZATION',
          granteeOrgId: caa,
          scope: { types: ['practices', 'pac'] },
          operations: exporting ? ['READ', 'UPDATE', 'EXPORT'] : ['READ', 'UPDATE'],
          validUntil: new Date(Date.now() + 60 * DAY),
        },
      });
      await prisma.accessGrantBeneficiary.create({
        data: { grantId: grant.id, userId: people.operator, status: 'ACTIVE' },
      });
      await prisma.organizationRelation.create({
        data: {
          parentOrgId: network,
          childOrgId: orgId,
          status: 'ACTIVE',
          startedAt: new Date(Date.now() - 400 * DAY),
        },
      });
      return { orgId, grantId: grant.id, name };
    };
    for (let i = 1; i <= 5; i += 1) {
      // The first name would be a formula in a spreadsheet: the CSV neutralizes it.
      const c = await company(i === 1 ? `=Azienda ${i} ${run}` : `Azienda ${i} ${run}`, true);
      const campaign = await prisma.pacCampaign.create({
        data: { orgId: c.orgId, year: YEAR, state: i <= 3 ? 'COLLECTING' : 'READY' },
      });
      companies.push({ ...c, campaignId: campaign.id });
    }
    closed = await company(`Azienda senza export ${run}`, false);

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3032',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-caa-6c2',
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

  const times = () =>
    get<DashboardTimes>(
      '/grants/work-dashboard/times?period=quarter',
      caa,
      people.operator,
      'OPERATOR',
    );

  it('hides the times until 5 companies contribute, then shows median and 90th percentile', async () => {
    for (let i = 0; i < 4; i += 1) await work(companies[i], i + 1);
    const before = (await times()).data!;
    expect(before.threshold).toBe(5);
    expect(before.firstAnswer).toEqual({ median: null, p90: null, items: 4, companies: 4 });
    expect(before.packageReceived).toMatchObject({ median: null, p90: null, companies: 4 });

    await work(companies[4], 5);
    const after = (await times()).data!;
    expect(after.firstAnswer).toEqual({ median: 3, p90: 5, items: 5, companies: 5 });
    expect(after.packageReceived).toEqual({ median: 6, p90: 10, items: 5, companies: 5 });
    // Another person of the CAA, with no delegation to use, has no times at all.
    const admin = await get<DashboardTimes>(
      '/grants/work-dashboard/times?period=quarter',
      caa,
      people.caaAdmin,
      'ADMIN',
    );
    expect(admin.data!.firstAnswer).toEqual({ median: null, p90: null, items: 0, companies: 0 });
  });

  it('shows the workloads only to who manages the people, as numbers', async () => {
    const c = companies[0];
    await prisma.pacCampaignRequest.create({
      data: {
        orgId: c.orgId,
        campaignId: c.campaignId,
        message: 'Aperta (dato di prova)',
        openerOrgId: caa,
        openedBy: people.operator,
        grantId: c.grantId,
        byDelegation: true,
      },
    });
    await prisma.pacAnomalyCase.create({
      data: {
        orgId: c.orgId,
        campaignId: c.campaignId,
        kind: 'AMS_SIGNAL',
        source: 'app AGEA',
        receivedOn: new Date(),
        description: 'Riservata',
        openerOrgId: caa,
        openedBy: people.operator,
        grantId: c.grantId,
        byDelegation: true,
      },
    });
    const res = await get<{ delegations: number; people: TeamWorkload[] }>(
      '/grants/work-dashboard/workloads',
      caa,
      people.caaAdmin,
      'ADMIN',
    );
    expect(res.status).toBe(200);
    expect(res.data!.delegations).toBe(6);
    expect(res.data!.people.find((p) => p.userId === people.operator)).toMatchObject({
      delegations: 6,
      requestsWaiting: 1,
      packagesWaiting: 0,
      anomaliesOpen: 1,
    });
    expect(res.data!.people.find((p) => p.userId === people.caaAdmin)).toMatchObject({
      delegations: 0,
      requestsWaiting: 0,
    });
    expect(JSON.stringify(res.data)).not.toContain('Azienda');
    const operator = await get(
      '/grants/work-dashboard/workloads',
      caa,
      people.operator,
      'OPERATOR',
    );
    expect(operator.status).toBe(403);
  });

  it('exports only the delegations that allow it, and records the export in each company', async () => {
    const res = await get<DashboardExport>(
      '/grants/work-dashboard/export',
      caa,
      people.operator,
      'OPERATOR',
    );
    expect(res.status).toBe(200);
    const file = res.data!;
    expect(file).toMatchObject({ companies: 5, excluded: 1 });
    expect(file.csv).toContain(`"Azienda 2 ${run}"`);
    expect(file.csv).toContain(`"'=Azienda 1 ${run}"`);
    expect(file.csv).not.toContain(closed.name);
    const exports = await prisma.registerExport.findMany({
      where: { orgId: { in: companies.map((c) => c.orgId) }, feature: 'pac_dashboard' },
    });
    expect(exports).toHaveLength(5);
    expect(exports.every((e) => e.sha256 === file.sha256 && e.createdBy === people.operator)).toBe(
      true,
    );
    expect(
      await prisma.registerExport.count({
        where: { orgId: closed.orgId, feature: 'pac_dashboard' },
      }),
    ).toBe(0);
    const uses = await prisma.auditLog.count({
      where: {
        tenantId: companies[1].orgId,
        eventType: 'DELEGATED_ACCESS',
        payload: { path: ['action'], equals: 'pac.dashboard.export' },
      },
    });
    expect(uses).toBe(1);
    // Nothing to export without a delegation that allows it.
    const admin = await get('/grants/work-dashboard/export', caa, people.caaAdmin, 'ADMIN');
    expect(admin.status).toBe(409);
  });

  it('gives a network its member companies by the state of the CAP campaign (I8, D4)', async () => {
    const res = await get<NetworkStats>(
      '/network/stats?period=year',
      network,
      people.networkAdmin,
      'ADMIN',
    );
    expect(res.status).toBe(200);
    const i8 = res.data!.pacCampaigns;
    expect(i8.year).toBe(YEAR);
    const value = (state: string) => i8.states.find((s) => s.state === state)?.value;
    expect(value('COLLECTING')).toBe(3);
    // Small counts are «meno di 3» (D4.2).
    expect(value('READY')).toBe('lt3');
    expect(value('DRAFT')).toBe(0);
    expect(i8.none).toBe('lt3');
  });
});
