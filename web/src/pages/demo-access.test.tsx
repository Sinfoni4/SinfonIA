/**
 * Access of the demo for an association: the dashboard offers only what the person may open (a
 * custom role «Ufficio accise» sees its module and the delegations, nothing else), and an
 * association's «Rimborso accise gasolio» lists the companies that delegated it. Dati di prova.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { miniAppSectorFeatures, type Me } from '../api/client';
import { App } from '../App';
import { SessionProvider } from '../session/session';

import { quarterOfToday } from './ExciseCompanies';

import type { ReceivedGrant } from '../api/delegations';

type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const GRANT = 'g0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const feature = (id: string, label: string) => ({
  id,
  label,
  description: `Descrizione di ${label}`,
  ready: true,
  dashboard: true,
  miniApp: true,
});
const FEATURES = [
  feature('waste_records', 'Rifiuti e RENTRI'),
  feature('grants', 'Bandi e contributi'),
  feature('excise_refund', 'Rimborso accise gasolio'),
];

function stub(
  current: { role: 'ADMIN' | 'OPERATOR'; permissions?: string[] },
  routes: Record<string, () => Answer> = {},
) {
  const base: Record<string, () => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'ufficio@esempio.local',
        organizations: [
          {
            orgId: ORG,
            name: 'Associazione di prova',
            role: current.role,
            type: 'TRADE_ASSOCIATION',
            module: 'artisan',
          },
        ],
        platform: false,
        current: {
          orgId: ORG,
          role: current.role,
          sectorFeatures: FEATURES,
          ...(current.permissions ? { permissions: current.permissions } : {}),
        },
      }),
    'GET /grants/issued': () => ok([]),
    'GET /grants/received': () => ok([]),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const key = `${init.method ?? 'GET'} ${url.pathname}`;
      const answer = (routes[key] ?? base[key])?.() ?? {
        status: 404,
        body: { success: false, error: { code: 'NOT_FOUND', message: 'x' } },
      };
      return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
    }),
  );
}

function openAt(path: string) {
  localStorage.clear();
  localStorage.setItem('sinfonia.lastOrganization', ORG);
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

const links = () =>
  within(screen.getByRole('navigation', { name: 'Sezioni' }))
    .getAllByRole('link')
    .map((l) => l.textContent);

afterEach(() => vi.unstubAllGlobals());

describe('the dashboard follows what the person may open', () => {
  // M10e-1: «Dati raccolti» too, where the server gives it the excise module alone (choice 2a).
  it('an excise office sees its module and the delegations, nothing else', async () => {
    stub({
      role: 'OPERATOR',
      permissions: ['excise_refund.read', 'excise_refund.manage', 'grant.use'],
    });
    openAt('/');
    const home = await screen.findByRole('region', { name: 'Le tue sezioni' });
    expect(within(home).getByRole('link', { name: 'Rimborso accise gasolio' })).toBeTruthy();
    expect(links()).toEqual(['Home', 'Dati raccolti', 'Rimborso accise gasolio', 'Deleghe']);
    expect(screen.queryByRole('link', { name: 'Nuova pratica' })).toBeNull();
  });

  it('an administrator still sees every section (an older server sends no list)', async () => {
    stub({ role: 'ADMIN' });
    openAt('/rimborso-accise');
    await screen.findByRole('heading', { name: 'Rimborso accise gasolio' });
    expect(links()).toEqual(
      expect.arrayContaining([
        'Pratiche',
        'Comunicazioni',
        'Rifiuti e RENTRI',
        'Bandi e contributi',
        'Rimborso accise gasolio',
        'Deleghe',
        'Persone',
      ]),
    );
    expect(screen.getByRole('link', { name: 'Nuova pratica' })).toBeTruthy();
  });
});

describe('the Mini App follows what the person may open', () => {
  it('offers only the functions the role reads', () => {
    const me = (permissions?: string[]): Me => ({
      userId: 'u-1',
      email: null,
      organizations: [],
      platform: false,
      current: {
        orgId: ORG,
        role: 'OPERATOR',
        sectorFeatures: FEATURES,
        ...(permissions ? { permissions } : {}),
      },
    });
    expect(miniAppSectorFeatures(me(['excise_refund.read'])).map((f) => f.id)).toEqual([
      'excise_refund',
    ]);
    expect(miniAppSectorFeatures(me()).map((f) => f.id)).toEqual([
      'waste_records',
      'excise_refund',
    ]);
  });
});

describe('«Rimborso accise gasolio» of an association', () => {
  const grant = (over: Partial<ReceivedGrant> = {}): ReceivedGrant => ({
    id: GRANT,
    grantor: { orgId: 'o-2', name: 'Autotrasporti Demo (dato di prova)' },
    granteeType: 'ORGANIZATION',
    operations: ['READ', 'UPDATE'],
    excise: true,
    // Midnight of 17 March in Italy, still the 16th in UTC.
    validUntil: '2027-03-16T23:00:00Z',
    state: 'ACTIVE',
    usable: true,
    beneficiaries: [],
    ...over,
  });

  it('lists the companies that delegated it, with how their quarter stands', async () => {
    stub(
      { role: 'ADMIN' },
      {
        'GET /grants/received': () =>
          ok([
            grant(),
            grant({ id: 'g-2', grantor: { orgId: 'o-3', name: 'Altra' }, excise: false }),
          ]),
        [`GET /grants/${GRANT}/excise/refund`]: () =>
          ok({
            quarter: quarterOfToday(),
            toReview: 2,
            blocking: 1,
            rateTable: { quarter: quarterOfToday(), version: 1, verified: false },
            totals: { liters: '1000.00', refund: '214.18' },
            current: null,
          }),
      },
    );
    openAt('/rimborso-accise');
    const table = await screen.findByRole('table', {
      name: 'Imprese con la delega sul rimborso accise',
    });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(2);
    expect(rows[1].textContent).toContain('Autotrasporti Demo (dato di prova)');
    expect(rows[1].textContent).toContain('17/03/2027');
    expect(await within(rows[1]).findByText('214,18 €')).toBeTruthy();
    expect(rows[1].textContent).toContain('Non ancora approvata');
    expect(within(rows[1]).getByRole('link', { name: 'Apri' }).getAttribute('href')).toBe(
      `/app/deleghe/${GRANT}/rimborso-accise`,
    );
    expect(screen.queryByRole('table', { name: 'Mezzi' })).toBeNull();
  });

  it('says how a company gives the delegation when none did', async () => {
    stub({ role: 'ADMIN' });
    openAt('/rimborso-accise');
    expect(await screen.findByText(/Nessuna impresa ha ancora delegato/)).toBeTruthy();
  });

  it('knows the quarter of today in Rome', () => {
    expect(quarterOfToday(new Date('2026-12-31T23:30:00Z'))).toBe('2027-Q1');
    expect(quarterOfToday(new Date('2026-12-17T10:00:00Z'))).toBe('2026-Q4');
  });
});
