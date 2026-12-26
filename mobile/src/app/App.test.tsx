/**
 * M8: accesso, scelta e cambio dell'organizzazione, rinnovo, assenza di rete e uscita, con un
 * server simulato che ruota il token di rinnovo come quello vero.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';

import { LAST_ORG, SessionProvider, tokenOwner } from '@/session/session';

const ALFA = { orgId: 'org-a', name: 'Azienda Alfa (dato di prova)', role: 'ADMIN' };
const BETA = { orgId: 'org-b', name: 'Azienda Beta (dato di prova)', role: 'MEMBER' };
const SUMMARY = {
  documents: { confirmed: 0, expected: 0, percent: null },
  practices: [],
  requests: [],
  toConfirm: [],
  deadlines: [
    { id: 'd', title: 'x', category: 'OTHER', dueDate: '2027-01-01', daysLeft: 0 },
  ] as unknown[],
  feed: [],
};

type Call = { path: string; org?: string; auth?: string; client?: string };

/** Il server: una sessione, un cookie, un token di rinnovo che vale una volta sola. */
class FakeServer {
  organizations = [ALFA];
  person = 'u-1';
  platform = false;
  offline = false;
  calls: Call[] = [];
  /** Il cookie del browser e quello che il server si aspetta. */
  cookie = 0;
  valid = 0;
  revoked = true;
  /** I token di accesso ancora buoni, con la loro organizzazione. */
  tokens = new Map<string, string>();
  override: Record<string, () => { status: number; data?: unknown }> = {};

  token(org: string) {
    const claims = btoa(JSON.stringify({ sub: this.person, tid: org, n: ++this.valid }));
    const token = `h.${claims}.s`;
    this.tokens.set(token, org);
    this.cookie = this.valid;
    return token;
  }

  answer(path: string, body: Record<string, string>, auth?: string) {
    if (this.override[path]) return this.override[path]();
    switch (path) {
      case '/auth/login/start':
        return { status: 202, data: { challengeId: 'c-1' } };
      case '/auth/login/verify':
        if (body.code !== '123456') return { status: 401 };
        this.revoked = false;
        this.cookie = this.valid;
        return {
          status: 200,
          data: {
            userId: this.person,
            organizations: this.organizations,
            platform: this.platform,
          },
        };
      case '/auth/logout':
        this.revoked = true;
        this.tokens.clear();
        return { status: 204 };
    }
    const org = this.tokens.get(auth ?? '');
    if (!org || this.revoked) return { status: 401 };
    if (path === '/auth/me') {
      return {
        status: 200,
        data: {
          userId: this.person,
          email: 'mario@example.test',
          organizations: this.organizations,
          current: { orgId: org, role: 'ADMIN' },
        },
      };
    }
    if (path === '/miniapp/summary') return { status: 200, data: SUMMARY };
    if (path === '/organization/logo') return { status: 200, data: null };
    return { status: 404 };
  }

  fetch = async (path: string, init: RequestInit = {}) => {
    const headers = init.headers as Record<string, string>;
    const body = JSON.parse((init.body as string | undefined) ?? '{}') as Record<string, string>;
    const auth = headers.authorization?.replace('Bearer ', '');
    this.calls.push({ path, org: body.orgId, auth, client: headers['x-sinfonia-client'] });
    if (this.offline) throw new TypeError('Failed to fetch');
    // Il cookie parte con la richiesta; la risposta arriva dopo.
    const sent = this.cookie;
    await new Promise((resolve) => setTimeout(resolve, 5));
    let result: { status: number; data?: unknown };
    if (path === '/auth/token' && !this.override[path]) {
      if (sent !== this.valid) this.revoked = true;
      const known = this.organizations.some((o) => o.orgId === body.orgId);
      result =
        this.revoked || !known
          ? { status: 401 }
          : { status: 200, data: { accessToken: this.token(body.orgId), expiresIn: 600 } };
    } else {
      result = this.answer(path, body, auth);
    }
    if (result.status === 204) return new Response(null, { status: 204 });
    const good = result.status < 400;
    return new Response(
      JSON.stringify(
        good
          ? { success: true, data: result.data }
          : { success: false, error: { code: 'X', message: 'x' } },
      ),
      { status: result.status },
    );
  };
}

