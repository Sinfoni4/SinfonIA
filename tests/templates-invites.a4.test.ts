/**
 * A4-3 (docs/consolidamento/A4_PIANO.md): the ready-made roles of each type of organization give
 * what their row of the plan says and nothing else; who is invited with a role of the company
 * enters already within its limits, whichever way they accept.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { createCustomRole, deleteCustomRole } from '../src/core/authz/custom-roles.service.js';
import {
  customRoleProblems,
  parseCustomPermissions,
  ROLE_PERMISSIONS,
  SECTOR_PERMISSIONS,
} from '../src/core/authz/permissions.js';
import { ROLE_TEMPLATES, roleTemplatesFor } from '../src/core/authz/role-templates.js';
import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import { ChannelLinkService } from '../src/core/identity/channel-link.service.js';
import { ChatInviteService } from '../src/core/identity/chat-invite.service.js';
import { LoginService } from '../src/core/identity/login.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, TEST_AUTH_SECRET, testPrincipals } from './helpers/auth.js';

import type { CustomPermissions, Permission } from '../src/core/authz/permissions.js';
import type { RoleTemplateId } from '../src/core/authz/role-templates.js';
import type { PrismaClient, UserRole } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

const PERSONAL =
  'practice.create:own practice.read:assigned practice.comment:assigned practice.transition:own ' +
  'attachment.create:own attachment.read:assigned attachment.validate:own';
const PRACTICES =
  'practice.create:own practice.read:tenant practice.transition:tenant practice.comment:tenant ' +
  'practice.note:tenant practice.cancel:tenant practice.prioritize:tenant practice.assign:tenant ' +
  'attachment.create:own attachment.read:tenant attachment.validate:tenant';
const HELP = 'ai.execute:own assistance.request:own';
const COMMUNICATIONS =
  'communications.read:tenant communications.send:tenant communications.reply:tenant';
const REGISTERS = [
  'risk_assessment',
  'field_book',
  'cap_file',
  'farm_fuel',
  'organic_certification',
  'training_safety',
  'trade_licenses',
];
const registers = (scope: 'own' | 'tenant') =>
  REGISTERS.map((r) => `${r}.read:${scope} ${r}.manage:${scope}`).join(' ');
const sectorReads = (scope: 'own' | 'tenant') =>
  SECTOR_PERMISSIONS.filter((p) => p.endsWith('.read'))
    .map((p) => `${p}:${scope}`)
    .join(' ');

/** Written by hand from the table of the plan: a template that gives one more permission fails. */
const ROWS: Record<RoleTemplateId, string> = {
  admin_office: `${PRACTICES} ${HELP} practice.export:own document.read:tenant document.create:own
    document.validate:tenant document.manage:tenant document.export:tenant compliance.read:tenant
    compliance.manage:tenant waste_records.read:tenant waste_records.manage:tenant
    waste_records.export:tenant excise_refund.read:tenant excise_refund.manage:tenant
    excise_refund.export:tenant`,
  department_operator: `${PERSONAL} ${HELP} ${registers('tenant')} food_safety.read:tenant
    food_safety.manage:tenant`,
  reader: `practice.read:tenant attachment.read:tenant document.read:tenant ai.traces.read:tenant
    compliance.read:tenant communications.read:tenant ${sectorReads('tenant')}`,
  agronomist: `field_book.read:tenant field_book.manage:tenant field_book.export:tenant
    land.read:tenant pac_campaign.read:tenant document.read:tenant document.create:own
    compliance.read:tenant communications.read:tenant ai.execute:own`,
  reviewer: `field_book.read:tenant field_book.review:own land.read:tenant document.read:tenant
    compliance.read:tenant communications.read:tenant`,
  official: `${PERSONAL} ${HELP} grant.use:own`,
  help_desk: `${PERSONAL} ${HELP} ${COMMUNICATIONS} assistance.manage:tenant`,
  caa_manager: `${PRACTICES} ${HELP} ${COMMUNICATIONS} grant.use:own`,
  caa_operator: `${PERSONAL} ${HELP} grant.use:own`,
  director: Object.entries(ROLE_PERMISSIONS.ADMIN)
    .filter(
      ([p]) =>
        !/^(members|organization|network|memberships)\.manage$|^members\.read$|^grant\.(issue|beneficiaries)$/.test(
          p,
        ),
    )
    .map(([p, s]) => `${p}:${s}`)
    .join(' '),
  worker_member: `${HELP} ${registers('own')} practice.create:own practice.read:own
    practice.comment:own attachment.create:own attachment.read:own attachment.validate:own
    document.read:own document.create:own compliance.read:own communications.read:tenant`,
  other_member: 'communications.read:tenant document.read:own document.create:own',
  coordinator: `${PRACTICES} ${HELP} ${COMMUNICATIONS} network.stats:tenant`,
  professional: `${PERSONAL} ${HELP} grant.use:own`,
  secretariat: `${HELP} document.read:tenant document.create:own document.validate:tenant
    document.manage:tenant compliance.read:tenant compliance.manage:tenant assistance.manage:tenant`,
  auditor: `practice.read:tenant attachment.read:tenant document.read:tenant
    document.confidential:tenant ai.traces.read:tenant compliance.read:tenant audit.read:tenant
    members.read:tenant network.stats:tenant communications.read:tenant ${sectorReads('tenant')}`,
  read_only: `practice.read:own attachment.read:own document.read:own compliance.read:own
    communications.read:tenant ${sectorReads('own')}`,
};

