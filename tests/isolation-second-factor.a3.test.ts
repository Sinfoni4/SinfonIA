/**
 * A3-2 (docs/consolidamento/A3_PIANO.md): the second factor of the platform console. Without it
 * nothing opens; a code is good once; wrong codes stop; recovery codes are good once; the secret
 * cannot be read back; what needs a new code; who starts somebody's app again.
 *
 * It runs alone (vitest.config.ts): the owner is of the whole database.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { PlatformAccessError, resolvePlatformPrincipal } from '../src/core/authz/platform.js';
import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import { LoginService } from '../src/core/identity/login.service.js';
import {
  FACTOR_LOCK_MS,
  MAX_FAILED_CODES,
  RECOVERY_CODES,
} from '../src/core/identity/second-factor.service.js';
import {
  base32Decode,
  base32Encode,
  decryptSecret,
  encryptSecret,
  matchTotp,
  totpCode,
  totpStep,
  totpUri,
} from '../src/core/identity/totp.js';
import { listPlatformStaff } from '../src/core/platform/platform-staff.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';

import { TEST_AUTH_SECRET } from './helpers/auth.js';
import { platformApp, type PlatformApp } from './helpers/platform-app.js';
import { TEST_FACTOR_KEY } from './helpers/second-factor.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const KEY = Buffer.from(TEST_FACTOR_KEY, 'base64');

describe('the codes of the authenticator apps', () => {
  it('are those of the standard (RFC 6238, SHA-1, six digits)', () => {
    const secret = Buffer.from('12345678901234567890');
    const at = (seconds: number) => totpCode(secret, totpStep(new Date(seconds * 1000)));
    expect([59, 1111111109, 1111111111, 1234567890, 2000000000, 20000000000].map(at)).toEqual([
      '287082',
      '081804',
      '050471',
      '005924',
      '279037',
      '353130',
    ]);
  });

  it('are written for the app as it reads them', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    const bytes = Buffer.from([0, 255, 17, 128, 9, 200, 3]);
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
    expect(() => base32Decode('10!')).toThrow();
    expect(totpUri('ABC', 'a+b@x.test')).toBe(
      'otpauth://totp/SinfonIA:a%2Bb%40x.test?secret=ABC&issuer=SinfonIA&algorithm=SHA1&digits=6&period=30',
    );
  });

  it('count for the thirty seconds before and after, never from the last one used back', () => {
    const secret = Buffer.alloc(20, 3);
    const now = new Date('2027-01-10T10:00:10Z');
    const step = totpStep(now);
    const match = (offset: number, last: number | null = null) =>
      matchTotp(secret, totpCode(secret, step + offset), now, last);
    expect([-2, -1, 0, 1, 2].map((o) => match(o))).toEqual([null, step - 1, step, step + 1, null]);
    expect(match(0, step)).toBeNull();
    expect(match(-1, step)).toBeNull();
    expect(match(1, step)).toBe(step + 1);
    expect(matchTotp(secret, 'abcdef', now, null)).toBeNull();
  });

  it('come from a secret that only the key of the server opens, for that person', () => {
    const secret = Buffer.alloc(20, 5);
    const text = encryptSecret(secret, KEY, 'anna');
    expect(text).not.toContain(secret.toString('base64url'));
    expect(encryptSecret(secret, KEY, 'anna')).not.toBe(text);
    expect(decryptSecret(text, KEY, 'anna')).toEqual(secret);
    expect(() => decryptSecret(text, KEY, 'bruno')).toThrow();
    expect(() => decryptSecret(text, Buffer.alloc(32, 8), 'anna')).toThrow();
    const parts = text.split('.');
    parts[2] = parts[2].slice(0, 5);
    expect(() => decryptSecret(parts.join('.'), KEY, 'anna')).toThrow();
  });
});

describe.runIf(Boolean(DATABASE_URL))('the second factor of the console (A3-2)', () => {
  const run = randomUUID().slice(0, 8);
  const mail = new SimulatedEmailSender();
  const address = (name: string) => `${name}-${run}@a32.local`;
  let now = new Date();
  let prisma: PrismaClient;
  let login: LoginService;
  let server: PlatformApp;
  let orgId: string;
  /** Everybody made here, forgotten at the end. */
  const people: string[] = [];

  const clear = () =>
    prisma.user.updateMany({
      where: { platformRole: 'PLATFORM_OWNER' },
      data: { platformRole: 'NONE' },
    });

  async function person(name: string, platformRole: 'PLATFORM_ADMIN' | 'PLATFORM_OWNER' | 'NONE') {
    const { id } = await prisma.user.create({ data: { email: address(name), platformRole } });
    people.push(id);
    return id;
  }
  /** Logged in with the code by email: the cookie of the browser. */
  async function enter(email: string): Promise<string> {
    await prisma.authChallenge.deleteMany({ where: { email } });
    const { challengeId, devCode } = await login.startLogin(email);
    return (await login.verifyLogin(challengeId, devCode!)).refreshToken;
  }
  const codeAt = (secret: string, offset = 0) =>
    totpCode(base32Decode(secret), totpStep(now) + offset);
  /** The app turned on as a person does it; then on to the next thirty seconds. */
  async function setUp(cookie: string) {
    const { secret } = await login.setupSecondFactor(cookie);
    const { recoveryCodes } = await login.activateSecondFactor(cookie, codeAt(secret));
    later(60_000);
    return { secret, recoveryCodes };
  }
  const later = (ms: number) => {
    now = new Date(now.getTime() + ms);
  };
  const refused = (code: string) => expect.objectContaining({ code }) as unknown;
  const opens = (cookie: string) => login.refreshPlatform(cookie);
  const actions = async (userId: string) =>
    (
      await prisma.platformAuditLog.findMany({
        where: { payload: { path: ['targetUserId'], equals: userId } },
        orderBy: { createdAt: 'asc' },
      })
    ).map((a) => a.action.replace('PLATFORM_', ''));

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    await clear();
    login = new LoginService(prisma, mail, TEST_AUTH_SECRET, {
      exposeCodes: true,
      platformFactorKey: TEST_FACTOR_KEY,
      now: () => now,
    });
    orgId = (await new TenantRepository(prisma).createTenant({ name: `A32 ${run}` })).id;
    // The server has the clock of the computer: only what does not wait goes through it.
    server = await platformApp(
      prisma,
      new LoginService(prisma, mail, TEST_AUTH_SECRET, {
        exposeCodes: true,
        platformFactorKey: TEST_FACTOR_KEY,
      }),
    );
  });
  beforeEach(() => {
    now = new Date();
  });
  afterAll(async () => {
    if (prisma) {
      await clear();
      await prisma.user.updateMany({
        where: { id: { in: people } },
        // With a role: an account in no company and without one is an error for mf3.identity.
        data: { status: 'SUSPENDED', platformRole: 'PLATFORM_ADMIN' },
      });
    }
    await server?.close();
    await prisma?.$disconnect();
  });

  it('opens nothing before the app is on, and gives ten recovery codes only then', async () => {
    const id = await person('nuovo', 'PLATFORM_ADMIN');
    const cookie = await enter(address('nuovo'));
    await expect(opens(cookie)).rejects.toEqual(refused('PLATFORM_FACTOR_SETUP'));
    await expect(login.passSecondFactor(cookie, '123456')).rejects.toEqual(
      refused('PLATFORM_FACTOR_SETUP'),
    );
    const first = await login.setupSecondFactor(cookie);
    // Asked again (the page reloaded): the QR of before is of no use.
    const { secret, uri } = await login.setupSecondFactor(cookie);
    expect(uri).toContain(`secret=${secret}`);
    await expect(login.activateSecondFactor(cookie, codeAt(first.secret))).rejects.toEqual(
      refused('PLATFORM_CODE_INVALID'),
    );
    await expect(opens(cookie)).rejects.toEqual(refused('PLATFORM_FACTOR_SETUP'));

    const { recoveryCodes } = await login.activateSecondFactor(cookie, codeAt(secret));
    expect(recoveryCodes).toHaveLength(RECOVERY_CODES);
    expect(new Set(recoveryCodes).size).toBe(RECOVERY_CODES);
    for (const c of recoveryCodes) expect(c).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/);
    await expect(opens(cookie)).resolves.toMatchObject({ userId: id });
    expect(mail.lastTo(address('nuovo'))?.subject).toMatch(/App di autenticazione attivata/);
    expect(await actions(id)).toEqual(['FACTOR_ACTIVATED']);

    // Nothing of it can be read in the database.
    const row = await prisma.platformSecondFactor.findUniqueOrThrow({ where: { userId: id } });
    expect(row.secretEncrypted).not.toContain(secret);
    const kept = await prisma.platformRecoveryCode.findMany({ where: { userId: id } });
    expect(JSON.stringify(kept)).not.toContain(recoveryCodes[0].replaceAll('-', ''));
  });

  it('is never set up again over a good one, nor long after the login', async () => {
    await person('fermo', 'PLATFORM_ADMIN');
    const old = await enter(address('fermo'));
    later(61 * 60_000);
    await expect(login.setupSecondFactor(old)).rejects.toEqual(refused('PLATFORM_REAUTH'));
    const cookie = await enter(address('fermo'));
    const { secret } = await setUp(cookie);
    await expect(login.setupSecondFactor(cookie)).rejects.toEqual(
      refused('PLATFORM_FACTOR_ACTIVE'),
    );
    await expect(login.activateSecondFactor(cookie, codeAt(secret))).rejects.toEqual(
      refused('PLATFORM_CODE_INVALID'),
    );
  });

  it('is only for who works in the console', async () => {
    await person('estraneo', 'NONE');
    const cookie = await enter(address('estraneo')).catch(() => null);
    // Without a company and without a role there is no login at all, or a refusal here.
    if (cookie) {
      await expect(login.setupSecondFactor(cookie)).rejects.toEqual(refused('PLATFORM_FORBIDDEN'));
    }
    await expect(login.setupSecondFactor('x.y')).rejects.toMatchObject({ statusCode: 401 });
  });

  it('holds eight hours, in that session alone', async () => {
    const id = await person('orario', 'PLATFORM_ADMIN');
    const cookie = await enter(address('orario'));
    const { secret } = await setUp(cookie);
    const other = await enter(address('orario'));
    await expect(opens(other)).rejects.toEqual(refused('PLATFORM_FACTOR_REQUIRED'));
    await login.passSecondFactor(other, codeAt(secret));
    const { sessionId, authVersion } = await opens(other);
    const principal = () =>
      resolvePlatformPrincipal(prisma, { userId: id, sessionId, authVersion }, now);
    later(8 * 60 * 60_000 - 1000);
    await expect(principal()).resolves.toMatchObject({ userId: id });
    later(2000);
    await expect(principal()).rejects.toBeInstanceOf(PlatformAccessError);
    await expect(principal()).rejects.toEqual(refused('PLATFORM_FACTOR_REQUIRED'));
  });

  it('takes a code once, even when it arrives twice together', async () => {
    await person('doppio', 'PLATFORM_ADMIN');
    const cookie = await enter(address('doppio'));
    const { secret, recoveryCodes } = await setUp(cookie);
    for (const code of [codeAt(secret), recoveryCodes[0]]) {
      const tries = await Promise.allSettled(
        [1, 2, 3].map(() => login.passSecondFactor(cookie, code)),
      );
      expect(tries.map((t) => t.status).sort()).toEqual(['fulfilled', 'rejected', 'rejected']);
    }
  });

  it('stops for fifteen minutes after five wrong codes in a row, even for the good one', async () => {
    const id = await person('errori', 'PLATFORM_ADMIN');
    const cookie = await enter(address('errori'));
    const { secret, recoveryCodes } = await setUp(cookie);
    const wrong = () => {
      const near = [-1, 0, 1].map((o) => codeAt(secret, o));
      return ['000001', '000002', '000003', '000004'].find((c) => !near.includes(c))!;
    };
    const fail = async (times: number) => {
      for (let i = 0; i < times; i++) {
        await expect(login.passSecondFactor(cookie, wrong())).rejects.toEqual(
          refused('PLATFORM_CODE_INVALID'),
        );
      }
    };
    await fail(MAX_FAILED_CODES - 1);
    // A good one in between starts the count again.
    await login.passSecondFactor(cookie, codeAt(secret));
    later(60_000);
    await fail(MAX_FAILED_CODES);
    for (const code of [codeAt(secret), recoveryCodes[0]]) {
      await expect(login.passSecondFactor(cookie, code)).rejects.toMatchObject({
        code: 'PLATFORM_CODE_LOCKED',
        statusCode: 429,
      });
    }
    expect(await actions(id)).toEqual(['FACTOR_ACTIVATED', 'FACTOR_LOCKED']);
    later(FACTOR_LOCK_MS + 1000);
    await login.passSecondFactor(cookie, codeAt(secret));
  });

  it('takes a recovery code of that person, however it is written, and tells them', async () => {
    const id = await person('perso', 'PLATFORM_ADMIN');
    const cookie = await enter(address('perso'));
    const { recoveryCodes } = await setUp(cookie);
    await person('altro', 'PLATFORM_ADMIN');
    const cookieB = await enter(address('altro'));
    await setUp(cookieB);
    await expect(login.passSecondFactor(cookieB, recoveryCodes[1])).rejects.toEqual(
      refused('PLATFORM_CODE_INVALID'),
    );
    await login.passSecondFactor(cookie, ` ${recoveryCodes[1].toLowerCase().replaceAll('-', '')} `);
    expect(mail.lastTo(address('perso'))?.text).toContain('te ne restano 9');
    expect(await actions(id)).toEqual(['FACTOR_ACTIVATED', 'RECOVERY_CODE_USED']);
    // New ones: those of before are over.
    const renewed = await login.factor.renewRecoveryCodes(id);
    await expect(login.passSecondFactor(cookie, recoveryCodes[2])).rejects.toEqual(
      refused('PLATFORM_CODE_INVALID'),
    );
    await login.passSecondFactor(cookie, renewed[2]);
    expect(await login.factor.view(id)).toMatchObject({ recoveryCodesLeft: 9 });
  });

  it('closes the console without the key of the server, or with another one', async () => {
    await person('chiave', 'PLATFORM_ADMIN');
    const cookie = await enter(address('chiave'));
    const { secret } = await setUp(cookie);
    for (const platformFactorKey of [undefined, Buffer.alloc(32, 1).toString('hex')]) {
      const elsewhere = new LoginService(prisma, mail, TEST_AUTH_SECRET, {
        platformFactorKey,
        now: () => now,
      });
      await expect(elsewhere.passSecondFactor(cookie, codeAt(secret))).rejects.toMatchObject({
        code: 'PLATFORM_FACTOR_UNAVAILABLE',
        statusCode: 503,
      });
    }
    await login.passSecondFactor(cookie, codeAt(secret));
  });

  describe('in the console', () => {
    let ownerId: string;
    let technicianId: string;
    beforeAll(async () => {
      ownerId = await person('titolare', 'PLATFORM_OWNER');
      technicianId = await person('tecnico', 'PLATFORM_ADMIN');
    });

    it('asks for a new code before every critical action, and changes nothing without', async () => {
      const technician = await server.enter(technicianId);
      const owner = await server.enter(ownerId);
      const org = `/platform/organizations/${orgId}`;
      const reason = 'Prova di conferma';
      const identity = { name: `Nuova ${run}`, type: 'COMPANY', firstAdminEmail: address('primo') };
      const critical: Array<['POST' | 'PATCH' | 'PUT', string, object, typeof owner]> = [
        ['POST', '/platform/organizations', identity, technician],
        ['POST', `${org}/suspend`, { reason }, technician],
        ['POST', `${org}/reactivate`, {}, technician],
        [
          'PATCH',
          `${org}/modules`,
          { module: 'agri', disabledFeatures: ['assistance'] },
          technician,
        ],
        ['PATCH', `${org}/identifiers`, { taxCode: null }, technician],
        ['PUT', `${org}/quotas`, { quotas: [{ kind: 'OCR_PAGES', monthlyLimit: 5 }] }, technician],
        [
          'PATCH',
          '/platform/features',
          { changes: [{ orgId, feature: 'assistance', enabled: false }] },
          technician,
        ],
        ['POST', '/platform/factor/recovery-codes', {}, technician],
        ['POST', '/platform/factor/reset', {}, technician],
        ['POST', '/platform/staff', { email: address('nominato') }, owner],
        ['POST', `/platform/staff/${technicianId}/revoke`, {}, owner],
        ['POST', `/platform/staff/${technicianId}/factor-reset`, {}, owner],
      ];
      const state = async () => ({
        org: await prisma.tenant.findUniqueOrThrow({ where: { id: orgId } }),
        quotas: await prisma.usageQuota.count({ where: { tenantId: orgId } }),
        staff: await listPlatformStaff(prisma),
        made: await prisma.user.count({ where: { email: address('nominato') } }),
        log: await prisma.platformAuditLog.count(),
      });
      const before = await state();
      for (const [method, url, body, who] of critical) {
        const without = await server.call(method, url, who, body);
        expect(without.statusCode, `${method} ${url} without`).toBe(400);
        // Never five in a row, or the pause would answer instead of the check.
        await prisma.platformSecondFactor.updateMany({ data: { failedAttempts: 0 } });
        const wrong = await server.call(method, url, who, {
          ...body,
          verification: { code: 'AAAA-AAAA-AAAA' },
        });
        expect(wrong.statusCode, `${method} ${url} wrong`).toBe(403);
        expect(wrong.json<{ error: { code: string } }>().error.code).toBe('PLATFORM_CODE_INVALID');
      }
      expect(await state()).toEqual(before);
    });

    it('saves the changes of the table together, or none of them', async () => {
      const technician = await server.enter(technicianId);
      const other = (await new TenantRepository(prisma).createTenant({ name: `A32b ${run}` })).id;
      const save = async (changes: object[]) =>
        server.call('PATCH', '/platform/features', technician, {
          changes,
          verification: await server.code(technicianId),
        });
      const off = async (id: string) =>
        (await prisma.tenant.findUniqueOrThrow({ where: { id } })).disabledFeatures;
      // The second is not of that sector: the first is not saved either.
      const refusedAll = await save([
        { orgId, feature: 'assistance', enabled: false },
        { orgId: other, feature: 'field_book', enabled: true },
      ]);
      expect(refusedAll.statusCode).toBe(409);
      expect(await off(orgId)).toEqual([]);
      const done = await save([
        { orgId, feature: 'assistance', enabled: false },
        { orgId: other, feature: 'assistance', enabled: false },
        { orgId: other, feature: 'ai_chat', allowed: false },
      ]);
      expect(done.statusCode, done.body).toBe(204);
      expect([await off(orgId), await off(other)]).toEqual([['assistance'], ['assistance']]);
      const { lockedFeatures } = await prisma.tenant.findUniqueOrThrow({ where: { id: other } });
      expect(lockedFeatures).toContain('ai_chat');
    });

    it('lets the owner start a technician’s app again: closed at once, everywhere', async () => {
      const technician = await server.enter(technicianId);
      const owner = await server.enter(ownerId);
      const me = () => server.call('GET', '/platform/me', technician);
      expect((await me()).statusCode).toBe(200);
      const reset = async (id: string) =>
        server.call('POST', `/platform/staff/${id}/factor-reset`, owner, {
          verification: await server.code(ownerId),
        });
      // Their own only from the server.
      expect((await reset(ownerId)).statusCode).toBe(404);
      const res = await reset(technicianId);
      expect(res.statusCode, res.body).toBe(200);
      expect((await me()).json<{ error: { code: string } }>().error.code).toBe(
        'PLATFORM_FACTOR_SETUP',
      );
      expect(await prisma.platformRecoveryCode.count({ where: { userId: technicianId } })).toBe(0);
      expect(mail.lastTo(address('tecnico'))?.text).toContain('nuovi codici di recupero');
      expect(
        (await listPlatformStaff(prisma)).find((p) => p.userId === technicianId),
      ).toMatchObject({ factorActive: false });
      expect((await actions(technicianId)).at(-1)).toBe('FACTOR_RESET');
    });

    it('lets each change their own phone and recovery codes, with a code', async () => {
      const technician = await server.enter(technicianId);
      const confirm = async () => ({ verification: await server.code(technicianId) });
      const res = await server.call(
        'POST',
        '/platform/factor/recovery-codes',
        technician,
        await confirm(),
      );
      expect(res.statusCode).toBe(201);
      expect(res.json<{ data: { recoveryCodes: string[] } }>().data.recoveryCodes).toHaveLength(
        RECOVERY_CODES,
      );
      const view = await server.call('GET', '/platform/factor', technician);
      expect(view.json<{ data: object }>().data).toMatchObject({
        recoveryCodesLeft: RECOVERY_CODES,
      });
      const reset = await server.call(
        'POST',
        '/platform/factor/reset',
        technician,
        await confirm(),
      );
      expect(reset.statusCode).toBe(204);
      expect((await server.call('GET', '/platform/me', technician)).statusCode).toBe(401);
    });
  });
});
