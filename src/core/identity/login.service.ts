import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';

import { UserRepository } from '../../data/repositories/user.repository.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { sectorFeaturesOn, type ActiveSectorFeature } from '../../modules/registry.js';
import { roleToInvite } from '../authz/custom-roles.service.js';
import {
  isPlatformAdmin,
  PLATFORM_SETUP_LOGIN_MS,
  PlatformAccessError,
  platformStaffRole,
  resolvePlatformPerson,
  resolvePlatformPrincipal,
} from '../authz/platform.js';

import {
  queueAdministratorNamed,
  sentByConsole,
  type ConsoleInvitation,
} from './administrator-notice.js';
import { applyInvitedMembership } from './invited-membership.js';
import { networkOf } from './request-origin.js';
import { revokeAllSessions } from './revocation.service.js';
import { SecondFactorService } from './second-factor.service.js';
import { parseFactorKey } from './totp.js';

import type { PrismaTx } from '../../data/types/prisma.js';
import type { EmailSender } from '../email/email.sender.js';
import type { OrganizationType, PrismaClient, UserRole } from '@prisma/client';

/**
 * Login with a one-time code by email, sessions with a rotated refresh token, and named
 * invitations (MF6, docs/PROGETTO_FASE1_IDENTITA_SICUREZZA.md §4.1-§4.2). The email provider is
 * not chosen yet (D11): the sender is injected, simulated until then.
 *
 * - Codes: 6 digits, 10 minutes, stored as an HMAC with the server secret, at most 5 attempts,
 *   consumed atomically once.
 * - Login codes are counted by email and origin, so who asks for them in the place of a person
 *   does not keep that person out; a wider limit holds for the email from everywhere (V2).
 * - Starting a login answers the same way whether the email exists or not.
 * - Refresh token `<sessionId>.<random>`: only its hash is stored; it changes at every use, and
 *   presenting an old one revokes the session (a stolen token used twice).
 * - Placeholder emails of chat accounts (`@local.invalid`) never log in; an email shared by
 *   several legacy accounts does not either, until they are merged by an administrator (D8).
 */

export const LOGIN_CODE_TTL_MS = 10 * 60_000;
export const MAX_CODE_ATTEMPTS = 5;
/** Codes an email can request per hour; for a login, from one origin (V2). */
export const MAX_CHALLENGES_PER_HOUR = 5;
/** Login codes of an email per hour from every origin: a limit to guessing and to the emails. */
export const MAX_CHALLENGES_PER_HOUR_ALL_ORIGINS = 15;
const CHALLENGE_WINDOW_MS = 60 * 60_000;
/** Proposal: a session lasts 30 days, the access token 10 minutes. */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60_000;
/** M11: how long a replaced refresh token is still accepted, if the new one was never used. */
export const PREVIOUS_TOKEN_MS = 24 * 60 * 60_000;
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60_000;
/**
 * The marker of an invitation by Telegram link (ChatInviteService): never accepted on the web and
 * not listed among the email invitations.
 */
export const CHAT_INVITE_EMAIL = 'invito-telegram@local.invalid';

export class LoginError extends Error {
  readonly statusCode = 401;
  readonly code = 'LOGIN_FAILED';
  constructor() {
    // Always the same message: it must not tell why (unknown email, wrong or expired code).
    super('Codice non valido o scaduto');
    this.name = 'LoginError';
  }
}

export type LoginSession = {
  userId: string;
  sessionId: string;
  refreshToken: string;
  organizations: Array<{ orgId: string; name: string; role: UserRole; type: OrganizationType }>;
  /** A platform administrator: the console is offered too (G1). */
  platform: boolean;
};

export type AccessGrant = {
  userId: string;
  orgId: string;
  role: UserRole;
  sessionId: string;
  authVersion: number;
  refreshToken: string;
};

type Log = {
  warn: (obj: unknown, msg?: string) => void;
  info: (obj: unknown, msg?: string) => void;
};

