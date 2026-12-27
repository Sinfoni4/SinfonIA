/**
 * FE1: login with the email code, choice of the organization, profile, session renewal and exit,
 * against a simulated API (the backend side is covered by tests/fe0.dashboard-backend.test.ts).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';
import { SessionProvider } from './session/session';

type Call = { method: string; path: string; body: unknown; headers: Record<string, string> };
type Handler = (call: Call) => { status: number; body?: unknown };

const orgA = {
  orgId: 'a0000000-0000-4000-8000-000000000001',
  name: 'Cooperativa Alfa',
  role: 'ADMIN',
};
const orgB = {
  orgId: 'b0000000-0000-4000-8000-000000000002',
  name: 'Consorzio Beta',
  role: 'MEMBER',
};

const ok = (data: unknown) => ({ status: 200, body: { success: true, data } });
const fail = (status: number) => ({
  status,
  body: { success: false, error: { code: 'X', message: 'x' } },
});

let calls: Call[];

/** A fake API: each route answers with its handler; unknown routes are 404. */
function api(routes: Record<string, Handler>) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      const call: Call = {
        method,
        path: input,
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
        headers: init.headers as Record<string, string>,
      };
      calls.push(call);
      const answer = routes[`${method} ${input}`]?.(call) ?? fail(404);
      return Promise.resolve(
        new Response(answer.status === 204 ? null : JSON.stringify(answer.body), {
          status: answer.status,
        }),
      );
    }),
  );
}

const me = (current = orgA, organizations = [orgA]) =>
  ok({
    userId: 'u-1',
    email: 'mario@cooperativa.it',
    organizations,
    current: { orgId: current.orgId, role: current.role },
  });

function renderApp() {
  window.history.pushState({}, '', '/app/');
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <BrowserRouter basename="/app">
        <SessionProvider>
          <App />
        </SessionProvider>
      </BrowserRouter>
    </QueryClientProvider>,
  );
}

