/**
 * M10e-2 (docs/mobile/PIANO_M10E.md): «Aziende che seguo». Only the companies of the delegations
 * the person can use now, each with the modules those delegations cover, with the numbers the
 * company itself sees; no entry and no person of the company; the reading stays in its log, once
 * a day for each delegation; a company without a delegation is not there, not even by name.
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

import type { FollowedCompany } from '../src/core/dashboard/collected-followed.service.js';
import type { CollectedPending } from '../src/core/dashboard/collected.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;

describe.runIf(Boolean(DATABASE_URL))('«Aziende che seguo» (M10e-2) with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { network: '', farm: '', dairy: '', quiet: '' };
  const people = { operator: '', member: '', unnamed: '', farmAdmin: '', dairyAdmin: '' };
  const grants = { book: '', food: '', dairy: '' };
  const email = (name: string) => `${name}-${run}@m10e2.local`;

  const call = (url: string, headers: Record<string, string>) =>
    app.inject({ method: 'GET', url, headers });
  const operator = () => authHeaders(org.network, people.operator, 'OPERATOR');
  const followed = async (who = operator()) => {
    const res = await call('/dashboard/followed', who);
    expect(res.statusCode).toBe(200);
    return res.json<{ data: FollowedCompany[] }>().data;
  };
  const readings = (tenantId: string) =>
    prisma.auditLog.findMany({
      where: {
        tenantId,
        eventType: 'DELEGATED_ACCESS',
        payload: { path: ['action'], equals: 'collected.followed' },
      },
    });
  const grant = async (grantorOrgId: string, types: string[], days: number, named: string[]) => {
    const g = await prisma.accessGrant.create({
      data: {
        grantorOrgId,
        granteeType: 'ORGANIZATION',
        granteeOrgId: org.network,
        scope: { types: ['practices', ...types] },
        operations: ['READ'],
        // Since yesterday: a test ends one, and a delegation cannot end before it starts.
        validFrom: new Date(Date.now() - DAY),
        validUntil: new Date(Date.now() + days * DAY),
      },
    });
    for (const userId of named) {
      await prisma.accessGrantBeneficiary.create({
        data: { grantId: g.id, userId, status: 'ACTIVE' },
      });
    }
    return g.id;
  };
  const treatment = (orgId: string, createdBy: string, state: 'DRAFT' | 'APPROVED', at: Date) =>
    prisma.sectorRecord.create({
      data: {
        orgId,
        feature: 'field_book',
        kind: 'treatment',
        title: `Prodotto riservato ${run}`,
        data: {},
        createdBy,
        createdAt: at,
        reviewState: state,
      },
    });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    const tenant = async (name: string, module: 'agri' | 'generic', features: string[]) => {
      const { id } = await tenants.createTenant({ name: `${name} ${run}`, module });
      await prisma.tenant.update({
        where: { id },
        data: { enabledFeatures: features, availableFeatures: features },
      });
      return id;
    };
    const FEATURES = ['field_book', 'food_safety', 'waste_records'];
    org.network = await tenant('Rete', 'generic', []);
    org.farm = await tenant('Azienda-A', 'agri', FEATURES);
    org.dairy = await tenant('Azienda-B', 'agri', ['field_book']);
    org.quiet = await tenant('Azienda-senza-delega', 'agri', FEATURES);
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
      (await users.createUser(orgId, { email: email(name), role })).id;
    people.operator = await user(org.network, 'operator', 'OPERATOR');
    people.unnamed = await user(org.network, 'unnamed', 'ADMIN');
    people.member = await user(org.network, 'member', 'MEMBER');
    people.farmAdmin = await user(org.farm, 'farm', 'ADMIN');
    people.dairyAdmin = await user(org.dairy, 'dairy', 'ADMIN');

    // The farm gave two delegations; waste is on there, but delegated to nobody.
    const named = [people.operator, people.member];
    grants.book = await grant(org.farm, ['sector:field_book'], 60, named);
    grants.food = await grant(org.farm, ['food_safety'], 20, named);
    // The other one covers HACCP, which it has not turned on.
    grants.dairy = await grant(org.dairy, ['sector:field_book', 'food_safety'], 90, named);

    await treatment(org.farm, people.farmAdmin, 'DRAFT', new Date(Date.now() - 5 * DAY));
    await treatment(org.farm, people.farmAdmin, 'APPROVED', new Date(Date.now() - 9 * DAY));
    const place = await prisma.foodEstablishment.create({
      data: { orgId: org.farm, name: `Laboratorio ${run}` },
    });
    await prisma.foodNonConformity.create({
      data: {
        orgId: org.farm,
        establishmentId: place.id,
        year: 2026,
        number: 1,
        description: `Descrizione riservata ${run}`,
        openedBy: people.farmAdmin,
        openedAt: new Date(Date.now() - 2 * DAY),
      },
    });
    const site = await prisma.wasteSite.create({ data: { orgId: org.farm, name: 'Magazzino' } });
    await prisma.complianceDeadline.create({
      data: {
        tenantId: org.farm,
        category: 'RIFIUTI',
        title: 'Deposito da svuotare',
        dueDate: new Date(Date.now() + 5 * DAY),
        wasteSiteId: site.id,
      },
    });
    await treatment(org.quiet, people.farmAdmin, 'DRAFT', new Date());

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3042',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-m10e2',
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

  it('shows each company once, with what its delegations cover and nothing else', async () => {
    const data = await followed();
    expect(data.map((c) => c.orgId)).toEqual([org.farm, org.dairy]);
    const [farm, dairy] = data;
    expect(farm.total).toBe(2);
    // Two delegations, one line: each module opens through its own, the first to end is told.
    expect(farm.modules.map((m) => [m.id, m.grantId, m.items.map((i) => i.key)]).sort()).toEqual([
      ['field_book', grants.book, ['DRAFT']],
      ['food_safety', grants.food, ['HACCP_NC']],
    ]);
    expect(farm.daysLeft).toBe(20);
    expect(farm.off).toEqual([]);
    expect(farm.lastArrival?.moduleLabel).toMatch(/HACCP/);
    expect(Date.now() - new Date(farm.lastArrival!.at).getTime()).toBeLessThan(3 * DAY);

    expect(dairy.modules.map((m) => m.id)).toEqual(['field_book']);
    expect(dairy).toMatchObject({ total: 0, lastArrival: null, arrivalFailed: false });
    expect(dairy.off).toEqual([expect.stringMatching(/HACCP/)]);

    // Never the entries, the people, the other modules or the companies without a delegation.
    const text = JSON.stringify(data);
    for (const secret of ['riservat', '@m10e2.local', 'waste', 'Rifiuti', 'senza-delega']) {
      expect(text).not.toContain(secret);
    }
  });

  it('counts what the company itself sees', async () => {
    const res = await call('/dashboard/pending', authHeaders(org.farm, people.farmAdmin, 'ADMIN'));
    const own = res.json<{ data: CollectedPending }>().data;
    const items = (id: string, from: { modules: CollectedPending['modules'] }) =>
      from.modules.find((m) => m.id === id)?.items;
    const farm = (await followed())[0];
    for (const id of ['field_book', 'food_safety']) expect(items(id, farm)).toEqual(items(id, own));
    // The company also sees its waste, which it delegated to nobody.
    expect(items('waste_records', own)).toHaveLength(1);
  });

  it('gives nothing to who is not named, to a collaborator and to who is not signed in', async () => {
    expect(await followed(authHeaders(org.network, people.unnamed, 'ADMIN'))).toEqual([]);
    // Named in the delegations, but the page is for the staff (choice 2a).
    const member = authHeaders(org.network, people.member, 'MEMBER');
    expect((await call('/dashboard/followed', member)).statusCode).toBe(403);
    expect((await call('/dashboard/followed', {})).statusCode).toBe(401);
    expect(await followed(authHeaders(org.farm, people.farmAdmin, 'ADMIN'))).toEqual([]);
  });

  it('stays in the log of the company, once a day for each delegation used', async () => {
    await followed();
    const farm = await readings(org.farm);
    expect(farm.map((r) => (r.payload as { grantId: string }).grantId).sort()).toEqual(
      [grants.book, grants.food].sort(),
    );
    expect(farm.every((r) => r.userId === people.operator)).toBe(true);
    expect(JSON.stringify(farm.map((r) => r.payload))).not.toContain('riservat');
    expect(await readings(org.quiet)).toEqual([]);
  });

  it('stops at once with the delegation, and when the company turns delegations off', async () => {
    await prisma.accessGrant.update({
      where: { id: grants.food },
      data: { validUntil: new Date(Date.now() - 1000) },
    });
    const [farm] = await followed();
    expect(farm.modules.map((m) => m.id)).toEqual(['field_book']);
    expect(farm.lastArrival?.moduleLabel).toMatch(/Quaderno/);

    await prisma.accessGrant.update({ where: { id: grants.book }, data: { status: 'REVOKED' } });
    expect((await followed()).map((c) => c.orgId)).toEqual([org.dairy]);
    await prisma.tenant.update({
      where: { id: org.dairy },
      data: { disabledFeatures: ['delegations'] },
    });
    expect(await followed()).toEqual([]);
  });
});
