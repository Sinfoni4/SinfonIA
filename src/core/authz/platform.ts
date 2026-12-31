import type { PlatformRole, PrismaClient } from '@prisma/client';

/**
 * Who may use the platform console (docs/PROGETTO_FRONTEND_V2.md §5.2, G1-G4): a person with the
 * platform role, read from the database at every request, in a login session opened with a code
 * by email that passed the second factor in the last 8 hours (A3-2). Being a platform administrator gives no right in any organization, and an
 * organization role gives no right on the platform.
 *
 * A3-1 (docs/consolidamento/A3_PIANO.md): two roles. The owner («Titolare», one at most) and the
 * technicians («Tecnico»), who use accounts of their own, in no organization.
 */

/** What a route of the console is for: both roles, or the owner alone. */
export type PlatformPermission = 'platform:shared' | 'platform:owner';

export type PlatformStaffRole = 'OWNER' | 'TECHNICIAN';

/** The technicians at the same time, at most (A3, scelta 5). */
export const MAX_TECHNICIANS = 3;

export function isPlatformPermission(permission: string | undefined): boolean {
  return permission?.startsWith('platform:') ?? false;
}

/** A3 (scelta 1): how long the console stays open after a code of the authenticator app. */
export const PLATFORM_FACTOR_MS = 8 * 60 * 60_000;

/** A3-2: the app is set up only just after a login with the code by email. */
export const PLATFORM_SETUP_LOGIN_MS = 60 * 60_000;

export type PlatformPrincipal = {
  userId: string;
  sessionId: string;
  email: string;
  staff: PlatformStaffRole;
};

/** The role in the console of a person; null: none. */
export function platformStaffRole(role: PlatformRole): PlatformStaffRole | null {
  if (role === 'PLATFORM_OWNER') return 'OWNER';
  return role === 'PLATFORM_ADMIN' ? 'TECHNICIAN' : null;
}

/** Whether a person of the console is its owner. */
export function isPlatformOwner(principal: { staff: PlatformStaffRole }): boolean {
  return principal.staff === 'OWNER';
}

/** Refuses the owner's part of the console to anybody else. */
export function authorizePlatform(
  principal: { staff: PlatformStaffRole },
  permission: PlatformPermission,
): void {
  if (permission === 'platform:owner' && !isPlatformOwner(principal)) {
    throw new PlatformForbiddenError(
      'PLATFORM_OWNER_ONLY',
      'Questa parte della console è riservata al Titolare',
    );
  }
}

/** Whether a person has any role in the console. */
export function isPlatformAdmin(role: PlatformRole): boolean {
  return platformStaffRole(role) !== null;
}

/** Refused: why, so that the console can ask for a new login instead of an error. */
export type PlatformRefusal = 'not-admin' | 'reauth' | 'factor' | 'factor-setup';

const REFUSALS = {
  'not-admin': ['PLATFORM_FORBIDDEN', 'Accesso alla console non consentito'],
  reauth: [
    'PLATFORM_REAUTH',
    'Per la console serve un accesso recente: entra di nuovo con il codice',
  ],
  factor: ['PLATFORM_FACTOR_REQUIRED', 'Per la console serve il codice dell’app di autenticazione'],
  'factor-setup': [
    'PLATFORM_FACTOR_SETUP',
    'Per la console serve prima attivare l’app di autenticazione',
  ],
} as const;

export class PlatformAccessError extends Error {
  readonly statusCode = 401;
  readonly code: (typeof REFUSALS)[PlatformRefusal][0];
  constructor(reason: PlatformRefusal) {
    const [code, message] = REFUSALS[reason];
    super(message);
    this.name = 'PlatformAccessError';
    this.code = code;
  }
}

/** Known person, but not for this: 403, so the console does not ask for a new login. */
export class PlatformForbiddenError extends Error {
  readonly statusCode = 403;
  constructor(
    readonly code: 'PLATFORM_OWNER_ONLY' | 'PLATFORM_DEDICATED_ACCOUNT',
    message: string,
  ) {
    super(message);
    this.name = 'PlatformForbiddenError';
  }
}

/**
 * Checks a person and a session for the console; throws PlatformAccessError when refused.
 * The same rule serves the platform token (at issue) and every console request.
 */
export async function resolvePlatformPrincipal(
  prisma: Pick<PrismaClient, 'user' | 'session'>,
  identity: { userId: string; sessionId: string; authVersion: number },
  now = new Date(),
): Promise<PlatformPrincipal> {
  const { principal, factorConfirmed, secondFactorAt } = await resolvePlatformPerson(
    prisma,
    identity,
    now,
  );
  if (!factorConfirmed) throw new PlatformAccessError('factor-setup');
  if (!secondFactorAt || now.getTime() - secondFactorAt.getTime() > PLATFORM_FACTOR_MS) {
    throw new PlatformAccessError('factor');
  }
  return principal;
}

/**
 * Who has a role in the console, in a session opened by an email code, before the second factor:
 * only to set it up and to enter its code. Every request of the console uses the function above.
 */
export async function resolvePlatformPerson(
  prisma: Pick<PrismaClient, 'user' | 'session'>,
  identity: { userId: string; sessionId: string; authVersion: number },
  now = new Date(),
): Promise<{
  principal: PlatformPrincipal;
  factorConfirmed: boolean;
  codeVerifiedAt: Date;
  secondFactorAt: Date | null;
}> {
  const user = await prisma.user.findUnique({
    where: { id: identity.userId },
    select: {
      email: true,
      status: true,
      platformRole: true,
      authVersion: true,
      memberships: { where: { status: 'ACTIVE' }, select: { id: true }, take: 1 },
      secondFactor: { select: { confirmedAt: true } },
    },
  });
  const staff = user && platformStaffRole(user.platformRole);
  if (!user || user.status !== 'ACTIVE' || !staff || user.authVersion !== identity.authVersion) {
    throw new PlatformAccessError('not-admin');
  }
  const session = await prisma.session.findFirst({
    where: {
      id: identity.sessionId,
      userId: identity.userId,
      revokedAt: null,
      expiresAt: { gt: now },
      authVersion: identity.authVersion,
    },
    select: { codeVerifiedAt: true, secondFactorAt: true },
  });
  if (!session) throw new PlatformAccessError('not-admin');
  // V2: a session opened by a chat has no code, so it never opens the console.
  if (!session.codeVerifiedAt) throw new PlatformAccessError('reauth');
  // A3, scelta 3: who works on the system of everyone belongs to no organization.
  if (staff === 'TECHNICIAN' && user.memberships.length > 0) {
    throw new PlatformForbiddenError(
      'PLATFORM_DEDICATED_ACCOUNT',
      'Il Tecnico entra nella console con un account dedicato, che non fa parte di nessuna azienda',
    );
  }
  return {
    principal: {
      userId: identity.userId,
      sessionId: identity.sessionId,
      email: user.email,
      staff,
    },
    factorConfirmed: Boolean(user.secondFactor?.confirmedAt),
    codeVerifiedAt: session.codeVerifiedAt,
    secondFactorAt: session.secondFactorAt,
  };
}
