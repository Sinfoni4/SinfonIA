import { createHmac, randomBytes } from 'node:crypto';

import { withTransaction } from '../../data/transactions/transaction.js';

import { base32Encode, decryptSecret, encryptSecret, matchTotp, totpUri } from './totp.js';

import type { PrismaTx } from '../../data/types/prisma.js';
import type { PrismaClient } from '@prisma/client';

/**
 * A3-2 (docs/consolidamento/A3_PIANO.md): the second factor of who works in the platform console.
 * An authenticator app, set up once with a code of it, and ten recovery codes for who loses the
 * phone. Nothing here can be read back: the secret is encrypted with a key of the server, of the
 * recovery codes there is a keyed fingerprint.
 */

export const RECOVERY_CODES = 10;
/** Wrong codes in a row, then a pause: the six digits cannot be tried one by one. */
export const MAX_FAILED_CODES = 5;
export const FACTOR_LOCK_MS = 15 * 60_000;

export class SecondFactorError extends Error {
  constructor(
    readonly code:
      | 'PLATFORM_CODE_INVALID'
      | 'PLATFORM_CODE_LOCKED'
      | 'PLATFORM_FACTOR_ACTIVE'
      | 'PLATFORM_FACTOR_UNAVAILABLE',
    /** Never 401: the session is good, and a call refused with 401 is sent again. */
    readonly statusCode: 403 | 409 | 429 | 503,
    message: string,
  ) {
    super(message);
    this.name = 'SecondFactorError';
  }
}

const invalid = () =>
  new SecondFactorError(
    'PLATFORM_CODE_INVALID',
    403,
    'Codice non valido o già usato: aspetta il prossimo codice dell’app e riprova',
  );

type Factor = {
  user_id: string;
  secret_encrypted: string;
  confirmed_at: Date | null;
  last_used_step: bigint | null;
  failed_attempts: number;
  locked_until: Date | null;
};

export type SecondFactorView = { activeSince: Date | null; recoveryCodesLeft: number };

