/**
 * A1: nobody gives more than they have. An administrator limited by a custom role who still
 * manages the people cannot make anybody (a second account of their own included) stronger than
 * themselves, whatever the way: email or Telegram invitation, role, reactivation, custom roles,
 * extra permissions. An administrator without limits, and the console, are not affected.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createCustomRole,
  setMemberCustomRole,
  updateCustomRole,
} from '../src/core/authz/custom-roles.service.js';
import { permissionsBeyond, ROLE_PERMISSIONS } from '../src/core/authz/permissions.js';
import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import { ChatInviteService } from '../src/core/identity/chat-invite.service.js';
import { LoginService } from '../src/core/identity/login.service.js';
import { setTenantScope } from '../src/core/identity/member-access.service.js';
import {
  changeMemberRole,
  reactivateMembership,
  revokeMembership,
} from '../src/core/identity/revocation.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';

import { TEST_AUTH_SECRET } from './helpers/auth.js';

import type { CustomPermissions } from '../src/core/authz/permissions.js';
import type { PrismaClient, UserRole } from '@prisma/client';

describe("permissions beyond one's own (A1)", () => {
  it('counts what is missing and what is wider', () => {
    const own: CustomPermissions = { 'practice.read': 'assigned', 'members.manage': 'tenant' };
    expect(permissionsBeyond(own, { 'practice.read': 'own' })).toEqual([]);
    expect(permissionsBeyond(own, { 'practice.read': 'assigned' })).toEqual([]);
    expect(permissionsBeyond(own, { 'practice.read': 'tenant' })).toEqual(['practice.read']);
    expect(permissionsBeyond(own, { 'audit.read': 'tenant' })).toEqual(['audit.read']);
    // Each role is within the one above it.
    expect(permissionsBeyond(ROLE_PERMISSIONS.ADMIN, ROLE_PERMISSIONS.OPERATOR)).toEqual([]);
    expect(permissionsBeyond(ROLE_PERMISSIONS.OPERATOR, ROLE_PERMISSIONS.MEMBER)).toEqual([]);
  });
});

const DATABASE_URL = process.env.DATABASE_URL;

describe.runIf(Boolean(DATABASE_URL))('nobody gives more than they have (A1)', () => {
  const run = randomUUID().slice(0, 8);
  const BEYOND = { statusCode: 403, code: 'BEYOND_OWN_PERMISSIONS' };
  let prisma: PrismaClient;
  let login: LoginService;
  let invites: ChatInviteService;
  let orgId = '';
  /** Without limits; limited to everything but the activity log; limited to the people only. */
  const who = { boss: '', noLog: '', peopleOnly: '', operator: '', member: '', gone: '' };
  const act = (name: keyof typeof who) => ({ userId: who[name] });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    orgId = (await new TenantRepository(prisma).createTenant({ name: `a1-dare-${run}` })).id;
    const users = new UserRepository(prisma);
    const person = async (name: string, role: UserRole) =>
      (await users.createUser(orgId, { email: `${name}-${run}@a1.local`, role })).id;
    who.boss = await person('capo', 'ADMIN');
    who.noLog = await person('senza-registro', 'ADMIN');
    who.peopleOnly = await person('solo-persone', 'ADMIN');
    who.operator = await person('operatore', 'OPERATOR');
    who.member = await person('collaboratore', 'MEMBER');
    who.gone = await person('ex-capo', 'ADMIN');
    login = new LoginService(prisma, new SimulatedEmailSender(), TEST_AUTH_SECRET);
    invites = new ChatInviteService(prisma);

    const allButLog: CustomPermissions = { ...ROLE_PERMISSIONS.ADMIN };
    delete allButLog['audit.read'];
    const limited = async (userId: string, name: string, permissions: CustomPermissions) => {
      const role = await createCustomRole(
        prisma,
        orgId,
        { name, baseRole: 'ADMIN', permissions },
        act('boss'),
      );
      await setMemberCustomRole(prisma, orgId, userId, role.id, act('boss'));
      return role.id;
    };
    await limited(who.noLog, 'Tutto tranne il registro', allButLog);
    await limited(who.peopleOnly, 'Solo persone', {
      'members.read': 'tenant',
      'members.manage': 'tenant',
    });
    await revokeMembership(prisma, orgId, who.gone, act('boss'));
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  const invite = (role: UserRole, by: keyof typeof who) =>
    login.createInvitation(orgId, `invito-${randomUUID()}@a1.local`, role, act(by));

  it('in the invitations, by email and by Telegram', async () => {
    const before = await prisma.invitation.count({ where: { orgId } });
    await expect(invite('ADMIN', 'noLog')).rejects.toMatchObject(BEYOND);
    await expect(invites.createInvite(orgId, 'ADMIN', act('noLog'))).rejects.toMatchObject(BEYOND);
    await expect(invite('OPERATOR', 'peopleOnly')).rejects.toMatchObject(BEYOND);
    expect(await prisma.invitation.count({ where: { orgId } })).toBe(before);
    // Within their own permissions, and for who has no limits, nothing changes.
    await expect(invite('OPERATOR', 'noLog')).resolves.toHaveProperty('invitationId');
    await expect(invites.createInvite(orgId, 'MEMBER', act('noLog'))).resolves.toHaveProperty(
      'token',
    );
    await expect(invite('ADMIN', 'boss')).resolves.toHaveProperty('invitationId');
  });

  it('in the change of role and in the reactivation', async () => {
    await expect(
      changeMemberRole(prisma, orgId, who.operator, 'ADMIN', act('noLog')),
    ).rejects.toMatchObject(BEYOND);
    await expect(reactivateMembership(prisma, orgId, who.gone, act('noLog'))).rejects.toMatchObject(
      BEYOND,
    );
    await expect(
      changeMemberRole(prisma, orgId, who.member, 'OPERATOR', act('noLog')),
    ).resolves.toEqual({ changed: true });
    await changeMemberRole(prisma, orgId, who.member, 'MEMBER', act('boss'));
    await reactivateMembership(prisma, orgId, who.gone, act('boss'));
    const back = await prisma.membership.findFirstOrThrow({ where: { orgId, userId: who.gone } });
    expect(back.status).toBe('ACTIVE');
  });

  it('in the custom roles and in the extra permissions', async () => {
    const auditor = { name: 'Registro', baseRole: 'ADMIN' as const };
    const log: CustomPermissions = { 'audit.read': 'tenant' };
    await expect(
      createCustomRole(prisma, orgId, { ...auditor, permissions: log }, act('noLog')),
    ).rejects.toMatchObject(BEYOND);
    const role = await createCustomRole(
      prisma,
      orgId,
      { ...auditor, permissions: { 'practice.read': 'tenant' } },
      act('noLog'),
    );
    await expect(
      updateCustomRole(prisma, orgId, role.id, { permissions: log }, act('noLog')),
    ).rejects.toMatchObject(BEYOND);
    // Taking somebody else's limit away gives the whole base role.
    await expect(
      setMemberCustomRole(prisma, orgId, who.peopleOnly, null, act('noLog')),
    ).rejects.toMatchObject(BEYOND);
    await expect(
      setTenantScope(prisma, orgId, who.operator, 'practice.export', true, act('peopleOnly')),
    ).rejects.toMatchObject(BEYOND);
    await setTenantScope(prisma, orgId, who.operator, 'practice.export', true, act('noLog'));
    // Taking away is always allowed.
    await setTenantScope(prisma, orgId, who.operator, 'practice.export', false, act('peopleOnly'));
  });
});
