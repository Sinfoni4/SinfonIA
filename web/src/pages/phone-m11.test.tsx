/**
 * M11-2 (docs/mobile/PIANO_M11.md): the dashboard offers SinfonIA Mobile only where the server has
 * it, with its address and QR, and once to who has just accepted an invitation.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

const ORG = 'a0000000-0000-4000-8000-000000000001';
const INVITE = 'codice-invito-di-prova-abcdefghij';

function api(mobileApp: boolean | undefined) {
  const organizations = [{ orgId: ORG, name: 'Azienda di prova', role: 'MEMBER' }];
  const answers: Record<string, unknown> = {
    'POST /auth/token': { accessToken: 'tok', expiresIn: 600 },
    'POST /auth/invitations/start': { challengeId: 'c-1' },
    'POST /auth/invitations/accept': { userId: 'u-1', organizations },
    'GET /auth/me': {
      userId: 'u-1',
      email: 'anna@coop.it',
      organizations,
      platform: false,
      ...(mobileApp === undefined ? {} : { mobileApp }),
      current: { orgId: ORG, role: 'MEMBER', permissions: [] },
    },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const data =
        answers[`${init.method ?? 'GET'} ${new URL(input, 'http://localhost').pathname}`];
      return Promise.resolve(
        new Response(
          JSON.stringify(
            data === undefined
              ? { success: false, error: { code: 'NOT_FOUND', message: 'x' } }
              : { success: true, data },
          ),
          { status: data === undefined ? 404 : 200 },
        ),
      );
    }),
  );
}

function open(path: string, logged = true) {
  localStorage.clear();
  if (logged) localStorage.setItem('sinfonia.lastOrganization', ORG);
  window.history.pushState(null, '', `/app${path}`);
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

beforeEach(() => vi.unstubAllGlobals());

describe('SinfonIA sul telefono', () => {
  it('shows the address, its QR and the steps for the two kinds of phone', async () => {
    api(true);
    open('/telefono');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'SinfonIA sul telefono' }),
    ).toBeTruthy();
    const address = `${window.location.origin}/m/`;
    expect(
      screen.getByLabelText<HTMLInputElement>('Indirizzo di SinfonIA sul telefono').value,
    ).toBe(address);
    expect(screen.getByRole('img', { name: /QR per aprire SinfonIA/ })).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Aprila su questo dispositivo' }).getAttribute('href'),
    ).toBe(address);
    expect(screen.getByRole('heading', { name: 'iPhone e iPad' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Android' })).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'SinfonIA sul telefono' }).length).toBe(1);
  });

  it.each([false, undefined])(
    'is not offered when the server does not have it (%s)',
    async (on) => {
      api(on);
      open('/telefono');
      expect(
        await screen.findByRole('heading', { level: 1, name: 'Azienda di prova' }),
      ).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'SinfonIA sul telefono' })).toBeNull();
    },
  );

  const accept = async () => {
    open(`/invito#${INVITE}`, false);
    await userEvent.click(await screen.findByRole('button', { name: /Ricevi il codice/ }));
    await userEvent.type(await screen.findByLabelText('Codice'), '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Accetta ed entra' }));
    await screen.findByRole('heading', { level: 1, name: 'Azienda di prova' });
  };

  it('is offered once to who has just accepted an invitation', async () => {
    api(true);
    await accept();
    expect(screen.getByRole('region', { name: 'SinfonIA sul telefono' }).textContent).toContain(
      'Puoi lavorare anche dal telefono',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Chiudi' }));
    expect(screen.queryByRole('region', { name: 'SinfonIA sul telefono' })).toBeNull();
    await waitFor(() => expect((window.history.state as { usr?: unknown }).usr ?? null).toBeNull());
  });

  it('says nothing after an invitation where the app is off', async () => {
    api(false);
    await accept();
    expect(screen.queryByRole('region', { name: 'SinfonIA sul telefono' })).toBeNull();
  });
});