async function login(code = '123456') {
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Email'), 'mario@cooperativa.it');
  await user.click(screen.getByRole('button', { name: 'Ricevi il codice di accesso' }));
  await user.type(await screen.findByLabelText('Codice'), code);
  await user.click(screen.getByRole('button', { name: 'Accedi' }));
  return user;
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('dashboard session (FE1)', () => {
  it('two windows renewing together do not lose the session (SinfonIA Mobile M8)', async () => {
    localStorage.setItem('sinfonia.lastOrganization', orgA.orgId);
    // Like the server: the refresh token changes at every use, an old one closes the session.
    let cookie = 0;
    let valid = 0;
    let revoked = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const sent = cookie;
        await new Promise((resolve) => setTimeout(resolve, 5));
        let answer: { status: number; body?: unknown } = fail(404);
        if (input === '/auth/me') answer = me();
        if (input === '/auth/token') {
          if (sent !== valid) revoked = true;
          else cookie = ++valid;
          answer = revoked ? fail(401) : ok({ accessToken: 'tok', expiresIn: 600 });
        }
        return new Response(JSON.stringify(answer.body), { status: answer.status });
      }),
    );
    renderApp();
    renderApp();
    await waitFor(() =>
      expect(screen.getAllByRole('heading', { name: 'Cooperativa Alfa' })).toHaveLength(2),
    );
    expect(revoked).toBe(false);
    expect(valid).toBe(2);
  });

  it('logs in with the email code and opens the only organization', async () => {
    api({
      'POST /auth/login/start': () => ok({ challengeId: 'c-1', devCode: '123456' }),
      'POST /auth/login/verify': () => ok({ userId: 'u-1', organizations: [orgA] }),
      'POST /auth/token': () => ok({ accessToken: 'tok-1', expiresIn: 600 }),
      'GET /auth/me': () => me(),
    });
    const { container } = renderApp();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Email'), 'mario@cooperativa.it');
    // The SinfonIA logo beside the name, on the background of squares turned by 45°.
    const heading = screen.getByRole('heading', { name: 'SinfonIA' });
    expect(heading.querySelector('img')?.getAttribute('src')).toMatch(/\/sinfonia-logo\.svg$/);
    expect(container.querySelector('main.auth--glyphs')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Ricevi il codice di accesso' }));
    // Development only: the code shown by the backend.
    expect(await screen.findByText('123456')).toBeTruthy();
    await user.type(screen.getByLabelText('Codice'), '123456');
    await user.click(screen.getByRole('button', { name: 'Accedi' }));

    expect(await screen.findByRole('heading', { name: 'Cooperativa Alfa' })).toBeTruthy();
    // The same logo beside the name at the top of the sidebar.
    expect(
      document.querySelector('[data-sidebar="sidebar"] img.sinfonia-logo')?.getAttribute('src'),
    ).toMatch(/\/sinfonia-logo\.svg$/);
    // The access token travels in memory and every call is marked as coming from the dashboard.
    const meCall = calls.find((c) => c.path === '/auth/me');
    expect(meCall?.headers.authorization).toBe('Bearer tok-1');
    expect(meCall?.headers['x-sinfonia-client']).toBe('web');
    expect(JSON.stringify(localStorage)).not.toContain('tok-1');
  });

  it('a demo account sees its code on screen, already filled in, and logs in', async () => {
    api({
      'POST /auth/login/start': () => ok({ challengeId: 'c-1', demoCode: '654321' }),
      'POST /auth/login/verify': () => ok({ userId: 'u-1', organizations: [orgA] }),
      'POST /auth/token': () => ok({ accessToken: 'tok-1', expiresIn: 600 }),
      'GET /auth/me': () => me(),
    });
    renderApp();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Email'), 'direttore.demo@sinfonia.test');
    await user.click(screen.getByRole('button', { name: 'Ricevi il codice di accesso' }));
    expect((await screen.findByRole('note')).textContent).toContain(
      'Utenza demo: nessuna email, il codice di accesso è 654321',
    );
    expect(screen.getByLabelText<HTMLInputElement>('Codice').value).toBe('654321');
    await user.click(screen.getByRole('button', { name: 'Accedi' }));
    expect(await screen.findByRole('heading', { name: 'Cooperativa Alfa' })).toBeTruthy();
    expect(calls.find((c) => c.path === '/auth/login/verify')?.body).toEqual({
      challengeId: 'c-1',
      code: '654321',
    });
  });

  it('asks which organization to use when there are several', async () => {
    api({
      'POST /auth/login/start': () => ok({ challengeId: 'c-1' }),
      'POST /auth/login/verify': () => ok({ userId: 'u-1', organizations: [orgA, orgB] }),
      'POST /auth/token': () => ok({ accessToken: 'tok-b', expiresIn: 600 }),
      'GET /auth/me': () => me(orgB, [orgA, orgB]),
    });
    renderApp();
    const user = await login();
    await user.click(await screen.findByRole('button', { name: /Consorzio Beta/ }));
    expect(await screen.findByRole('heading', { name: 'Consorzio Beta' })).toBeTruthy();
    expect(calls.find((c) => c.path === '/auth/token')?.body).toEqual({ orgId: orgB.orgId });
  });

  it('says when the code is wrong, without saying why', async () => {
    api({
      'POST /auth/login/start': () => ok({ challengeId: 'c-1' }),
      'POST /auth/login/verify': () => fail(401),
    });
    renderApp();
    await login('000000');
    expect((await screen.findByRole('alert')).textContent).toBe('Codice non valido o scaduto.');
  });

  it('resumes the last organization after a reload, and falls back to the login', async () => {
    localStorage.setItem('sinfonia.lastOrganization', orgA.orgId);
    api({
      'POST /auth/token': () => ok({ accessToken: 'tok-1', expiresIn: 600 }),
      'GET /auth/me': () => me(),
    });
    renderApp();
    expect(await screen.findByRole('heading', { name: 'Cooperativa Alfa' })).toBeTruthy();

    // A revoked session: the renewal fails and the login comes back.
    localStorage.setItem('sinfonia.lastOrganization', orgA.orgId);
    api({ 'POST /auth/token': () => fail(401) });
    renderApp();
    expect(await screen.findByLabelText('Email')).toBeTruthy();
    expect(localStorage.getItem('sinfonia.lastOrganization')).toBeNull();
  });

  it('opens the organization asked by a link of the phone app, or the last one (M10c)', async () => {
    const wanted = {
      orgId: '11111111-1111-4111-8111-111111111111',
      name: 'Azienda Chiesta',
      role: 'ADMIN',
    };
    localStorage.setItem('sinfonia.lastOrganization', orgA.orgId);
    const asked = (address: string) =>
      vi.stubGlobal(
        'fetch',
        vi.fn((input: string, init?: RequestInit) => {
          let answer: { status: number; body?: unknown } = fail(404);
          if (input === '/auth/token') {
            org = (JSON.parse(init?.body as string) as { orgId: string }).orgId;
            answer =
              org === orgA.orgId || (org === wanted.orgId && member)
                ? ok({ accessToken: 'tok', expiresIn: 600 })
                : fail(403);
          }
          if (input === '/auth/me') answer = org === orgA.orgId ? me() : me(wanted, [orgA, wanted]);
          return Promise.resolve(
            new Response(JSON.stringify(answer.body), { status: answer.status }),
          );
        }),
      ) && window.history.pushState({}, '', address);
    let org = '';
    let member = true;
    const show = () =>
      render(
        <QueryClientProvider client={new QueryClient()}>
          <BrowserRouter basename="/app">
            <SessionProvider>
              <App />
            </SessionProvider>
          </BrowserRouter>
        </QueryClientProvider>,
      );
    asked(`/app/#org=${wanted.orgId}`);
    const first = show();
    expect(await screen.findByRole('heading', { name: 'Azienda Chiesta' })).toBeTruthy();
    expect(window.location.hash).toBe('');
    first.unmount();

    // Not a member: the server refuses and the last organization opens, still logged in.
    member = false;
    localStorage.setItem('sinfonia.lastOrganization', orgA.orgId);
    asked(`/app/#org=${wanted.orgId}`);
    show();
    expect(await screen.findByRole('heading', { name: 'Cooperativa Alfa' })).toBeTruthy();
  });

  it('logs out here, or everywhere after a confirmation', async () => {
    localStorage.setItem('sinfonia.lastOrganization', orgA.orgId);
    api({
      'POST /auth/token': () => ok({ accessToken: 'tok-1', expiresIn: 600 }),
      'GET /auth/me': () => me(),
      'POST /auth/logout-all': () => ({ status: 204 }),
      'POST /auth/logout': () => ({ status: 204 }),
    });
    renderApp();
    const user = userEvent.setup();
    // The profile is in the account menu at the foot of the sidebar.
    await user.click(await screen.findByRole('button', { name: /^Account:/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Profilo' }));
    expect(await screen.findByRole('heading', { name: 'Profilo' })).toBeTruthy();
    expect(within(screen.getByRole('main')).getByText('mario@cooperativa.it')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Esci da tutti i dispositivi' }));
    await user.click(screen.getByRole('button', { name: 'Sì, esci ovunque' }));
    expect(await screen.findByText('Sei uscito da tutti i dispositivi.')).toBeTruthy();
    const everywhere = calls.find((c) => c.path === '/auth/logout-all');
    expect(everywhere?.headers.authorization).toBe('Bearer tok-1');
    await waitFor(() => expect(localStorage.getItem('sinfonia.lastOrganization')).toBeNull());
  });
});
