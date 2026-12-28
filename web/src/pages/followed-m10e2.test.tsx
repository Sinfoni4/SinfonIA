/**
 * M10e-2: «Aziende che seguo» in «Dati raccolti», against a simulated API: what is missing opens
 * through the delegation of that module, a company with nothing missing stays apart, one that
 * could not be read is said, who has no delegation is not bothered, a collaborator never asks.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { delegatedPath } from '../api/collected';
import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { FollowedCompany } from '../api/collected';

type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const company = (over: Partial<FollowedCompany>): FollowedCompany => ({
  orgId: 'f-1',
  name: 'Azienda Uno',
  validUntil: '2027-06-30T00:00:00.000Z',
  daysLeft: 180,
  total: 3,
  modules: [
    {
      id: 'field_book',
      label: 'Quaderno di campagna',
      grantId: 'g-book',
      failed: false,
      items: [{ key: 'DRAFT', label: 'Bozze', count: 2, detail: null }],
    },
    {
      id: 'food_safety',
      label: 'HACCP e autocontrollo',
      grantId: 'g-food',
      failed: false,
      items: [{ key: 'HACCP_DUE', label: 'Controlli da fare', count: 1, detail: null }],
    },
  ],
  off: [],
  lastArrival: { at: '2026-12-27T09:00:00.000Z', moduleLabel: 'Quaderno di campagna' },
  arrivalFailed: false,
  ...over,
});
const quiet = company({
  orgId: 'f-2',
  name: 'Azienda Due',
  total: 0,
  daysLeft: 10,
  modules: [{ id: 'documents', label: 'Archivio', grantId: 'g-2', failed: false, items: [] }],
  off: ['Rifiuti'],
  lastArrival: null,
});

let asked: URL[] = [];

type Person = { role?: 'ADMIN' | 'OPERATOR' | 'MEMBER'; type?: string; permissions?: string[] };

function api(followed: Answer, { role = 'OPERATOR', type = 'COMPANY', permissions }: Person = {}) {
  const base: Record<string, (url: URL) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'mario@coop.it',
        organizations: [{ orgId: ORG, name: 'Cooperativa', role, type }],
        current: { orgId: ORG, role, ...(permissions ? { permissions } : {}) },
      }),
    'GET /dashboard/pending': () => ok({ total: 0, modules: [], phoneOnly: [] }),
    'GET /dashboard/arrivals': () =>
      ok({ items: [], next: null, modules: [], people: [], failed: [] }),
    'GET /dashboard/followed': () => followed,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      asked.push(url);
      const key = `${init.method ?? 'GET'} ${url.pathname}`;
      const answer = base[key]?.(url) ?? {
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

const askedFor = (path: string) => asked.some((u) => u.pathname === path);

describe('«Aziende che seguo» (M10e-2)', () => {
  it('opens what is missing through the delegation of that module', async () => {
    api(ok([quiet, company({})]), { type: 'CAA' });
    open();
    expect(await screen.findByRole('heading', { name: 'Aziende che seguo (2)' })).toBeTruthy();
    const waiting = screen.getByRole('list', { name: 'Aziende con qualcosa da completare' });
    expect(within(waiting).getByRole('heading', { name: 'Azienda Uno' })).toBeTruthy();
    expect(within(waiting).queryByText('Azienda Due')).toBeNull();
    const href = (name: RegExp) => within(waiting).getByRole('link', { name }).getAttribute('href');
    expect(href(/^Bozze/)).toBe('/app/deleghe/g-book/registri/field_book?revisione=DRAFT');
    expect(href(/^Controlli da fare/)).toBe('/app/deleghe/g-food/haccp');
    expect(waiting.textContent).toContain('Quaderno di campagna');
    expect(waiting.textContent).toContain('Delega fino al');
    // A CAA has its own page for the campaigns: the two lead to each other.
    const main = screen.getByRole('main');
    expect(
      within(main).getByRole('link', { name: 'Il lavoro sulle aziende' }).getAttribute('href'),
    ).toBe('/app/lavoro-aziende');
  });

  it('keeps apart a company with nothing missing, and says what is off', async () => {
    api(ok([quiet]), { type: 'NETWORK' });
    open();
    const list = await screen.findByRole('list', { name: 'Aziende senza nulla da completare' });
    expect(screen.getByText('Senza nulla da completare (1)')).toBeTruthy();
    expect(list.textContent).toContain('Ancora nessun dato arrivato');
    expect(list.textContent).toContain('Delega in scadenza il');
    expect(list.textContent).toContain('non accesi nella dashboard dell’azienda: Rifiuti');
    expect(within(list).getByRole('link', { name: 'Archivio' }).getAttribute('href')).toBe(
      '/app/deleghe/g-2/archivio',
    );
  });

  it('never shows as complete a company that could not be read', async () => {
    const failed = company({
      total: 0,
      modules: [{ id: 'winery', label: 'Cantina', grantId: 'g-1', failed: true, items: [] }],
      lastArrival: null,
      arrivalFailed: true,
    });
    api(ok([failed]));
    open();
    const list = await screen.findByRole('list', { name: 'Aziende con qualcosa da completare' });
    expect(within(list).getByRole('alert').textContent).toContain('non si è potuto leggere');
    expect(list.textContent).toContain('L’ultimo arrivo non si è potuto leggere');
    expect(list.textContent).not.toContain('Ancora nessun dato arrivato');
  });

  it('shows the first companies, and all of them when asked', async () => {
    api(ok(Array.from({ length: 11 }, (_, i) => company({ orgId: `f-${i}`, name: `Az. ${i}` }))));
    open();
    const list = await screen.findByRole('list', { name: 'Aziende con qualcosa da completare' });
    expect(within(list).getAllByRole('heading', { level: 3 })).toHaveLength(9);
    fireEvent.click(screen.getByRole('button', { name: 'Mostra tutte (11)' }));
    expect(within(list).getAllByRole('heading', { level: 3 })).toHaveLength(11);
    expect(screen.queryByRole('button', { name: /Mostra tutte/ })).toBeNull();
  });

  it('says nothing to a company without delegations, and explains it to a network', async () => {
    api(ok([]));
    open();
    await screen.findByText(/Nessun dato arrivato/);
    expect(askedFor('/dashboard/followed')).toBe(true);
    expect(screen.queryByRole('heading', { name: /Aziende che seguo/ })).toBeNull();
    cleanup();
    api(ok([]), { type: 'NETWORK' });
    open();
    expect(await screen.findByText(/hanno dato una delega/)).toBeTruthy();
  });

  it('is the whole page for who only uses delegations', async () => {
    api(ok([company({})]), { permissions: ['grant.use'] });
    open();
    expect(await screen.findByRole('heading', { name: 'Azienda Uno' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Dati raccolti' })).toBeTruthy();
    expect(askedFor('/dashboard/pending')).toBe(false);
    expect(askedFor('/dashboard/arrivals')).toBe(false);
  });

  it('is never asked for by a collaborator', async () => {
    api(ok([company({})]), { role: 'MEMBER' });
    open();
    expect(await screen.findByText(/per amministratori e operatori/)).toBeTruthy();
    expect(askedFor('/dashboard/followed')).toBe(false);
  });

  it('builds the addresses', () => {
    expect(delegatedPath('g', 'excise_refund', 'EXCISE_KM')).toBe('/deleghe/g/rimborso-accise');
    expect(delegatedPath('g', 'waste_records')).toBe('/deleghe/g/rifiuti');
    expect(delegatedPath('g', 'winery')).toBe('/deleghe/g/cantina');
    expect(delegatedPath('g', 'pac_campaign')).toBe('/deleghe/g/campagne-pac');
    expect(delegatedPath('g', 'farm_fuel')).toBe('/deleghe/g/registri/farm_fuel');
  });
});
