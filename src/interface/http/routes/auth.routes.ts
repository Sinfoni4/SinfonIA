import { z } from 'zod';

import { authorize } from '../../../core/authz/authorization.service.js';
import {
  PERMISSIONS,
  type Permission,
  type PermissionScope,
} from '../../../core/authz/permissions.js';
import { featureEnabled } from '../../../core/features/features.js';
import { SESSION_TTL_MS } from '../../../core/identity/login.service.js';
import { LoginError } from '../../../core/identity/login.service.js';
import {
  signWebAppInitData,
  TelegramWebAppError,
  verifyWebAppInitData,
} from '../../../core/identity/telegram-webapp.js';
import { requireAuthContext, requirePrincipal } from '../auth/guards.js';
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie } from '../auth/refresh-cookie.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import type { LoginService, LoginSession } from '../../../core/identity/login.service.js';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

export type AuthRoutesDeps = {
  login: LoginService;
  /** Issues the access token of an organization (10 minutes, with session and auth version). */
  issueAccessToken: (grant: {
    tenantId: string;
    userId: string;
    role: 'ADMIN' | 'OPERATOR' | 'MEMBER';
    sessionId: string;
    authVersion: number;
  }) => string;
  accessTokenTtlSeconds: number;
  /** Issues the 10-minute token of the platform console (G1). */
  issuePlatformToken: (grant: { userId: string; sessionId: string; authVersion: number }) => string;
  /** Requests per address and minute on each login route. */
  perMinute: number;
  /** Dictation is on on this server (VOICE_TRANSCRIPTION): told to the dashboard and Mini App. */
  voiceInput?: boolean;
  /** SPE F8b: whether the organization reads photos; absent: the engine is off on this server. */
  perception?: (orgId: string) => Promise<boolean>;
  /** SinfonIA Mobile is served under /m/ (MOBILE_DIST_DIR): the dashboard offers it (M11-2). */
  mobileApp?: boolean;
  /** Telegram Mini App: the bot token that signs the data of an opening; absent: no Mini App. */
  telegramBotToken?: string;
  /** Development only: signs an opening for a Telegram id, to preview the Mini App in a browser. */
  devTelegramWebApp?: boolean;
  /**
   * Email login (AUTH_EMAIL_LOGIN): the code routes, invitations and the platform console token.
   * Off, only sessions opened otherwise (the Telegram Mini App) exist. Default on.
   */
  emailLogin?: boolean;
};

const WebAppSchema = z.object({ initData: z.string().min(10).max(4096) });
const DevWebAppSchema = z.object({ telegramId: z.string().regex(/^\d{3,15}$/) });

const StartSchema = z.object({ email: z.string().trim().min(3).max(254) });
const VerifySchema = z.object({
  challengeId: z.string().uuid(),
  code: z.string().regex(/^\d{6}$/),
});
/** A code of the authenticator app, or a recovery code. */
const FactorCodeSchema = z.object({ code: z.string().trim().min(6).max(20) }).strict();
const TokenSchema = z.object({ orgId: z.string().uuid() });
const InvitationStartSchema = z.object({ token: z.string().min(20).max(200) });
const InvitationAcceptSchema = InvitationStartSchema.extend({
  challengeId: z.string().uuid(),
  code: z.string().regex(/^\d{6}$/),
});

const SESSION_TTL_SECONDS = Math.floor(SESSION_TTL_MS / 1000);

/**
 * Login with a one-time code by email, access tokens per organization and invitations (MF6).
 * The refresh token is only ever in an HttpOnly cookie (B1). Registered only when email login is
 * enabled (AUTH_EMAIL_LOGIN).
 */
