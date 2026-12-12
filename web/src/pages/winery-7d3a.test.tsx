/**
 * Fase 7D-3a (AGR-04): the «Export» tab of the cellar. The register of a period with the shortcut
 * of a whole campaign, the stock at a date, the harvest summary, the files with their SHA-256; a
 * delegation without «Esportare» reads but does not download.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { ReceivedGrant } from '../api/delegations';
import type { WineExport, WineHarvest, Winery, WineryOverview, WineStock } from '../api/winery';

type Call = { method: string; path: string; query: string; body: unknown };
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
        query: url.search,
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

const stock = (on: string): WineStock => ({
  winery: { id: WIN, name: 'Cantina di Borgo (dato di prova)', registerStartOn: '2026-08-01' },
  on,
  beforeStart: false,
  vessels: [
    {
      vesselId: 'v-1',
      code: 'V1',
      capacityLiters: '5000.00',
      retired: false,
      productName: 'Friulano 2026 (dato di prova)',
      liters: '4200.50',
    },
    {
      vesselId: 'v-2',
      code: 'B1',
      capacityLiters: '225.00',
      retired: false,
      productName: null,
      liters: '0.00',
    },
  ],
  packaged: [{ productName: 'Friulano in bottiglia (dato di prova)', liters: '150.00' }],
  grapes: [{ productName: 'Uve Friulano', kg: '500.00' }],
});

const harvest = (campaign: number): WineHarvest => ({
  winery: { id: WIN, name: 'Cantina di Borgo (dato di prova)' },
  campaign,
  from: `${campaign}-08-01`,
  to: `${campaign + 1}-07-31`,
  grapes: [
    {
      origin: 'Vigna Ronchi (dato di prova)',
      kind: 'plot',
      productName: 'Uve Friulano',
      kg: '1000.00',
      operations: 1,
    },
  ],
  grapesKg: '1000.00',
  vinifications: [
    {
      productName: 'Mosto Friulano (dato di prova)',
      kg: '1000.00',
      liters: '780.00',
      yieldPerQuintal: '78.00',
      threshold: '70.00',
      operations: 1,
      overThreshold: 1,
    },
  ],
  totals: { kg: '1000.00', liters: '780.00', yieldPerQuintal: '78.00' },
});

const exported: WineExport = {
  id: 'x-1',
  kind: 'register',
  fileName: 'registro-di-cantina.pdf',
  format: 'pdf',
  sha256: 'a'.repeat(64),
  createdAt: '2026-12-10T10:00:00Z',
  by: 'anna@esempio.local',
};

const file = (): Answer => ({ status: 200, body: 'dati' });

const routesAt = (prefix: string) => ({
  [`GET ${prefix}`]: () => ok(overview()),
  [`GET ${prefix}/wineries/${WIN}/stock`]: (c: Call) =>
    ok(stock(new URLSearchParams(c.query).get('on')!)),
  [`GET ${prefix}/wineries/${WIN}/harvest`]: (c: Call) =>
    ok(harvest(Number(new URLSearchParams(c.query).get('campaign')))),
  [`GET ${prefix}/exports`]: () => ok([exported]),
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Export della cantina (Fase 7D-3a)', () => {
  it('shows the stock and the harvest, downloads the register of a whole campaign', async () => {
    const created = vi.fn(() => 'blob:x');
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() });
    stub('ADMIN', {
      ...routesAt('/winery'),
      [`GET /winery/wineries/${WIN}/register/export`]: file,
      [`GET /winery/wineries/${WIN}/stock/export`]: file,
    });
    openAt('/cantina');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Export' }));
    expect(await screen.findByText('4.200,50 L')).toBeTruthy();
    expect(screen.getByText('vuoto')).toBeTruthy();
    expect(screen.getByText('500 kg')).toBeTruthy();
    expect(await screen.findByText('Appezzamento: Vigna Ronchi (dato di prova)')).toBeTruthy();
    expect(screen.getByText('78 L/q (soglia scritta 70 L/q)')).toBeTruthy();
    expect(screen.getByText('1 su 1')).toBeTruthy();
    expect(screen.getByText(/non è la dichiarazione di vendemmia/)).toBeTruthy();
    expect(screen.getByText('SHA-256 ' + 'a'.repeat(64))).toBeTruthy();

    await user.selectOptions(screen.getByLabelText('Campagna intera'), '2025');
    expect(screen.getByLabelText<HTMLInputElement>('Dal').value).toBe('2025-08-01');
    expect(screen.getByLabelText<HTMLInputElement>('Al').value).toBe('2026-07-31');
    await user.click(screen.getByRole('button', { name: 'Scarica il registro' }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/register/export'))).toBe(true));
    const q = new URLSearchParams(calls.find((c) => c.path.endsWith('/register/export'))!.query);
    expect([q.get('from'), q.get('to'), q.get('format')]).toEqual([
      '2025-08-01',
      '2026-07-31',
      'pdf',
    ]);
    await user.click(screen.getAllByRole('button', { name: 'Scarica in CSV' })[0]);
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/stock/export'))).toBe(true));
    expect(
      new URLSearchParams(calls.find((c) => c.path.endsWith('/stock/export'))!.query).get('format'),
    ).toBe('csv');
    await waitFor(() => expect(created).toHaveBeenCalledTimes(2));
  });

  it('lets a delegation without «Esportare» read but not download', async () => {
    const grant = {
      id: 'g-1',
      grantor: { orgId: 'o-2', name: 'Cantina Rossi' },
      granteeType: 'ORGANIZATION',
      operations: ['READ'],
      winery: true,
      validUntil: '2027-12-31',
      state: 'ACTIVE',
      usable: true,
    } as ReceivedGrant;
    stub(
      'ADMIN',
      { 'GET /grants/received': () => ok([grant]), ...routesAt('/grants/g-1/winery') },
      'CAA',
    );
    openAt('/deleghe/g-1/cantina');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Export' }));
    expect(await screen.findByText(/serve l’operazione\s+«Esportare»/)).toBeTruthy();
    expect(await screen.findByText('4.200,50 L')).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Scarica il registro' }).disabled,
    ).toBe(true);
    expect(calls.some((c) => c.path === '/grants/g-1/winery/exports')).toBe(true);
    expect(calls.some((c) => c.path.startsWith('/winery'))).toBe(false);
  });
});

describe('Fascicolo e scadenze della cantina (Fase 7D-3b)', () => {
  it('shows the deadlines of the rules and downloads the dossier of the period', async () => {
    const created = vi.fn(() => 'blob:x');
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() });
    stub('ADMIN', {
      ...routesAt('/winery'),
      'GET /winery': () =>
        ok({
          ...overview(),
          deadlines: [
            {
              id: 'd-1',
              title: 'Dichiarazione di vendemmia (V-1)',
              dueDate: '2027-01-15',
              certainty: 'TO_VERIFY',
              notes: 'Non è certo che si applichi (dato di prova).',
            },
          ],
        }),
      [`GET /winery/wineries/${WIN}/dossier`]: file,
    });
    openAt('/cantina');
    const box = await screen.findByRole('region', { name: 'Scadenze vitivinicole' });
    expect(box.textContent).toContain(
      '15/01/2027 · Dichiarazione di vendemmia (V-1) · da verificare',
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Export' }));
    await user.click(await screen.findByRole('button', { name: 'Scarica il fascicolo (ZIP)' }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/dossier'))).toBe(true));
    const q = new URLSearchParams(calls.find((c) => c.path.endsWith('/dossier'))!.query);
    expect(q.get('from')).toMatch(/^\d{4}-08-01$/);
    await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
  });
});
