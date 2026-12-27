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
 * - leaving or switching organization empties every cached answer.
 */

export type SessionState =
  | { status: 'loading' }
  | { status: 'anonymous'; notice?: string }
  | { status: 'choosing'; organizations: Organization[]; platform?: boolean }
  | { status: 'ready'; me: Me }
  | { status: 'platform'; admin: PlatformAdmin };

type TokenGrant = { accessToken: string; expiresIn: number };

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
  /** From the console back to the administrator's own organizations. */
  leavePlatform: () => Promise<void>;
  /** Reads again who is logged in (e.g. after the organization changed its name). */
  refreshMe: () => Promise<void>;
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

export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<SessionState>({ status: 'loading' });
  const token = useRef<string | null>(null);
  const orgId = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // One renewal at a time: two in parallel would present the same refresh token twice, which the
  // backend treats as a stolen token and answers by revoking the whole session. The other windows
  // of the browser wait too (withCookieLock).
  const renewing = useRef<{ org: string; run: Promise<string> } | null>(null);
  const started = useRef(false);
  const requestedOrg = useRef<string | null>(null);

  const forget = useCallback(
    (notice?: string) => {
      if (timer.current) clearTimeout(timer.current);
      token.current = null;
      orgId.current = null;
      rememberOrg(null);
      queryClient.clear();
      setState(notice ? { status: 'anonymous', notice } : { status: 'anonymous' });
    },
    [queryClient],
  );

  /**
   * A new access token for an organization, or for the console (`PLATFORM`), with the refresh
   * cookie; schedules the next one.
   */
  const renew = useCallback(
    (org: string): Promise<string> => {
      // Shared only for the same organization: a change of organization needs its own token.
      if (renewing.current?.org === org) return renewing.current.run;
      const run = (async () => {
        const grant = await withCookieLock(() =>
          org === PLATFORM
            ? request<TokenGrant>('/auth/platform-token', { method: 'POST', body: {} })
            : request<TokenGrant>('/auth/token', { method: 'POST', body: { orgId: org } }),
        );
        token.current = grant.accessToken;
        orgId.current = org;
        if (timer.current) clearTimeout(timer.current);
        const delay = Math.max(30, grant.expiresIn - 60) * 1000;
        timer.current = setTimeout(() => {
          renew(org).catch(() => forget('La sessione è scaduta: accedi di nuovo.'));
        }, delay);
        return grant.accessToken;
      })();
      const mine = { org, run };
      renewing.current = mine;
      return run.finally(() => {
        if (renewing.current === mine) renewing.current = null;
      });
    },
    [forget],
  );

  /** Runs a call with the access token; after a 401, renews once and retries, else logs out. */
  const withRenewal = useCallback(
    async <R,>(call: (accessToken: string | undefined) => Promise<R>): Promise<R> => {
      try {
        return await call(token.current ?? undefined);
      } catch (err: unknown) {
        if (!(err instanceof ApiError) || err.status !== 401 || !orgId.current) throw err;
        try {
          return await call(await renew(orgId.current));
        } catch (retryErr: unknown) {
          if (retryErr instanceof ApiError && retryErr.status === 401) {
            forget(
              retryErr.code === 'PLATFORM_REAUTH'
                ? 'Per la console serve un accesso recente: entra di nuovo con il codice.'
                : 'La sessione è terminata: accedi di nuovo.',
            );
          }
          throw retryErr;
        }
      }
    },
    [renew, forget],
  );

  const api = useCallback(
    <T,>(path: string, options: Omit<RequestOptions, 'token'> = {}) =>
      withRenewal((accessToken) => request<T>(path, { ...options, token: accessToken })),
    [withRenewal],
  );

  const download = useCallback(
    (path: string) =>
      withRenewal(async (accessToken) => {
        const response = await send(path, { token: accessToken });
        const disposition = response.headers.get('content-disposition') ?? '';
        const fileName = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'allegato';
        return { blob: await response.blob(), fileName };
      }),
    [withRenewal],
  );

  const enter = useCallback(
    async (org: string) => {
      queryClient.clear();
      await renew(org);
      rememberOrg(org);
      const me = await request<Me>('/auth/me', { token: token.current ?? undefined });
      setState({ status: 'ready', me });
    },
    [queryClient, renew],
  );

  const enterPlatform = useCallback(async () => {
    queryClient.clear();
    await renew(PLATFORM);
    rememberOrg(PLATFORM);
    const admin = await request<PlatformAdmin>('/platform/me', {
      token: token.current ?? undefined,
    });
    setState({ status: 'platform', admin });
  }, [queryClient, renew]);

  const refreshMe = useCallback(async () => {
    setState({ status: 'ready', me: await api<Me>('/auth/me') });
  }, [api]);

  // After a reload: resume the last organization if the refresh cookie is still valid.
  useEffect(() => {
    // Once per page, also under React's development double effects.
    if (started.current) return;
    started.current = true;
    // Telegram Mini App: a new opening logs in again, whatever was remembered.
    const initData = window.location.pathname.startsWith('/app/tg') ? telegramInitData() : null;
    if (initData) {
      withCookieLock(() =>
        request<{ organizations: Organization[]; platform?: boolean }>('/auth/telegram-webapp', {
          method: 'POST',
          body: { initData },
        }),
      )
        .then((session) => openedRef.current(session))
        .catch(() =>
          setState({
            status: 'anonymous',
            notice:
              'Questo account Telegram non è ancora collegato a SinfonIA: scrivi /accedi al bot.',
          }),
        );
      return;
    }
    const last = lastOrg();
    const resume = () => {
      if (!last) {
        setState({ status: 'anonymous' });
        return;
      }
      (last === PLATFORM ? enterPlatform() : enter(last)).catch(() => forget());
    };
    const requested = takeRequestedOrg();
    if (!requested) {
      resume();
      return;
    }
    // Refused, or no login yet: as without the link, and remembered for the login that follows.
    requestedOrg.current = requested;
    enter(requested).then(() => {
      requestedOrg.current = null;
    }, resume);
  }, [enter, enterPlatform, forget]);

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

  /** After a login or an accepted invitation: straight in, or the choice of the organization. */
  const opened = useCallback(
    async (session: { organizations: Organization[]; platform?: boolean }) => {
      const { organizations, platform } = session;
      const requested = requestedOrg.current;
      requestedOrg.current = null;
      if (requested && organizations.some((o) => o.orgId === requested)) {
        await enter(requested);
      } else if (organizations.length === 0 && platform) {
        await enterPlatform();
      } else if (organizations.length === 0) {
        setState({
          status: 'anonymous',
          notice: 'Il tuo account non è attivo in nessuna azienda: contatta un amministratore.',
        });
      } else if (organizations.length === 1 && !platform) {
        await enter(organizations[0].orgId);
      } else {
        setState({ status: 'choosing', organizations, platform });
      }
    },
    [enter, enterPlatform],
  );

  // The startup effect runs before `opened` exists: it calls the latest one through a ref.
  const openedRef = useRef(opened);
  openedRef.current = opened;

  const telegramLogin = useCallback(
    async (initData: string) =>
      opened(
        await withCookieLock(() =>
          request<{ organizations: Organization[]; platform?: boolean }>('/auth/telegram-webapp', {
            method: 'POST',
            body: { initData },
          }),
        ),
      ),
    [opened],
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
          request<{ organizations: Organization[]; platform?: boolean }>('/auth/login/verify', {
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
      // Whoever was logged in in this browser leaves: the new session is the invited person's.
      if (timer.current) clearTimeout(timer.current);
      token.current = null;
      orgId.current = null;
      queryClient.clear();
      await opened(
        await withCookieLock(() =>
          request<{ organizations: Organization[]; platform?: boolean }>(
            '/auth/invitations/accept',
            {
              method: 'POST',
              body: { token: inviteToken, challengeId, code },
            },
          ),
        ),
      );
    },
    [opened, queryClient],
  );

  const logout = useCallback(async () => {
    await withCookieLock(() => request('/auth/logout', { method: 'POST', body: {} })).catch(
      () => undefined,
    );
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
