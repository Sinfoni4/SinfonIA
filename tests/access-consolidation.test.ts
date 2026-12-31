/**
 * Consolidamento V2: an invitation never takes anything away from who already works in the
 * organization, the platform console opens only after a code received by email, and an
 * administrator limited by a custom role cannot widen their own access.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createCustomRole,
  setMemberCustomRole,
  updateCustomRole,
} from '../src/core/authz/custom-roles.service.js';
import { PlatformAccessError } from '../src/core/authz/platform.js';
import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import { ChatInviteService } from '../src/core/identity/chat-invite.service.js';
import { LoginService } from '../src/core/identity/login.service.js';
import { changeMemberRole } from '../src/core/identity/revocation.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';

import { TEST_AUTH_SECRET } from './helpers/auth.js';
import { factorCode, giveFactor, TEST_FACTOR_KEY } from './helpers/second-factor.js';

import type { PrismaClient, UserRole } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe.runIf(Boolean(DATABASE_URL))('access after the audit (V2)', () => {
  let prisma: PrismaClient;
  let login: LoginService;
  let invites: ChatInviteService;

  const organization = async () =>
    (await new TenantRepository(prisma).createTenant({ name: `dato di prova ${randomUUID()}` })).id;
  const person = async (orgId: string, role: UserRole) => {
    const email = `v2-${randomUUID()}@audit.local`;
    return { id: (await new UserRepository(prisma).createUser(orgId, { email, role })).id, email };
  };
  const linkTelegram = async (userId: string) => {
    const externalId = `9${String(Date.now()).slice(-7)}${Math.floor(Math.random() * 1e6)}`;
    await prisma.channelIdentity.create({ data: { userId, channel: 'TELEGRAM', externalId } });
    return externalId;
  };
  const membership = (orgId: string, userId: string) =>
    prisma.membership.findUniqueOrThrow({
      where: { userId_orgId: { userId, orgId } },
      select: { role: true, status: true, extraPermissions: true, customRoleId: true },
    });
  const acceptByEmail = async (orgId: string, email: string, role: UserRole, by: string) => {
    const { devToken } = await login.createInvitation(orgId, email, role, { userId: by });
    const { challengeId, devCode } = await login.startInvitation(devToken!);
    return login.acceptInvitation(devToken!, challengeId, devCode!);
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    login = new LoginService(prisma, new SimulatedEmailSender(), TEST_AUTH_SECRET, {
      exposeCodes: true,
      platformFactorKey: TEST_FACTOR_KEY,
    });
    invites = new ChatInviteService(prisma);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('an invitation never lowers the role of an active member, by email or by Telegram', async () => {
    const orgId = await organization();
    const admin = await person(orgId, 'ADMIN');
    await acceptByEmail(orgId, admin.email, 'MEMBER', admin.id);
    expect((await membership(orgId, admin.id)).role).toBe('ADMIN');

    const telegram = await linkTelegram(admin.id);
    const { token } = await invites.createInvite(orgId, 'OPERATOR', { userId: admin.id });
    await invites.redeem(telegram, token);
    expect(await membership(orgId, admin.id)).toMatchObject({ role: 'ADMIN', status: 'ACTIVE' });
  });

  it('an invitation with the same role keeps the limits of a custom role', async () => {
    const orgId = await organization();
    const admin = await person(orgId, 'ADMIN');
    const limited = await person(orgId, 'ADMIN');
    const role = await createCustomRole(
      prisma,
      orgId,
      { name: 'Persone', baseRole: 'ADMIN', permissions: { 'members.manage': 'tenant' } },
      { userId: admin.id },
    );
    await setMemberCustomRole(prisma, orgId, limited.id, role.id, { userId: admin.id });
    // A1: the limited administrator can no longer send this invitation; another one can.
    await acceptByEmail(orgId, limited.email, 'ADMIN', admin.id);
    expect((await membership(orgId, limited.id)).customRoleId).toBe(role.id);
  });

  it('an invitation to a higher role starts clean, and one after a revocation is applied', async () => {
    const orgId = await organization();
    const admin = await person(orgId, 'ADMIN');
    const operator = await person(orgId, 'OPERATOR');
    const where = { userId_orgId: { userId: operator.id, orgId } };
    await prisma.membership.update({
      where,
      data: { extraPermissions: ['practice.export:tenant'] },
    });
    await acceptByEmail(orgId, operator.email, 'ADMIN', admin.id);
    expect(await membership(orgId, operator.id)).toMatchObject({
      role: 'ADMIN',
      extraPermissions: [],
    });
    await prisma.membership.update({ where, data: { status: 'REVOKED', revokedAt: new Date() } });
    await acceptByEmail(orgId, operator.email, 'MEMBER', admin.id);
    expect(await membership(orgId, operator.id)).toMatchObject({
      role: 'MEMBER',
      status: 'ACTIVE',
    });
  });

  it('opens the console only after a code received by email, never from the Mini App', async () => {
    const orgId = await organization();
    const manager = await person(orgId, 'MEMBER');
    await prisma.user.update({
      where: { id: manager.id },
      data: { platformRole: 'PLATFORM_ADMIN' },
    });
    const fromChat = await login.openChatSession('TELEGRAM', await linkTelegram(manager.id));
    // Not offered, and refused when asked for anyway: a new login is needed.
    expect(fromChat.platform).toBe(false);
    await expect(login.refreshPlatform(fromChat.refreshToken)).rejects.toMatchObject({
      code: 'PLATFORM_REAUTH',
    });
    await expect(login.refreshPlatform(fromChat.refreshToken)).rejects.toBeInstanceOf(
      PlatformAccessError,
    );

    // A3-2: nor does the code of the authenticator app open it from there.
    await giveFactor(prisma, manager.id);
    await expect(
      login.passSecondFactor(fromChat.refreshToken, await factorCode(prisma, manager.id)),
    ).rejects.toMatchObject({ code: 'PLATFORM_REAUTH' });

    // A3-1: a technician has an account of their own, in no organization.
    await prisma.membership.deleteMany({ where: { userId: manager.id } });
    const { challengeId, devCode } = await login.startLogin(manager.email);
    const byEmail = await login.verifyLogin(challengeId, devCode!);
    expect(byEmail.platform).toBe(true);
    await login.passSecondFactor(byEmail.refreshToken, await factorCode(prisma, manager.id));
    expect((await login.refreshPlatform(byEmail.refreshToken)).userId).toBe(manager.id);
  });

  it('an administrator with a custom role never changes their own access', async () => {
    const orgId = await organization();
    const admin = await person(orgId, 'ADMIN');
    const limited = await person(orgId, 'ADMIN');
    const role = await createCustomRole(
      prisma,
      orgId,
      { name: 'Solo persone', baseRole: 'ADMIN', permissions: { 'members.manage': 'tenant' } },
      { userId: admin.id },
    );
    await setMemberCustomRole(prisma, orgId, limited.id, role.id, { userId: admin.id });
    const self = { userId: limited.id };
    const refused = { code: 'CUSTOM_ROLE_OWN', statusCode: 403 };

    await expect(setMemberCustomRole(prisma, orgId, limited.id, null, self)).rejects.toMatchObject(
      refused,
    );
    await expect(
      updateCustomRole(
        prisma,
        orgId,
        role.id,
        { permissions: { 'members.manage': 'tenant', 'practice.read': 'tenant' } },
        self,
      ),
    ).rejects.toMatchObject(refused);
    await expect(
      changeMemberRole(prisma, orgId, limited.id, 'OPERATOR', self),
    ).rejects.toMatchObject(refused);
    expect(await membership(orgId, limited.id)).toMatchObject({
      role: 'ADMIN',
      customRoleId: role.id,
    });

    // Nor does one without limits take a limit alone: nobody might be left to take it off.
    await expect(
      setMemberCustomRole(prisma, orgId, admin.id, role.id, { userId: admin.id }),
    ).rejects.toMatchObject(refused);

    // Another administrator can.
    await setMemberCustomRole(prisma, orgId, limited.id, null, { userId: admin.id });
    expect((await membership(orgId, limited.id)).customRoleId).toBeNull();
  });
});