describe('the templates of each type of organization (A4-3)', () => {
  it('give what the plan says, no more and no less', () => {
    for (const t of ROLE_TEMPLATES) {
      expect(customRoleProblems(t.baseRole, t.permissions), t.id).toEqual([]);
      expect(t.permissions, t.id).toEqual(parseCustomPermissions(ROWS[t.id].split(/\s+/)));
      expect(Object.keys(t.permissions).length, t.id).toBe(ROWS[t.id].split(/\s+/).length);
    }
  });

  it('are offered by type; the general ones to everybody', () => {
    const general = ['auditor', 'read_only'];
    const farm = ['agronomist', 'reviewer'];
    const company = ['admin_office', 'department_operator', 'reader', ...farm];
    const association = ['official', 'help_desk'];
    const expected = {
      COMPANY: company,
      OTHER: company,
      NETWORK: ['coordinator'],
      CONSORTIUM: association,
      TRADE_ASSOCIATION: association,
      ASSOCIATION: association,
      PROFESSIONAL_FIRM: ['professional', 'secretariat'],
      COOPERATIVE: [...farm, 'director', 'worker_member', 'other_member'],
      CAA: ['caa_manager', 'caa_operator'],
    } as const;
    for (const [type, ids] of Object.entries(expected)) {
      const offered = roleTemplatesFor(type as keyof typeof expected, () => true);
      expect(
        offered.map((t) => t.id),
        type,
      ).toEqual([...ids, ...general]);
      // Two with the same name could not both be created as they are.
      expect(new Set(offered.map((t) => t.name)).size, type).toBe(offered.length);
    }
  });
});

