/**
 * Fase 4A-2: equipment and operators against a simulated API: the page «Attrezzature e
 * operatori», a new operator with a licence, both chosen in a treatment, the checks.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { licenseText } from '../api/equipment';
import { describeAnomaly } from '../api/land';
import {
  dataToForm,
  EQUIPMENT_KEY,
  formToData,
  OPERATOR_KEY,
  OTHER_CHOICE,
  registryChoice,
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
  registryLink: true,
  fields: [
    { key: 'date', label: 'Data', type: 'date', required: true },
    { key: 'plot', label: 'Appezzamento', type: 'text', required: true, maxLength: 120 },
    { key: 'crop', label: 'Coltura', type: 'text', required: true, maxLength: 120 },
    { key: 'product', label: 'Prodotto commerciale', type: 'text', required: true },
    { key: 'operator', label: 'Operatore', type: 'text', maxLength: 120 },
    { key: 'equipment', label: 'Attrezzatura', type: 'text', maxLength: 120 },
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

const OPERATORS = [
  {
    id: 'o1',
    name: 'Anna Bianchi',
    userId: null,
    license: { id: 'l1', title: 'Anna Bianchi', expiresOn: '2030-12-31', state: 'VALID' },
    licenseState: 'VALID',
    notes: null,
    archivedAt: null,
  },
  {
    id: 'o2',
    name: 'Bruno Neri',
    userId: null,
    license: null,
    licenseState: 'NONE',
    notes: null,
    archivedAt: null,
  },
];
const EQUIPMENT = [
  {
    id: 'e1',
    name: 'Atomizzatore',
    kind: 'IRRORATRICE',
    identifier: 'AB123',
    functionalCheckDue: '2025-03-31',
    checkExpired: true,
    notes: null,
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
    'GET /equipment': () => ok(EQUIPMENT),
    'GET /operators': () => ok(OPERATORS),
    'GET /operators/choices': () =>
      ok({
        licenses: [{ id: 'l9', title: 'Carla Verdi', expiresOn: '2029-05-31' }],
        people: [{ id: 'u9', label: 'carla@azienda.it' }],
      }),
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
        operators: [{ id: 'o1', name: 'Anna Bianchi' }],
        equipment: [{ id: 'e1', name: 'Atomizzatore' }],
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

describe('equipment and operators (Fase 4A-2)', () => {
  it('turns operator and equipment into lists, and sends those of the company', () => {
    const lists = { operators: [{ id: 'o1', name: 'Anna Bianchi' }], equipment: [] };
    const operator = registryChoice(TREATMENT, 'operator', lists, {});
    expect(operator?.options.map((o) => o.label)).toEqual([
      'Anna Bianchi',
      'Altro operatore (scrivilo)',
    ]);
    const chosen = operator!.choose('o1');
    expect(chosen).toMatchObject({ [OPERATOR_KEY]: 'o1', operator: 'Anna Bianchi' });
    // No equipment: written by hand as before.
    expect(registryChoice(TREATMENT, 'equipment', lists, {})).toBeNull();
    expect(formToData(TREATMENT, { ...chosen, date: '2027-03-01' })).toEqual({
      date: '2027-03-01',
      operator: 'Anna Bianchi',
      operatorId: 'o1',
    });
    expect(
      formToData(TREATMENT, { [OPERATOR_KEY]: OTHER_CHOICE, operator: 'Gino', date: '2027-03-01' }),
    ).toEqual({ operator: 'Gino', date: '2027-03-01' });
    expect(dataToForm(TREATMENT, { equipment: 'Vecchio' })[EQUIPMENT_KEY]).toBe(OTHER_CHOICE);
    expect(licenseText({ license: null, licenseState: 'NONE' })).toBe('Nessun patentino');
    expect(
      licenseText({
        license: { id: 'l', title: 'x', expiresOn: '2027-01-31', state: 'EXPIRED' },
        licenseState: 'EXPIRED',
      }),
    ).toBe('Scaduto il 31/01/2027');
    expect(
      describeAnomaly({
        kind: 'FIELD_BOOK_EQUIPMENT_CHECK',
        label: 'X',
        recordId: 'r',
        equipment: 'Atomizzatore',
        due: '2027-04-30',
      }),
    ).toBe('Quaderno, X: il controllo funzionale di Atomizzatore era scaduto il 30/04/2027');
    expect(
      describeAnomaly({
        kind: 'FIELD_BOOK_OPERATOR_LICENSE',
        label: 'X',
        recordId: 'r',
        operator: 'Bruno',
        expiresOn: null,
      }),
    ).toBe('Quaderno, X: Bruno non ha un patentino collegato');
  });

  it('lists equipment and operators and adds an operator with a licence', async () => {
    let sent: unknown;
    api('ADMIN', {
      'POST /operators': (c) => {
        sent = c.body;
        return { status: 201, body: { success: true, data: { id: 'o3' } } };
      },
    });
    openAt('/attrezzature');
    const equipment = await screen.findByRole('table', { name: 'Attrezzature' });
    expect(within(equipment).getByText('scaduto il 31/03/2025')).toBeTruthy();
    const operators = await screen.findByRole('table', { name: 'Operatori' });
    expect(within(operators).getByText('Valido fino al 31/12/2030')).toBeTruthy();
    expect(within(operators).getByText('Nessun patentino')).toBeTruthy();

    const user = userEvent.setup();
    const form = screen.getByRole('form', { name: 'Nuovo operatore' });
    await user.type(within(form).getByLabelText('Nome'), 'Carla Verdi');
    await screen.findByRole('option', { name: /Carla Verdi · scade il 31\/05\/2029/ });
    await user.selectOptions(within(form).getByLabelText('Patentino prodotti fitosanitari'), 'l9');
    await user.selectOptions(
      within(form).getByLabelText('Persona in SinfonIA (facoltativa)'),
      'u9',
    );
    await user.click(within(form).getByRole('button', { name: "Aggiungi l'operatore" }));
    await waitFor(() =>
      expect(sent).toEqual({
        name: 'Carla Verdi',
        userId: 'u9',
        licenseRecordId: 'l9',
        notes: null,
      }),
    );
  });

  it('chooses operator and equipment in a treatment', async () => {
    api('ADMIN', {
      'POST /sector/field_book/records': () => ({
        status: 201,
        body: { success: true, data: { id: 'n1' } },
      }),
    });
    openAt('/settore/field_book');
    expect(
      (await screen.findByRole('link', { name: 'Attrezzature e operatori' })).getAttribute('href'),
    ).toBe('/app/attrezzature');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Nuova voce' }));
    const form = screen.getByRole('form', { name: 'Nuova voce' });
    await user.type(within(form).getByLabelText('Data *'), '2026-03-01');
    await user.selectOptions(within(form).getByLabelText('Appezzamento *'), 'v1');
    await user.type(within(form).getByLabelText('Coltura *'), 'Vite');
    await user.type(within(form).getByLabelText(/Prodotto commerciale \*/), 'Rame');
    await user.selectOptions(within(form).getByLabelText('Operatore'), 'o1');
    await user.selectOptions(within(form).getByLabelText('Attrezzatura'), 'e1');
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
          product: 'Rame',
          operator: 'Anna Bianchi',
          equipment: 'Atomizzatore',
          plotId: 'v1',
          operatorId: 'o1',
          equipmentId: 'e1',
        },
      }),
    );
  });

  it('lets a member read equipment and operators without changing them', async () => {
    api('MEMBER');
    openAt('/attrezzature');
    await screen.findByRole('table', { name: 'Attrezzature' });
    expect(screen.queryByRole('form', { name: 'Nuova attrezzatura' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Archivia' })).toBeNull();
    expect(calls.some((c) => c.path === '/operators/choices')).toBe(false);
  });
});
