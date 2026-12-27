/** M10b-1: colore e logo scelti dall'amministratore (dati di prova). */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';

import { LAST_ORG, SessionProvider } from '@/session/session';

const BROWN = '#5a3e2b';
const GREY = '#202123';
type Look = { background: string | null; logo: { contentType: string; data: string } | null };
let looks: Record<string, Look>;
let current: string;
let bar: HTMLMetaElement;

const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }));
const color = (name: string) => document.documentElement.style.getPropertyValue(name);

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(LAST_ORG, 'org-a');
  bar = document.createElement('meta');
  bar.name = 'theme-color';
  bar.content = GREY;
  document.head.append(bar);
  looks = {
    'org-a': { background: BROWN, logo: { contentType: 'image/png', data: 'AAAA' } },
    'org-b': { background: null, logo: null },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((address: string, init: RequestInit = {}) => {
      switch (address) {
        case '/auth/token':
          current = (JSON.parse(init.body as string) as { orgId: string }).orgId;
          return Promise.resolve(ok({ accessToken: 'h.e.s', expiresIn: 600 }));
        case '/auth/me':
          return Promise.resolve(
            ok({
              userId: 'u-1',
              email: null,
              organizations: [
                { orgId: 'org-a', name: 'Azienda di prova', role: 'MEMBER' },
                { orgId: 'org-b', name: 'Seconda di prova', role: 'MEMBER' },
              ],
              current: { orgId: current, role: 'MEMBER', voiceInput: true },
            }),
          );
        case '/organization/appearance':
          return Promise.resolve(ok({ background: looks[current].background }));
        case '/organization/logo':
          return Promise.resolve(ok(looks[current].logo));
        case '/auth/logout':
          return Promise.resolve(ok({}));
        default:
          return Promise.resolve(
            new Response(
              JSON.stringify({ success: false, error: { code: 'NOT_FOUND', message: 'x' } }),
              { status: 404 },
            ),
          );
      }
    }),
  );
  vi.stubGlobal('scrollTo', vi.fn());
});
afterEach(() => {
  bar.remove();
  vi.unstubAllGlobals();
});

function open(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <App />
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('aspetto dell’organizzazione', () => {
  it.each(['/', '/attivita', '/parla', '/assistente', '/documenti', '/pratiche/p-1', '/account'])(
    'colore, logo e nome in %s',
    async (path) => {
      const { container } = open(path);
      await waitFor(() => expect(color('--gg-bg')).toBe(BROWN));
      expect(bar.content).toBe(BROWN);
      await waitFor(() =>
        expect(container.querySelector('img[src="data:image/png;base64,AAAA"]')).not.toBeNull(),
      );
      expect(screen.getAllByText('Azienda di prova').length).toBeGreaterThan(0);
    },
  );

  it('un’altra organizzazione non eredita nulla, e sul telefono non resta l’aspetto', async () => {
    const { container } = open('/account');
    await waitFor(() => expect(color('--gg-bg')).toBe(BROWN));
    await userEvent.click(screen.getByRole('button', { name: /Seconda di prova/ }));
    await waitFor(() => expect(color('--gg-bg')).toBe(''));
    expect(bar.content).toBe(GREY);
    await screen.findByRole('heading', { name: 'Seconda di prova' });
    expect(container.querySelector('img[src^="data:"]')).toBeNull();
    expect(Object.keys(localStorage)).toEqual([LAST_ORG]);
  });

  it('uscendo torna il grigio di SinfonIA', async () => {
    open('/account');
    await waitFor(() => expect(color('--gg-bg')).toBe(BROWN));
    await userEvent.click(screen.getByRole('button', { name: 'Esci' }));
    await screen.findByRole('heading', { name: 'Accedi' });
    expect(color('--gg-bg')).toBe('');
    expect(bar.content).toBe(GREY);
  });

  it('un colore che non si leggerebbe non si usa', async () => {
    looks['org-a'].background = '#ffee00';
    const { container } = open('/attivita');
    await waitFor(() => expect(container.querySelector('img[src^="data:"]')).not.toBeNull());
    expect(color('--gg-bg')).toBe('');
  });
});
