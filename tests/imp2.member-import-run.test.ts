/**
 * Fase IMP-2: the import of member companies after the preview, by a network and by a CAA. New
 * companies are created and their referent invited by email from a queue; companies already on
 * the platform are never changed; importing the file again creates nothing twice. Data in this
 * file are «dato di prova».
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

/** A partita IVA with a correct check digit, different at every run. */
function vat(): string {
  const first10 = String(randomInt(1_000_000_000, 9_999_999_999));
  return first10 + String(elevenDigitCheck(first10));
}

const csv = (rows: string[][]) =>
  Buffer.from([MEMBER_TEMPLATE_HEADERS.join(';'), ...rows.map((r) => r.join(';'))].join('\r\n'));

describe.runIf(Boolean(DATABASE_URL))('the import of member companies (IMP-2)', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org: Record<string, string> = {};
  const user: Record<string, string> = {};
  const vats = { existing: vat(), member: vat(), fresh: vat(), a: vat(), b: vat() };
  const vatsCaa = { existing: vat(), fresh: vat() };
  const created: string[] = [];
  const sender = new SimulatedEmailSender();

  const handler = () =>
    new MemberImportInvitationHandler(
      prisma,
      new LoginService(prisma, sender, TEST_AUTH_SECRET, { webUrl: 'https://app.prova.test' }),
    );
  /** Sends the queued invitation of a company, as the outbox does. */
  const deliver = async (orgId: string) => {
    const message = await prisma.outboxMessage.findFirstOrThrow({
      where: { tenantId: orgId, eventType: MEMBER_IMPORT_INVITATION },
    });
    const [delivery] = await handler().resolveDeliveries(message as ClaimedOutboxMessage);
    await delivery.send();
  };
  const companyByVat = (v: string) => prisma.tenant.findFirst({ where: { vatNumber: v } });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    const make = async (key: string, name: string, data: Record<string, unknown> = {}) => {
      org[key] = (await tenants.createTenant({ name: `${name} ${run}` })).id;
      await prisma.tenant.update({ where: { id: org[key] }, data });
    };
    await make('network', 'Rete import', { type: 'NETWORK', module: 'agri' });
    await make('caa', 'CAA import', { type: 'CAA', module: 'agri' });
    await make('existing', 'Già presente', { vatNumber: vats.existing, municipality: 'Udine' });
    await make('member', 'Già aderente', { vatNumber: vats.member });
    await make('caaExisting', 'Già presente CAA', { vatNumber: vatsCaa.existing });
    for (const [key, orgKey, role] of [
      ['admin', 'network', 'ADMIN'],
      ['operator', 'network', 'OPERATOR'],
      ['caaAdmin', 'caa', 'ADMIN'],
      ['owner', 'existing', 'ADMIN'],
    ] as const) {
      user[key] = (
        await users.createUser(org[orgKey], { email: `${key}-${run}@imp2.local`, role })
      ).id;
    }
    await prisma.organizationRelation.create({
      data: {
        parentOrgId: org.network,
        childOrgId: org.member,
        status: 'ACTIVE',
        requestedBy: user.admin,
        startedAt: new Date(),
      },
    });

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3015',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-imp2',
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
      memberImport: { emailsPerMinute: 2 },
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
    // The queued invitations of this file must not reach the dispatchers of other tests.
    await prisma?.outboxMessage.deleteMany({
      where: { eventType: MEMBER_IMPORT_INVITATION, tenantId: { in: created } },
    });
    await app?.close();
    await prisma?.$disconnect();
  });

  const networkRows = () => [
    [`Nuova Azienda ${run}`, vats.fresh, '', 'Cividale', 'Vitivinicolo', 'Referente@Prova.test'],
    [`Altro nome ${run}`, vats.existing, '', 'Trieste', '', 'altro@prova.test'],
    [`Già aderente ${run}`, vats.member, '', '', '', 'c@prova.test'],
    ['X', '12345678901', '', '', '', 'non-una-email'],
  ];
  const post = (key: 'admin' | 'operator', rows: string[][], module = 'agri') =>
    app.inject({
      method: 'POST',
      url: '/network/members/import',
      headers: authHeaders(org.network, user[key], key === 'admin' ? 'ADMIN' : 'OPERATOR'),
      payload: {
        fileName: 'aderenti.csv',
        contentBase64: csv(rows).toString('base64'),
        module,
      },
    });

  it('creates the new companies, invites the existing ones and changes none of them', async () => {
    const res = await post('admin', networkRows());
    expect(res.statusCode).toBe(200);
    // One count, as the preview: the network does not learn which companies were already here.
    expect(Object.keys(res.json<{ data: object }>().data).sort()).toEqual([
      'importId',
      'invited',
      'skipped',
    ]);
    expect(res.json<{ data: unknown }>().data).toMatchObject({ invited: 2, skipped: 0 });

    const fresh = await companyByVat(vats.fresh);
    expect(fresh).toMatchObject({
      name: `Nuova Azienda ${run}`,
      type: 'COMPANY',
      module: 'agri',
      municipality: 'Cividale',
      sector: 'Vitivinicolo',
      status: 'ACTIVE',
      enabledFeatures: [],
    });
    created.push(fresh!.id);
    // The company already on the platform keeps its own name and municipality.
    expect(await prisma.tenant.findUnique({ where: { id: org.existing } })).toMatchObject({
      name: `Già presente ${run}`,
      municipality: 'Udine',
    });
    const relations = await prisma.organizationRelation.findMany({
      where: { parentOrgId: org.network, childOrgId: { in: [fresh!.id, org.existing] } },
      select: { status: true },
    });
    expect(relations.map((r) => r.status)).toEqual(['PENDING', 'PENDING']);

    const rows = await prisma.memberImportCompany.findMany({
      where: { managerOrgId: org.network },
      orderBy: { line: 'asc' },
    });
    expect(rows.map((r) => [r.orgId, r.created, r.email, r.emailStatus])).toEqual([
      [fresh!.id, true, 'referente@prova.test', 'QUEUED'],
      [org.existing, false, null, 'NONE'],
    ]);
    // The invitation waits in the queue: no account and no invitation yet.
    expect(await prisma.invitation.count({ where: { orgId: fresh!.id } })).toBe(0);
    expect(
      await prisma.outboxMessage.count({
        where: { tenantId: fresh!.id, eventType: MEMBER_IMPORT_INVITATION },
      }),
    ).toBe(1);

    const companyLog = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId: fresh!.id, eventType: 'ORGANIZATION_CREATED' },
    });
    expect(companyLog).toMatchObject({
      userId: null,
      payload: { organization: `Rete import ${run}`, by: 'network' },
    });
    expect(
      await prisma.auditLog.findFirst({
        where: { tenantId: org.network, eventType: 'MEMBER_IMPORT_RUN' },
      }),
    ).toMatchObject({
      userId: user.admin,
      payload: { fileName: 'aderenti.csv', rows: 2 },
    });
    expect(
      await prisma.platformAuditLog.findFirst({
        where: { orgId: fresh!.id, action: 'ORGANIZATION_CREATED' },
      }),
    ).toMatchObject({
      actorUserId: user.admin,
      payload: { via: 'import', organization: `Rete import ${run}` },
    });
  });

  it('creates nothing twice when the same file is imported again', async () => {
    const preview = await previewMemberImport(prisma, {
      networkId: org.network,
      viewer: 'network',
      file: { fileName: 'aderenti.csv', content: csv(networkRows()) },
    });
    expect(preview.counts).toMatchObject({ INVITE: 0, PENDING: 2, MEMBER: 1, ERROR: 1 });
    const res = await post('admin', networkRows());
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { message: string } }>().error.message).toBe(
      'Nel file non ci sono aziende da invitare',
    );
    expect(await prisma.tenant.count({ where: { vatNumber: vats.fresh } })).toBe(1);
  });

  it('is for the administrators only, and refuses a sector it does not know', async () => {
    expect((await post('operator', networkRows())).statusCode).toBe(403);
    expect((await post('admin', networkRows(), 'music')).statusCode).toBe(400);
  });

  it('queues the invitations at the pace set, one after the other', async () => {
    const result = await runMemberImport(prisma, {
      networkId: org.network,
      actorUserId: user.admin,
      module: 'generic',
      emailsPerMinute: 2,
      file: {
        fileName: 'altre.csv',
        content: csv([
          [`Prima ${run}`, vats.a, '', '', '', 'prima@prova.test'],
          [`Seconda ${run}`, vats.b, '', '', '', 'seconda@prova.test'],
        ]),
      },
    });
    expect(result).toMatchObject({ invited: 2 });
    const first = (await companyByVat(vats.a))!;
    const second = (await companyByVat(vats.b))!;
    created.push(first.id, second.id);
    const at = async (id: string) =>
      (
        await prisma.outboxMessage.findFirstOrThrow({
          where: { tenantId: id, eventType: MEMBER_IMPORT_INVITATION },
        })
      ).nextAttemptAt.getTime();
    expect((await at(second.id)) - (await at(first.id))).toBe(30_000);
  });

  it('sends the referent a normal invitation as first administrator, one valid at a time', async () => {
    const fresh = (await companyByVat(vats.fresh))!;
    await deliver(fresh.id);
    const mail = sender.lastTo('referente@prova.test');
    expect(mail?.subject).toBe(`Invito a Nuova Azienda ${run} su SinfonIA`);
    expect(mail?.text).toContain(`Rete import ${run} ha registrato la tua azienda`);
    expect(mail?.text).toContain('«Adesioni»');
    expect(
      await prisma.invitation.findMany({
        where: { orgId: fresh.id },
        select: { email: true, role: true, revokedAt: true },
      }),
    ).toEqual([{ email: 'referente@prova.test', role: 'ADMIN', revokedAt: null }]);
    expect(
      await prisma.auditLog.findFirst({
        where: { tenantId: fresh.id, eventType: 'INVITATION_CREATED' },
      }),
    ).toMatchObject({ userId: null, payload: { organization: `Rete import ${run}` } });
    expect(
      await prisma.memberImportCompany.findFirst({ where: { orgId: fresh.id } }),
    ).toMatchObject({ emailStatus: 'SENT', emailError: null });

    // A new attempt withdraws the previous invitation.
    await deliver(fresh.id);
    const invitations = await prisma.invitation.findMany({ where: { orgId: fresh.id } });
    expect(invitations).toHaveLength(2);
    expect(invitations.filter((i) => i.revokedAt === null)).toHaveLength(1);
  });

  it('sends nothing once the company has a member', async () => {
    const first = (await companyByVat(vats.a))!;
    await new UserRepository(prisma).createUser(first.id, {
      email: `titolare-${run}@imp2.local`,
      role: 'ADMIN',
    });
    await deliver(first.id);
    expect(sender.lastTo('prima@prova.test')).toBeUndefined();
    expect(await prisma.invitation.count({ where: { orgId: first.id } })).toBe(0);
  });

  it('for a CAA: creates and invites to the delegation, asks the existing company, grants nothing', async () => {
    const result = await runMemberImport(prisma, {
      networkId: org.caa,
      actorUserId: user.caaAdmin,
      module: 'agri',
      emailsPerMinute: 20,
      file: {
        fileName: 'assistite.csv',
        content: csv([
          [`Assistita nuova ${run}`, vatsCaa.fresh, '', '', '', 'assistita@prova.test'],
          [`Altro ${run}`, vatsCaa.existing, '', '', '', 'x@prova.test'],
        ]),
      },
    });
    expect(result).toMatchObject({ invited: 2, skipped: 0 });
    const fresh = (await companyByVat(vatsCaa.fresh))!;
    created.push(fresh.id);
    expect(
      await prisma.organizationRelation.count({
        where: { parentOrgId: org.caa },
      }),
    ).toBe(0);
    expect(await prisma.accessGrant.count({ where: { granteeOrgId: org.caa } })).toBe(0);
    expect(
      await prisma.auditLog.findFirst({
        where: { tenantId: org.caaExisting, eventType: 'CAA_DELEGATION_REQUESTED' },
      }),
    ).toMatchObject({
      userId: null,
      payload: { organization: `CAA import ${run}`, code: org.caa },
    });

    await deliver(fresh.id);
    const mail = sender.lastTo('assistita@prova.test');
    expect(mail?.text).toContain('ti chiede la delega');
    expect(mail?.text).toContain(`codice del CAA: ${org.caa}`);

    // Both now wait for the company: importing again does nothing.
    const preview = await previewMemberImport(prisma, {
      networkId: org.caa,
      viewer: 'network',
      file: {
        fileName: 'assistite.csv',
        content: csv([
          [`Assistita nuova ${run}`, vatsCaa.fresh, '', '', '', 'assistita@prova.test'],
          [`Altro ${run}`, vatsCaa.existing, '', '', '', 'x@prova.test'],
        ]),
      },
    });
    expect(preview.counts).toMatchObject({ INVITE: 0, PENDING: 2 });
  });
});
