/** The authenticator app of who opens the console in a test (A3-2): invented key and secret. */
import { encryptSecret, totpCode, totpStep } from '../../src/core/identity/totp.js';

import type { PrismaClient } from '@prisma/client';

const KEY = Buffer.alloc(32, 7);
const SECRET = Buffer.alloc(20, 9);

/** PLATFORM_FACTOR_KEY of the tests. */
export const TEST_FACTOR_KEY = KEY.toString('base64');

/** The app already on for that person. */
export async function giveFactor(prisma: PrismaClient, userId: string): Promise<void> {
  const data = { secretEncrypted: encryptSecret(SECRET, KEY, userId), confirmedAt: new Date() };
  await prisma.platformSecondFactor.upsert({
    where: { userId },
    create: { userId, ...data },
    update: { ...data, lastUsedStep: null, failedAttempts: 0, lockedUntil: null },
  });
}

/** A code of the app that was not used yet, without waiting for the next thirty seconds. */
export async function factorCode(prisma: PrismaClient, userId: string): Promise<string> {
  await prisma.platformSecondFactor.updateMany({ where: { userId }, data: { lastUsedStep: null } });
  return totpCode(SECRET, totpStep(new Date()));
}
