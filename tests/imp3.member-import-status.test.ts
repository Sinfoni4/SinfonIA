/**
 * Fase IMP-3: the companies imported by a network or a CAA, with the state of each invitation;
 * sending it again, withdrawing it. The network never reads which companies were already on the
 * platform. Data in this file are «dato di prova».
 */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import { LoginService } from '../src/core/identity/login.service.js';
import {
  listImportedCompanies,
  resendImportInvitation,
  withdrawImportInvitation,
} from '../src/core/network/member-import-status.service.js';
import {
  MEMBER_IMPORT_INVITATION,
  MEMBER_TEMPLATE_HEADERS,
  previewMemberImport,
  runMemberImport,
} from '../src/core/network/member-import.js';
import { elevenDigitCheck } from '../src/core/organization/company-identifiers.js';
import { MemberImportInvitationHandler } from '../src/core/outbox/member-import.handler.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, TEST_AUTH_SECRET, testPrincipals } from './helpers/auth.js';

import type { ClaimedOutboxMessage } from '../src/data/repositories/outbox.repository.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

function vat(): string {
  const first10 = String(randomInt(1_000_000_000, 9_999_999_999));
  return first10 + String(elevenDigitCheck(first10));
}

const csv = (rows: string[][]) =>
  Buffer.from([MEMBER_TEMPLATE_HEADERS.join(';'), ...rows.map((r) => r.join(';'))].join('\r\n'));

