/**
 * Fase 7D-2b (AGR-04): grapes in kilograms, the vinification into several vessels with its yield,
 * the bottling with containers and lot code, and the HACCP lot offered only when an establishment
 * can be used and created only when the person ticks it.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { WineOperation, Winery, WineryLedger, WineryOverview } from '../api/winery';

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

const base: Omit<
  WineOperation,
  'id' | 'number' | 'kind' | 'movements' | 'occurredOn' | 'createdAt'
> = {
  year: 2026,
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
  acceptedWarnings: [],
  warnings: [],
  viaDelegation: false,
  recordedOn: null,
  voidedAt: null,
  voidReason: null,
};

const ledger = (establishments: { id: string; name: string }[] | null): WineryLedger => ({
  winery: { id: WIN, name: 'Cantina di Borgo (dato di prova)', registerStartOn: '2026-08-01' },
  balances: {
    vessels: [],
    packaged: [
      { productId: 'p-1', productName: 'Friulano 2026 (dato di prova)', liters: '300.00' },
    ],
    grapes: [{ productId: 'p-2', productName: 'Uve Friulano', kg: '1000.50' }],
  },
  options: { plots: [{ id: 'plot-1', name: 'Vigna Ronchi (dato di prova)' }], establishments },
  operations: [
    {
      ...base,
      id: 'op-3',
      number: 3,
      kind: 'BOTTLING',
      occurredOn: '2026-10-01',
      createdAt: '2026-10-01T08:00:00Z',
      containers: 400,
      containerLiters: '0.75',
      lotCode: 'L26-001',
      foodLotId: 'lot-1',
      movements: [
        {
          direction: 'OUT',
          vesselId: 'v-1',
          vesselCode: 'V1',
          productId: 'p-1',
          productName: 'Friulano 2026 (dato di prova)',
          liters: '300.00',
          unit: 'L',
        },
      ],
    },
    {
      ...base,
      id: 'op-2',
      number: 2,
      kind: 'VINIFICATION',
      occurredOn: '2026-09-07',
      createdAt: '2026-09-07T08:00:00Z',
      yieldPerQuintal: '78.00',
      movements: [
        {
          direction: 'OUT',
          vesselId: null,
          vesselCode: null,
          productId: 'p-2',
          productName: 'Uve Friulano',
          liters: '1000.00',
          unit: 'KG',
        },
      ],
    },
    {
      ...base,
      id: 'op-1',
      number: 1,
      kind: 'GRAPES_IN',
      occurredOn: '2026-09-05',
      createdAt: '2026-09-05T08:00:00Z',
      fieldPlotId: 'plot-1',
      fieldPlotName: 'Vigna Ronchi (dato di prova)',
      grapeVariety: 'Friulano',
      sugarContent: '19,5 °Babo',
      movements: [],
    },
  ],
  truncated: false,
});

const ops = () => calls.filter((c) => c.method === 'POST' && c.path.endsWith('/operations'));

const created = (): Answer => ({
  status: 201,
  body: { success: true, data: { id: 'op-9', number: 9, year: 2026, warnings: [] } },
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('grapes, vinification and bottling (Fase 7D-2b)', () => {
  it('shows the grapes in kilograms, the yield and the bottling with its lot', async () => {
    stub('ADMIN', {
      'GET /winery': () => ok(overview()),
      [`GET /winery/wineries/${WIN}/ledger`]: () => ok(ledger(null)),
    });
    openAt('/cantina');
    await userEvent.click(await screen.findByRole('button', { name: 'Operazioni' }));
    expect(await screen.findByText('Uve in carico')).toBeTruthy();
    expect(screen.getByText('Uve Friulano: 1.000,50 kg')).toBeTruthy();
    expect(screen.getByText(/1.000 kg dalle uve in carico/)).toBeTruthy();
    expect(screen.getByText('Resa: 78 L/q')).toBeTruthy();
    expect(screen.getByText('Provenienza: Vigna Ronchi (dato di prova)')).toBeTruthy();
    expect(screen.getByText('Vitigno: Friulano · Grado zuccherino: 19,5 °Babo')).toBeTruthy();
    expect(screen.getByText(/400 contenitori da 0,75 L · lotto L26-001/)).toBeTruthy();
    expect(screen.getByText(/lotto HACCP creato/)).toBeTruthy();
  });

  it('records grapes from a plot and a vinification into two vessels', async () => {
    stub('ADMIN', {
      'GET /winery': () => ok(overview()),
      [`GET /winery/wineries/${WIN}/ledger`]: () => ok(ledger(null)),
      [`POST /winery/wineries/${WIN}/operations`]: created,
    });
    openAt('/cantina');
    await userEvent.click(await screen.findByRole('button', { name: 'Operazioni' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Registra un’operazione' }));
    await userEvent.selectOptions(screen.getByLabelText('Operazione'), 'GRAPES_IN');
    await userEvent.selectOptions(screen.getByLabelText('Uve'), 'p-2');
    await userEvent.type(screen.getByLabelText('Chili'), '1000');
    await userEvent.selectOptions(screen.getByLabelText('Provenienza'), 'plot');
    await userEvent.selectOptions(screen.getByLabelText('Appezzamento'), 'plot-1');
    await userEvent.type(screen.getByLabelText('Vitigno'), 'Friulano');
    await userEvent.click(screen.getByRole('button', { name: 'Registra l’operazione' }));
    await waitFor(() =>
      expect(
        calls.filter((c) => c.method === 'POST' && c.path.endsWith('/operations')),
      ).toHaveLength(1),
    );
    expect(ops()[0]?.body).toMatchObject({
      kind: 'GRAPES_IN',
      grapesProductId: 'p-2',
      kg: '1000',
      fieldPlotId: 'plot-1',
      grapeVariety: 'Friulano',
    });

    await userEvent.click(await screen.findByRole('button', { name: 'Registra un’operazione' }));
    await userEvent.selectOptions(screen.getByLabelText('Operazione'), 'VINIFICATION');
    await userEvent.selectOptions(screen.getByLabelText('Uve lavorate'), 'p-2');
    await userEvent.type(screen.getByLabelText('Chili di uve'), '1000');
    await userEvent.selectOptions(screen.getByLabelText('Prodotto ottenuto (mosto o vino)'), 'p-1');
    await userEvent.click(screen.getByRole('button', { name: 'Aggiungi un vaso' }));
    const targets = screen.getAllByLabelText('Vaso di destinazione');
    const liters = screen.getAllByLabelText('Litri nel vaso');
    await userEvent.selectOptions(targets[0], 'v-1');
    await userEvent.type(liters[0], '400');
    await userEvent.selectOptions(targets[1], 'v-2');
    await userEvent.type(liters[1], '200');
    await userEvent.click(screen.getByRole('button', { name: 'Registra l’operazione' }));
    await waitFor(() =>
      expect(
        calls.filter((c) => c.method === 'POST' && c.path.endsWith('/operations')),
      ).toHaveLength(2),
    );
    expect(ops()[1]?.body).toMatchObject({
      kind: 'VINIFICATION',
      grapesProductId: 'p-2',
      kg: '1000',
      productId: 'p-1',
      targets: [
        { vesselId: 'v-1', liters: '400' },
        { vesselId: 'v-2', liters: '200' },
      ],
    });
  });

  it('offers the HACCP lot only when an establishment can be used, and only if ticked', async () => {
    stub('ADMIN', {
      'GET /winery': () => ok(overview()),
      [`GET /winery/wineries/${WIN}/ledger`]: () =>
        ok(ledger([{ id: 'est-1', name: 'Cantina (dato di prova)' }])),
      [`POST /winery/wineries/${WIN}/operations`]: created,
    });
    openAt('/cantina');
    await userEvent.click(await screen.findByRole('button', { name: 'Operazioni' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Registra un’operazione' }));
    await userEvent.selectOptions(screen.getByLabelText('Operazione'), 'BOTTLING');
    await userEvent.selectOptions(screen.getByLabelText('Dal vaso'), 'v-1');
    await userEvent.selectOptions(screen.getByLabelText('Prodotto imbottigliato'), 'p-1');
    await userEvent.type(screen.getByLabelText('Litri imbottigliati'), '300');
    await userEvent.type(screen.getByLabelText('Numero di contenitori'), '400');
    await userEvent.type(screen.getByLabelText('Codice del lotto'), 'L26-001');
    const box = screen.getByLabelText<HTMLInputElement>('Crea anche il lotto HACCP');
    expect(box.checked).toBe(false);
    await userEvent.click(box);
    await userEvent.selectOptions(screen.getByLabelText('Stabilimento HACCP'), 'est-1');
    await userEvent.click(screen.getByRole('button', { name: 'Registra l’operazione' }));
    await waitFor(() => expect(ops()).toHaveLength(1));
    expect(ops()[0]?.body).toMatchObject({
      kind: 'BOTTLING',
      vesselId: 'v-1',
      productId: 'p-1',
      liters: '300',
      containers: 400,
      containerLiters: '0,75',
      lotCode: 'L26-001',
      haccpEstablishmentId: 'est-1',
    });
  });

  it('hides the HACCP box when no establishment can be used', async () => {
    stub('ADMIN', {
      'GET /winery': () => ok(overview()),
      [`GET /winery/wineries/${WIN}/ledger`]: () => ok(ledger(null)),
    });
    openAt('/cantina');
    await userEvent.click(await screen.findByRole('button', { name: 'Operazioni' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Registra un’operazione' }));
    await userEvent.selectOptions(screen.getByLabelText('Operazione'), 'BOTTLING');
    expect(screen.getByLabelText('Codice del lotto')).toBeTruthy();
    expect(screen.queryByLabelText('Crea anche il lotto HACCP')).toBeNull();
  });
});
