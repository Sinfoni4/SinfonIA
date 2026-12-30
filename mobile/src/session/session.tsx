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

import { withCookieLock } from './cookie-lock';

import {
  ApiError,
  request,
  requestFile,
  type Me,
  type Organization,
  type RequestOptions,
} from '@/api/http';

/**
 * La sessione sul telefono, la stessa della dashboard (docs/mobile/PIANO.md, scelta 3a):
 * - il token di accesso (10 minuti) sta solo in memoria e si rinnova prima della scadenza;
 * - il token di rinnovo è un cookie che la pagina non può leggere;
 * - sul telefono resta solo l'identificativo dell'ultima organizzazione, per riprendere;
 * - senza rete non si esce: si aspetta e si riprova;
 * - uscendo o cambiando organizzazione si svuotano tutte le risposte già lette.
 */
export type SessionState =
  | { status: 'loading' }
  | { status: 'anonymous'; notice?: string }
  /** L'accesso c'è, ma il server non risponde. */
  | { status: 'unreachable'; orgId: string }
  | { status: 'choosing'; organizations: Organization[] }
  | { status: 'ready'; me: Me };

type TokenGrant = { accessToken: string; expiresIn: number };
type Opened = { userId: string; organizations: Organization[]; platform?: boolean };
export type LoginStarted = { challengeId: string; devCode?: string; demoCode?: string };

type Session = {
  state: SessionState;
  startLogin: (email: string) => Promise<LoginStarted>;
  verifyLogin: (challengeId: string, code: string) => Promise<void>;
  /** Entra in un'organizzazione, dopo l'accesso o per cambiarla. */
  enter: (orgId: string) => Promise<void>;
  logout: () => Promise<void>;
  /** Una chiamata come persona entrata, che rinnova il token quando serve. */
  api: <T>(path: string, options?: Omit<RequestOptions, 'token'>) => Promise<T>;
  /** Un file del server, con le stesse regole. */
  download: (path: string) => Promise<Blob>;
};

const SessionContext = createContext<Session | null>(null);

/** Diverso da quello della dashboard, che può ricordare la console della piattaforma. */
export const LAST_ORG = 'sinfonia.mobile.lastOrganization';

const EXPIRED = 'La sessione è terminata: accedi di nuovo.';

// La memoria del browser può mancare (finestre private): si lavora anche senza.
function rememberOrg(orgId: string | null) {
  try {
    if (orgId) localStorage.setItem(LAST_ORG, orgId);
    else localStorage.removeItem(LAST_ORG);
  } catch {
    /* non disponibile */
  }
}

function lastOrg(): string | null {
  try {
    return localStorage.getItem(LAST_ORG);
  } catch {
    return null;
  }
}

/** Di chi è un token: solo per accorgersi se nel browser è entrata un'altra persona. */
export function tokenOwner(token: string): string | null {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(payload)) as { sub?: unknown };
    return typeof claims.sub === 'string' ? claims.sub : null;
  } catch {
    return null;
  }
}

const refused = (err: unknown) => err instanceof ApiError && err.status === 401;
/** Il server rifiuta ciò che l'app offriva: un modulo spento o un permesso tolto nel frattempo. */
const takenAway = (err: unknown) =>
  err instanceof ApiError &&
  err.status === 403 &&
  (['FEATURE_DISABLED', 'FORBIDDEN'].includes(err.code) || err.code.endsWith('_FEATURE_OFF'));

/** Tornando nell'app dopo questo tempo si rilegge che cosa è acceso per l'organizzazione. */
const ME_FRESH_MS = 10 * 60_000;

