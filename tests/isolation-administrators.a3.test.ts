/**
 * A3-3 (docs/consolidamento/A3_PIANO.md): the administrators of a company invited from the
 * console. Who may be invited, who hears of it by email and in chat, and what stays in the two
 * logs; the technician never names themself.
 *
 * It runs alone (vitest.config.ts): the owner of the platform is one for the whole database.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import { ADMINISTRATOR_NAMED } from '../src/core/identity/administrator-notice.js';
import { LoginService } from '../src/core/identity/login.service.js';
import { NotificationLogService } from '../src/core/notifications/notification-log.service.js';
import { AdministratorNamedHandler } from '../src/core/outbox/administrator.handler.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';

import { TEST_AUTH_SECRET } from './helpers/auth.js';
import { platformApp, type PlatformApp } from './helpers/platform-app.js';
import { TEST_FACTOR_KEY } from './helpers/second-factor.js';

import type { ClaimedOutboxMessage } from '../src/data/repositories/outbox.repository.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe.runIf(Boolean(DATABASE_URL))('administrators named from the console (A3-3)', () => {
  const run = randomUUID().slice(0, 8);
  const address = (name: string) => `${name}-${run}@a33.local`;
  const mail = new SimulatedEmailSender();
  const chats: Array<{ chatId: string; text: string }> = [];
  const PEOPLE = 'https://prova.test/app/persone';
  let prisma: PrismaClient;
  let login: LoginService;
  let server: PlatformApp;
  let users: UserRepository;
  let ownerId: string;
  let technicianId: string;
  let owner: { authorization: string };
  let technician: { authorization: string };

  const company = async (name: string) =>
    (await new TenantRepository(prisma).createTenant({ name: `${name} ${run}` })).id;
  const invite = async (
    who: 'owner' | 'technician',
    orgId: string,
    email: string,
    verification?: object,
  ) =>
    server.call(
      'POST',
      `/platform/organizations/${orgId}/administrators`,
      who === 'owner' ? owner : technician,
      {
        email,
        verification: verification ?? (await server.code(who === 'owner' ? ownerId : technicianId)),
      },
    );
  const notices = (orgId: string) =>
    prisma.outboxMessage.findMany({
      where: { tenantId: orgId, eventType: ADMINISTRATOR_NAMED },
      orderBy: { createdAt: 'asc' },
    });
  /** Sends the queued notices of a company as the server does; who got what. */
  const deliver = async (orgId: string) => {
    mail.sent.length = 0;
    chats.length = 0;
    const telegram = {
      sendMessage: (chatId: string, text: string) => {
        chats.push({ chatId, text });
        return Promise.resolve();
      },
      sendDocument: () => Promise.reject(new Error('no document here')),
    };
    const handler = new AdministratorNamedHandler(prisma, { telegram }, PEOPLE, mail);
    const targets: string[] = [];
    for (const m of await notices(orgId)) {
      for (const d of await handler.resolveDeliveries(m as unknown as ClaimedOutboxMessage)) {
        await d.send();
        targets.push(d.target);
      }
      await prisma.outboxMessage.delete({ where: { id: m.id } });
    }
    return {
      emails: mail.sent.map((m) => m.to).sort(),
      chats: chats.map((c) => c.chatId).sort(),
      texts: [...mail.sent, ...chats].map((m) => m.text),
      targets,
    };
  };
  const accept = async (token: string) => {
    const { challengeId, devCode } = await login.startInvitation(token);
    return login.acceptInvitation(token, challengeId, devCode!);
  };
  const tokenOf = (res: { json: <T>() => T }) =>
    res.json<{ data: { devToken: string; invitationId: string } }>().data;
  const codeOf = (res: { json: <T>() => T }) =>
    res.json<{ error?: { code: string } }>().error?.code;

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    users = new UserRepository(prisma);
    login = new LoginService(prisma, mail, TEST_AUTH_SECRET, {
      exposeCodes: true,
      platformFactorKey: TEST_FACTOR_KEY,
    });
    server = await platformApp(prisma, login);
    await prisma.user.updateMany({
      where: { platformRole: 'PLATFORM_OWNER' },
      data: { platformRole: 'NONE' },
    });
    const create = async (name: string, platformRole: 'PLATFORM_OWNER' | 'PLATFORM_ADMIN') =>
      (await prisma.user.create({ data: { email: address(name), platformRole } })).id;
    ownerId = await create('titolare', 'PLATFORM_OWNER');
    technicianId = await create('tecnico', 'PLATFORM_ADMIN');
    owner = await server.enter(ownerId);
    technician = await server.enter(technicianId);
  });

  afterAll(async () => {
    // They keep a role, the reason why they are in no company (mf3-verify).
    await prisma?.user.updateMany({
      where: { id: { in: [ownerId, technicianId].filter(Boolean) } },
      data: { platformRole: 'PLATFORM_ADMIN', status: 'SUSPENDED' },
    });
    await server?.close();
    await prisma?.$disconnect();
  });

  it('tells every administrator, by email and in chat, at the invitation and at the entry', async () => {
    const orgId = await company('Avvisi');
    const elsewhere = await company('Estranea');
    const chat = async (userId: string, externalId: string) =>
      prisma.channelIdentity.create({
        data: { userId, channel: 'TELEGRAM', externalId, verifiedAt: new Date() },
      });
    const first = await users.createUser(orgId, { email: address('uno'), role: 'ADMIN' });
    await chat(first.id, `c1-${run}`);
    await users.createUser(orgId, { email: address('due'), role: 'ADMIN' });
    // Only in chat: no address to write to.
    const third = await users.createUser(orgId, {
      email: `telegram-${run}@local.invalid`,
      role: 'ADMIN',
    });
    await chat(third.id, `c3-${run}`);
    // Who must hear nothing: an operator, a collaborator, an administrator of another company.
    const operator = await users.createUser(orgId, { email: address('op'), role: 'OPERATOR' });
    await chat(operator.id, `op-${run}`);
    const member = await users.createUser(orgId, { email: address('socio'), role: 'MEMBER' });
    await users.createUser(elsewhere, { email: address('altrove'), role: 'ADMIN' });

    // The person invited works there already, as a collaborator.
    const res = await invite('technician', orgId, address('socio').toUpperCase());
    expect(res.statusCode, res.body).toBe(201);
    const { devToken, invitationId } = tokenOf(res);
    expect(mail.lastTo(address('socio'))?.text).toContain('Codice invito');

    const told = {
      emails: [address('due'), address('uno')],
      chats: [`c1-${run}`, `c3-${run}`],
    };
    const invited = await deliver(orgId);
    expect(invited).toMatchObject(told);
    for (const text of invited.texts) {
      expect(text).toContain(`ha invitato ${address('socio')} come amministratore`);
      expect(text).toContain(PEOPLE);
      expect(text).not.toContain(devToken);
      expect(text).not.toContain(address('tecnico'));
    }
    // No address in what the server writes of the sending.
    expect(invited.targets.join()).not.toContain('@a33.local');

    await chat(member.id, `m-${run}`);
    await accept(devToken);
    const entered = await deliver(orgId);
    // The new administrator is told nothing of themself.
    expect(entered).toMatchObject(told);
    for (const text of entered.texts)
      expect(text).toContain(`${address('socio')} è ora amministratore`);
    expect(await notices(elsewhere)).toEqual([]);

    // In both logs: the company does not read who of the platform did it.
    const log = await prisma.auditLog.findMany({
      where: { tenantId: orgId, payload: { path: ['invitationId'], equals: invitationId } },
      orderBy: { createdAt: 'asc' },
      select: { eventType: true, userId: true, payload: true },
    });
    expect(log).toMatchObject([
      { eventType: 'INVITATION_CREATED', userId: null, payload: { byPlatform: true } },
      { eventType: 'INVITATION_ACCEPTED', userId: member.id },
    ]);
    expect(
      await prisma.platformAuditLog.findMany({
        where: { orgId },
        select: { action: true, actorUserId: true, payload: true },
      }),
    ).toEqual([{ action: 'ADMIN_INVITED', actorUserId: technicianId, payload: { invitationId } }]);
  });

  it('lets the company withdraw the invitation before it is used', async () => {
    const orgId = await company('Revoca');
    const admin = await users.createUser(orgId, { email: address('capo'), role: 'ADMIN' });
    const { devToken, invitationId } = tokenOf(
      await invite('technician', orgId, address('estraneo')),
    );
    const seen = await login.listInvitations(orgId);
    expect(seen).toMatchObject([{ id: invitationId, email: address('estraneo'), role: 'ADMIN' }]);
    expect(await login.revokeInvitation(orgId, invitationId, { userId: admin.id })).toBe(true);
    await expect(login.startInvitation(devToken)).rejects.toThrow();
    expect(await prisma.membership.count({ where: { orgId } })).toBe(1);
  });

  it('never lets a technician manage a company, themself or a colleague', async () => {
    const orgId = await company('Tecnici');
    const colleague = await prisma.user.create({
      data: { email: address('collega'), platformRole: 'PLATFORM_ADMIN' },
    });
    try {
      for (const email of [address('tecnico'), address('tecnico').toUpperCase(), colleague.email]) {
        for (const who of ['technician', 'owner'] as const) {
          const res = await invite(who, orgId, email);
          expect(res.statusCode, res.body).toBe(409);
        }
        const res = await server.call('POST', '/platform/organizations', technician, {
          name: `Mia ${run}`,
          type: 'COMPANY',
          firstAdminEmail: email,
          verification: await server.code(technicianId),
        });
        expect(res.statusCode, res.body).toBe(409);
      }
      expect(await prisma.tenant.count({ where: { name: `Mia ${run}` } })).toBe(0);
      expect(await prisma.invitation.count({ where: { orgId } })).toBe(0);
    } finally {
      await prisma.user.delete({ where: { id: colleague.id } });
    }
  });

  it('refuses who is there already, a company that is not active, or not there', async () => {
    const orgId = await company('Rifiuti');
    await users.createUser(orgId, { email: address('gia'), role: 'ADMIN' });
    expect((await invite('owner', orgId, address('gia'))).statusCode).toBe(409);
    expect((await invite('owner', randomUUID(), address('x'))).statusCode).toBe(404);
    await prisma.tenant.update({ where: { id: orgId }, data: { status: 'SUSPENDED' } });
    expect((await invite('owner', orgId, address('x'))).statusCode).toBe(409);
    expect(await prisma.invitation.count({ where: { orgId } })).toBe(0);
    expect(await notices(orgId)).toEqual([]);
  });

  it('does nothing without a good code, nor for who is not in the console', async () => {
    const orgId = await company('Codice');
    await users.createUser(orgId, { email: address('c'), role: 'ADMIN' });
    const wrong = await invite('owner', orgId, address('x'), { code: '000000' });
    expect([wrong.statusCode, codeOf(wrong)]).toEqual([403, 'PLATFORM_CODE_INVALID']);
    const url = `/platform/organizations/${orgId}/administrators`;
    expect((await server.call('POST', url, owner, { email: address('x') })).statusCode).toBe(400);
    const nobody = { authorization: 'Bearer no' };
    expect((await server.call('POST', url, nobody, { email: address('x') })).statusCode).toBe(401);
    expect(await prisma.invitation.count({ where: { orgId } })).toBe(0);
  });

  it('gives a company without administrators one again, with nobody to tell', async () => {
    const orgId = await company('Vuota');
    const res = await invite('owner', orgId, address('nuovo'));
    expect(res.statusCode, res.body).toBe(201);
    await accept(tokenOf(res).devToken);
    expect(
      await prisma.membership.count({ where: { orgId, role: 'ADMIN', status: 'ACTIVE' } }),
    ).toBe(1);
    // A notice nobody can receive would end among the failed ones.
    expect(await notices(orgId)).toEqual([]);
  });

  it('says nothing of the invitations the company sends by itself', async () => {
    const orgId = await company('Interna');
    const admin = await users.createUser(orgId, { email: address('int'), role: 'ADMIN' });
    const { devToken } = await login.createInvitation(orgId, address('int2'), 'ADMIN', {
      userId: admin.id,
    });
    await accept(devToken!);
    expect(await notices(orgId)).toEqual([]);
  });

  it('writes in the log of the notices who got the email, never the address', async () => {
    const orgId = await company('Registro');
    const admin = await users.createUser(orgId, { email: address('reg'), role: 'ADMIN' });
    await new NotificationLogService(prisma).record([
      {
        tenantId: orgId,
        outboxMessageId: randomUUID(),
        eventType: ADMINISTRATOR_NAMED,
        target: `email:${admin.id}`,
        outcome: 'SENT',
      },
    ]);
    const row = await prisma.notificationLog.findFirstOrThrow({ where: { tenantId: orgId } });
    expect([row.channel, row.userId]).toEqual(['email', admin.id]);
  });
});
