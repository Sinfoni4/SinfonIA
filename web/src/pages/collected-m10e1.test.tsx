/**
 * M10e-1: «Dati raccolti» of the dashboard against a simulated API: what is to complete leads to
 * the right page, what has arrived says who wrote it without totals per person, a collaborator is
 * not offered the page.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { arrivalsQuery, pendingPath } from '../api/collected';
import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { Arrival, ArrivalsPage, CollectedPending } from '../api/collected';

type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const DOC = 'd0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const PENDING: CollectedPending = {
  total: 4,
  modules: [
    {
      id: 'field_book',
      label: 'Quaderno di campagna',
      failed: false,
      items: [
        {
          key: 'INCOMPLETE',
          label: 'Voci incomplete',
          count: 3,
          detail: 'Prodotto non scelto dal catalogo (3)',
        },
      ],
    },
    {
      id: 'documents',
      label: 'Archivio',
      failed: false,
      items: [
        {
          key: 'PRACTICE_DOCUMENTS',
          label: 'Documenti delle pratiche da verificare',
          count: 1,
          detail: null,
        },
      ],
    },
    { id: 'waste_records', label: 'Rifiuti', failed: true, items: [] },
  ],
  phoneOnly: ['Carburante agricolo'],
};

const arrival = (over: Partial<Arrival>): Arrival => ({
  id: 'r1',
  at: '2026-12-27T09:00:00.000Z',
  day: '2026-12-26',
  module: 'field_book',
  moduleLabel: 'Quaderno di campagna',
  title: 'Trattamento fitosanitario: Prodotto di prova',
  by: 'anna@coop.it',
  state: { label: 'Bozza', tone: 'todo' },
  voided: false,
  channel: 'mobile',
  documentId: null,
  ...over,
});

const page = (over: Partial<ArrivalsPage>): ArrivalsPage => ({
  items: [arrival({})],
  next: null,
  modules: [
    { id: 'field_book', label: 'Quaderno di campagna' },
    { id: 'documents', label: 'Archivio' },
  ],
  people: [{ id: 'u-2', label: 'anna@coop.it' }],
  failed: [],
  ...over,
});

let asked: URL[] = [];

function api(
  role: 'ADMIN' | 'OPERATOR' | 'MEMBER',
  routes: Record<string, (url: URL) => Answer> = {},
) {
  const base: Record<string, (url: URL) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'mario@coop.it',
        organizations: [{ orgId: ORG, name: 'Cooperativa', role }],
        current: { orgId: ORG, role },
      }),
    'GET /dashboard/pending': () => ok(PENDING),
    'GET /dashboard/arrivals': () => ok(page({})),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      asked.push(url);
      const key = `${init.method ?? 'GET'} ${url.pathname}`;
      const answer = (routes[key] ?? base[key])?.(url) ?? {
        status: 404,
        body: { success: false, error: { code: 'NOT_FOUND', message: 'x' } },
      };
      return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
    }),
  );
}

function open(path = '/dati-raccolti') {
  localStorage.setItem('sinfonia.lastOrganization', ORG);
  window.history.pushState({}, '', `/app${path}`);
  render(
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

beforeEach(() => {
  asked = [];
  vi.unstubAllGlobals();
});

const arrivalCalls = () => asked.filter((u) => u.pathname === '/dashboard/arrivals');

describe('«Dati raccolti» (M10e-1)', () => {
  it('leads from what is missing to where it is completed', async () => {
    api('OPERATOR');
    open();
    const list = await screen.findByRole('list', { name: 'Da completare per modulo' });
    expect(screen.getByRole('heading', { name: 'Da completare (4)' })).toBeTruthy();
    const entries = within(list).getByRole('link', { name: /Voci incomplete/ });
    expect(entries.getAttribute('href')).toBe('/app/settore/field_book?revisione=INCOMPLETE');
    expect(within(list).getByText('Prodotto non scelto dal catalogo (3)')).toBeTruthy();
    expect(
      within(list)
        .getByRole('link', { name: /Documenti delle pratiche/ })
        .getAttribute('href'),
    ).toBe('/app/verifica');
    // A module that could not be read is said, never shown as «nothing missing».
    expect(within(list).getByRole('alert').textContent).toContain('non si è potuto leggere');
    expect(screen.getByText(/Accesi solo per il telefono.*Carburante agricolo/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Dati raccolti' })).toBeTruthy();
  });

  it('lists what arrived with who wrote it, where from and its state', async () => {
    api('ADMIN', {
      'GET /dashboard/arrivals': () =>
        ok(
          page({
            items: [
              arrival({}),
              arrival({
                id: DOC,
                module: 'documents',
                moduleLabel: 'Archivio',
                title: 'Bolletta',
                by: 'Persona esterna',
                channel: 'link',
                documentId: DOC,
                day: null,
                state: { label: 'Da verificare', tone: 'todo' },
              }),
              arrival({
                id: 'r3',
                title: 'Voce sbagliata',
                voided: true,
                channel: null,
                state: { label: 'Annullata', tone: 'off' },
              }),
            ],
            failed: ['Rifiuti'],
          }),
        ),
    });
    open();
    const rows = within(await screen.findByRole('list', { name: 'Dati arrivati' })).getAllByRole(
      'listitem',
    );
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain('anna@coop.it, dal telefono');
    expect(rows[0].textContent).toContain('riferito al 26/12/2026');
    expect(rows[1].textContent).toContain('Persona esterna, da un link esterno');
    expect(within(rows[1]).getByRole('link').getAttribute('href')).toBe(`/app/archivio/${DOC}`);
    expect(rows[2].textContent).toContain('Annullata');
    expect(screen.getByText(/Mancano le voci di: Rifiuti/)).toBeTruthy();
  });

  it('keeps the filters in the address and asks the server for them', async () => {
    api('ADMIN');
    const user = userEvent.setup();
    open('/dati-raccolti?periodo=999');
    await screen.findByRole('list', { name: 'Dati arrivati' });
    expect(arrivalCalls()[0].searchParams.get('days')).toBe('30');
    await user.selectOptions(screen.getByLabelText('Periodo'), '7');
    await user.selectOptions(screen.getByLabelText('Modulo'), 'field_book');
    await user.selectOptions(screen.getByLabelText('Chi l’ha inserito'), 'u-2');
    expect(window.location.search).toBe('?periodo=7&modulo=field_book&persona=u-2');
    const last = arrivalCalls().at(-1)!;
    expect(last.search).toBe('?days=7&module=field_book&person=u-2');
  });

  it('adds the next entries under the first ones', async () => {
    api('ADMIN', {
      'GET /dashboard/arrivals': (url) =>
        ok(
          url.searchParams.get('before')
            ? page({ items: [arrival({ id: 'r2', title: 'Seconda' })] })
            : page({ next: '2026-12-27T09:00:00.000Z|r1' }),
        ),
    });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'Mostra altri' }));
    expect(await screen.findByRole('link', { name: 'Seconda' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Prodotto di prova/ })).toBeTruthy();
    expect(arrivalCalls().at(-1)!.searchParams.get('before')).toBe('2026-12-27T09:00:00.000Z|r1');
    expect(screen.queryByRole('button', { name: 'Mostra altri' })).toBeNull();
  });

  it('is not offered to a collaborator, not even with its address', async () => {
    api('MEMBER');
    open();
    expect(await screen.findByText(/per amministratori e operatori/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Dati raccolti' })).toBeNull();
    expect(asked.some((u) => u.pathname.startsWith('/dashboard/'))).toBe(false);
  });

  it('is announced on the home only when something waits', async () => {
    api('ADMIN');
    open('/');
    expect(
      (
        await screen.findByRole('link', { name: '4 cose da completare nei dati raccolti' })
      ).getAttribute('href'),
    ).toBe('/app/dati-raccolti');
  });

  it('builds the addresses', () => {
    expect(pendingPath('food_safety', 'HACCP_DUE')).toBe('/haccp');
    expect(pendingPath('documents', 'ARCHIVE_REVIEW')).toBe('/archivio');
    expect(arrivalsQuery({ days: '90', module: '', person: '' }, null)).toBe(
      '/dashboard/arrivals?days=90',
    );
  });
});
