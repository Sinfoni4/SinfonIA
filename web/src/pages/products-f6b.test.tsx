/**
 * SPE F6b: the file of the Ministry of Health in the platform console, against a simulated API:
 * first what would change, then the confirmation. Dati di prova.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { OfficialImportPreview } from '../api/products';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });
const failure = (status: number, code: string, message = 'x'): Answer => ({
  status,
  body: { success: false, error: { code, message } },
});
const PREVIEW: OfficialImportPreview = {
  fileDate: '2026-12-21',
  newerImported: '2026-12-28',
  counts: { NEW: 1200, UPDATE: 34, UNCHANGED: 5, ERROR: 1 },
  authorizations: { AUTHORIZED: 1000, EXPIRED: 39, REVOKED: 200, SUSPENDED: 0 },
  missing: 2,
  sample: [
    {
      line: 7,
      registrationNumber: null,
      name: 'PRODOTTO DI PROVA',
      status: 'ERROR',
      note: 'Scadenza: data non valida',
    },
  ],
};
const PATH = '/platform/products/import-official';

let calls: Call[];

function api(routes: Record<string, (c: Call) => Answer>) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/platform-token': () => ok({ accessToken: 'ptok', expiresIn: 600 }),
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'gestore@sinfonia.it',
        organizations: [{ orgId: ORG, name: 'Cooperativa Alfa', role: 'ADMIN' }],
        platform: true,
        current: { orgId: ORG, role: 'ADMIN' },
      }),
    'GET /platform/me': () =>
      ok({
        userId: 'u-1',
        email: 'gestore@sinfonia.it',
        organizations: [{ orgId: ORG, name: 'Cooperativa Alfa', role: 'ADMIN' }],
      }),
    'GET /platform/products': () => ok({ items: [], total: 0, page: 1, totalPages: 1 }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const call: Call = {
        method: init.method ?? 'GET',
        path: url.pathname,
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      };
      calls.push(call);
      const key = `${call.method} ${call.path}`;
      const answer = (routes[key] ?? base[key])?.(call) ?? failure(404, 'NOT_FOUND');
      return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
    }),
  );
}

function openAt(path: string) {
  localStorage.clear();
  localStorage.setItem('sinfonia.lastOrganization', 'platform');
  window.history.pushState({}, '', `/app${path}`);
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <BrowserRouter basename="/app">
        <SessionProvider>
          <App />
        </SessionProvider>
      </BrowserRouter>
    </QueryClientProvider>,
  );
}

const sent = (method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path);

beforeEach(() => vi.unstubAllGlobals());

describe('the catalog of the Ministry in the platform console (SPE F6b)', () => {
  const choose = async () => {
    openAt('/piattaforma/prodotti');
    const input = await screen.findByLabelText('File del Ministero (.csv)');
    await userEvent.upload(input, new File(['x'], 'PROD_FTS_6_20261221.csv', { type: 'text/csv' }));
    await userEvent.click(screen.getByRole('button', { name: 'Controlla il file del Ministero' }));
  };

  it('shows what changes and imports only after a confirmation', async () => {
    api({ [`POST ${PATH}`]: () => ok(PREVIEW) });
    await choose();
    const list = await screen.findByRole('list', { name: 'Che cosa cambia nel catalogo' });
    expect(within(list).getByText('File del 21/12/2026')).toBeTruthy();
    expect(within(list).getByText(/Importati prima e non più nel file: 2/)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('28/12/2026');
    expect(screen.getByText(/Scadenza: data non valida/)).toBeTruthy();
    expect(sent('POST', PATH).map((c) => (c.body as { confirm: boolean }).confirm)).toEqual([
      false,
    ]);
    await userEvent.click(screen.getByRole('button', { name: /Conferma e importa/ }));
    expect(await screen.findByText(/prodotti nuovi e aggiornati 34/)).toBeTruthy();
    expect(sent('POST', PATH).at(-1)?.body).toMatchObject({
      fileName: 'PROD_FTS_6_20261221.csv',
      confirm: true,
    });
  });

  it('says why a file is refused, with nothing to confirm', async () => {
    api({ [`POST ${PATH}`]: () => failure(400, 'PRODUCT_INVALID', 'mancano le colonne') });
    await choose();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Conferma e importa/ })).toBeNull();
  });
});
