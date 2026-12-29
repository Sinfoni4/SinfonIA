/**
 * Consolidamento V2: another person logging in in the same browser never lends their access to the
 * windows already open, a missing connection is not a logout, a failed logout says so, and no
 * request waits forever.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, describeError, request } from '../api/client';
import { App } from '../App';

import { SessionProvider, useSession } from './session';

const orgA = { orgId: 'a0000000-0000-4000-8000-000000000001', name: 'Alfa', role: 'ADMIN' };
const orgB = { orgId: 'b0000000-0000-4000-8000-000000000002', name: 'Beta', role: 'MEMBER' };
const LAST = 'sinfonia.lastOrganization';

type Answer = { status: number; body?: unknown } | 'offline';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });
const fail = (status: number, code = 'X'): Answer => ({
  status,
  body: { success: false, error: { code, message: 'x' } },
});
/** An access token like the server's: whose it is can be read from it. */
const tokenOf = (sub: string, n = 0) => `h.${btoa(JSON.stringify({ sub, n }))}.s`;
const grant = (sub: string, expiresIn = 600) => ok({ accessToken: tokenOf(sub), expiresIn });
const me = (current = orgA) =>
  ok({
    userId: 'anna',
    email: 'anna@cooperativa.it',
    organizations: [orgA, orgB],
    current: { orgId: current.orgId, role: current.role },
  });

type Sent = { route: string; org?: string; auth?: string };
let routes: Record<string, (sent: Sent) => Answer>;
let sent: Sent[];
let session: ReturnType<typeof useSession>;

function Probe() {
  session = useSession();
  return null;
}

function show(path = '/app/') {
  window.history.pushState({}, '', path);
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <BrowserRouter basename="/app">
        <SessionProvider>
          <Probe />
          <App />
        </SessionProvider>
      </BrowserRouter>
    </QueryClientProvider>,
  );
}

const ready = () => waitFor(() => expect(session.state.status).toBe('ready'));

beforeEach(() => {
  localStorage.setItem(LAST, orgA.orgId);
  sent = [];
  routes = { 'POST /auth/token': () => grant('anna'), 'GET /auth/me': () => me() };
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init: RequestInit = {}) => {
      const body =
        typeof init.body === 'string' ? (JSON.parse(init.body) as { orgId?: string }) : {};
      const call: Sent = {
        route: `${init.method ?? 'GET'} ${path}`,
        org: body.orgId,
        auth: (init.headers as Record<string, string>).authorization,
      };
      sent.push(call);
      const answer = routes[call.route]?.(call) ?? fail(404);
      if (answer === 'offline') return Promise.reject(new TypeError('Failed to fetch'));
      return Promise.resolve(
        new Response(answer.status === 204 ? null : JSON.stringify(answer.body), {
          status: answer.status,
        }),
      );
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('session of the dashboard after the audit (V2)', () => {
  it('leaves when another person logged in in this browser, and never acts as them', async () => {
    show();
    await ready();
    routes['POST /auth/token'] = () => grant('bruno');
    routes['POST /prova'] = (call) => (call.auth?.includes(tokenOf('bruno')) ? ok({}) : fail(401));
    await act(() => session.api('/prova', { method: 'POST', body: {} }).catch(() => undefined));
    expect(sent.filter((c) => c.route === 'POST /prova')).toHaveLength(1);
    expect(await screen.findByText(/è entrata un’altra persona/)).toBeTruthy();
    // The other window goes on with its own organization after a reload.
    expect(localStorage.getItem(LAST)).toBe(orgA.orgId);
  });

  it('stays open without a connection, and goes on when it is back', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    routes['POST /auth/token'] = () => grant('anna', 90);
    show();
    await ready();
    routes['POST /auth/token'] = () => 'offline';
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    expect(sent.filter((c) => c.route === 'POST /auth/token')).toHaveLength(2);
    expect(session.state.status).toBe('ready');

    // The next call finds the token expired and renews it.
    let expired = true;
    routes['POST /auth/token'] = () => {
      expired = false;
      return grant('anna');
    };
    routes['GET /prova'] = () => (expired ? fail(401) : ok('fatto'));
    await expect(session.api('/prova')).resolves.toBe('fatto');
  });

  it('a reload without a connection waits and tries again, without a new login', async () => {
    routes['POST /auth/token'] = () => 'offline';
    show();
    expect(await screen.findByRole('heading', { name: 'Servizio non raggiungibile' })).toBeTruthy();
    expect(localStorage.getItem(LAST)).toBe(orgA.orgId);
    routes['POST /auth/token'] = () => grant('anna');
    await userEvent.click(screen.getByRole('button', { name: 'Riprova' }));
    await ready();
  });

  it('a session refused by the server still goes back to the login', async () => {
    routes['POST /auth/token'] = () => fail(401);
    show();
    expect(await screen.findByLabelText('Email')).toBeTruthy();
    expect(localStorage.getItem(LAST)).toBeNull();
  });

  it('a change of organization that fails half-way keeps working in the first one', async () => {
    show();
    await ready();
    routes['POST /auth/token'] = (call) =>
      ok({ accessToken: tokenOf('anna', call.org === orgB.orgId ? 2 : 1), expiresIn: 600 });
    routes['GET /auth/me'] = () => 'offline';
    await act(async () => {
      await expect(session.enter(orgB.orgId)).rejects.toBeInstanceOf(ApiError);
    });
    routes['POST /prova'] = () => ok({});
    await session.api('/prova', { method: 'POST', body: {} });
    // What is written while «Alfa» is on the screen never goes to «Beta».
    expect(sent.at(-1)?.auth).toBe(`Bearer ${tokenOf('anna')}`);
    expect(localStorage.getItem(LAST)).toBe(orgA.orgId);
  });

  it('says that the logout did not work, instead of pretending', async () => {
    routes['POST /auth/logout'] = () => 'offline';
    show('/app/profilo');
    const button = await screen.findByRole('button', { name: 'Esci da questo dispositivo' });
    await userEvent.click(button);
    expect(await screen.findByText(/Non sei ancora uscito/)).toBeTruthy();
    expect(session.state.status).toBe('ready');
    routes['POST /auth/logout'] = () => ({ status: 204 });
    await userEvent.click(button);
    expect(await screen.findByLabelText('Email')).toBeTruthy();
  });

  it('the Mini App tells a missing connection from an account not linked', async () => {
    routes['POST /auth/telegram-webapp'] = () => 'offline';
    show('/app/tg#tgWebAppData=firma');
    expect(await screen.findByText(/Controlla la connessione/)).toBeTruthy();
    routes['POST /auth/telegram-webapp'] = () => fail(401);
    await userEvent.click(screen.getByRole('button', { name: 'Riprova' }));
    expect(await screen.findByText(/non è ancora collegato/)).toBeTruthy();
  });

  it('gives up on an answer that never comes, and tells how to go on', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_path: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
          }),
      ),
    );
    const err = await Promise.race([
      request('/prova', { method: 'POST', body: {}, timeoutMs: 20 }).catch((e: unknown) => e),
      new Promise((resolve) => setTimeout(() => resolve('mai'), 1000)),
    ]);
    expect(err).toMatchObject({ status: 0, code: 'TIMEOUT' });
    expect(describeError(err)).toContain('controlla se');
  });
});
