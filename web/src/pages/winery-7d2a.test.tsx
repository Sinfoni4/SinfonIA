/**
 * Fase 7D-2a (AGR-04): the operations of the cellar against a simulated API: the register with its
 * numbers, movements, warnings and voided operations; the content of each vessel today; an
 * operation saved only after the person accepts the warnings; an operation voided with a reason.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { Winery, WineryLedger, WineryOverview } from '../api/winery';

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

const ledger: WineryLedger = {
  winery: { id: WIN, name: 'Cantina di Borgo (dato di prova)', registerStartOn: '2026-08-01' },
  balances: {
    vessels: [
      {
        vesselId: 'v-1',
        code: 'V1',
        capacityLiters: '5000.00',
        retired: false,
        productId: 'p-1',
        productName: 'Friulano 2026 (dato di prova)',
        liters: '3800.50',
      },
      {
        vesselId: 'v-2',
        code: 'B1',
        capacityLiters: '225.00',
        retired: false,
        productId: 'p-1',
        productName: 'Friulano 2026 (dato di prova)',
        liters: '400.00',
      },
    ],
    packaged: [],
    grapes: [],
  },
  options: { plots: null, establishments: null },
  operations: [
    {
      id: 'op-2',
      number: 2,
      year: 2026,
      kind: 'TRANSFER',
      occurredOn: '2026-08-10',
      counterpartyName: null,
      counterpartyVat: null,
      documentType: null,
      documentNumber: null,
      documentId: null,
      practiceVesselId: null,
      practiceSubstance: null,
      practiceQuantity: null,
      reason: null,
      notes: null,
      fieldPlotId: null,
      fieldPlotName: null,
      vineyard: null,
      grapeVariety: null,
      sugarContent: null,
      yieldPerQuintal: null,
      containers: null,
      containerLiters: null,
      lotCode: null,
      foodLotId: null,
      acceptedWarnings: ['Il vaso B1 supera la sua capacità (400 L su 225 L).'],
      warnings: ['Il vaso B1 supera la sua capacità (400 L su 225 L).'],
      movements: [
        {
          direction: 'OUT',
          vesselId: 'v-1',
          vesselCode: 'V1',
          productId: 'p-1',
          productName: 'Friulano 2026 (dato di prova)',
          liters: '400.00',
          unit: 'L',
        },
        {
          direction: 'IN',
          vesselId: 'v-2',
          vesselCode: 'B1',
          productId: 'p-1',
          productName: 'Friulano 2026 (dato di prova)',
          liters: '400.00',
          unit: 'L',
        },
      ],
      viaDelegation: true,
      createdAt: '2026-08-12T08:00:00Z',
      recordedOn: '2026-08-12',
      voidedAt: null,
      voidReason: null,
    },
    {
      id: 'op-1',
      number: 1,
      year: 2026,
      kind: 'LOSS',
      occurredOn: '2026-08-05',
      counterpartyName: null,
      counterpartyVat: null,
      documentType: null,
      documentNumber: null,
      documentId: null,
      practiceVesselId: null,
      practiceSubstance: null,
      practiceQuantity: null,
      reason: 'Perdita dalla valvola',
      notes: null,
      fieldPlotId: null,
      fieldPlotName: null,
      vineyard: null,
      grapeVariety: null,
      sugarContent: null,
      yieldPerQuintal: null,
      containers: null,
      containerLiters: null,
      lotCode: null,
      foodLotId: null,
      acceptedWarnings: [],
      warnings: [],
      movements: [
        {
          direction: 'OUT',
          vesselId: 'v-1',
          vesselCode: 'V1',
          productId: 'p-1',
          productName: 'Friulano 2026 (dato di prova)',
          liters: '50.00',
          unit: 'L',
        },
      ],
      viaDelegation: false,
      createdAt: '2026-08-05T08:00:00Z',
      recordedOn: null,
      voidedAt: '2026-08-06T08:00:00Z',
      voidReason: 'Litri sbagliati',
    },
  ],
  truncated: false,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the cellar operations (Fase 7D-2a)', () => {
  it('shows the register, the warnings, the voided operations and the content of the vessels', async () => {
    stub('ADMIN', {
      'GET /winery': () => ok(overview()),
      [`GET /winery/wineries/${WIN}/ledger`]: () => ok(ledger),
    });
    openAt('/cantina');
    await userEvent.click(await screen.findByRole('button', { name: 'Vasi vinari' }));
    expect(await screen.findByText('3.800,50 L · Friulano 2026 (dato di prova)')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Operazioni' }));
    expect(await screen.findByText('Op. 2/2026')).toBeTruthy();
    expect(screen.getByText(/400 L dal vaso V1/)).toBeTruthy();
    expect(screen.getByText(/400 L nel vaso B1/)).toBeTruthy();
    expect(screen.getByText(/tramite delega/)).toBeTruthy();
    expect(screen.getByText('Registrata il 12/08/2026 per il 10/08/2026')).toBeTruthy();
    expect(screen.getAllByText('Il vaso B1 supera la sua capacità (400 L su 225 L).')).toHaveLength(
      2,
    );
    expect(screen.getByText('Annullata')).toBeTruthy();
    expect(screen.getByText('Motivo dell’annullamento: Litri sbagliati')).toBeTruthy();
    // Only the operation in force can be voided.
    expect(screen.getAllByRole('button', { name: 'Annulla l’operazione' })).toHaveLength(1);

    await userEvent.selectOptions(screen.getByLabelText('Filtra per tipo'), 'LOSS');
    await waitFor(() =>
      expect(calls.some((c) => c.path.endsWith('/ledger') && c.method === 'GET')).toBe(true),
    );
  });

  it('saves an operation only after the person accepts the warnings', async () => {
    let tries = 0;
    stub('ADMIN', {
      'GET /winery': () => ok(overview()),
      [`GET /winery/wineries/${WIN}/ledger`]: () => ok({ ...ledger, operations: [] }),
      [`POST /winery/wineries/${WIN}/operations`]: () => {
        tries += 1;
        return tries === 1
          ? {
              status: 409,
              body: {
                success: false,
                error: {
                  code: 'WINERY_OPERATION_WARNINGS',
                  message: 'Controlla prima di salvare: Il vaso B1 supera la sua capacità.',
                },
              },
            }
          : {
              status: 201,
              body: {
                success: true,
                data: {
                  id: 'op-3',
                  number: 3,
                  year: 2026,
                  warnings: ['Il vaso B1 supera la sua capacità.'],
                },
              },
            };
      },
    });
    openAt('/cantina');
    await userEvent.click(await screen.findByRole('button', { name: 'Operazioni' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Registra un’operazione' }));
    await userEvent.selectOptions(screen.getByLabelText('Operazione'), 'TRANSFER');
    await userEvent.selectOptions(screen.getByLabelText('Dal vaso'), 'v-1');
    await userEvent.selectOptions(screen.getByLabelText('Al vaso'), 'v-2');
    await userEvent.type(screen.getByLabelText('Litri'), '300');
    const save = screen.getByRole('button', { name: 'Registra l’operazione' });
    await userEvent.click(save);
    expect(await screen.findByText(/Controlla prima di salvare/)).toBeTruthy();
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByLabelText('Ho letto gli avvisi e salvo lo stesso'));
    await userEvent.click(save);
    expect(await screen.findByText('Il vaso B1 supera la sua capacità.')).toBeTruthy();
    const posts = calls.filter((c) => c.method === 'POST' && c.path.endsWith('/operations'));
    expect(posts).toHaveLength(2);
    expect(posts[0]?.body).toMatchObject({
      kind: 'TRANSFER',
      fromVesselId: 'v-1',
      toVesselId: 'v-2',
      liters: '300',
      acceptWarnings: false,
    });
    expect(posts[1]?.body).toMatchObject({ acceptWarnings: true });
  });

  it('voids an operation with a reason', async () => {
    stub('ADMIN', {
      'GET /winery': () => ok(overview()),
      [`GET /winery/wineries/${WIN}/ledger`]: () => ok(ledger),
      'POST /winery/operations/op-2/void': () => ok({ id: 'op-2', warnings: [] }),
    });
    openAt('/cantina');
    await userEvent.click(await screen.findByRole('button', { name: 'Operazioni' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Annulla l’operazione' }));
    await userEvent.type(screen.getByLabelText('Motivo dell’annullamento'), 'Vaso sbagliato');
    await userEvent.click(screen.getByRole('button', { name: 'Annulla l’operazione' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/winery/operations/op-2/void')?.body).toEqual({
        reason: 'Vaso sbagliato',
      }),
    );
  });

  it('lets a member read the register without writing', async () => {
    stub('MEMBER', {
      'GET /winery': () => ok(overview(false)),
      [`GET /winery/wineries/${WIN}/ledger`]: () => ok(ledger),
    });
    openAt('/cantina');
    await userEvent.click(await screen.findByRole('button', { name: 'Operazioni' }));
    expect(await screen.findByText('Op. 2/2026')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Registra un’operazione' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Annulla l’operazione' })).toBeNull();
  });
});
