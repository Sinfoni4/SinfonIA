/**
 * Fase 7D-1 (AGR-04): «Cantina e registri vitivinicoli» against a simulated API: the cellars with
 * what is missing, the vessels, the products, the opening stock recorded once and voided with a
 * reason, and the same page for a CAA through a delegation that covers «Cantina».
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { ReceivedGrant } from '../api/delegations';
import type { Winery, WineryOverview } from '../api/winery';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const WIN = 'w0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

let calls: Call[];

function stub(
  role: 'ADMIN' | 'MEMBER',
  routes: Record<string, (c: Call) => Answer>,
  type: 'COMPANY' | 'CAA' = 'COMPANY',
) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'anna@esempio.local',
        organizations: [{ orgId: ORG, name: 'Azienda', role, type, module: 'agri' }],
        platform: false,
        current: {
          orgId: ORG,
          role,
          sectorFeatures: [
            {
              id: 'winery',
              label: 'Cantina e registri vitivinicoli',
              description: '',
              ready: true,
              dashboard: true,
              miniApp: false,
            },
          ],
        },
      }),
    'GET /grants/issued': () => ok([]),
    'GET /grants/received': () => ok([]),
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

const opening = {
  id: 's-1',
  wineryId: WIN,
  vesselId: 'v-1',
  productId: 'p-1',
  productName: 'Friulano 2026 (dato di prova)',
  liters: '4200.50',
  onDate: '2026-08-01',
  notes: null,
  viaDelegation: false,
  createdAt: '2026-08-01T10:00:00Z',
  voidedAt: null,
  voidReason: null,
};

const winery = (over: Partial<Winery> = {}): Winery => ({
  id: WIN,
  name: 'Cantina di Borgo (dato di prova)',
  address: null,
  municipality: 'Cormons',
  province: 'GO',
  icqrfCode: null,
  sianCode: null,
  registerStartOn: '2026-08-01',
  notes: null,
  archivedAt: null,
  vessels: [
    {
      id: 'v-1',
      wineryId: WIN,
      code: 'V1',
      kind: 'TANK',
      material: 'Acciaio inox',
      capacityLiters: '5000.00',
      notes: null,
      retiredAt: null,
      retiredReason: null,
      opening,
      warnings: [],
    },
    {
      id: 'v-2',
      wineryId: WIN,
      code: 'B1',
      kind: 'BARRIQUE',
      material: null,
      capacityLiters: '225.00',
      notes: null,
      retiredAt: null,
      retiredReason: null,
      opening: null,
      warnings: [],
    },
  ],
  packaged: [],
  voided: [],
  warnings: ['Manca il codice della cantina (ICQRF o SIAN): scrivilo come nel SIAN.'],
  ...over,
});

const overview = (canManage = true): WineryOverview => ({
  limits: 'Registro interno di cantina: non invia nulla al SIAN.',
  catalog: {
    vesselKinds: [
      { value: 'TANK', label: 'Vasca o serbatoio' },
      { value: 'BARRIQUE', label: 'Barrique o tonneau' },
    ],
    categories: [
      { value: 'WINE', label: 'Vino' },
      { value: 'WINE_PDO', label: 'Vino DOP' },
      { value: 'GRAPES', label: 'Uve' },
    ],
    colors: [{ value: 'WHITE', label: 'Bianco' }],
  },
  access: { canManage },
  wineries: [winery()],
  products: [
    {
      id: 'p-1',
      name: 'Friulano 2026 (dato di prova)',
      category: 'WINE_PDO',
      denomination: 'Collio',
      vintage: 2026,
      varieties: ['Friulano'],
      color: 'WHITE',
      organic: false,
      notes: null,
      yieldThreshold: null,
      archivedAt: null,
    },
    {
      id: 'p-2',
      name: 'Uve Friulano',
      category: 'GRAPES',
      denomination: null,
      vintage: null,
      varieties: [],
      color: null,
      organic: false,
      notes: null,
      yieldThreshold: null,
      archivedAt: null,
    },
  ],
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Cantina e registri vitivinicoli (Fase 7D-1)', () => {
  it('shows the cellar with what is missing and adds a vessel', async () => {
    const user = userEvent.setup();
    stub('ADMIN', {
      'GET /winery': () => ok(overview()),
      'POST /winery/wineries/w0000000-0000-4000-8000-000000000001/vessels': () => ok({ id: 'v-3' }),
    });
    openAt('/cantina');
    expect(await screen.findByText(/Manca il codice della cantina/)).toBeTruthy();
    expect(screen.getByText(/non invia nulla al SIAN/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Vasi vinari' }));
    expect(await screen.findByText('4.200,50 L · Friulano 2026 (dato di prova)')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Aggiungi vaso' }));
    await user.type(screen.getByLabelText('Codice (come sul vaso)'), 'V2');
    await user.type(screen.getByLabelText('Capacità in litri'), '1000,5');
    await user.click(screen.getByRole('button', { name: 'Salva' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/vessels'))?.body).toEqual({
        code: 'V2',
        kind: 'TANK',
        material: null,
        capacityLiters: '1000,5',
        notes: null,
      }),
    );
  });

  it('records the opening stock only in a free vessel, never with grapes, and voids it', async () => {
    const user = userEvent.setup();
    stub('ADMIN', {
      'GET /winery': () => ok(overview()),
      'POST /winery/wineries/w0000000-0000-4000-8000-000000000001/opening-stocks': () =>
        ok({ id: 's-2', warnings: ['La giacenza supera la capacità del vaso (225 L).'] }),
      'POST /winery/opening-stocks/s-1/void': () => ok({ id: 's-1' }),
    });
    openAt('/cantina');
    await user.click(await screen.findByRole('button', { name: 'Giacenza iniziale' }));
    expect(await screen.findByText(/Vaso V1: 4\.200,50 L di Friulano/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Registra una giacenza iniziale' }));
    const vessel = screen.getByLabelText('Vaso');
    expect([...vessel.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'Confezionato (non in un vaso)',
      'B1 (225 L)',
    ]);
    const product = screen.getByLabelText('Prodotto');
    expect([...product.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'Scegli…',
      'Friulano 2026 (dato di prova)',
    ]);
    await user.selectOptions(vessel, 'v-2');
    await user.selectOptions(product, 'p-1');
    await user.type(screen.getByLabelText('Litri'), '300');
    await user.click(screen.getByRole('button', { name: 'Registra' }));
    expect(await screen.findByText(/supera la capacità del vaso/)).toBeTruthy();
    expect(calls.find((c) => c.path.endsWith('/opening-stocks'))?.body).toEqual({
      vesselId: 'v-2',
      productId: 'p-1',
      liters: '300',
      onDate: '2026-08-01',
      notes: null,
    });

    await user.click(screen.getByRole('button', { name: 'Annulla la giacenza' }));
    await user.type(screen.getByLabelText('Motivo dell’annullamento'), 'Litri sbagliati');
    await user.click(screen.getByRole('button', { name: 'Annulla la giacenza' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path.endsWith('/void'))?.body).toEqual({
        reason: 'Litri sbagliati',
      }),
    );
  });

  it('lets a member only read, and opens the page for a CAA through «Cantina»', async () => {
    stub('MEMBER', { 'GET /winery': () => ok(overview(false)) });
    openAt('/cantina');
    expect(await screen.findAllByText(/Cantina di Borgo/)).not.toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Aggiungi cantina' })).toBeNull();

    vi.unstubAllGlobals();
    const grant = {
      id: 'g-1',
      grantor: { orgId: 'o-2', name: 'Cantina Rossi' },
      granteeType: 'ORGANIZATION',
      operations: ['READ', 'UPDATE'],
      winery: true,
      validUntil: '2027-12-31',
      state: 'ACTIVE',
      usable: true,
    } as ReceivedGrant;
    stub(
      'ADMIN',
      {
        'GET /grants/received': () => ok([grant]),
        'GET /grants/g-1/winery': () => ok(overview()),
      },
      'CAA',
    );
    openAt('/deleghe/g-1/cantina');
    expect(
      await screen.findByRole('heading', {
        name: /Cantina e registri vitivinicoli per Cantina Rossi/,
      }),
    ).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Aggiungi cantina' })).toBeTruthy();
  });
});