describe.runIf(Boolean(DATABASE_URL))('state of the imported companies (IMP-3)', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org: Record<string, string> = {};
  const user: Record<string, string> = {};
  const vats = { a: vat(), b: vat(), existing: vat(), caaNew: vat() };
  const created: string[] = [];
  const sender = new SimulatedEmailSender();

  const deliver = async (orgId: string) => {
    const message = await prisma.outboxMessage.findFirstOrThrow({
      where: { tenantId: orgId, eventType: MEMBER_IMPORT_INVITATION },
      orderBy: { createdAt: 'desc' },
    });
    const handler = new MemberImportInvitationHandler(
      prisma,
      new LoginService(prisma, sender, TEST_AUTH_SECRET),
    );
    const [delivery] = await handler.resolveDeliveries(message as ClaimedOutboxMessage);
    await delivery.send();
  };
  const idOf = async (v: string) =>
    (await prisma.tenant.findFirstOrThrow({ where: { vatNumber: v } })).id;
  const list = async (managerOrgId = org.network) =>
    new Map(
      (await listImportedCompanies(prisma, { managerOrgId })).companies.map((c) => [c.orgId, c]),
    );
  const relationOf = (childOrgId: string) =>
    prisma.organizationRelation.findFirstOrThrow({
      where: { parentOrgId: org.network, childOrgId },
    });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    const make = async (key: string, name: string, data: Record<string, unknown> = {}) => {
      org[key] = (await tenants.createTenant({ name: `${name} ${run}` })).id;
      await prisma.tenant.update({ where: { id: org[key] }, data });
    };
    await make('network', 'Rete stato', { type: 'NETWORK' });
    await make('other', 'Altra rete stato', { type: 'NETWORK' });
    await make('caa', 'CAA stato', { type: 'CAA' });
    await make('existing', 'Presente stato', { vatNumber: vats.existing });
    for (const [key, orgKey, role] of [
      ['admin', 'network', 'ADMIN'],
      ['operator', 'network', 'OPERATOR'],
      ['otherAdmin', 'other', 'ADMIN'],
      ['caaAdmin', 'caa', 'ADMIN'],
      ['owner', 'existing', 'ADMIN'],
    ] as const) {
      user[key] = (
        await users.createUser(org[orgKey], { email: `${key}-${run}@imp3.local`, role })
      ).id;
    }
    await runMemberImport(prisma, {
      networkId: org.network,
      actorUserId: user.admin,
      module: 'generic',
      emailsPerMinute: 600,
      file: {
        fileName: 'aderenti.csv',
        content: csv([
          [`Nuova A ${run}`, vats.a, '', '', '', 'a@prova.test'],
          [`Nuova B ${run}`, vats.b, '', '', '', 'b@prova.test'],
          [`Altro nome ${run}`, vats.existing, '', '', '', 'x@prova.test'],
        ]),
      },
    });
    created.push(await idOf(vats.a), await idOf(vats.b));

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3016',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-imp3',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      ...TEST_AUTH_ENV,
    });
    const practices = new PracticeApplicationService(prisma);
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    app = buildServer(cfg, createLogger(cfg), {
      principals: testPrincipals(prisma),
      prisma,
      memberImport: { emailsPerMinute: 20 },
      practiceService: practices,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService: practices }),
      contextService: new ContextService(practices),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
    });
    await app.ready();
  });

  afterAll(async () => {
    await prisma?.outboxMessage.deleteMany({
      where: { eventType: MEMBER_IMPORT_INVITATION, tenantId: { in: created } },
    });
    await app?.close();
    await prisma?.$disconnect();
  });

  it('lists the companies with the same actions, never saying which ones were already here', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/network/members/imported',
      headers: authHeaders(org.network, user.admin, 'ADMIN'),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ data: { kind: string; companies: Array<Record<string, unknown>> } }>();
    expect(body.data.kind).toBe('network');
    expect(body.data.companies).toHaveLength(3);
    for (const c of body.data.companies) {
      expect(Object.keys(c).sort()).toEqual([
        'canResend',
        'canWithdraw',
        'fileName',
        'importedAt',
        'name',
        'orgId',
        'status',
        'vatNumber',
      ]);
    }
    const a = await idOf(vats.a);
    const companies = await list();
    // The invitations of the new companies wait in the queue; the other company, for its answer.
    expect(companies.get(a)).toMatchObject({
      status: 'QUEUED',
      canWithdraw: true,
      canResend: false,
    });
    expect(companies.get(org.existing)).toMatchObject({ status: 'PENDING', canWithdraw: true });
    const operator = await app.inject({
      method: 'GET',
      url: '/network/members/imported',
      headers: authHeaders(org.network, user.operator, 'OPERATOR'),
    });
    expect(operator.statusCode).toBe(403);
  });

  it('shows an expired invitation, and sends it again', async () => {
    const a = await idOf(vats.a);
    await deliver(a);
    expect((await list()).get(a)?.status).toBe('PENDING');
    await prisma.invitation.updateMany({
      where: { orgId: a },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    expect((await list()).get(a)).toMatchObject({ status: 'EXPIRED', canResend: true });

    const res = await app.inject({
      method: 'POST',
      url: `/network/members/imported/${a}/resend`,
      headers: authHeaders(org.network, user.admin, 'ADMIN'),
    });
    expect(res.statusCode).toBe(200);
    expect((await list()).get(a)?.status).toBe('QUEUED');
    expect(
      await prisma.outboxMessage.count({
        where: { tenantId: a, eventType: MEMBER_IMPORT_INVITATION },
      }),
    ).toBe(2);
    expect(
      await prisma.auditLog.findFirst({
        where: { tenantId: org.network, eventType: 'MEMBER_IMPORT_RESENT' },
      }),
    ).toMatchObject({ userId: user.admin, payload: { organization: `Nuova A ${run}` } });
    await deliver(a);
    const open = await prisma.invitation.findMany({ where: { orgId: a, revokedAt: null } });
    expect(open).toHaveLength(1);
    expect(open[0].expiresAt.getTime()).toBeGreaterThan(Date.now());

    // Not while it is still valid.
    await expect(
      resendImportInvitation(prisma, {
        managerOrgId: org.network,
        actorUserId: user.admin,
        orgId: a,
      }),
    ).rejects.toThrow('scaduto o non è partito');
  });

  it('shows an invitation that could not leave', async () => {
    const b = await idOf(vats.b);
    await prisma.memberImportCompany.updateMany({
      where: { orgId: b },
      data: { emailStatus: 'FAILED', emailError: 'Indirizzo email non valido' },
    });
    expect((await list()).get(b)).toMatchObject({ status: 'EMAIL_FAILED', canResend: true });
  });

  it('withdraws: a company nobody entered is suspended, one already here is not touched', async () => {
    const b = await idOf(vats.b);
    const res = await app.inject({
      method: 'POST',
      url: `/network/members/imported/${b}/withdraw`,
      headers: authHeaders(org.network, user.admin, 'ADMIN'),
    });
    expect(res.statusCode).toBe(200);
    expect(await prisma.tenant.findUnique({ where: { id: b } })).toMatchObject({
      status: 'SUSPENDED',
    });
    expect((await relationOf(b)).status).toBe('ENDED');
    expect(
      await prisma.auditLog.findFirst({
        where: { tenantId: b, eventType: 'ORGANIZATION_SUSPENDED' },
      }),
    ).toMatchObject({
      userId: null,
      payload: { organization: `Rete stato ${run}`, by: 'network' },
    });
    expect(
      await prisma.platformAuditLog.findFirst({
        where: { orgId: b, action: 'ORGANIZATION_SUSPENDED' },
      }),
    ).toMatchObject({ payload: { via: 'import' } });
    expect((await list()).get(b)).toMatchObject({
      status: 'WITHDRAWN',
      canWithdraw: false,
      canResend: false,
    });
    // The queue sends nothing for it.
    await prisma.memberImportCompany.updateMany({
      where: { orgId: b },
      data: { emailStatus: 'QUEUED' },
    });
    await deliver(b);
    expect(sender.lastTo('b@prova.test')).toBeUndefined();

    await withdrawImportInvitation(prisma, {
      managerOrgId: org.network,
      actorUserId: user.admin,
      orgId: org.existing,
    });
    expect(await prisma.tenant.findUnique({ where: { id: org.existing } })).toMatchObject({
      status: 'ACTIVE',
      name: `Presente stato ${run}`,
    });
    expect((await relationOf(org.existing)).status).toBe('ENDED');
    expect(
      await prisma.auditLog.findFirst({
        where: { tenantId: org.existing, eventType: 'NETWORK_INVITATION_WITHDRAWN' },
      }),
    ).toMatchObject({ payload: { organization: `Rete stato ${run}` } });
    // It can be imported again later.
    const preview = await previewMemberImport(prisma, {
      networkId: org.network,
      viewer: 'network',
      file: {
        fileName: 'aderenti.csv',
        content: csv([[`Altro nome ${run}`, vats.existing, '', '', '', 'x@prova.test']]),
      },
    });
    expect(preview.counts.INVITE).toBe(1);
  });

  it('follows the answer of the company, and keeps what it answered', async () => {
    const a = await idOf(vats.a);
    await prisma.organizationRelation.updateMany({
      where: { parentOrgId: org.network, childOrgId: a },
      data: { status: 'ACTIVE', startedAt: new Date() },
    });
    expect((await list()).get(a)).toMatchObject({ status: 'CONFIRMED', canWithdraw: false });
    await expect(
      withdrawImportInvitation(prisma, {
        managerOrgId: org.network,
        actorUserId: user.admin,
        orgId: a,
      }),
    ).rejects.toThrow('ha già risposto');
    await prisma.organizationRelation.updateMany({
      where: { parentOrgId: org.network, childOrgId: a },
      data: { status: 'ENDED', refused: true },
    });
    expect((await list()).get(a)?.status).toBe('REFUSED');
  });

  it('is limited to the companies of the network that imported them', async () => {
    const a = await idOf(vats.a);
    const res = await app.inject({
      method: 'POST',
      url: `/network/members/imported/${a}/withdraw`,
      headers: authHeaders(org.other, user.otherAdmin, 'ADMIN'),
    });
    expect(res.statusCode).toBe(404);
    expect((await listImportedCompanies(prisma, { managerOrgId: org.other })).companies).toEqual(
      [],
    );
  });

  it('for a CAA: confirmed once the company delegates it', async () => {
    await runMemberImport(prisma, {
      networkId: org.caa,
      actorUserId: user.caaAdmin,
      module: 'agri',
      emailsPerMinute: 600,
      file: {
        fileName: 'assistite.csv',
        content: csv([[`Assistita ${run}`, vats.caaNew, '', '', '', 'c@prova.test']]),
      },
    });
    const c = await idOf(vats.caaNew);
    created.push(c);
    expect((await list(org.caa)).get(c)?.status).toBe('QUEUED');
    await prisma.accessGrant.create({
      data: {
        grantorOrgId: c,
        granteeType: 'ORGANIZATION',
        granteeOrgId: org.caa,
        scope: { pac: true },
        operations: ['READ'],
        validUntil: new Date(Date.now() + 86_400_000),
      },
    });
    expect((await list(org.caa)).get(c)?.status).toBe('CONFIRMED');
  });
});