const PLACEHOLDER_EMAIL = /@local\.invalid$/i;

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Email fingerprint for logs: never the address itself. */
function emailRef(email: string): string {
  return createHash('sha256').update(normalizeEmail(email)).digest('hex').slice(0, 12);
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Demo accounts (DEMO_LOGIN): a domain reserved for tests, never a real mailbox. */
export const DEMO_EMAIL = /^[a-z0-9._+-]+@sinfonia\.test$/;

export type LoginServiceOptions = {
  log?: Log;
  now?: () => Date;
  /**
   * Development only (F5): the code is also returned to the caller, so a developer can log in
   * with the simulated email. The configuration refuses it outside NODE_ENV=development.
   */
  exposeCodes?: boolean;
  /**
   * Demo (DEMO_LOGIN): a person with an address @sinfonia.test, a domain that is never a real
   * mailbox, gets the login code on screen instead of by email. Never a platform administrator.
   */
  demoLogin?: boolean;
  /**
   * Public address of the dashboard (WEB_PUBLIC_URL): the invitation email carries a link to the
   * acceptance page, with the token after `#` so it never reaches server logs or other sites.
   */
  webUrl?: string;
  /** A3-2 (PLATFORM_FACTOR_KEY): absent, the platform console stays closed. */
  platformFactorKey?: string;
};

export type InvitationView = {
  id: string;
  email: string;
  role: UserRole;
  /** A4-3: the custom role the person enters with. */
  customRole: { id: string; name: string } | null;
  status: 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED';
  expiresAt: Date;
  createdAt: Date;
};

export class LoginService {
  private readonly log?: Log;
  private readonly now: () => Date;
  private readonly exposeCodes: boolean;
  private readonly demoLogin: boolean;
  private readonly webUrl?: string;
  /** A3-2: the authenticator app of who works in the console. */
  readonly factor: SecondFactorService;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly email: EmailSender,
    private readonly secret: string,
    options: LoginServiceOptions = {},
  ) {
    this.log = options.log;
    this.now = options.now ?? (() => new Date());
    this.exposeCodes = options.exposeCodes ?? false;
    this.demoLogin = options.demoLogin ?? false;
    this.webUrl = options.webUrl?.replace(/\/+$/, '');
    this.factor = new SecondFactorService(
      prisma,
      options.platformFactorKey ? parseFactorKey(options.platformFactorKey) : null,
      this.now,
    );
  }

  private codeHash(challengeId: string, code: string): string {
    return createHmac('sha256', this.secret).update(`${challengeId}:${code}`).digest('hex');
  }

  /** Keyed and tied to the email: neither the address nor a link between two emails comes out. */
  private originHash(email: string, address: string): string {
    return createHmac('sha256', this.secret)
      .update(`origin:${email}:${networkOf(address)}`)
      .digest('hex');
  }

  /** The only active account with that email, or null (none, placeholder, or ambiguous). */
  /** Demo (DEMO_LOGIN): an account @sinfonia.test that is not a platform administrator. */
  private async isDemoAccount(userId: string, email: string): Promise<boolean> {
    if (!this.demoLogin || !DEMO_EMAIL.test(normalizeEmail(email))) return false;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { platformRole: true },
    });
    return user !== null && !isPlatformAdmin(user.platformRole);
  }

  private async accountFor(email: string): Promise<string | null> {
    const normalized = normalizeEmail(email);
    if (!normalized.includes('@') || PLACEHOLDER_EMAIL.test(normalized)) return null;
    const users = await this.prisma.user.findMany({
      where: { email: { equals: normalized, mode: 'insensitive' }, status: 'ACTIVE' },
      select: { id: true },
      take: 2,
    });
    if (users.length > 1) {
      this.log?.warn({ email: emailRef(email) }, 'Login refused: email shared by several accounts');
    }
    return users.length === 1 ? users[0].id : null;
  }

  private async createChallenge(
    purpose: 'LOGIN' | 'INVITATION',
    email: string,
    userId: string | null,
    /** The address of a login, asked by who is not known yet; absent: one limit for the email. */
    address?: string,
  ): Promise<{ id: string; code: string } | null> {
    const normalized = normalizeEmail(email);
    const originHash = address === undefined ? null : this.originHash(normalized, address);
    const since = new Date(this.now().getTime() - CHALLENGE_WINDOW_MS);
    // The origin serves only to count: once the hour is over it is forgotten.
    await this.prisma.authChallenge.updateMany({
      where: { originHash: { not: null }, createdAt: { lte: since } },
      data: { originHash: null },
    });
    const recent = { purpose, email: normalized, createdAt: { gt: since } };
    const everywhere = await this.prisma.authChallenge.count({ where: recent });
    if (originHash === null) {
      if (everywhere >= MAX_CHALLENGES_PER_HOUR) return null;
    } else {
      if (everywhere >= MAX_CHALLENGES_PER_HOUR_ALL_ORIGINS) return null;
      const here = await this.prisma.authChallenge.count({ where: { ...recent, originHash } });
      if (here >= MAX_CHALLENGES_PER_HOUR) return null;
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const id = randomUUID();
    await this.prisma.authChallenge.create({
      data: {
        id,
        purpose,
        email: normalized,
        userId,
        originHash,
        codeHash: this.codeHash(id, code),
        expiresAt: new Date(this.now().getTime() + LOGIN_CODE_TTL_MS),
      },
    });
    return { id, code };
  }

  /**
   * Starts a login. The answer (a challenge id) is the same for any email: a challenge exists even
   * when no account matches, it just can never be verified and no email is sent.
   */
  async startLogin(
    email: string,
    address?: string,
  ): Promise<{ challengeId: string; devCode?: string; demoCode?: string }> {
    const userId = await this.accountFor(email);
    const challenge = await this.createChallenge('LOGIN', email, userId, address);
    if (!challenge) {
      this.log?.warn({ email: emailRef(email) }, 'Login codes per hour exceeded');
      // Same shape of answer: a random id that matches no challenge.
      return { challengeId: randomUUID() };
    }
    if (userId && (await this.isDemoAccount(userId, email))) {
      this.log?.info({ email: emailRef(email) }, 'Demo login: code shown on screen');
      return { challengeId: challenge.id, demoCode: challenge.code };
    }
    if (userId) {
      await this.email.send({
        to: normalizeEmail(email),
        subject: 'Il tuo codice di accesso a SinfonIA',
        text:
          `Il tuo codice di accesso è ${challenge.code}.\n` +
          'Vale 10 minuti e una sola volta. Se non hai chiesto tu di accedere, ignora questo messaggio.',
      });
      if (this.exposeCodes) return { challengeId: challenge.id, devCode: challenge.code };
    }
    return { challengeId: challenge.id };
  }

  /**
   * Checks a code: one attempt is counted before comparing, and the challenge is consumed in the
   * same statement that accepts it, so two concurrent requests cannot both use it.
   */
  private async consumeChallenge(
    challengeId: string,
    code: string,
    purpose: 'LOGIN' | 'INVITATION',
  ): Promise<{ email: string | null; userId: string | null }> {
    if (!/^[0-9a-f-]{36}$/i.test(challengeId) || !/^\d{6}$/.test(code)) throw new LoginError();
    const counted = await this.prisma.authChallenge.updateMany({
      where: {
        id: challengeId,
        purpose,
        consumedAt: null,
        expiresAt: { gt: this.now() },
        attempts: { lt: MAX_CODE_ATTEMPTS },
      },
      data: { attempts: { increment: 1 } },
    });
    if (counted.count !== 1) throw new LoginError();
    const challenge = await this.prisma.authChallenge.findUniqueOrThrow({
      where: { id: challengeId },
      select: { codeHash: true, email: true, userId: true },
    });
    const expected = Buffer.from(challenge.codeHash, 'hex');
    const given = Buffer.from(this.codeHash(challengeId, code), 'hex');
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      throw new LoginError();
    }
    const consumed = await this.prisma.authChallenge.updateMany({
      where: { id: challengeId, consumedAt: null },
      data: { consumedAt: this.now() },
    });
    if (consumed.count !== 1) throw new LoginError();
    return { email: challenge.email, userId: challenge.userId };
  }

  /**
   * Telegram Mini App: a session for the person whose chat account is linked (AGX-10), once the
   * caller has checked Telegram's signature of the opening. Nothing for an unlinked account.
   */
  async openChatSession(
    channel: 'TELEGRAM' | 'WHATSAPP',
    externalId: string,
  ): Promise<LoginSession> {
    const identity = await this.prisma.channelIdentity.findFirst({
      where: {
        channel,
        externalId: externalId.trim(),
        revokedAt: null,
        user: { status: 'ACTIVE' },
      },
      select: { id: true, userId: true },
    });
    if (!identity) throw new LoginError();
    await this.prisma.channelIdentity.update({
      where: { id: identity.id },
      data: { lastUsedAt: this.now() },
    });
    return this.openSession(identity.userId, channel === 'TELEGRAM' ? 'telegram' : 'whatsapp');
  }

  private async openSession(userId: string, channel?: string, demo = false): Promise<LoginSession> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, status: 'ACTIVE' },
      select: { authVersion: true, emailVerifiedAt: true, platformRole: true },
    });
    if (!user) throw new LoginError();
    // A code received by email: not the opening of a chat, nor a demo code shown on screen.
    const byEmailCode = !channel && !demo;
    const secret = randomBytes(32).toString('base64url');
    const session = await this.prisma.session.create({
      data: {
        userId,
        authVersion: user.authVersion,
        refreshTokenHash: sha256(secret),
        expiresAt: new Date(this.now().getTime() + SESSION_TTL_MS),
        codeVerifiedAt: byEmailCode ? this.now() : null,
      },
      select: { id: true },
    });
    if (!user.emailVerifiedAt && byEmailCode) {
      // The code proves control of the mailbox (not the legal identity).
      await this.prisma.user.update({
        where: { id: userId },
        data: { emailVerifiedAt: this.now() },
      });
    }
    const memberships = await this.prisma.membership.findMany({
      where: { userId, status: 'ACTIVE', org: { status: 'ACTIVE' } },
      orderBy: { createdAt: 'asc' },
      select: {
        orgId: true,
        role: true,
        org: {
          select: {
            name: true,
            type: true,
            module: true,
            enabledFeatures: true,
            miniAppFeatures: true,
          },
        },
      },
    });
    const audit = new AuditService(this.prisma);
    for (const m of memberships) {
      await audit.logEvent({
        tenantId: m.orgId,
        userId,
        eventType: 'LOGIN_SUCCEEDED',
        payload: {
          sessionId: session.id,
          ...(channel ? { channel } : {}),
          ...(demo ? { demo: true } : {}),
        },
      });
    }
    return {
      userId,
      sessionId: session.id,
      refreshToken: `${session.id}.${secret}`,
      organizations: memberships.map((m) => ({
        orgId: m.orgId,
        name: m.org.name,
        role: m.role,
        type: m.org.type,
        module: m.org.module,
        sectorFeatures: sectorFeaturesOn(m.org.module, {
          dashboard: m.org.enabledFeatures,
          miniApp: m.org.miniAppFeatures,
        }),
      })),
      // The console would refuse a session without an email code: it is not offered.
      platform: byEmailCode && isPlatformAdmin(user.platformRole),
    };
  }

  async verifyLogin(challengeId: string, code: string): Promise<LoginSession> {
    try {
      const { userId, email } = await this.consumeChallenge(challengeId, code, 'LOGIN');
      if (!userId) throw new LoginError();
      // Demo (DEMO_LOGIN): the code was on screen, so it proves nothing about the mailbox.
      const demo = email !== null && (await this.isDemoAccount(userId, email));
      return await this.openSession(userId, undefined, demo);
    } catch (err: unknown) {
      if (err instanceof LoginError) this.log?.warn({ challengeId }, 'Login failed');
      throw err;
    }
  }

  /**
   * Access to one organization with a refresh token, which is replaced (rotation). An old token
   * presented again revokes the whole session.
   */
  async refresh(refreshToken: string, orgId: string): Promise<AccessGrant> {
    const session = await this.checkSession(refreshToken);
    const membership = await this.prisma.membership.findFirst({
      where: { userId: session.userId, orgId, status: 'ACTIVE', org: { status: 'ACTIVE' } },
      select: { role: true },
    });
    if (!membership) throw new LoginError();
    return {
      userId: session.userId,
      orgId,
      role: membership.role,
      sessionId: session.id,
      authVersion: session.authVersion,
      refreshToken: await this.rotate(session),
    };
  }

  /**
   * Access to the platform console (G1, G2) with the same session: only for a platform
   * administrator whose login code is recent. Rotates the refresh token like `refresh`.
   */
  async refreshPlatform(refreshToken: string): Promise<{
    userId: string;
    sessionId: string;
    authVersion: number;
    refreshToken: string;
  }> {
    const session = await this.checkSession(refreshToken);
    await resolvePlatformPrincipal(
      this.prisma,
      { userId: session.userId, sessionId: session.id, authVersion: session.authVersion },
      this.now(),
    );
    return {
      userId: session.userId,
      sessionId: session.id,
      authVersion: session.authVersion,
      refreshToken: await this.rotate(session),
    };
  }

  /**
   * The open session of a refresh token; an old token presented again revokes the session.
   *
   * M11 (docs/mobile/PIANO_M11.md, scelta 1a): one old token is still good, the one replaced by
   * the last renewal, while its replacement has never been used and for 24 hours at most. The
   * answer of that renewal may have got lost with the network, and the phone only has this one.
   */
  private async checkSession(refreshToken: string) {
    const [sessionId, secret] = refreshToken.split('.');
    if (!sessionId || !secret || !/^[0-9a-f-]{36}$/i.test(sessionId)) throw new LoginError();
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: {
        id: true,
        userId: true,
        authVersion: true,
        refreshTokenHash: true,
        previousTokenHash: true,
        previousTokenAt: true,
        revokedAt: true,
        expiresAt: true,
        user: { select: { status: true, authVersion: true } },
      },
    });
    if (!session || session.revokedAt || session.expiresAt <= this.now()) throw new LoginError();
    const presented = sha256(secret);
    const lostAnswer =
      session.previousTokenHash === presented &&
      session.previousTokenAt !== null &&
      this.now().getTime() - session.previousTokenAt.getTime() < PREVIOUS_TOKEN_MS;
    if (session.refreshTokenHash !== presented && !lostAnswer) {
      await this.prisma.session.updateMany({
        where: { id: sessionId, revokedAt: null },
        data: { revokedAt: this.now(), revocationReason: 'refresh token reused' },
      });
      this.log?.warn({ sessionId }, 'Refresh token reused: session revoked');
      throw new LoginError();
    }
    if (session.user.status !== 'ACTIVE' || session.user.authVersion !== session.authVersion) {
      throw new LoginError();
    }
    if (lostAnswer) this.log?.info({ sessionId }, 'Refresh token renewed again: answer lost');
    return { ...session, lostAnswer };
  }

  /**
   * Replaces the refresh token of a checked session; returns the new one. After a lost answer the
   * token that reached nobody is dropped, while the presented one and its deadline stay.
   */
  private async rotate(session: {
    id: string;
    refreshTokenHash: string;
    lostAnswer: boolean;
  }): Promise<string> {
    const next = randomBytes(32).toString('base64url');
    const rotated = await this.prisma.session.updateMany({
      where: { id: session.id, refreshTokenHash: session.refreshTokenHash, revokedAt: null },
      data: {
        refreshTokenHash: sha256(next),
        lastSeenAt: this.now(),
        ...(session.lostAnswer
          ? {}
          : { previousTokenHash: session.refreshTokenHash, previousTokenAt: this.now() }),
      },
    });
    // Another request rotated it first: this one carried a token that is now old.
    if (rotated.count !== 1) throw new LoginError();
    return `${session.id}.${next}`;
  }

  /**
   * A3-2: who asks for the second factor, by the cookie of a login that has it still to pass. The
   * cookie is not renewed: the console token asked right after does it.
   */
  private async factorCandidate(refreshToken: string) {
    const session = await this.checkSession(refreshToken);
    return resolvePlatformPerson(
      this.prisma,
      { userId: session.userId, sessionId: session.id, authVersion: session.authVersion },
      this.now(),
    );
  }

  /** Just after a login: an old session alone never puts a phone in the place of another. */
  private async setupCandidate(refreshToken: string) {
    const { principal, codeVerifiedAt } = await this.factorCandidate(refreshToken);
    if (this.now().getTime() - codeVerifiedAt.getTime() > PLATFORM_SETUP_LOGIN_MS) {
      throw new PlatformAccessError('reauth');
    }
    return principal;
  }

  /** A3-2: the secret for the authenticator app, to show once as a QR. */
  async setupSecondFactor(refreshToken: string): Promise<{ secret: string; uri: string }> {
    const { userId, email } = await this.setupCandidate(refreshToken);
    return this.factor.setup(userId, email);
  }

  /** A3-2: the first code of the app; the recovery codes are given only here. */
  async activateSecondFactor(
    refreshToken: string,
    code: string,
  ): Promise<{ recoveryCodes: string[] }> {
    const { userId, sessionId, email } = await this.setupCandidate(refreshToken);
    const recoveryCodes = await this.factor.activate(userId, code, sessionId);
    await this.sendPlatformNotice(
      email,
      'App di autenticazione attivata per la console di SinfonIA',
      'Da ora per entrare nella console serve anche il codice della tua app di autenticazione.\n' +
        'Se non sei stato tu, avvisa subito il Titolare.',
    );
    return { recoveryCodes };
  }

  /** A3-2: opens the console for 8 hours in this session. */
  async passSecondFactor(refreshToken: string, code: string): Promise<void> {
    const { principal, factorConfirmed } = await this.factorCandidate(refreshToken);
    if (!factorConfirmed) throw new PlatformAccessError('factor-setup');
    await this.confirmWithFactor(principal, code);
    await this.prisma.session.update({
      where: { id: principal.sessionId },
      data: { secondFactorAt: this.now() },
    });
  }

  /**
   * A3-2: a new code of the app (or a recovery code) for a critical action of the console. The
   * person is told when a recovery code is used.
   */
  async confirmWithFactor(person: { userId: string; email: string }, code: string): Promise<void> {
    const { recovery, left } = await this.factor.verify(person.userId, code);
    if (!recovery) return;
    await this.sendPlatformNotice(
      person.email,
      'Usato un codice di recupero per la console di SinfonIA',
      `È stato usato uno dei tuoi codici di recupero: te ne restano ${left}.\n` +
        'Se non sei stato tu, avvisa subito il Titolare.',
    );
  }

  /**
   * A3-1: tells somebody of the console what happened. The action is already done and in the log,
   * so an email that does not leave never undoes it: false, and the caller says so.
   */
  async sendPlatformNotice(to: string, subject: string, text: string): Promise<boolean> {
    try {
      await this.email.send({ to: normalizeEmail(to), subject, text });
      return true;
    } catch (err: unknown) {
      this.log?.warn({ err, email: emailRef(to) }, 'Platform notice not sent');
      return false;
    }
  }

  async logout(refreshToken: string): Promise<void> {
    const [sessionId, secret] = refreshToken.split('.');
    if (!sessionId || !secret || !/^[0-9a-f-]{36}$/i.test(sessionId)) return;
    const hash = sha256(secret);
    await this.prisma.session.updateMany({
      // The previous token too: leaving after a lost answer must close the session.
      where: {
        id: sessionId,
        OR: [{ refreshTokenHash: hash }, { previousTokenHash: hash }],
        revokedAt: null,
      },
      data: { revokedAt: this.now(), revocationReason: 'logout' },
    });
  }

  // --- invitations ------------------------------------------------------------------------------

  /** A named, single-use invitation; the token goes only to the invited email. */
  async createInvitation(
    orgId: string,
    email: string,
    role: UserRole,
    actor: {
      userId: string;
      /**
       * Sent from the platform console, whose administrator is not a member: how the log of the
       * platform calls it. The administrators of the company hear of it (A3-3).
       */
      platform?: ConsoleInvitation;
      /**
       * Fase IMP-2: sent by the import of a network or a CAA, whose administrator is not a member
       * either: the log of the company names the organization, not the person.
       */
      organization?: string;
    },
    /** Fase IMP-2: lines added to the email, after the invitation. */
    note: string[] = [],
    /** A4-3: a custom role of the organization, built on `role`; only from its own people. */
    customRoleId: string | null = null,
  ): Promise<{ invitationId: string; devToken?: string }> {
    const normalized = normalizeEmail(email);
    if (!normalized.includes('@') || PLACEHOLDER_EMAIL.test(normalized)) {
      throw new InvitationError('Indirizzo email non valido');
    }
    const token = randomBytes(32).toString('base64url');
    const org = await this.prisma.tenant.findUniqueOrThrow({
      where: { id: orgId },
      select: { name: true },
    });
    const invitation = await withTransaction(this.prisma, async (tx) => {
      const custom =
        actor.platform || actor.organization
          ? null
          : await roleToInvite(tx, orgId, actor.userId, role, customRoleId);
      const created = await tx.invitation.create({
        data: {
          orgId,
          email: normalized,
          role,
          customRoleId: custom?.id ?? null,
          tokenHash: sha256(token),
          expiresAt: new Date(this.now().getTime() + INVITATION_TTL_MS),
          createdBy: actor.userId,
        },
        select: { id: true },
      });
      await new AuditService(tx).logEvent({
        tenantId: orgId,
        userId: actor.platform || actor.organization ? null : actor.userId,
        eventType: 'INVITATION_CREATED',
        payload: {
          invitationId: created.id,
          role,
          ...(custom ? { roleId: custom.id, name: custom.name } : {}),
          ...(actor.platform ? { byPlatform: true } : {}),
          ...(actor.organization ? { organization: actor.organization } : {}),
        },
      });
      if (actor.platform) {
        await tx.platformAuditLog.create({
          data: {
            actorUserId: actor.userId,
            action: actor.platform,
            orgId,
            payload: { invitationId: created.id },
          },
        });
        await queueAdministratorNamed(tx, orgId, { invitationId: created.id, step: 'invited' });
      }
      return created;
    });
    await this.email.send({
      to: normalized,
      subject: `Invito a ${org.name} su SinfonIA`,
      text:
        `Sei stato invitato a lavorare per ${org.name} su SinfonIA.\n` +
        (this.webUrl ? `Accetta l'invito: ${this.webUrl}/app/invito#${token}\n` : '') +
        `Codice invito: ${token}\nVale 7 giorni e una sola volta.` +
        (note.length ? `\n\n${note.join('\n')}` : ''),
    });
    // Development only (F5): the administrator can try the acceptance without a real mailbox.
    return this.exposeCodes
      ? { invitationId: invitation.id, devToken: token }
      : { invitationId: invitation.id };
  }

  async revokeInvitation(orgId: string, invitationId: string, actor: { userId: string }) {
    const { count } = await this.prisma.invitation.updateMany({
      where: { id: invitationId, orgId, acceptedAt: null, revokedAt: null },
      data: { revokedAt: this.now() },
    });
    if (count === 1) {
      await new AuditService(this.prisma).logEvent({
        tenantId: orgId,
        userId: actor.userId,
        eventType: 'INVITATION_REVOKED',
        payload: { invitationId },
      });
    }
    return count === 1;
  }

  private async openInvitation(token: string) {
    const invitation = await this.prisma.invitation.findUnique({
      where: { tokenHash: sha256(token) },
      select: {
        id: true,
        orgId: true,
        email: true,
        role: true,
        customRoleId: true,
        acceptedAt: true,
        revokedAt: true,
        expiresAt: true,
      },
    });
    if (
      !invitation ||
      invitation.email === CHAT_INVITE_EMAIL ||
      invitation.acceptedAt ||
      invitation.revokedAt ||
      invitation.expiresAt <= this.now()
    ) {
      throw new InvitationError('Invito non valido o scaduto');
    }
    return invitation;
  }

  /** Sends a code to the invited email: accepting proves control of that same mailbox. */
  async startInvitation(token: string): Promise<{ challengeId: string; devCode?: string }> {
    const invitation = await this.openInvitation(token);
    const challenge = await this.createChallenge('INVITATION', invitation.email, null);
    if (!challenge) throw new InvitationError('Troppe richieste: riprova più tardi');
    await this.email.send({
      to: invitation.email,
      subject: 'Conferma il tuo invito su SinfonIA',
      text: `Il codice per accettare l'invito è ${challenge.code}. Vale 10 minuti.`,
    });
    return this.exposeCodes
      ? { challengeId: challenge.id, devCode: challenge.code }
      : { challengeId: challenge.id };
  }

  /** Invitations of an organization, newest first, with their state (no token). */
  async listInvitations(orgId: string): Promise<InvitationView[]> {
    const rows = await this.prisma.invitation.findMany({
      where: { orgId, email: { not: CHAT_INVITE_EMAIL } },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true,
        email: true,
        role: true,
        customRole: { select: { id: true, name: true } },
        acceptedAt: true,
        revokedAt: true,
        expiresAt: true,
        createdAt: true,
      },
    });
    const now = this.now();
    return rows.map((r) => ({
      id: r.id,
      email: r.email,
      role: r.role,
      customRole: r.customRole,
      status: r.acceptedAt
        ? 'ACCEPTED'
        : r.revokedAt
          ? 'REVOKED'
          : r.expiresAt <= now
            ? 'EXPIRED'
            : 'PENDING',
      expiresAt: r.expiresAt,
      createdAt: r.createdAt,
    }));
  }

  /**
   * Who the person is and where they can work (B9): what the dashboard shows after a reload,
   * when only the access token is in memory. Placeholder emails of chat accounts are hidden.
   */
  async profile(userId: string): Promise<{
    userId: string;
    email: string | null;
    organizations: Array<{
      orgId: string;
      name: string;
      role: UserRole;
      type: OrganizationType;
      /** A02: the sector module of the organization. */
      module: string;
      /** The functions of its sector turned on, with where: the dashboard, the Mini App or both. */
      sectorFeatures: ActiveSectorFeature[];
    }>;
    platform: boolean;
  }> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true, platformRole: true },
    });
    const memberships = await this.prisma.membership.findMany({
      where: { userId, status: 'ACTIVE', org: { status: 'ACTIVE' } },
      orderBy: { createdAt: 'asc' },
      select: {
        orgId: true,
        role: true,
        org: {
          select: {
            name: true,
            type: true,
            module: true,
            enabledFeatures: true,
            miniAppFeatures: true,
          },
        },
      },
    });
    return {
      userId,
      email: PLACEHOLDER_EMAIL.test(user.email) ? null : user.email,
      organizations: memberships.map((m) => ({
        orgId: m.orgId,
        name: m.org.name,
        role: m.role,
        type: m.org.type,
        module: m.org.module,
        sectorFeatures: sectorFeaturesOn(m.org.module, {
          dashboard: m.org.enabledFeatures,
          miniApp: m.org.miniAppFeatures,
        }),
      })),
      platform: isPlatformAdmin(user.platformRole),
    };
  }

  /** «Esci da tutti i dispositivi»: every session and token of the person ends (MF5). */
  async logoutEverywhere(userId: string): Promise<void> {
    await revokeAllSessions(this.prisma, userId, { userId });
  }

  /**
   * Accepts an invitation with the code sent to the invited email: a membership for an existing
   * person with that email, otherwise a new person. Never more than once.
   */
  async acceptInvitation(token: string, challengeId: string, code: string): Promise<LoginSession> {
    const invitation = await this.openInvitation(token);
    const challenge = await this.consumeChallenge(challengeId, code, 'INVITATION');
    if (challenge.email !== invitation.email) throw new LoginError();

    const userId = await withTransaction(this.prisma, (tx) =>
      acceptInvitationIn(tx, invitation, this.now()),
    );
    return this.openSession(userId);
  }
}