export const authRoutes: FastifyPluginCallback<AuthRoutesDeps> = (app, deps, done) => {
  // Public (no token yet, see PUBLIC_PATHS): stricter per-address limits.
  const LIMIT = { rateLimit: { max: deps.perMinute, timeWindow: '1 minute' } };
  // V5: opening the page or renewing the access carries a secret nobody can guess, and an office
  // does it all together from one address: only a wide limit.
  const RENEW = { rateLimit: { max: Math.max(deps.perMinute, 120), timeWindow: '1 minute' } };
  const handle =
    <T>(
      schema: z.ZodType<T>,
      run: (body: T, req: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
      status = 200,
    ) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const result = await run(schema.parse(req.body ?? {}), req, reply);
        return result === undefined
          ? reply.status(204).send()
          : reply.status(status).send(ok(result));
      } catch (err: unknown) {
        const mapped = mapErrorToHttp(err, reply.log);
        return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
      }
    };

  /** Opens the session in the browser: the refresh token goes to the cookie, not to the page. */
  const openSession = (session: LoginSession, reply: FastifyReply) => {
    setRefreshCookie(reply, session.refreshToken, SESSION_TTL_SECONDS);
    return {
      userId: session.userId,
      sessionId: session.sessionId,
      organizations: session.organizations,
      // FE7: a platform administrator is offered the console too.
      platform: session.platform,
    };
  };

  const email = deps.emailLogin !== false;
  if (email)
    app.post(
      '/auth/login/start',
      { config: LIMIT },
      handle(StartSchema, (b, req) => deps.login.startLogin(b.email, req.ip), 202),
    );
  if (email)
    app.post(
      '/auth/login/verify',
      { config: LIMIT },
      handle(VerifySchema, async (b, _req, reply) =>
        openSession(await deps.login.verifyLogin(b.challengeId, b.code), reply),
      ),
    );
  // Telegram Mini App: the signed data of the opening logs in the person whose Telegram account
  // is linked (AGX-10); the session is the dashboard's, in the same cookie.
  app.post(
    '/auth/telegram-webapp',
    { config: LIMIT },
    handle(WebAppSchema, async (b, _req, reply) => {
      if (!deps.telegramBotToken) throw new TelegramWebAppError();
      const { telegramId } = verifyWebAppInitData(b.initData, deps.telegramBotToken);
      return openSession(await deps.login.openChatSession('TELEGRAM', telegramId), reply);
    }),
  );
  if (deps.devTelegramWebApp && deps.telegramBotToken) {
    const botToken = deps.telegramBotToken;
    app.post(
      '/auth/telegram-webapp/dev',
      { config: LIMIT },
      handle(DevWebAppSchema, (b) =>
        Promise.resolve({ initData: signWebAppInitData(botToken, b.telegramId) }),
      ),
    );
  }

  app.post(
    '/auth/token',
    { config: RENEW },
    handle(TokenSchema, async (b, req, reply) => {
      const refreshToken = readRefreshCookie(req);
      if (!refreshToken) throw new LoginError();
      // A failure (wrong organization, revoked session) leaves the cookie: the server refuses a
      // revoked session anyway, and a wrong organization must not log the person out.
      const grant = await deps.login.refresh(refreshToken, b.orgId);
      setRefreshCookie(reply, grant.refreshToken, SESSION_TTL_SECONDS);
      return {
        accessToken: deps.issueAccessToken({
          tenantId: grant.orgId,
          userId: grant.userId,
          role: grant.role,
          sessionId: grant.sessionId,
          authVersion: grant.authVersion,
        }),
        expiresIn: deps.accessTokenTtlSeconds,
      };
    }),
  );
  // A3-2: the authenticator app of who works in the console, set up and asked before its token.
  if (email) {
    const withCookie = async <T>(
      req: FastifyRequest,
      run: (refreshToken: string) => Promise<T>,
    ): Promise<T> => {
      const refreshToken = readRefreshCookie(req);
      if (!refreshToken) throw new LoginError();
      return run(refreshToken);
    };
    app.post(
      '/auth/platform-factor/setup',
      { config: LIMIT },
      handle(z.object({}).strict(), (_b, req) =>
        withCookie(req, (t) => deps.login.setupSecondFactor(t)),
      ),
    );
    app.post(
      '/auth/platform-factor/activate',
      { config: LIMIT },
      handle(FactorCodeSchema, (b, req) =>
        withCookie(req, (t) => deps.login.activateSecondFactor(t, b.code)),
      ),
    );
    app.post(
      '/auth/platform-factor/verify',
      { config: LIMIT },
      handle(FactorCodeSchema, (b, req) =>
        withCookie(req, (t) => deps.login.passSecondFactor(t, b.code)),
      ),
    );
  }
  // The platform console (G1, G2): same session, a token of its own, only for who has a role in it
  // and passed the second factor. It needs a login code by email: never from a Mini App session.
  if (email)
    app.post(
      '/auth/platform-token',
      { config: RENEW },
      handle(z.object({}).passthrough(), async (_b, req, reply) => {
        const refreshToken = readRefreshCookie(req);
        if (!refreshToken) throw new LoginError();
        const grant = await deps.login.refreshPlatform(refreshToken);
        setRefreshCookie(reply, grant.refreshToken, SESSION_TTL_SECONDS);
        return {
          accessToken: deps.issuePlatformToken(grant),
          expiresIn: deps.accessTokenTtlSeconds,
        };
      }),
    );
  app.post(
    '/auth/logout',
    { config: RENEW },
    handle(z.object({}).passthrough(), async (_b, req, reply) => {
      const refreshToken = readRefreshCookie(req);
      if (refreshToken) await deps.login.logout(refreshToken);
      clearRefreshCookie(reply);
      return undefined;
    }),
  );
  // The person and the organizations they can switch to, plus the current one (B9).
  /**
   * What the person may use in the current organization and on whose things: their own, those
   * assigned to them or all of them. What they may not use at all is missing.
   */
  const scopesOf = (auth: ReturnType<typeof requirePrincipal>) => {
    const scopes: Partial<Record<Permission, PermissionScope>> = {};
    for (const permission of PERMISSIONS) {
      try {
        scopes[permission] = authorize(auth, permission).scope;
      } catch {
        // Not theirs, or the function is off for the organization.
      }
    }
    return scopes;
  };

  app.get('/auth/me', { config: { permission: 'authenticated' } }, async (req, reply) => {
    try {
      const auth = requirePrincipal(req);
      const profile = await deps.login.profile(auth.userId);
      // A03: the functions turned off, so the dashboard hides them (the backend refuses them),
      // and those of the sector turned on, which the dashboard and the Mini App offer.
      const current = profile.organizations.find((o) => o.orgId === auth.tenantId);
      const scopes = scopesOf(auth);
      return reply.send(
        ok({
          ...profile,
          mobileApp: deps.mobileApp === true,
          current: {
            orgId: auth.tenantId,
            role: auth.role,
            disabledFeatures: auth.disabledFeatures ?? [],
            sectorFeatures: current?.sectorFeatures ?? [],
            // What the person may use here, with the custom role: the dashboard and the Mini App
            // show only these sections (the backend checks every action anyway).
            permissions: Object.keys(scopes),
            // A4-1: and how far each one reaches, so a page never looks at the role.
            scopes,
            // Dictation: on the server and with the AI assistant on for the organization.
            voiceInput:
              deps.voiceInput === true && featureEnabled(auth.disabledFeatures, 'ai_chat'),
            perception: (await deps.perception?.(auth.tenantId)) ?? false,
          },
        }),
      );
    } catch (err: unknown) {
      const mapped = mapErrorToHttp(err, reply.log);
      return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
    }
  });

  // Not public: the person is authenticated with the access token (B4).
  app.post(
    '/auth/logout-all',
    { config: { permission: 'authenticated' } },
    handle(z.object({}).passthrough(), async (_b, req, reply) => {
      await deps.login.logoutEverywhere(requireAuthContext(req).userId);
      clearRefreshCookie(reply);
      return undefined;
    }),
  );
  if (email)
    app.post(
      '/auth/invitations/start',
      { config: LIMIT },
      handle(InvitationStartSchema, (b) => deps.login.startInvitation(b.token)),
    );
  if (email)
    app.post(
      '/auth/invitations/accept',
      { config: LIMIT },
      handle(InvitationAcceptSchema, async (b, _req, reply) =>
        openSession(await deps.login.acceptInvitation(b.token, b.challengeId, b.code), reply),
      ),
    );

  done();
};