let server: FakeServer;
beforeEach(() => {
  localStorage.clear();
  server = new FakeServer();
  vi.stubGlobal('fetch', vi.fn(server.fetch));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function open(path = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <App />
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}
/** Come se la persona fosse già entrata su questo telefono. */
function remembered(org = 'org-a') {
  server.revoked = false;
  localStorage.setItem(LAST_ORG, org);
}
async function login(code = '123456') {
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Email'), 'mario@example.test');
  await user.click(screen.getByRole('button', { name: 'Ricevi il codice' }));
  await user.type(await screen.findByLabelText('Codice'), code);
  await user.click(screen.getByRole('button', { name: 'Entra' }));
  return user;
}

describe('accesso dal telefono (M8)', () => {
  it('entra con email e codice e mostra la Home con i dati veri', async () => {
    open();
    await login();
    expect(await screen.findByRole('heading', { name: ALFA.name })).toBeInTheDocument();
    expect(await screen.findByText('1 scadenza oggi')).toBeInTheDocument();
    // Nel telefono resta solo l'ultima organizzazione.
    expect({ ...localStorage }).toEqual({ [LAST_ORG]: 'org-a' });
    expect(sessionStorage).toHaveLength(0);
    expect(server.calls.every((c) => c.client === 'mobile')).toBe(true);
  });

  it('un codice sbagliato lo dice e lascia riprovare', async () => {
    open();
    const user = await login('000000');
    expect(await screen.findByRole('alert')).toHaveTextContent('Codice non valido o scaduto.');
    await user.clear(screen.getByLabelText('Codice'));
    await user.type(screen.getByLabelText('Codice'), '123456');
    await user.click(screen.getByRole('button', { name: 'Entra' }));
    expect(await screen.findByRole('heading', { name: ALFA.name })).toBeInTheDocument();
  });

  it('chi non lavora in nessuna azienda non entra, e sa perché', async () => {
    server.organizations = [];
    open();
    await login();
    expect(await screen.findByRole('status')).toHaveTextContent('non è attivo in nessuna azienda');
  });

  it('chi gestisce solo la piattaforma viene mandato alla dashboard', async () => {
    server.organizations = [];
    server.platform = true;
    open();
    await login();
    expect(await screen.findByRole('status')).toHaveTextContent('usa la dashboard');
  });

  it('con più organizzazioni sceglie, poi cambia: i dati della prima si dimenticano', async () => {
    server.organizations = [ALFA, BETA];
    const client = open();
    const user = await login();
    await user.click(await screen.findByRole('button', { name: /Azienda Alfa/ }));
    await screen.findByText('1 scadenza oggi');
    await user.click(screen.getByRole('button', { name: /cambia o esci/ }));
    expect(await screen.findByRole('button', { name: /Azienda Alfa/ })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /Azienda Beta/ }));
    expect(await screen.findByRole('heading', { name: BETA.name })).toBeInTheDocument();
    const orgs = client.getQueryCache().getAll();
    expect(orgs.length).toBeGreaterThan(0);
    expect(orgs.every((q) => q.queryKey[0] === 'org-b')).toBe(true);
    expect(localStorage.getItem(LAST_ORG)).toBe('org-b');
  });

  it('esce: la sessione si chiude sul server e si torna all’accesso', async () => {
    remembered();
    open('/account');
    await userEvent.click(await screen.findByRole('button', { name: 'Esci' }));
    expect(await screen.findByLabelText('Email')).toBeInTheDocument();
    expect(server.revoked).toBe(true);
    expect(localStorage).toHaveLength(0);
  });

  it('senza rete non finge l’uscita', async () => {
    remembered();
    open('/account');
    const exit = await screen.findByRole('button', { name: 'Esci' });
    server.offline = true;
    await userEvent.click(exit);
    expect(await screen.findByRole('alert')).toHaveTextContent('Non sei ancora uscito.');
    expect(server.revoked).toBe(false);
  });
});

describe('la sessione che continua (M8)', () => {
  it('alla riapertura riprende l’ultima organizzazione', async () => {
    remembered();
    open();
    expect(await screen.findByRole('heading', { name: ALFA.name })).toBeInTheDocument();
  });

  it('riaperta senza rete non esce, e riprende quando la rete torna', async () => {
    remembered();
    server.offline = true;
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent('Non serve accedere di nuovo');
    server.offline = false;
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(await screen.findByRole('heading', { name: ALFA.name })).toBeInTheDocument();
  });

  it('un token scaduto si rinnova da solo, anche con due chiamate insieme', async () => {
    remembered();
    const client = open();
    await screen.findByText('1 scadenza oggi');
    server.tokens.clear();
    await act(() => client.refetchQueries());
    expect(server.revoked).toBe(false);
    expect(server.calls.filter((c) => c.path === '/auth/token')).toHaveLength(2);
    expect(screen.getByText('1 scadenza oggi')).toBeInTheDocument();
  });

  it('una sessione chiusa altrove riporta all’accesso', async () => {
    remembered();
    const client = open();
    await screen.findByText('1 scadenza oggi');
    server.revoked = true;
    await act(() => client.refetchQueries());
    expect(await screen.findByText(/sessione è terminata/)).toBeInTheDocument();
  });

  it('se nel browser è entrata un’altra persona, non lavora a suo nome', async () => {
    remembered();
    const client = open();
    await screen.findByText('1 scadenza oggi');
    server.person = 'u-2';
    server.tokens.clear();
    await act(() => client.refetchQueries());
    expect(await screen.findByText(/entrata un’altra persona/)).toBeInTheDocument();
  });

  it('due finestre che rinnovano insieme non chiudono la sessione', async () => {
    remembered();
    open();
    open();
    await waitFor(() => expect(screen.getAllByText('1 scadenza oggi')).toHaveLength(2));
    expect(server.revoked).toBe(false);
  });

  it('un errore dei promemoria non nasconde la Home', async () => {
    remembered();
    server.override['/miniapp/summary'] = () => ({ status: 403 });
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent('Non hai il permesso');
    expect(screen.getByRole('heading', { name: ALFA.name })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Riprova' })).toBeInTheDocument();
  });

  it('un token illeggibile non ferma nulla', () => {
    expect(tokenOwner('non-un-token')).toBeNull();
  });
});
