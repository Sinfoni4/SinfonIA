import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import {
  ApiError,
  FILE_TIMEOUT_MS,
  noAnswer,
  request,
  send,
  type Me,
  type Organization,
  type PlatformAdmin,
  type RequestOptions,
} from '../api/client';

import { withCookieLock } from './cookie-lock';

/**
 * The login session in the browser (docs/PROGETTO_FRONTEND_V1.md §6):
 * - the access token (10 minutes) lives only in memory and is renewed before it expires;
 * - the refresh token is an HttpOnly cookie the page cannot read;
 * - the only thing remembered is the id of the last organization, to resume after a reload;
 * - a 401 from the API is retried once after a renewal, then the person is back at the login;
 * - without a connection nobody is logged out: the page stays, or waits and tries again;
 * - when another person logs in in this browser, the windows of the first one leave;
 * - leaving or switching organization empties every cached answer.
 */

export type SessionState =
  | { status: 'loading' }
  | { status: 'anonymous'; notice?: string }
  /** V2: the login may still be good, but the server does not answer. */
  | { status: 'unreachable'; retry: () => void }
  | { status: 'choosing'; organizations: Organization[]; platform?: boolean }
  | { status: 'ready'; me: Me }
  | { status: 'platform'; admin: PlatformAdmin }
  /** A3-2: logged in, but the console asks for the second factor (or for its first setup). */
  | { status: 'factor'; setup: boolean; back?: () => void };

type TokenGrant = { accessToken: string; expiresIn: number };
type Opened = { userId?: string; organizations: Organization[]; platform?: boolean };

type Session = {
  state: SessionState;
  startLogin: (
    email: string,
  ) => Promise<{ challengeId: string; devCode?: string; demoCode?: string }>;
  verifyLogin: (challengeId: string, code: string) => Promise<void>;
  /** P9: sends the confirmation code to the invited email. */
  startInvitation: (token: string) => Promise<{ challengeId: string; devCode?: string }>;
  /** P9: accepts the invitation with the code and opens the session, like a login. */
  acceptInvitation: (token: string, challengeId: string, code: string) => Promise<void>;
  /**
   * Telegram Mini App: opens the session of the person whose Telegram account is linked, with the
   * data Telegram signed when it opened the app.
   */
  telegramLogin: (initData: string) => Promise<void>;
  enter: (orgId: string) => Promise<void>;
  /** FE7: the platform console, with its own token (G1). */
  enterPlatform: () => Promise<void>;
  /** A3-2: the secret for the authenticator app, shown once as a QR. */
  setupFactor: () => Promise<{ secret: string; uri: string }>;
  /** A3-2: turns the app on with its first code; the recovery codes, shown once. */
  activateFactor: (code: string) => Promise<string[]>;
  /** A3-2: a code of the app, or a recovery code; then the console opens. */
  passFactor: (code: string) => Promise<void>;
  /** From the console back to the administrator's own organizations. */
  leavePlatform: () => Promise<void>;
  /** Reads again who is logged in (e.g. after the organization changed its name). */
  refreshMe: () => Promise<void>;
  /** Fails when the server did not close the session: the caller says so. */
  logout: () => Promise<void>;
  logoutEverywhere: () => Promise<void>;
  /** A call to the API as the logged-in person, renewing the access token when needed. */
  api: <T>(path: string, options?: Omit<RequestOptions, 'token'>) => Promise<T>;
  /** A file of the API (attachment download) as the logged-in person. */
  download: (path: string) => Promise<{ blob: Blob; fileName: string }>;
};

const SessionContext = createContext<Session | null>(null);

const LAST_ORG = 'sinfonia.lastOrganization';
/** Where the tokens are for, instead of an organization id: the platform console. */
const PLATFORM = 'platform';

/**
 * Telegram Mini App: the signed data of the opening, from the address Telegram opens
 * (`#tgWebAppData=…`), or from its script when present. Removed from the address once read.
 */