/**
 * Accepts a valid invitation inside the caller's transaction, once the invited email is proven: a
 * membership for the existing person with that email, otherwise a new person (MF6; AGX-10 also
 * accepts from the chat, with the code sent to that same email). Returns the person's id.
 */
export async function acceptInvitationIn(
  tx: PrismaTx,
  invitation: {
    id: string;
    orgId: string;
    email: string;
    role: UserRole;
    /** A4-3: required, so that no way in forgets the limits of the invitation. */
    customRoleId: string | null;
  },
  now: Date,
): Promise<string> {
  const accepted = await tx.invitation.updateMany({
    where: { id: invitation.id, acceptedAt: null, revokedAt: null },
    data: { acceptedAt: now },
  });
  if (accepted.count !== 1) throw new InvitationError('Invito non valido o scaduto');
  const existing = await tx.user.findMany({
    where: { email: { equals: invitation.email, mode: 'insensitive' }, status: 'ACTIVE' },
    select: { id: true, platformRole: true },
    take: 2,
  });
  if (existing.length > 1) {
    throw new InvitationError("L'email appartiene a più account: serve l'amministratore");
  }
  let id: string;
  if (existing.length === 1) {
    // A3 (scelte 3 and 4): a technician of the platform never enters an organization.
    if (platformStaffRole(existing[0].platformRole) === 'TECHNICIAN') {
      throw new InvitationError(
        'Questo è l’account di un Tecnico di SinfonIA: non può far parte di un’azienda',
      );
    }
    id = existing[0].id;
    await applyInvitedMembership(tx, {
      userId: id,
      orgId: invitation.orgId,
      role: invitation.role,
      customRoleId: invitation.customRoleId,
    });
  } else {
    // New person, with the membership of the invitation (MF12 step 3).
    const created = await new UserRepository(tx).createUser(invitation.orgId, {
      email: invitation.email,
      role: invitation.role,
      customRoleId: invitation.customRoleId,
      emailVerifiedAt: now,
    });
    id = created.id;
  }
  await tx.invitation.update({ where: { id: invitation.id }, data: { acceptedBy: id } });
  await new AuditService(tx).logEvent({
    tenantId: invitation.orgId,
    userId: id,
    eventType: 'INVITATION_ACCEPTED',
    payload: { invitationId: invitation.id, role: invitation.role },
  });
  if (await sentByConsole(tx, invitation.orgId, invitation.id)) {
    const notice = { invitationId: invitation.id, step: 'entered' as const };
    await queueAdministratorNamed(tx, invitation.orgId, notice, id);
  }
  return id;
}

export class InvitationError extends Error {
  readonly statusCode = 409;
  readonly code = 'INVITATION_INVALID';
  constructor(message: string) {
    super(message);
    this.name = 'InvitationError';
  }
}