describe.runIf(Boolean(DATABASE_URL))('invited with a role of the company (A4-3)', () => {
  const run = randomUUID().slice(0, 8);
  const mail = (who: string) => `${who}-${run}@a43.local`;
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let login: LoginService;
  let invites: ChatInviteService;
  let users: UserRepository;
  let orgId = '';
  let elsewhere = '';
  let admin = '';
  let limited = '';
  let role = '';
  let foreignRole = '';
  const routes: Array<{ method: string; url: string; permission: string }> = [];
  /** When set, the principal of the next requests: one template after the other. */
  let as: { role: UserRole; customPermissions: CustomPermissions } | null = null;

  const roleOf = async (name: string, permissions: CustomPermissions, org = orgId, by = admin) =>
    (
      await createCustomRole(
        prisma,
        org,
        { name: `${name} ${run}`, baseRole: 'OPERATOR', permissions },
        { userId: by },
      )
    ).id;
  const post = (url: string, payload: object, by = admin) =>
    app.inject({ method: 'POST', url, payload, headers: authHeaders(orgId, by, 'ADMIN') });
  const membership = (userId: string) =>
    prisma.membership.findUniqueOrThrow({
      where: { userId_orgId: { userId, orgId } },
      select: { role: true, status: true, customRoleId: true },
    });
  const idOf = async (who: string) =>
    (await prisma.user.findFirstOrThrow({ where: { email: mail(who) } })).id;
  const invite = async (who: string, r: UserRole = 'OPERATOR', roleId: string | null = role) => {
    const res = await post('/members/invitations', { email: mail(who), role: r, roleId });
    expect(res.statusCode, res.body).toBe(201);
    return res.json<{ data: { invitationId: string; devToken: string } }>().data;
  };
  const accept = async (token: string) => {
    const { challengeId, devCode } = await login.startInvitation(token);
    return login.acceptInvitation(token, challengeId, devCode!);
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    const tenants = new TenantRepository(prisma);
    users = new UserRepository(prisma);
    orgId = (await tenants.createTenant({ name: `a43-${run}`, module: 'agri' })).id;
    elsewhere = (await tenants.createTenant({ name: `a43-altra-${run}`, module: 'agri' })).id;
    admin = (await users.createUser(orgId, { email: mail('admin'), role: 'ADMIN' })).id;
    limited = (await users.createUser(orgId, { email: mail('limitato'), role: 'ADMIN' })).id;
    const other = (await users.createUser(elsewhere, { email: mail('altro'), role: 'ADMIN' })).id;
    role = await roleOf('Segreteria', { 'practice.read': 'own' });
    foreignRole = await roleOf('Di altri', { 'practice.read': 'own' }, elsewhere, other);

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3047',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-a43',
      RATE_LIMIT_PER_MINUTE: '1000000',
      RATE_LIMIT_AI_PER_MINUTE: '1000000',
      RATE_LIMIT_TENANT_PER_MINUTE: '1000000',
      ...TEST_AUTH_ENV,
    });
    login = new LoginService(prisma, new SimulatedEmailSender(), TEST_AUTH_SECRET, {
      exposeCodes: true,
    });
    invites = new ChatInviteService(prisma, 'sinfonia_test_bot');
    const practices = new PracticeApplicationService(prisma);
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    const real = testPrincipals(prisma);
    app = buildServer(cfg, createLogger(cfg), {
      principals: async (identity) => {
        const principal = await real(identity);
        return principal && as ? { ...principal, ...as } : principal;
      },
      prisma,
      login,
      chatInvites: invites,
      practiceService: practices,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService: practices }),
      contextService: new ContextService(practices),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
    });
    app.addHook('onRoute', (route) => {
      for (const method of [route.method].flat())
        if (method !== 'HEAD' && method !== 'OPTIONS')
          routes.push({ method, url: route.url, permission: route.config?.permission ?? '-' });
    });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  it('enters by email already within the role, and the log says which', async () => {
    const { devToken, invitationId } = await invite('email');
    await accept(devToken);
    expect(await membership(await idOf('email'))).toEqual({
      role: 'OPERATOR',
      status: 'ACTIVE',
      customRoleId: role,
    });
    const listed = (
      await app.inject({ url: '/members/invitations', headers: authHeaders(orgId, admin, 'ADMIN') })
    ).json<{ data: Array<{ id: string; customRole: { id: string } | null }> }>().data;
    expect(listed.find((i) => i.id === invitationId)?.customRole?.id).toBe(role);
    const log = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId: orgId, eventType: 'INVITATION_CREATED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(log.payload).toMatchObject({ roleId: role, name: `Segreteria ${run}` });
  });

  it('enters by a Telegram link, new or already in SinfonIA', async () => {
    const digits = run.replace(/\D/g, '7');
    const known = await users.createUser(elsewhere, {
      email: mail('nota'),
      role: 'MEMBER',
      telegramId: `81${digits}`,
    });
    for (const chat of [`81${digits}`, `82${digits}`]) {
      const res = await post('/members/chat-invites', { role: 'OPERATOR', roleId: role });
      expect(res.statusCode).toBe(201);
      const { userId } = await invites.redeem(
        chat,
        res.json<{ data: { token: string } }>().data.token,
      );
      if (chat.startsWith('81')) expect(userId).toBe(known.id);
      expect(await membership(userId)).toMatchObject({ role: 'OPERATOR', customRoleId: role });
    }
    expect((await invites.listInvites(orgId))[0].customRole?.id).toBe(role);
  });

  it('enters from the chat with the code sent to the invited email', async () => {
    await invite('accedi');
    const links = new ChannelLinkService(prisma, new SimulatedEmailSender(), TEST_AUTH_SECRET, {
      exposeCodes: true,
    });
    const chat = `83${run.replace(/\D/g, '7')}`;
    const where = { channel: 'TELEGRAM' as const, externalId: chat };
    const started = await links.start({ ...where, email: mail('accedi') });
    await links.verify({ ...where, challengeId: started.challengeId, code: started.devCode! });
    expect(await membership(await idOf('accedi'))).toMatchObject({ customRoleId: role });
  });

  it('never takes anything from who already works there, and limits who goes up', async () => {
    const same = await users.createUser(orgId, { email: mail('uguale'), role: 'OPERATOR' });
    const lower = await users.createUser(orgId, { email: mail('sale'), role: 'MEMBER' });
    await accept((await invite('uguale')).devToken);
    await accept((await invite('sale')).devToken);
    expect(await membership(same.id)).toMatchObject({ role: 'OPERATOR', customRoleId: null });
    expect(await membership(lower.id)).toMatchObject({ role: 'OPERATOR', customRoleId: role });
  });

  it('refuses a role of another company, or built on another base', async () => {
    for (const url of ['/members/invitations', '/members/chat-invites']) {
      const extra = url.endsWith('invitations') ? { email: mail('rifiutato') } : {};
      const foreign = await post(url, { ...extra, role: 'OPERATOR', roleId: foreignRole });
      expect(foreign.statusCode, url).toBe(404);
      const base = await post(url, { ...extra, role: 'MEMBER', roleId: role });
      expect(base.statusCode, url).toBe(400);
      expect(base.json<{ error: { code: string } }>().error.code).toBe('CUSTOM_ROLE_BASE_MISMATCH');
    }
    // The database refuses it too, were a check ever missing.
    const row = { orgId, email: mail('db'), expiresAt: new Date('2099-01-01') };
    for (const data of [
      { ...row, role: 'OPERATOR' as const, customRoleId: foreignRole, tokenHash: `a-${run}` },
      { ...row, role: 'MEMBER' as const, customRoleId: role, tokenHash: `b-${run}` },
    ])
      await expect(prisma.invitation.create({ data })).rejects.toThrow();
  });

  it('lets who has a limited role invite only within it', async () => {
    const own = await createCustomRole(
      prisma,
      orgId,
      {
        name: `Solo persone ${run}`,
        baseRole: 'ADMIN',
        permissions: {
          'members.read': 'tenant',
          'members.manage': 'tenant',
          'practice.read': 'own',
        },
      },
      { userId: admin },
    );
    const wide = await roleOf('Largo', { 'practice.read': 'tenant' });
    await prisma.membership.update({
      where: { userId_orgId: { userId: limited, orgId } },
      data: { customRoleId: own.id },
    });
    const body = { email: mail('dal-limitato'), role: 'OPERATOR' };
    for (const roleId of [null, wide]) {
      const res = await post('/members/invitations', { ...body, roleId }, limited);
      expect(res.statusCode).toBe(403);
      expect(res.json<{ error: { code: string } }>().error.code).toBe('BEYOND_OWN_PERMISSIONS');
    }
    expect(
      (await post('/members/invitations', { ...body, roleId: role }, limited)).statusCode,
    ).toBe(201);
  });

  it('keeps a role while an invitation gives it, and lets it go afterwards', async () => {
    const actor = { userId: admin };
    const temporary = await roleOf('Di passaggio', { 'practice.read': 'own' });
    const { invitationId } = await invite('in-attesa', 'OPERATOR', temporary);
    await expect(deleteCustomRole(prisma, orgId, temporary, actor)).rejects.toMatchObject({
      statusCode: 409,
      code: 'CUSTOM_ROLE_IN_USE',
    });
    // The database keeps it as well.
    await expect(prisma.orgRole.delete({ where: { id: temporary } })).rejects.toThrow();
    await login.revokeInvitation(orgId, invitationId, actor);
    await deleteCustomRole(prisma, orgId, temporary, actor);
    expect(await prisma.orgRole.count({ where: { id: temporary } })).toBe(0);
  });

  it('still deletes a whole company with open invitations', async () => {
    const gone = (await new TenantRepository(prisma).createTenant({ name: `a43-via-${run}` })).id;
    const made = await prisma.orgRole.create({
      data: { orgId: gone, name: 'Ruolo', baseRole: 'MEMBER', permissions: ['practice.read:own'] },
    });
    await prisma.invitation.create({
      data: {
        orgId: gone,
        email: mail('via'),
        role: 'MEMBER',
        customRoleId: made.id,
        tokenHash: `via-${run}`,
        expiresAt: new Date('2099-01-01'),
      },
    });
    await prisma.tenant.delete({ where: { id: gone } });
    expect(await prisma.invitation.count({ where: { orgId: gone } })).toBe(0);
  });

  it('closes to every template the routes outside its row', async () => {
    const guarded = routes.filter((r) => r.permission in ROLE_PERMISSIONS.ADMIN);
    expect(guarded.length).toBeGreaterThan(500);
    const open: string[] = [];
    try {
      for (const t of ROLE_TEMPLATES) {
        as = { role: t.baseRole, customPermissions: t.permissions };
        for (const r of guarded) {
          if (t.permissions[r.permission as Permission]) continue;
          const url = r.url.replace(':feature', 'field_book').replace(/:[a-zA-Z]+/g, randomUUID());
          const res = await app.inject({
            method: r.method as 'GET',
            url,
            headers: authHeaders(orgId, admin, 'ADMIN'),
            ...(r.method === 'GET' || r.method === 'DELETE' ? {} : { payload: {} }),
          });
          // 400 and 404: a body or an object looked at before the permission; nothing was given.
          if (![400, 403, 404].includes(res.statusCode))
            open.push(`${t.id}: ${r.method} ${r.url} ${res.statusCode}`);
        }
      }
    } finally {
      as = null;
    }
    expect(open.join('\n')).toBe('');
  }, 300_000);
});