export function telegramInitData(): string | null {
  const fromScript = (window as unknown as { Telegram?: { WebApp?: { initData?: string } } })
    .Telegram?.WebApp?.initData;
  if (fromScript) return fromScript;
  const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
  const data = new URLSearchParams(hash).get('tgWebAppData');
  if (data) {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  return data;
}

// Storage can be missing or blocked (private windows): the session works without it.
function rememberOrg(orgId: string | null) {
  try {
    if (orgId) localStorage.setItem(LAST_ORG, orgId);
    else localStorage.removeItem(LAST_ORG);
  } catch {
    /* not available */
  }
}

function lastOrg(): string | null {
  try {
    return localStorage.getItem(LAST_ORG);
  } catch {
    return null;
  }
}

/**
 * M10c: the organization a link of the phone app asks for (`#org=…`), removed from the address once
 * read. Only a preference: the server still refuses an organization the person is not part of.
 */
function takeRequestedOrg(): string | null {
  const org = /^#org=([0-9a-f-]{36})$/i.exec(window.location.hash)?.[1];
  if (!org) return null;
  window.history.replaceState(
    window.history.state,
    '',
    window.location.pathname + window.location.search,
  );
  return org;
}

/** Whose token it is: only to notice that another person logged in in this browser. */
function tokenOwner(token: string): string | null {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(payload)) as { sub?: unknown };
    return typeof claims.sub === 'string' ? claims.sub : null;
  } catch {
    return null;
  }
}

const refused = (err: unknown) => err instanceof ApiError && err.status === 401;
const superseded = (err: unknown) => err instanceof ApiError && err.code === 'SUPERSEDED';
/** No answer, or not one about the login: worth another try as it is. */
const unavailable = (err: unknown) =>
  err instanceof ApiError &&
  !superseded(err) &&
  (err.status === 0 || err.status === 429 || err.status >= 500 || err.code === 'BAD_RESPONSE');

const changed = () => new ApiError(0, 'SUPERSEDED', 'La sessione è cambiata');

/** The console waits for the second factor: whether the app is still to set up; null otherwise. */
const factorAsked = (err: unknown): { setup: boolean } | null => {
  if (!refused(err)) return null;
  const { code } = err as ApiError;
  if (code === 'PLATFORM_FACTOR_SETUP') return { setup: true };
  return code === 'PLATFORM_FACTOR_REQUIRED' ? { setup: false } : null;
};

const endedNotice = (err: unknown) =>
  err instanceof ApiError && err.code === 'PLATFORM_REAUTH'
    ? 'Per la console serve un accesso recente: entra di nuovo con il codice.'
    : 'La sessione è terminata: accedi di nuovo.';