export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<SessionState>({ status: 'loading' });
  const token = useRef<string | null>(null);
  const orgId = useRef<string | null>(null);
  const userId = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const renewing = useRef<{ org: string; run: Promise<string> } | null>(null);
  // Cresce a ogni uscita o cambio: una risposta arrivata dopo non riapre ciò che si è chiuso.
  const epoch = useRef(0);
  const started = useRef(false);
  const meReadAt = useRef(0);
  const rereading = useRef(false);

  const drop = useCallback(() => {
    epoch.current += 1;
    if (timer.current) clearTimeout(timer.current);
    token.current = null;
    orgId.current = null;
    renewing.current = null;
    queryClient.clear();
  }, [queryClient]);

  const forget = useCallback(
    (notice?: string) => {
      drop();
      userId.current = null;
      rememberOrg(null);
      setState(notice ? { status: 'anonymous', notice } : { status: 'anonymous' });
    },
    [drop],
  );

  const renew = useCallback(
    (org: string): Promise<string> => {
      if (renewing.current?.org === org) return renewing.current.run;
      const mine = epoch.current;
      const run = (async () => {
        const grant = await withCookieLock(() =>
          request<TokenGrant>('/auth/token', { method: 'POST', body: { orgId: org } }),
        );
        if (epoch.current !== mine) throw new ApiError(0, 'SUPERSEDED', 'Sessione cambiata');
        const owner = tokenOwner(grant.accessToken);
        if (userId.current && owner && owner !== userId.current) {
          forget('In questo browser è entrata un’altra persona: accedi di nuovo.');
          throw new ApiError(0, 'SUPERSEDED', 'Sessione cambiata');
        }
        userId.current ??= owner;
        token.current = grant.accessToken;
        orgId.current = org;
        if (timer.current) clearTimeout(timer.current);
        const delay = Math.max(30, grant.expiresIn - 60) * 1000;
        timer.current = setTimeout(() => {
          // Senza rete si resta: la prossima chiamata trova il token scaduto e ci riprova.
          renew(org).catch((err: unknown) => {
            if (refused(err)) forget(EXPIRED);
          });
        }, delay);
        return grant.accessToken;
      })();
      const entry = { org, run };
      renewing.current = entry;
      return run.finally(() => {
        if (renewing.current === entry) renewing.current = null;
      });
    },
    [forget],
  );

  // Chi è entrato e che cosa può usare, riletto senza uscire dalla pagina: l'amministratore può
  // aver acceso o spento qualcosa. Senza risposta resta ciò che si sapeva.
  const reread = useCallback(async () => {
    const mine = epoch.current;
    const org = orgId.current;
    if (!org || rereading.current) return;
    rereading.current = true;
    const read = (accessToken?: string) => request<Me>('/auth/me', { token: accessToken });
    try {
      // Dopo una lunga pausa il token è quasi sempre scaduto.
      const me = await read(token.current ?? undefined).catch(async (err: unknown) => {
        if (!refused(err) || epoch.current !== mine) throw err;
        return read(await renew(org));
      });
      if (epoch.current === mine) {
        meReadAt.current = Date.now();
        setState((now) => (now.status === 'ready' ? { status: 'ready', me } : now));
      }
    } catch {
      /* si riprova alla prossima occasione */
    } finally {
      rereading.current = false;
    }
  }, [renew]);

  useEffect(() => {
    const back = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - meReadAt.current > ME_FRESH_MS) void reread();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [reread]);

  const withToken = useCallback(
    async <T,>(run: (accessToken?: string) => Promise<T>): Promise<T> => {
      const mine = epoch.current;
      const org = orgId.current;
      try {
        return await run(token.current ?? undefined);
      } catch (err: unknown) {
        // Tolto mentre l'app era aperta: spariscono le voci che non servono più.
        if (takenAway(err)) void reread();
        if (!refused(err) || !org || epoch.current !== mine) throw err;
        try {
          return await run(await renew(org));
        } catch (retry: unknown) {
          if (refused(retry) && epoch.current === mine) forget(EXPIRED);
          throw retry;
        }
      }
    },
    [renew, forget, reread],
  );

  const api = useCallback(
    <T,>(path: string, options: Omit<RequestOptions, 'token'> = {}) =>
      withToken((accessToken) => request<T>(path, { ...options, token: accessToken })),
    [withToken],
  );
  const download = useCallback(
    (path: string) => withToken((accessToken) => requestFile(path, accessToken)),
    [withToken],
  );

  const enter = useCallback(
    async (org: string) => {
      drop();
      const mine = epoch.current;
      setState({ status: 'loading' });
      try {
        const accessToken = await renew(org);
        const me = await request<Me>('/auth/me', { token: accessToken });
        if (epoch.current !== mine) return;
        rememberOrg(org);
        meReadAt.current = Date.now();
        setState({ status: 'ready', me });
      } catch (err: unknown) {
        if (epoch.current !== mine) return;
        if (refused(err)) {
          forget(EXPIRED);
        } else {
          rememberOrg(org);
          setState({ status: 'unreachable', orgId: org });
        }
      }
    },
    [drop, renew, forget],
  );

  // Alla riapertura: si riprende dall'ultima organizzazione, se il cookie vale ancora.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const org = lastOrg();
    if (org) void enter(org);
    else setState({ status: 'anonymous' });
  }, [enter]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const startLogin = useCallback(
    (email: string) =>
      request<LoginStarted>('/auth/login/start', { method: 'POST', body: { email } }),
    [],
  );

  const verifyLogin = useCallback(
    async (challengeId: string, code: string) => {
      const opened = await withCookieLock(() =>
        request<Opened>('/auth/login/verify', { method: 'POST', body: { challengeId, code } }),
      );
      drop();
      userId.current = opened.userId;
      const { organizations } = opened;
      if (organizations.length === 1) {
        await enter(organizations[0].orgId);
      } else if (organizations.length > 1) {
        setState({ status: 'choosing', organizations });
      } else {
        forget(
          opened.platform
            ? 'Questo account gestisce la piattaforma: usa la dashboard dal computer.'
            : 'Il tuo account non è attivo in nessuna azienda: contatta un amministratore.',
        );
      }
    },
    [drop, enter, forget],
  );

  const logout = useCallback(async () => {
    // Se non riesce, la sessione è ancora aperta: chi chiama lo dice, invece di fingere l'uscita.
    await withCookieLock(() => request('/auth/logout', { method: 'POST', body: {} }));
    forget();
  }, [forget]);

  const value = useMemo<Session>(
    () => ({ state, startLogin, verifyLogin, enter, logout, api, download }),
    [state, startLogin, verifyLogin, enter, logout, api, download],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession fuori da SessionProvider');
  return session;
}

/** La persona entrata: solo dentro le pagine mostrate dopo l'accesso. */
export function useMe(): Me {
  const { state } = useSession();
  if (state.status !== 'ready') throw new Error('useMe senza una persona entrata');
  return state.me;
}
