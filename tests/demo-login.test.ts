/**
 * Demo of the staging server (DEMO_LOGIN): a person with an address @sinfonia.test, a domain that
 * is never a real mailbox, gets the login code on screen instead of by email, and logs in with it.
 * Never with the switch off, never for other addresses, never for a platform administrator; an
 * unknown address @sinfonia.test gets the usual answer and no code.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadConfig } from '../src/config/config.js';
import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import { DEMO_EMAIL, LoginService } from '../src/core/identity/login.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const SECRET = 'x'.repeat(40);

describe('the demo addresses', () => {
  it('are only those @sinfonia.test', () => {
    expect(DEMO_EMAIL.test('direttore.demo@sinfonia.test')).toBe(true);
    expect(DEMO_EMAIL.test('direttore.demo@sinfonia.test.it')).toBe(false);
    expect(DEMO_EMAIL.test('direttore@synfonia.it')).toBe(false);
    expect(DEMO_EMAIL.test('x@evil.sinfonia.test')).toBe(false);
  });

  it('are on only when DEMO_LOGIN is set, also in production', () => {
    const base = {
      NODE_ENV: 'test',
      PORT: '3000',
      DATABASE_URL: 'postgresql://x@localhost/x',
      SERVICE_NAME: 's',
      AUTH_SECRET: SECRET,
    };
    expect(loadConfig(base).DEMO_LOGIN).toBe(false);
    expect(loadConfig({ ...base, DEMO_LOGIN: 'true' }).DEMO_LOGIN).toBe(true);
  });
});

describe.runIf(Boolean(DATABASE_URL))('demo login with the code on screen', () => {
  const run = randomUUID().slice(0, 8);
  const demo = `demo-${run}@sinfonia.test`;
  const admin = `piattaforma-${run}@sinfonia.test`;
  const real = `vero-${run}@demo-login.local`;
  let prisma: PrismaClient;
  let mail: SimulatedEmailSender;
  let demoLogin: LoginService;

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    mail = new SimulatedEmailSender();
    demoLogin = new LoginService(prisma, mail, SECRET, { demoLogin: true });
    const orgId = (
      await new TenantRepository(prisma).createTenant({ name: `Demo ${run} (dato di prova)` })
    ).id;
    const users = new UserRepository(prisma);
    await users.createUser(orgId, { email: demo, role: 'ADMIN' });
    await users.createUser(orgId, { email: real, role: 'ADMIN' });
    const platform = await users.createUser(orgId, { email: admin, role: 'ADMIN' });
    await prisma.user.update({
      where: { id: platform.id },
      data: { platformRole: 'PLATFORM_ADMIN' },
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  const sentTo = (address: string) => mail.sent.filter((m) => m.to === address).length;

  it('shows the code of a demo account and sends no email; the code opens the session', async () => {
    const started = await demoLogin.startLogin(demo);
    expect(started.demoCode).toMatch(/^\d{6}$/);
    expect(sentTo(demo)).toBe(0);
    const session = await demoLogin.verifyLogin(started.challengeId, started.demoCode!);
    expect(session.organizations).toHaveLength(1);
    // The log says it was a demo login; the code on screen proves nothing about the mailbox.
    const logged = await prisma.auditLog.findFirst({
      where: { userId: session.userId, eventType: 'LOGIN_SUCCEEDED' },
      orderBy: { createdAt: 'desc' },
    });
    expect(logged?.payload).toMatchObject({ demo: true });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: session.userId } });
    expect(user.emailVerifiedAt).toBeNull();
    // The code is used once.
    await expect(demoLogin.verifyLogin(started.challengeId, started.demoCode!)).rejects.toThrow();
  });

  it('never for other addresses, a platform administrator or an unknown demo address', async () => {
    const other = await demoLogin.startLogin(real);
    expect(other.demoCode).toBeUndefined();
    expect(sentTo(real)).toBe(1);
    const platform = await demoLogin.startLogin(admin);
    expect(platform.demoCode).toBeUndefined();
    expect(sentTo(admin)).toBe(1);
    const unknown = await demoLogin.startLogin(`nessuno-${run}@sinfonia.test`);
    expect(unknown.demoCode).toBeUndefined();
  });

  it('with the switch off, a demo account gets the email as everyone', async () => {
    const off = new LoginService(prisma, mail, SECRET);
    const started = await off.startLogin(demo);
    expect(started.demoCode).toBeUndefined();
    expect(sentTo(demo)).toBe(1);
  });
});
