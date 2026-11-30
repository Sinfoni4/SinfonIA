/**
 * Fase 3A: the page «Terreni» against a simulated API: parcels with areas in hectares, plots with
 * their parcels, what to check, and the menu entry.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { sectorPath } from '../api/client';
import { describeAnomaly, hectares, toSquareMetres } from '../api/land';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const PARCELS = [
  {
    id: 'p1',
    municipality: 'Cormons',
    municipalityCode: 'D014',
    sheet: '12',
    number: '345',
    sub: null,
    label: 'Cormons, foglio 12, particella 345',
    cadastralArea: 12_345,
    usedArea: 6_000,
    plots: [{ id: 'v1', name: 'Vigna alta', area: 6_000 }],
    tenures: [],
    notes: null,
    archivedAt: null,
  },
];
const PLOTS = [
  {
    id: 'v1',
    name: 'Vigna alta',
    notes: null,
    area: 6_000,
    links: [
      {
        id: 'l1',
        parcelId: 'p1',
        parcelLabel: 'Cormons, foglio 12, particella 345',
        area: 6_000,
        validFrom: '2026-01-01',
        validTo: null,
      },
    ],
    archivedAt: null,
  },
];

let calls: Call[];

function api(role: 'ADMIN' | 'MEMBER', routes: Record<string, (c: Call) => Answer> = {}) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'mario@azienda.it',
        organizations: [{ orgId: ORG, name: 'Azienda', role, type: 'COMPANY' }],
        current: {
          orgId: ORG,
          role,
          sectorFeatures: [
            {
              id: 'land',
              label: 'Terreni',
              description: '',
              ready: true,
              dashboard: true,
              miniApp: true,
            },
          ],
        },
      }),
    'GET /land/parcels': () => ok(PARCELS),
    'GET /land/plots': () => ok(PLOTS),
    'GET /land/anomalies': () =>
      ok([{ kind: 'PLOT_WITHOUT_PARCELS', label: 'Prato', plotId: 'x' }]),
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
      const answer = (routes[key] ?? base[key])?.(call) ?? {
        status: 404,
        body: { success: false, error: { code: 'NOT_FOUND', message: 'x' } },
      };
      return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
    }),
  );
}

function openAt(path: string) {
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

beforeEach(() => vi.unstubAllGlobals());

describe('land (Fase 3A)', () => {
  it('converts areas and names problems in Italian', () => {
    expect(toSquareMetres('1,2345', 'ha')).toBe(12_345);
    expect(toSquareMetres('850', 'm2')).toBe(850);
    expect(toSquareMetres('1,23456', 'ha')).toBe('In ettari al massimo 4 decimali');
    expect(toSquareMetres('abc', 'ha')).toBe('Scrivi un numero, per esempio 1,2345');
    expect(hectares(12_345)).toBe('1,2345 ha');
    expect(
      describeAnomaly({
        kind: 'PARCEL_OVERUSED',
        label: 'Cormons, foglio 12, particella 345',
        parcelId: 'p1',
        usedArea: 11_000,
        cadastralArea: 10_000,
      }),
    ).toBe(
      'Cormons, foglio 12, particella 345: negli appezzamenti 1,1000 ha, più della superficie catastale (1,0000 ha)',
    );
    expect(sectorPath('land')).toBe('/terreni');
    expect(sectorPath('field_book')).toBe('/settore/field_book');
  });

  it('lists parcels and adds one with its area in square metres', async () => {
    let sent: unknown;
    api('ADMIN', {
      'POST /land/parcels': (c) => {
        sent = c.body;
        return { status: 201, body: { success: true, data: { id: 'p2' } } };
      },
    });
    openAt('/terreni');
    const table = await screen.findByRole('table', { name: 'Particelle' });
    expect(within(table).getByText('1,2345 ha')).toBeTruthy();
    expect(within(table).getByText('Vigna alta (0,6000 ha)')).toBeTruthy();
    // The menu leads here, not to a register.
    expect(screen.getAllByRole('link', { name: 'Terreni' })[0].getAttribute('href')).toBe(
      '/app/terreni',
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Comune'), 'Capriva');
    await user.type(screen.getByLabelText('Foglio'), '4');
    await user.type(screen.getByLabelText('Particella'), '10');
    await user.type(screen.getByLabelText('Superficie catastale (facoltativa)'), '0,5');
    expect(screen.getByText('= 0,5000 ha')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Aggiungi la particella' }));
    await waitFor(() =>
      expect(sent).toEqual({
        municipality: 'Capriva',
        municipalityCode: null,
        sheet: '4',
        number: '10',
        sub: null,
        cadastralArea: 5_000,
        notes: null,
      }),
    );
  });

  it('shows plots and problems; a member only reads', async () => {
    api('MEMBER');
    openAt('/terreni');
    await screen.findByRole('table', { name: 'Particelle' });
    expect(screen.queryByRole('button', { name: 'Aggiungi la particella' })).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Appezzamenti' }));
    const parcels = await screen.findByRole('list', { name: 'Particelle di Vigna alta' });
    expect(within(parcels).getByText(/0,6000 ha · dal 2026-01-01/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Collega' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Da verificare' }));
    expect(await screen.findByText('Appezzamento «Prato» senza particelle')).toBeTruthy();
  });
});
