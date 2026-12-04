/**
 * Fase 6A-1: the CAA as an organization of its own type, the organization behind a code before
 * delegating it, and the companies a CAA assists with their CAP campaign of the year.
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

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

type Assisted = {
  grantId: string;
  orgId: string;
  name: string;
  pac: boolean;
  documents: boolean;
  pacOff: boolean;
  daysLeft: number;
  campaign: { id: string; year: number; state: string; blockers: number } | null;
};

describe.runIf(Boolean(DATABASE_URL))('the CAA and its assisted companies (Fase 6A-1)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  const YEAR = Number(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric' }).format(
      new Date(),
    ),
  );
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', quiet: '', caa: '' };
  const people = { farmAdmin: '', farmMember: '', caaAdmin: '', operator: '', outsider: '' };
  const grants = { farm: '', quiet: '' };
  let campaign = '';

  const get = (url: string, headers: Record<string, string>) =>
    app.inject({ method: 'GET', url, headers });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (
      await tenants.createTenant({ name: `Azienda assistita ${run}`, module: 'agri' })
    ).id;
    org.quiet = (
      await tenants.createTenant({ name: `Azienda senza PAC ${run}`, module: 'agri' })
    ).id;
    org.caa = (await tenants.createTenant({ name: `CAA prova ${run}`, module: 'generic' })).id;
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    await prisma.tenant.update({
      where: { id: org.farm },
      data: { enabledFeatures: ['land', 'pac_campaign'] },
    });
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@caa6a1.local`, role })).id;
    people.farmAdmin = await user(org.farm, 'farm-admin', 'ADMIN');
    people.farmMember = await user(org.farm, 'farm-member', 'MEMBER');
    people.caaAdmin = await user(org.caa, 'caa-admin', 'ADMIN');
    people.operator = await user(org.caa, 'operator', 'OPERATOR');
    people.outsider = await user(org.caa, 'outsider', 'OPERATOR');
    const until = new Date(Date.now() + 60 * 86_400_000);
    const grant = async (grantorOrgId: string) => {
      const g = await prisma.accessGrant.create({
        data: {
          grantorOrgId,
          granteeType: 'ORGANIZATION',
          granteeOrgId: org.caa,
          scope: { types: ['practices', 'pac', 'documents'] },
          operations: ['READ', 'UPDATE', 'EXPORT'],
          validUntil: until,
        },
      });
      await prisma.accessGrantBeneficiary.create({
        data: { grantId: g.id, userId: people.operator, status: 'ACTIVE' },
      });
      return g.id;
    };
    grants.farm = await grant(org.farm);
    grants.quiet = await grant(org.quiet);

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3030',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-caa-6a1',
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
  });

  afterAll(async () => {
    await app?.close();
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  it('names the organization behind a code, only to who issues delegations', async () => {
    const admin = authHeaders(org.farm, people.farmAdmin, 'ADMIN');
    const found = await get(`/grants/grantee/${org.caa}`, admin);
    expect(found.statusCode).toBe(200);
    expect(found.json<{ data: unknown }>().data).toEqual({
      orgId: org.caa,
      name: `CAA prova ${run}`,
      type: 'CAA',
    });
    // Itself, or a code nobody has, are «not found», as the delegation would refuse them.
    expect((await get(`/grants/grantee/${org.farm}`, admin)).statusCode).toBe(404);
    expect((await get(`/grants/grantee/${randomUUID()}`, admin)).statusCode).toBe(404);
    expect((await get('/grants/grantee/not-a-code', admin)).statusCode).toBe(400);
    const member = authHeaders(org.farm, people.farmMember, 'MEMBER');
    expect((await get(`/grants/grantee/${org.caa}`, member)).statusCode).toBe(403);
  });

  it('lists the assisted companies with their campaign of the year, and records the reading', async () => {
    const res = await get('/grants/assisted', authHeaders(org.caa, people.operator, 'OPERATOR'));
    expect(res.statusCode).toBe(200);
    const rows = res.json<{ data: Assisted[] }>().data;
    expect(rows.map((r) => r.name)).toEqual([
      `Azienda assistita ${run}`,
      `Azienda senza PAC ${run}`,
    ]);
    const [farm, quiet] = rows as [Assisted, Assisted];
    expect(farm).toMatchObject({
      grantId: grants.farm,
      orgId: org.farm,
      pac: true,
      documents: true,
      pacOff: false,
      campaign: { id: campaign, year: YEAR, state: 'DRAFT', blockers: 0 },
    });
    expect(farm.daysLeft).toBeGreaterThan(55);
    // The company has not turned the campaigns on: nothing of them is read.
    expect(quiet).toMatchObject({ grantId: grants.quiet, pac: true, pacOff: true, campaign: null });

    const used = await prisma.auditLog.findMany({
      where: { eventType: 'DELEGATED_ACCESS', tenantId: { in: [org.farm, org.quiet] } },
      select: { tenantId: true, payload: true },
    });
    expect(used).toEqual([
      {
        tenantId: org.farm,
        payload: expect.objectContaining({
          grantId: grants.farm,
          action: 'pac.assisted',
        }) as unknown,
      },
    ]);
  });

  it('shows nothing to a person of the CAA that the companies did not approve', async () => {
    const res = await get('/grants/assisted', authHeaders(org.caa, people.outsider, 'OPERATOR'));
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: Assisted[] }>().data).toEqual([]);
  });

  it('stops at once when the delegation is revoked', async () => {
    await prisma.accessGrant.update({
      where: { id: grants.quiet },
      data: { status: 'REVOKED', revokedAt: new Date() },
    });
    const res = await get('/grants/assisted', authHeaders(org.caa, people.operator, 'OPERATOR'));
    expect(res.json<{ data: Assisted[] }>().data.map((r) => r.orgId)).toEqual([org.farm]);
  });
});
