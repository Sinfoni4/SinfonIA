/**
 * Fase 4A-1: the catalog of products against a simulated API: the page «Prodotti», a product of
 * the company, the product chosen in a treatment, and what a member sees.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { describeAnomaly } from '../api/land';
import { authorizationText, verificationText } from '../api/products';
import {
  dataToForm,
  formToData,
  PRODUCT_KEY,
  productChoiceLabel,
  productChoicesPath,
  writeProduct,
  type ProductChoice,
  type SectorPlot,
  type SectorRecordKind,
} from '../api/sector';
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
    tenures: [{ id: 't1', kind: 'AFFITTO', validTo: '2030-11-10', share: null }],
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

const YEAR = new Date().getFullYear();
const PLAN = {
  campaign: YEAR,
  draft: [
    {
      id: 'c1',
      plotId: 'v1',
      plotName: 'Vigna alta',
      crop: 'Grano tenero',
      variety: 'Bologna',
      area: 6_000,
      start: 'SEMINA',
      startDate: `${YEAR}-03-10`,
      harvestDate: `${YEAR}-07-01`,
      notes: null,
    },
  ],
  versions: [
    {
      id: 'ver1',
      version: 1,
      approvedAt: `${YEAR}-02-01T10:00:00.000Z`,
      approvedBy: 'mario@azienda.it',
      lines: 1,
    },
  ],
  changed: true,
  previous: { v1: ['Soia'] },
  checks: [{ kind: 'PLOT_WITHOUT_PARCELS', label: 'Prato', plotId: 'x' }],
  cropNames: ['Grano tenero', 'Soia'],
};
const VERSION = {
  id: 'ver1',
  campaign: YEAR,
  version: 1,
  approvedAt: `${YEAR}-02-01T10:00:00.000Z`,
  approvedBy: 'mario@azienda.it',
  lines: [{ ...PLAN.draft[0], id: 'old', crop: 'Orzo', variety: null }],
};

const TREATMENT: SectorRecordKind = {
  kind: 'treatment',
  label: 'Trattamento fitosanitario',
  titleFields: ['product', 'crop'],
  dateField: 'date',
  plotLink: true,
  productLink: ['FITOSANITARIO', 'ALTRO'],
  fields: [
    { key: 'date', label: 'Data', type: 'date', required: true },
    { key: 'plot', label: 'Appezzamento', type: 'text', required: true, maxLength: 120 },
    { key: 'crop', label: 'Coltura', type: 'text', required: true, maxLength: 120 },
    { key: 'product', label: 'Prodotto commerciale', type: 'text', required: true },
  ],
};
const SECTOR_PLOTS: SectorPlot[] = [
  { id: 'v1', name: 'Vigna alta', area: 6_000, crops: { '2027': ['Vite'] } },
  { id: 'c1', name: 'Campo grande', area: 20_000, crops: {} },
];
const MATCHES = [
  {
    recordId: 'r1',
    title: 'Vite · Vigna alta',
    kind: 'harvest',
    date: '2027-06-30',
    plotText: 'vigna ALTA',
    proposed: { id: 'v1', name: 'Vigna alta' },
  },
];

const CHOICES: ProductChoice[] = [
  {
    id: 'pr1',
    name: 'Rame 35',
    registrationNumber: '12345',
    kind: 'FITOSANITARIO',
    verified: true,
    own: false,
  },
  {
    id: 'pr2',
    name: 'Macerato di ortica',
    registrationNumber: null,
    kind: 'ALTRO',
    verified: false,
    own: true,
  },
];
const PRODUCTS = [
  {
    id: 'pr1',
    scope: 'catalog',
    registrationNumber: '12345',
    name: 'Rame 35',
    holder: 'Titolare',
    formulation: 'WG',
    activeSubstances: 'Rame (ossicloruro) 35%',
    kind: 'FITOSANITARIO',
    source: 'Import',
    verification: 'VERIFIED',
    verifiedAt: '2026-12-01T10:00:00.000Z',
    label: { version: 2, validFrom: '2026-01-15', source: 'Decreto', notes: null, createdAt: '' },
    archivedAt: null,
  },
  {
    id: 'pr2',
    scope: 'company',
    registrationNumber: null,
    name: 'Macerato di ortica',
    holder: null,
    formulation: null,
    activeSubstances: null,
    kind: 'ALTRO',
    source: 'Inserito dall’azienda',
    verification: 'UNVERIFIED',
    verifiedAt: null,
    label: null,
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
              id: 'field_book',
              label: 'Quaderno di campagna',
              description: '',
              ready: true,
              dashboard: true,
              miniApp: true,
            },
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
      ok([
        {
          kind: 'FIELD_BOOK_CROP_NOT_IN_PLAN',
          label: 'Rame · Soia del 03/04/2027',
          recordId: 'r9',
          date: '2027-04-03',
          plot: 'Vigna alta',
          crop: 'Soia',
          campaign: 2027,
        },
      ]),
    'GET /land/field-book/matches': () => ok(MATCHES),
    'GET /products': () => ok({ items: PRODUCTS, total: 2, page: 1, totalPages: 1 }),
    'GET /products/choices': () => ok(CHOICES),
    'GET /products/pr1': () =>
      ok({ ...PRODUCTS[0], labels: [PRODUCTS[0].label, { ...PRODUCTS[0].label, version: 1 }] }),
    [`GET /land/area-summary/${YEAR}`]: () =>
      ok({
        campaign: YEAR,
        source: { kind: 'version', version: 2 },
        crops: [{ crop: 'Vite', area: 6_000, plots: ['Vigna alta'] }],
        totals: { held: 12_345, plots: 6_000, planned: 6_000 },
        heldWithoutArea: [],
      }),
    'GET /sector/field_book/records': () =>
      ok({
        feature: { id: 'field_book', label: 'Quaderno di campagna', description: '' },
        kinds: [TREATMENT],
        canManage: true,
        canVoid: true,
        people: [],
        plots: SECTOR_PLOTS,
        items: [],
        page: 1,
        limit: 20,
        total: 0,
        totalPages: 1,
      }),
    [`GET /land/crop-plans/${YEAR}`]: () => ok(PLAN),
    'GET /land/crop-plan-versions/ver1': () => ok(VERSION),
    'GET /documents': () =>
      ok({ items: [{ id: 'd2', title: 'Atto di acquisto' }], page: 1, total: 1 }),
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

describe('catalog of products (Fase 4A-1)', () => {
  it('links a product chosen from the list, and keeps what is written by hand', () => {
    expect(productChoiceLabel(CHOICES[0])).toBe('Rame 35 (reg. 12345)');
    expect(productChoiceLabel(CHOICES[1])).toBe('Macerato di ortica · non verificato');
    const chosen = writeProduct({}, 'Rame 35 (reg. 12345)', CHOICES);
    expect(chosen).toEqual({ product: 'Rame 35', [PRODUCT_KEY]: 'pr1' });
    expect(writeProduct(chosen, 'Rame 3', CHOICES)).toEqual({
      product: 'Rame 3',
      [PRODUCT_KEY]: '',
    });
    expect(formToData(TREATMENT, { ...chosen, date: '2027-03-01' })).toEqual({
      date: '2027-03-01',
      product: 'Rame 35',
      productId: 'pr1',
    });
    expect(dataToForm(TREATMENT, { product: 'Rame 35', productId: 'pr1' })[PRODUCT_KEY]).toBe(
      'pr1',
    );
    expect(productChoicesPath({ grantId: 'g1' }, 'ra', ['FITOSANITARIO'])).toBe(
      '/grants/g1/products/choices?q=ra&kinds=FITOSANITARIO',
    );
    expect(
      verificationText({
        scope: 'catalog',
        verification: 'VERIFIED',
        verifiedAt: '2026-12-01T10:00:00Z',
      }),
    ).toBe('Verificato il 01/12/2026');
    expect(
      describeAnomaly({
        kind: 'FIELD_BOOK_PRODUCT_UNKNOWN',
        label: 'X',
        recordId: 'r',
        product: 'Boh',
      }),
    ).toBe('Quaderno, X: il prodotto «Boh» non è scelto dal catalogo');
  });

  it('lists the products, opens one with its labels and adds a product of the company', async () => {
    let sent: unknown;
    api('ADMIN', {
      'POST /products': (c) => {
        sent = c.body;
        return { status: 201, body: { success: true, data: { id: 'pr3' } } };
      },
    });
    openAt('/prodotti');
    const table = await screen.findByRole('table', { name: 'Prodotti' });
    expect(within(table).getByText('Verificato il 01/12/2026')).toBeTruthy();
    expect(within(table).getByText("Dell'azienda, non verificato")).toBeTruthy();
    expect(within(table).getByText('versione 2 dal 15/01/2026')).toBeTruthy();
    const user = userEvent.setup();
    await user.click(within(table).getByRole('button', { name: 'Rame 35' }));
    const labels = await screen.findByRole('list', { name: 'Etichette di Rame 35' });
    expect(within(labels).getAllByText(/Versione/)).toHaveLength(2);
    // The catalog is not changed by a company.
    expect(screen.queryByRole('button', { name: 'Aggiungi la versione' })).toBeNull();

    const add = screen.getByRole('form', { name: "Nuovo prodotto dell'azienda" });
    await user.type(within(add).getByLabelText('Nome commerciale'), 'Sapone molle');
    await user.selectOptions(within(add).getByLabelText('Tipo'), 'ALTRO');
    await user.click(within(add).getByRole('button', { name: 'Aggiungi il prodotto' }));
    await waitFor(() =>
      expect(sent).toEqual({
        registrationNumber: null,
        name: 'Sapone molle',
        holder: null,
        formulation: null,
        activeSubstances: null,
        kind: 'ALTRO',
        source: null,
      }),
    );
  });

  it('chooses the product of the catalog in a treatment', async () => {
    api('ADMIN', {
      'POST /sector/field_book/records': () => ({
        status: 201,
        body: { success: true, data: { id: 'n1' } },
      }),
    });
    openAt('/settore/field_book');
    expect(
      (await screen.findByRole('link', { name: 'Prodotti del quaderno' })).getAttribute('href'),
    ).toBe('/app/prodotti');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Nuova voce' }));
    const form = screen.getByRole('form', { name: 'Nuova voce' });
    await user.type(within(form).getByLabelText('Data *'), '2026-03-01');
    await user.selectOptions(within(form).getByLabelText('Appezzamento *'), 'v1');
    await user.type(within(form).getByLabelText('Coltura *'), 'Vite');
    const product = within(form).getByLabelText(/Prodotto commerciale \*/);
    await user.type(product, 'Ra');
    await waitFor(() => expect(calls.some((c) => c.path === '/products/choices')).toBe(true));
    await user.clear(product);
    await user.type(product, 'Rame 35 (reg. 12345)');
    expect(within(form).getByText('Dal catalogo')).toBeTruthy();
    await user.click(within(form).getByRole('button', { name: 'Salva' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === '/sector/field_book/records')?.body,
      ).toEqual({
        kind: 'treatment',
        data: {
          date: '2026-03-01',
          plot: 'Vigna alta',
          crop: 'Vite',
          product: 'Rame 35',
          plotId: 'v1',
          productId: 'pr1',
        },
      }),
    );
  });

  it('says when a product is no longer authorized (SPE F6b)', () => {
    expect(
      productChoiceLabel({ ...CHOICES[0], problem: 'autorizzazione scaduta il 30/11/2026' }),
    ).toBe('Rame 35 (reg. 12345) · autorizzazione scaduta il 30/11/2026');
    expect(
      authorizationText({
        state: 'Revocato',
        expiresOn: null,
        revokedOn: '1983-07-14',
        problem: 'x',
      }),
    ).toBe('Revocato, revoca dal 14/07/1983');
    expect(
      describeAnomaly({
        kind: 'FIELD_BOOK_PRODUCT_AUTHORIZATION',
        label: 'X',
        recordId: 'r',
        product: 'Rame',
        state: 'EXPIRED',
        since: '2026-11-30',
      }),
    ).toContain('«Rame» risulta scaduta il 30/11/2026');
  });

  it('asks for revoked products only when wanted (SPE F6b)', async () => {
    api('MEMBER');
    openAt('/prodotti');
    await screen.findByRole('table', { name: 'Prodotti' });
    const urls = () => vi.mocked(fetch).mock.calls.map((c) => c[0] as string);
    expect(urls().some((u) => u.includes('all=true'))).toBe(false);
    await userEvent.click(screen.getByLabelText('Anche revocati e scaduti'));
    await waitFor(() => expect(urls().some((u) => u.includes('/products?all=true'))).toBe(true));
  });

  it('lets a member read the products without adding one', async () => {
    api('MEMBER');
    openAt('/prodotti');
    await screen.findByRole('table', { name: 'Prodotti' });
    expect(screen.queryByRole('button', { name: 'Aggiungi il prodotto' })).toBeNull();
  });
});
