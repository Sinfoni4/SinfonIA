/**
 * A3-1 (docs/consolidamento/A3_PIANO.md): the owner and the technicians of the platform. What each
 * may open, decided by the server; who names whom; one owner, changed only from the server; the
 * technician's account is in no organization; everything is in the log.
 *
 * It runs alone (vitest.config.ts): the owner and the number of technicians are of the whole database.
 */
import { randomUUID } from 'node:crypto';

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { verifyIdentityModel } from '../scripts/db/mf3-verify.js';
import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import { LoginService } from '../src/core/identity/login.service.js';
import { base32Decode, totpCode, totpStep } from '../src/core/identity/totp.js';
import {
  appointTechnician,
  revokeTechnician,
  setPlatformOwner,
} from '../src/core/platform/platform-staff.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { issuePlatformToken } from '../src/interface/http/auth/token.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import {
  TEST_AUTH_CONFIG,
  TEST_AUTH_ENV,
  TEST_AUTH_SECRET,
  testPrincipals,
} from './helpers/auth.js';
import { factorCode, giveFactor, TEST_FACTOR_KEY } from './helpers/second-factor.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

/** The part of the owner alone. A new route enters here only with the owner's approval. */
const OWNER_ONLY = [
  'GET /platform/staff',
  'GET /platform/usage',
  'GET /platform/usage/export',
  'POST /platform/staff',
  'POST /platform/staff/:id/factor-reset',
  'POST /platform/staff/:id/revoke',
  'POST /platform/usage/:id/reverse',
];

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