export class SecondFactorService {
  constructor(
    private readonly prisma: PrismaClient,
    /** Absent: not configured (PLATFORM_FACTOR_KEY); the console stays closed. */
    private readonly key: Buffer | null,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private needKey(): Buffer {
    if (this.key) return this.key;
    throw new SecondFactorError(
      'PLATFORM_FACTOR_UNAVAILABLE',
      503,
      'La console è chiusa: sul server manca la chiave del secondo fattore',
    );
  }

  private secretOf(factor: Factor): Buffer {
    const key = this.needKey();
    try {
      return decryptSecret(factor.secret_encrypted, key, factor.user_id);
    } catch {
      throw new SecondFactorError(
        'PLATFORM_FACTOR_UNAVAILABLE',
        503,
        'La chiave del secondo fattore sul server non è più quella di prima: va attivato di nuovo',
      );
    }
  }

  private hashOf(userId: string, code: string): string {
    return createHmac('sha256', this.needKey()).update(`recovery:${userId}:${code}`).digest('hex');
  }

  /** One attempt at a time for a person, so no code is good twice and every error counts. */
  private async lock(tx: PrismaTx, userId: string): Promise<Factor | null> {
    const rows = await tx.$queryRaw<Factor[]>`
      SELECT "user_id", "secret_encrypted", "confirmed_at", "last_used_step", "failed_attempts",
             "locked_until"
      FROM "platform_second_factor" WHERE "user_id" = ${userId}::uuid FOR UPDATE`;
    return rows[0] ?? null;
  }

  async view(userId: string): Promise<SecondFactorView> {
    const [factor, recoveryCodesLeft] = await Promise.all([
      this.prisma.platformSecondFactor.findUnique({
        where: { userId },
        select: { confirmedAt: true },
      }),
      this.prisma.platformRecoveryCode.count({ where: { userId, usedAt: null } }),
    ]);
    return { activeSince: factor?.confirmedAt ?? null, recoveryCodesLeft };
  }

  /** A new secret for the app; it counts only once a code of it is entered. Never over a good one. */
  async setup(userId: string, account: string): Promise<{ secret: string; uri: string }> {
    const key = this.needKey();
    const bytes = randomBytes(20);
    const secretEncrypted = encryptSecret(bytes, key, userId);
    await withTransaction(this.prisma, async (tx) => {
      const factor = await this.lock(tx, userId);
      if (factor?.confirmed_at) {
        throw new SecondFactorError(
          'PLATFORM_FACTOR_ACTIVE',
          409,
          'L’app di autenticazione è già attiva su questo account',
        );
      }
      await tx.platformSecondFactor.upsert({
        where: { userId },
        create: { userId, secretEncrypted },
        update: { secretEncrypted, lastUsedStep: null, failedAttempts: 0, lockedUntil: null },
      });
    });
    const secret = base32Encode(bytes);
    return { secret, uri: totpUri(secret, account) };
  }

  /** The first code of the app turns it on, and gives the recovery codes: shown now, never again. */
  async activate(userId: string, code: string, sessionId: string): Promise<string[]> {
    const codes = await withTransaction(this.prisma, async (tx) => {
      const factor = await this.lock(tx, userId);
      if (!factor || factor.confirmed_at) return null;
      const step = matchTotp(this.secretOf(factor), code, this.now(), null);
      if (step === null) return null;
      await tx.platformSecondFactor.update({
        where: { userId },
        data: { confirmedAt: this.now(), lastUsedStep: BigInt(step) },
      });
      await tx.session.update({
        where: { id: sessionId },
        data: { secondFactorAt: this.now() },
      });
      await this.log(tx, userId, userId, 'PLATFORM_FACTOR_ACTIVATED');
      return this.newRecoveryCodes(tx, userId);
    });
    if (!codes) throw invalid();
    return codes;
  }

  /**
   * Checks a code of the app, or a recovery code, or throws. The outcome is saved also when the
   * code is wrong, so it is decided inside the transaction and refused outside.
   */
  async verify(userId: string, code: string): Promise<{ recovery: boolean; left: number }> {
    const outcome = await withTransaction(this.prisma, async (tx) => {
      const factor = await this.lock(tx, userId);
      if (!factor?.confirmed_at) return 'wrong' as const;
      const now = this.now();
      if (factor.locked_until && factor.locked_until > now) return 'locked' as const;
      const clean = { failedAttempts: 0, lockedUntil: null };
      const last = factor.last_used_step === null ? null : Number(factor.last_used_step);
      const step = matchTotp(this.secretOf(factor), code, now, last);
      if (step !== null) {
        await tx.platformSecondFactor.update({
          where: { userId },
          data: { ...clean, lastUsedStep: BigInt(step) },
        });
        return { recovery: false, left: 0 };
      }
      const written = normalizeRecoveryCode(code);
      if (written) {
        const { count } = await tx.platformRecoveryCode.updateMany({
          where: { userId, codeHash: this.hashOf(userId, written), usedAt: null },
          data: { usedAt: now },
        });
        if (count === 1) {
          await tx.platformSecondFactor.update({ where: { userId }, data: clean });
          await this.log(tx, userId, userId, 'PLATFORM_RECOVERY_CODE_USED');
          return {
            recovery: true,
            left: await tx.platformRecoveryCode.count({ where: { userId, usedAt: null } }),
          };
        }
      }
      const failed = factor.failed_attempts + 1;
      await tx.platformSecondFactor.update({
        where: { userId },
        data:
          failed >= MAX_FAILED_CODES
            ? { failedAttempts: 0, lockedUntil: new Date(now.getTime() + FACTOR_LOCK_MS) }
            : { failedAttempts: failed },
      });
      if (failed >= MAX_FAILED_CODES) await this.log(tx, userId, userId, 'PLATFORM_FACTOR_LOCKED');
      return 'wrong' as const;
    });
    if (outcome === 'wrong') throw invalid();
    if (outcome === 'locked') {
      throw new SecondFactorError(
        'PLATFORM_CODE_LOCKED',
        429,
        'Troppi codici sbagliati: riprova tra 15 minuti',
      );
    }
    return outcome;
  }

  /** Ten new recovery codes in the place of those left. */
  async renewRecoveryCodes(userId: string): Promise<string[]> {
    this.needKey();
    return withTransaction(this.prisma, async (tx) => {
      await this.lock(tx, userId);
      await this.log(tx, userId, userId, 'PLATFORM_RECOVERY_CODES_RENEWED');
      return this.newRecoveryCodes(tx, userId);
    });
  }

  private async newRecoveryCodes(tx: PrismaTx, userId: string): Promise<string[]> {
    await tx.platformRecoveryCode.deleteMany({ where: { userId } });
    const codes = Array.from({ length: RECOVERY_CODES }, () =>
      base32Encode(randomBytes(8)).slice(0, 12),
    );
    await tx.platformRecoveryCode.createMany({
      data: codes.map((c) => ({ userId, codeHash: this.hashOf(userId, c) })),
    });
    return codes.map((c) => `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`);
  }

  private async log(
    tx: PrismaTx,
    actorUserId: string | null,
    targetUserId: string,
    action: string,
    payload: Record<string, string> = {},
  ): Promise<void> {
    await tx.platformAuditLog.create({
      data: { actorUserId, action, payload: { targetUserId, ...payload } },
    });
  }

  /**
   * Forgets the app and the recovery codes of a person, who sets everything up again: a new phone,
   * the owner for a technician, the script on the server for the owner. The console closes at once
   * on every device.
   */
  async reset(userId: string, actorUserId: string | null, via?: 'script'): Promise<void> {
    await withTransaction(this.prisma, async (tx) => {
      await this.lock(tx, userId);
      await tx.platformSecondFactor.deleteMany({ where: { userId } });
      await tx.platformRecoveryCode.deleteMany({ where: { userId } });
      await tx.session.updateMany({
        where: { userId, secondFactorAt: { not: null } },
        data: { secondFactorAt: null },
      });
      await this.log(tx, actorUserId, userId, 'PLATFORM_FACTOR_RESET', via ? { via } : {});
    });
  }
}

/** Written with or without dashes, in any case; null when it cannot be one. */
function normalizeRecoveryCode(text: string): string | null {
  const plain = text.toUpperCase().replace(/[\s-]/g, '');
  return /^[A-Z2-7]{12}$/.test(plain) ? plain : null;
}