export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<SessionState>({ status: 'loading' });
  const token = useRef<string | null>(null);
  const orgId = useRef<string | null>(null);
  const userId = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // One renewal at a time: two in parallel would present the same refresh token twice, which the
  // backend treats as a stolen token and answers by revoking the whole session. The other windows
  // of the browser wait too (withCookieLock).
  const renewing = useRef<{ org: string; run: Promise<string> } | null>(null);
  // Grows when the session of the page is replaced or closed: an answer that comes later does not
  // bring the old one back.
  const epoch = useRef(0);
  // The last organization asked for wins, whatever answer comes first.
  const attempt = useRef(0);
  const started = useRef(false);
  const requestedOrg = useRef<string | null>(null);

  const drop = useCallback(() => {
    epoch.current += 1;
    attempt.current += 1;
    if (timer.current) clearTimeout(timer.current);
    token.current = null;
    orgId.current = null;
    userId.current = null;
    renewing.current = null;
    queryClient.clear();
  }, [queryClient]);

  const forget = useCallback(
    (notice?: string) => {
      drop();
      rememberOrg(null);
      setState(notice ? { status: 'anonymous', notice } : { status: 'anonymous' });
    },
    [drop],
  );

  /** The session is refused: back to the login, or to the second factor when only that is missing. */
  const ended = useCallback(
    (err: unknown) => {
      const factor = factorAsked(err);
      if (!factor) return forget(endedNotice(err));
      drop();
      setState({ status: 'factor', setup: factor.setup });
    },
    [drop, forget],
  );

  /** A token for an organization, or for the console (`PLATFORM`), with the refresh cookie. */
  const fetchGrant = useCallback(
    async (org: string): Promise<TokenGrant> => {
      const mine = epoch.current;
      const grant = await withCookieLock(() =>
        org === PLATFORM
          ? request<TokenGrant>('/auth/platform-token', { method: 'POST', body: {} })
          : request<TokenGrant>('/auth/token', { method: 'POST', body: { orgId: org } }),
      );
      if (epoch.current !== mine) throw changed();
      // The cookie belongs to the browser: it is of whoever logged in last, in any window.
      const owner = tokenOwner(grant.accessToken);
      if (userId.current && owner && owner !== userId.current) {
        drop();
        // The last organization stays remembered: by now it is the other person's.
        setState({
          status: 'anonymous',
          notice: 'In questo browser è entrata un’altra persona: accedi di nuovo.',
        });
        throw changed();
      }
      return grant;
    },
    [drop],
  );

  /** From now on the calls use this token; renews it before it expires. */
  const applyGrant = useRef<(org: string, grant: TokenGrant) => void>(() => undefined);

  const renew = useCallback(
    (org: string): Promise<string> => {
      // Shared only for the same organization: a change of organization needs its own token.
      if (renewing.current?.org === org) return renewing.current.run;
      const run = fetchGrant(org).then((grant) => {
        applyGrant.current(org, grant);
        return grant.accessToken;
      });
      const mine = { org, run };
      renewing.current = mine;
      return run.finally(() => {
        if (renewing.current === mine) renewing.current = null;
      });
    },
    [fetchGrant],
  );

  applyGrant.current = (org, grant) => {
    token.current = grant.accessToken;
    orgId.current = org;
    if (timer.current) clearTimeout(timer.current);
    const delay = Math.max(30, grant.expiresIn - 60) * 1000;
    timer.current = setTimeout(() => {
      // Without a connection the page stays: the next call finds the token expired and tries again.
      renew(org).catch((err: unknown) => {
        if (refused(err) && orgId.current === org) ended(err);
      });
    }, delay);
  };

  /** Runs a call with the access token; after a 401, renews once and retries, else logs out. */
  const withRenewal = useCallback(
    async <R,>(call: (accessToken: string | undefined) => Promise<R>): Promise<R> => {
      const mine = epoch.current;
      const org = orgId.current;
      try {
        return await call(token.current ?? undefined);
      } catch (err: unknown) {
        // Never again with the token of another organization or of another person.
        if (!refused(err) || !org || epoch.current !== mine) throw err;
        try {
          return await call(await renew(org));
        } catch (retryErr: unknown) {
          if (refused(retryErr) && epoch.current === mine) ended(retryErr);
          throw retryErr;
        }
      }
    },
    [renew, ended],
  );

  const api = useCallback(
    <T,>(path: string, options: Omit<RequestOptions, 'token'> = {}) =>
      withRenewal((accessToken) => request<T>(path, { ...options, token: accessToken })),
    [withRenewal],
  );

  const download = useCallback(
    (path: string) =>
      withRenewal(async (accessToken) => {
        const response = await send(path, { token: accessToken, timeoutMs: FILE_TIMEOUT_MS });
        const disposition = response.headers.get('content-disposition') ?? '';
        const fileName = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'allegato';
        return { blob: await response.blob().catch(noAnswer), fileName };
      }),
    [withRenewal],
  );

  /**
   * Opens an organization or the console. Until everything about it has arrived, the page goes on
   * with the one it shows: never one on the screen and the other in the calls.
   */
  const open = useCallback(
    async <W extends { userId: string }>(org: string, path: string, show: (who: W) => void) => {
      const mine = ++attempt.current;
      const grant = await fetchGrant(org);
      const who = await request<W>(path, { token: grant.accessToken });
      if (attempt.current !== mine) return;
      epoch.current += 1;
      renewing.current = null;
      queryClient.clear();
      userId.current = who.userId;
      applyGrant.current(org, grant);
      rememberOrg(org);
      show(who);
    },
    [fetchGrant, queryClient],
  );

  const enter = useCallback(
    (org: string) => open<Me>(org, '/auth/me', (me) => setState({ status: 'ready', me })),
    [open],
  );

  const enterPlatform = useCallback(async () => {
    try {
      await open<PlatformAdmin>(PLATFORM, '/platform/me', (admin) =>
        setState({ status: 'platform', admin }),
      );
    } catch (err: unknown) {
      const factor = factorAsked(err);
      if (!factor) throw err;
      setState((before) => {
        // Asked from an organization, or from the choice: nothing has changed there yet.
        const from = before.status === 'ready' || before.status === 'choosing' ? before : null;
        if (!from) rememberOrg(PLATFORM);
        return {
          status: 'factor',
          setup: factor.setup,
          ...(from ? { back: () => setState(from) } : {}),
        };
      });
    }
  }, [open]);

  /** A step of the second factor, with the cookie of the login; without a login, back to it. */
  const factorStep = useCallback(
    async <T,>(step: 'setup' | 'activate' | 'verify', body: object): Promise<T> => {
      try {
        return await withCookieLock(() =>
          request<T>(`/auth/platform-factor/${step}`, { method: 'POST', body }),
        );
      } catch (err: unknown) {
        if (refused(err)) ended(err);
        // Set up meanwhile in another window: here its code is enough.
        else if (err instanceof ApiError && err.code === 'PLATFORM_FACTOR_ACTIVE') {
          setState((s) => (s.status === 'factor' ? { ...s, setup: false } : s));
        }
        throw err;
      }
    },
    [ended],
  );
  const setupFactor = useCallback(
    () => factorStep<{ secret: string; uri: string }>('setup', {}),
    [factorStep],
  );
  const activateFactor = useCallback(
    async (code: string) =>
      (await factorStep<{ recoveryCodes: string[] }>('activate', { code })).recoveryCodes,
    [factorStep],
  );
  const passFactor = useCallback(
    async (code: string) => {
      await factorStep('verify', { code });
      await enterPlatform();
    },
    [factorStep, enterPlatform],
  );

  const refreshMe = useCallback(async () => {
    const mine = epoch.current;
    const me = await api<Me>('/auth/me');
    if (epoch.current === mine) setState({ status: 'ready', me });
  }, [api]);

  /** The first of these the server accepts; without an answer, waits for the person to try again. */
  const resume = useCallback(
    async (targets: string[]) => {
      setState({ status: 'loading' });
      for (const org of targets) {
        try {
          await (org === PLATFORM ? enterPlatform() : enter(org));
          if (requestedOrg.current === org) requestedOrg.current = null;
          return;
        } catch (err: unknown) {
          if (superseded(err)) return;
          if (unavailable(err)) {
            setState({ status: 'unreachable', retry: () => void resume(targets) });
            return;
          }
        }
      }
      forget();
    },
    [enter, enterPlatform, forget],
  );

  /** After a login or an accepted invitation: straight in, or the choice of the organization. */
  const opened = useCallback(
    async (session: Opened) => {
      const { organizations, platform } = session;
      const requested = requestedOrg.current;
      requestedOrg.current = null;
      // Whoever was logged in in this window leaves.
      drop();
      userId.current = session.userId ?? null;
      const go = async (org: string) => {
        try {
          await (org === PLATFORM ? enterPlatform() : enter(org));
        } catch (err: unknown) {
          if (superseded(err)) return;
          // The code is already used: only the opening is tried again.
          if (unavailable(err)) {
            setState({ status: 'unreachable', retry: () => void resume([org]) });
            return;
          }
          setState({ status: 'anonymous' });
          throw err;
        }
      };
      if (requested && organizations.some((o) => o.orgId === requested)) {
        await go(requested);
      } else if (organizations.length === 0 && platform) {
        await go(PLATFORM);
      } else if (organizations.length === 0) {
        setState({
          status: 'anonymous',
          notice: 'Il tuo account non è attivo in nessuna azienda: contatta un amministratore.',
        });
      } else if (organizations.length === 1 && !platform) {
        await go(organizations[0].orgId);
      } else {
        setState({ status: 'choosing', organizations, platform });
      }
    },
    [drop, enter, enterPlatform, resume],
  );

  const telegramLogin = useCallback(
    async (initData: string) =>
      opened(
        await withCookieLock(() =>
          request<Opened>('/auth/telegram-webapp', { method: 'POST', body: { initData } }),
        ),
      ),
    [opened],
  );

  const openFromTelegram = useCallback(
    async (initData: string) => {
      setState({ status: 'loading' });
      try {
        await telegramLogin(initData);
      } catch (err: unknown) {
        setState(
          unavailable(err)
            ? { status: 'unreachable', retry: () => void openFromTelegram(initData) }
            : {
                status: 'anonymous',
                notice:
                  'Questo account Telegram non è ancora collegato a SinfonIA: scrivi /accedi al bot.',
              },
        );
      }
    },
    [telegramLogin],
  );

  // After a reload: resume the last organization if the refresh cookie is still valid.
  useEffect(() => {
    // Once per page, also under React's development double effects.
    if (started.current) return;
    started.current = true;
    // Telegram Mini App: a new opening logs in again, whatever was remembered.
    const initData = window.location.pathname.startsWith('/app/tg') ? telegramInitData() : null;
    if (initData) {
      void openFromTelegram(initData);
      return;
    }
    // Refused, or no login yet: as without the link, and remembered for the login that follows.
    requestedOrg.current = takeRequestedOrg();
    const targets = [requestedOrg.current, lastOrg()].filter((org) => org !== null);
    if (targets.length > 0) void resume([...new Set(targets)]);
    else setState({ status: 'anonymous' });
  }, [openFromTelegram, resume]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const startLogin = useCallback(
    (email: string) =>
      request<{ challengeId: string; devCode?: string; demoCode?: string }>('/auth/login/start', {
        method: 'POST',
        body: { email },
      }),
    [],
  );

  const leavePlatform = useCallback(async () => {
    if (state.status !== 'platform') return;
    const { organizations } = state.admin;
    if (organizations.length === 1) {
      await enter(organizations[0].orgId);
    } else {
      setState({ status: 'choosing', organizations, platform: true });
    }
  }, [state, enter]);

  const verifyLogin = useCallback(
    async (challengeId: string, code: string) =>
      opened(
        await withCookieLock(() =>
          request<Opened>('/auth/login/verify', {
            method: 'POST',
            body: { challengeId, code },
          }),
        ),
      ),
    [opened],
  );

  const startInvitation = useCallback(
    (inviteToken: string) =>
      request<{ challengeId: string; devCode?: string }>('/auth/invitations/start', {
        method: 'POST',
        body: { token: inviteToken },
      }),
    [],
  );

  const acceptInvitation = useCallback(
    async (inviteToken: string, challengeId: string, code: string) => {
      await opened(
        await withCookieLock(() =>
          request<Opened>('/auth/invitations/accept', {
            method: 'POST',
            body: { token: inviteToken, challengeId, code },
          }),
        ),
      );
    },
    [opened],
  );

  const logout = useCallback(async () => {
    try {
      await withCookieLock(() => request('/auth/logout', { method: 'POST', body: {} }));
    } catch (err: unknown) {
      // The cookie is still there: on a shared computer the next person would be let in.
      if (!refused(err)) {
        throw new ApiError(
          0,
          'LOGOUT_FAILED',
          'Non sei ancora uscito: il servizio non risponde. Controlla la connessione e riprova.',
        );
      }
    }
    forget();
  }, [forget]);

  const logoutEverywhere = useCallback(async () => {
    await api('/auth/logout-all', { method: 'POST', body: {} });
    forget('Sei uscito da tutti i dispositivi.');
  }, [api, forget]);

  const value = useMemo<Session>(
    () => ({
      state,
      startLogin,
      verifyLogin,
      startInvitation,
      acceptInvitation,
      telegramLogin,
      enter,
      enterPlatform,
      setupFactor,
      activateFactor,
      passFactor,
      leavePlatform,
      refreshMe,
      logout,
      logoutEverywhere,
      api,
      download,
    }),
    [
      state,
      startLogin,
      verifyLogin,
      startInvitation,
      acceptInvitation,
      telegramLogin,
      enter,
      enterPlatform,
      setupFactor,
      activateFactor,
      passFactor,
      leavePlatform,
      refreshMe,
      logout,
      logoutEverywhere,
      api,
      download,
    ],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession outside SessionProvider');
  return session;
}