describe.runIf(Boolean(DATABASE_URL))('owner and technicians of the platform (A3-1)', () => {
  const run = randomUUID().slice(0, 8);
  const mail = new SimulatedEmailSender();
  const routes: Array<{ method: Method; url: string; permission: string }> = [];
  const address = (name: string) => `${name}-${run}@a3.local`;
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let login: LoginService;
  let orgId: string;
  let ownerId: string;
  let owner: Bearer;
  let technicianId: string;
  let technician: Bearer;
  type Bearer = { authorization: string };

  /** A console token, in a session opened now with an email code and the second factor. */
  async function enter(userId: string): Promise<Bearer> {
    const { authVersion } = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    await giveFactor(prisma, userId);
    const session = await prisma.session.create({
      data: {
        userId,
        refreshTokenHash: randomUUID(),
        authVersion,
        codeVerifiedAt: new Date(),
        secondFactorAt: new Date(),
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const token = issuePlatformToken(
      { userId, sessionId: session.id, authVersion, ttlSeconds: 3600 },
      TEST_AUTH_CONFIG,
    );
    return { authorization: `Bearer ${token}` };
  }
  const call = (method: Method, url: string, headers: object, payload?: object) =>
    app.inject({
      method,
      url,
      headers: headers as Record<string, string>,
      ...(payload ? { payload } : {}),
    });
  const codeOf = (res: { json: <T>() => T }) =>
    res.json<{ error?: { code: string } }>().error?.code;
  /** A new code of the app of who asks. */
  const verification = async (userId: string) => ({ code: await factorCode(prisma, userId) });
  const roleOf = async (id: string) =>
    (await prisma.user.findUniqueOrThrow({ where: { id } })).platformRole;

  /**
   * The console without anybody: the technicians left by the other files are suspended (they keep
   * the role, the reason why they are in no company), the owner has the role no more.
   */
  const clear = async () => {
    await prisma.user.updateMany({
      where: { platformRole: 'PLATFORM_ADMIN' },
      data: { status: 'SUSPENDED' },
    });
    await prisma.user.updateMany({
      where: { platformRole: 'PLATFORM_OWNER' },
      data: { platformRole: 'NONE' },
    });
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    await clear();
    login = new LoginService(prisma, mail, TEST_AUTH_SECRET, {
      exposeCodes: true,
      platformFactorKey: TEST_FACTOR_KEY,
    });
    orgId = (await new TenantRepository(prisma).createTenant({ name: `A3 ${run}` })).id;
    // The owner has a company too (scelta 4); the technician has none (scelta 3).
    ownerId = (
      await new UserRepository(prisma).createUser(orgId, {
        email: address('titolare'),
        role: 'ADMIN',
      })
    ).id;
    await setPlatformOwner(prisma, address('titolare'));
    owner = await enter(ownerId);
    const tech = await prisma.user.create({
      data: { email: address('tecnico'), platformRole: 'PLATFORM_ADMIN' },
    });
    technicianId = tech.id;
    technician = await enter(technicianId);

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3046',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-a3-1',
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
      login,
      practiceService: practices,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService: practices }),
      contextService: new ContextService(practices),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
    });
    app.addHook('onRoute', (route) => {
      for (const method of [route.method].flat()) {
        if (!route.url.startsWith('/platform/') || method === 'HEAD') continue;
        routes.push({
          method: method as Method,
          url: route.url,
          permission: route.config?.permission ?? 'none',
        });
      }
    });
    await app.ready();
  });

  afterAll(async () => {
    if (prisma) await clear();
    // Made here without passing by the log: nothing of it is left.
    await prisma?.user.deleteMany({ where: { id: technicianId } });
    await app?.close();
    await prisma?.$disconnect();
  });

  describe('two areas, decided by the server', () => {
    it('keeps to the owner exactly what the plan says', () => {
      expect(routes.length).toBeGreaterThan(70);
      expect(
        routes
          .filter((r) => r.permission === 'platform:owner')
          .map((r) => `${r.method} ${r.url}`)
          .sort(),
      ).toEqual(OWNER_ONLY);
      expect([...new Set(routes.map((r) => r.permission))].sort()).toEqual([
        'platform:owner',
        'platform:shared',
      ]);
    });

    it('refuses the owner’s part to a technician and opens everything else', async () => {
      const wrong: string[] = [];
      for (const r of routes) {
        const res = await call(
          r.method,
          r.url.replace(':feature', 'field_book').replace(/:[a-zA-Z]+/g, () => randomUUID()),
          technician,
          r.method === 'GET' || r.method === 'DELETE' ? undefined : {},
        );
        const refused = res.statusCode === 403 && codeOf(res) === 'PLATFORM_OWNER_ONLY';
        if (refused !== (r.permission === 'platform:owner')) {
          wrong.push(`${r.method} ${r.url} ${res.statusCode}`);
        }
      }
      expect(wrong).toEqual([]);
    }, 60_000);

    it('opens its part to the owner', async () => {
      for (const url of ['/platform/staff', '/platform/usage', '/platform/usage/export']) {
        expect((await call('GET', url, owner)).statusCode, url).toBe(200);
      }
    });

    it('says to each who they are', async () => {
      const staffOf = async (who: Bearer) =>
        (await call('GET', '/platform/me', who)).json<{ data: { staff: string } }>().data.staff;
      expect(await staffOf(owner)).toBe('OWNER');
      expect(await staffOf(technician)).toBe('TECHNICIAN');
    });

    it('shows a technician only what they did themselves in the log', async () => {
      const both = [
        { actorUserId: ownerId, action: 'ORGANIZATION_LOGO_CHANGED', orgId },
        { actorUserId: technicianId, action: 'ORGANIZATION_LOGO_REMOVED', orgId },
      ];
      await prisma.platformAuditLog.createMany({ data: both });
      const actions = async (who: Bearer) =>
        (await call('GET', `/platform/audit?orgId=${orgId}`, who))
          .json<{ data: { items: Array<{ action: string }>; total: number } }>()
          .data.items.map((i) => i.action)
          .sort();
      expect(await actions(owner)).toEqual(both.map((b) => b.action));
      expect(await actions(technician)).toEqual(['ORGANIZATION_LOGO_REMOVED']);
    });
  });

  describe('technicians, named by the owner', () => {
    const appoint = async (who: Bearer, whoId: string, email: string) =>
      call('POST', '/platform/staff', who, { email, verification: await verification(whoId) });

    it('names one with a code, who enters with the code sent to that address', async () => {
      const email = address('nuovo');
      const res = await appoint(owner, ownerId, email.toUpperCase());
      expect(res.statusCode, res.body).toBe(201);
      const named = res.json<{ data: { userId: string; email: string; noticeSent: boolean } }>()
        .data;
      expect(named).toMatchObject({ email, noticeSent: true });
      expect(mail.lastTo(email)?.subject).toBe('Sei un Tecnico di SinfonIA');

      const { challengeId, devCode } = await login.startLogin(email);
      const session = await login.verifyLogin(challengeId, devCode!);
      expect(session).toMatchObject({ platform: true, organizations: [] });
      // A3-2: not even the console token before the authenticator app is on.
      await expect(login.refreshPlatform(session.refreshToken)).rejects.toMatchObject({
        code: 'PLATFORM_FACTOR_SETUP',
      });
      const { secret } = await login.setupSecondFactor(session.refreshToken);
      const first = totpCode(base32Decode(secret), totpStep(new Date()));
      await login.activateSecondFactor(session.refreshToken, first);
      const grant = await login.refreshPlatform(session.refreshToken);
      const own = {
        authorization: `Bearer ${issuePlatformToken({ ...grant, ttlSeconds: 3600 }, TEST_AUTH_CONFIG)}`,
      };
      expect((await call('GET', '/platform/organizations', own)).statusCode).toBe(200);

      // Removed: refused at the next request, on every device.
      const gone = await call('POST', `/platform/staff/${named.userId}/revoke`, owner, {
        verification: await verification(ownerId),
      });
      expect(gone.statusCode, gone.body).toBe(200);
      expect((await call('GET', '/platform/organizations', own)).statusCode).toBe(401);
      expect(await prisma.session.count({ where: { userId: named.userId, revokedAt: null } })).toBe(
        0,
      );
      const log = await prisma.platformAuditLog.findMany({
        where: { payload: { path: ['targetUserId'], equals: named.userId } },
        orderBy: { createdAt: 'asc' },
        select: { action: true, actorUserId: true },
      });
      expect(log).toEqual([
        { action: 'PLATFORM_TECHNICIAN_APPOINTED', actorUserId: ownerId },
        { action: 'PLATFORM_FACTOR_ACTIVATED', actorUserId: named.userId },
        { action: 'PLATFORM_TECHNICIAN_REVOKED', actorUserId: ownerId },
      ]);
    });

    it('does nothing without a code of the owner', async () => {
      const email = address('senza-codice');
      const before = await prisma.user.count({ where: { email } });
      const without = await call('POST', '/platform/staff', owner, { email });
      expect(without.statusCode).toBe(400);
      const wrong = await call('POST', '/platform/staff', owner, {
        email,
        verification: { code: '000000' },
      });
      expect(wrong.statusCode).toBe(403);
      expect(codeOf(wrong)).toBe('PLATFORM_CODE_INVALID');
      const revoke = await call('POST', `/platform/staff/${technicianId}/revoke`, owner, {});
      expect(revoke.statusCode).toBe(400);
      expect(await prisma.user.count({ where: { email } })).toBe(before);
      expect(await roleOf(technicianId)).toBe('PLATFORM_ADMIN');
    });

    it('never lets a technician name anybody, not even through the service', async () => {
      const actor = { userId: technicianId };
      await expect(appointTechnician(prisma, address('amico'), actor)).rejects.toThrow();
      await expect(revokeTechnician(prisma, technicianId, actor)).rejects.toThrow();
      expect(await prisma.user.count({ where: { email: address('amico') } })).toBe(0);
    });

    it('refuses who is in a company, who has a role already, and a fourth one', async () => {
      const inside = address('dipendente');
      await new UserRepository(prisma).createUser(orgId, { email: inside, role: 'MEMBER' });
      for (const email of [inside, address('tecnico'), address('titolare')]) {
        const res = await appoint(owner, ownerId, email);
        expect(res.statusCode, email).toBe(409);
      }
      // With the one there is already, two more fill the places, even if asked together.
      const actor = { userId: ownerId };
      const asked = await Promise.allSettled(
        ['t2', 't3', 't4'].map((name) => appointTechnician(prisma, address(name), actor)),
      );
      expect(asked.map((a) => a.status).sort()).toEqual(['fulfilled', 'fulfilled', 'rejected']);
      expect(await prisma.user.count({ where: { email: { contains: `t4-${run}` } } })).toBe(
        asked[2].status === 'fulfilled' ? 1 : 0,
      );
      for (const name of ['t2', 't3', 't4']) {
        await prisma.user.updateMany({
          where: { email: address(name) },
          data: { platformRole: 'NONE' },
        });
      }
    });

    it('cannot remove the owner, nor who is not a technician', async () => {
      for (const id of [ownerId, randomUUID()]) {
        const res = await call('POST', `/platform/staff/${id}/revoke`, owner, {
          verification: await verification(ownerId),
        });
        expect(res.statusCode).toBe(404);
      }
      expect(await roleOf(ownerId)).toBe('PLATFORM_OWNER');
    });
  });

  describe('an account of their own', () => {
    it('is regular for the check of the database, unlike anybody else without a company', async () => {
      const client = new pg.Client({ connectionString: DATABASE_URL });
      await client.connect();
      const count = async () =>
        (await verifyIdentityModel(client)).find((c) => c.name === 'users_without_membership')!
          .count;
      try {
        const before = await count();
        const named = await appointTechnician(prisma, address('controllo'), { userId: ownerId });
        expect(await count()).toBe(before);
        await revokeTechnician(prisma, named.userId, { userId: ownerId });
        expect(await count()).toBe(before);
        const lost = await prisma.user.create({ data: { email: address('perso') } });
        expect(await count()).toBe(before + 1);
        await prisma.user.delete({ where: { id: lost.id } });
      } finally {
        await client.end();
      }
    });

    it('closes the console to a technician who is in a company, not to the owner', async () => {
      const both = await prisma.user.create({
        data: {
          email: address('doppio'),
          platformRole: 'PLATFORM_ADMIN',
          memberships: { create: { orgId, role: 'MEMBER' } },
        },
      });
      const headers = await enter(both.id);
      const res = await call('GET', '/platform/organizations', headers);
      expect(res.statusCode).toBe(403);
      expect(codeOf(res)).toBe('PLATFORM_DEDICATED_ACCOUNT');
      // Out of the company, in the console.
      await prisma.membership.updateMany({
        where: { userId: both.id },
        data: { status: 'REVOKED', revokedAt: new Date() },
      });
      expect((await call('GET', '/platform/organizations', headers)).statusCode).toBe(200);
      expect((await call('GET', '/platform/organizations', owner)).statusCode).toBe(200);
      await prisma.user.update({ where: { id: both.id }, data: { platformRole: 'NONE' } });
    });

    it('never lets a technician into a company, not even invited by themselves', async () => {
      const invited = await login.createInvitation(orgId, address('tecnico'), 'ADMIN', {
        userId: technicianId,
        platform: 'ADMIN_INVITED',
      });
      const { challengeId, devCode } = await login.startInvitation(invited.devToken!);
      await expect(
        login.acceptInvitation(invited.devToken!, challengeId, devCode!),
      ).rejects.toMatchObject({ statusCode: 409 });
      expect(await prisma.membership.count({ where: { userId: technicianId } })).toBe(0);
    });
  });

  describe('suspension', () => {
    it('tells the owner when a technician suspends an organization, not when they do it', async () => {
      const suspend = async (who: Bearer, whoId: string) => {
        const res = await call('POST', `/platform/organizations/${orgId}/suspend`, who, {
          reason: 'Prova di sospensione',
          verification: await verification(whoId),
        });
        expect(res.statusCode, res.body).toBe(200);
        await prisma.tenant.update({ where: { id: orgId }, data: { status: 'ACTIVE' } });
      };
      const told = () =>
        mail.sent.filter((m) => m.to === address('titolare') && /sospeso/.test(m.subject));
      await suspend(owner, ownerId);
      expect(told()).toEqual([]);
      await suspend(technician, technicianId);
      expect(told()).toHaveLength(1);
      expect(told()[0].text).toContain(`A3 ${run}`);
      expect(told()[0].text).toContain('Prova di sospensione');
    });
  });

  // Last: it changes the owner of the tests above.
  describe('the owner, only from the server', () => {
    it('is one, whoever writes in the database', async () => {
      await expect(
        prisma.user.update({
          where: { id: technicianId },
          data: { platformRole: 'PLATFORM_OWNER' },
        }),
      ).rejects.toThrow();
      expect(await roleOf(technicianId)).toBe('PLATFORM_ADMIN');
    });

    it('is replaced only on purpose; who was there is out at once', async () => {
      expect(await setPlatformOwner(prisma, address('titolare'))).toMatchObject({ changed: false });
      await expect(setPlatformOwner(prisma, address('erede'))).rejects.toThrow('--replace');
      expect(await prisma.user.count({ where: { email: address('erede') } })).toBe(0);
      expect((await call('GET', '/platform/staff', owner)).statusCode).toBe(200);

      const done = await setPlatformOwner(prisma, address('erede'), { replace: true });
      expect(done).toEqual({
        email: address('erede'),
        changed: true,
        replaced: address('titolare'),
      });
      expect((await call('GET', '/platform/staff', owner)).statusCode).toBe(401);
      expect(await roleOf(ownerId)).toBe('NONE');
      const heir = await prisma.user.findFirstOrThrow({ where: { email: address('erede') } });
      const log = await prisma.platformAuditLog.findFirst({
        where: { payload: { path: ['targetUserId'], equals: heir.id } },
      });
      expect(log).toMatchObject({
        action: 'PLATFORM_OWNER_SET',
        actorUserId: null,
        payload: { via: 'script', previousUserId: ownerId },
      });
    });
  });
});
