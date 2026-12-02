/**
 * Fase 3D: the field book linked to the land, against a simulated API: plot and crop chosen from
 * lists, old entries linked to a plot, the areas of a campaign and the checks.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { describeAnomaly, summarySource } from '../api/land';
import {
  dataToForm,
  formToData,
  linkedChoice,
  OTHER_CHOICE,
  PLOT_KEY,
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

describe('field book and land (Fase 3D)', () => {
  it('turns plot and crop into lists, and sends the plot of the company', () => {
    const plot = linkedChoice(TREATMENT, 'plot', SECTOR_PLOTS, {});
    expect(plot?.options.map((o) => o.label)).toEqual([
      'Vigna alta',
      'Campo grande',
      'Altro appezzamento (scrivilo)',
    ]);
    const chosen = plot!.choose('v1');
    expect(chosen).toMatchObject({ [PLOT_KEY]: 'v1', plot: 'Vigna alta' });
    // No crops before the date says the year; then those of the plan of that year.
    expect(linkedChoice(TREATMENT, 'crop', SECTOR_PLOTS, chosen)).toBeNull();
    const crop = linkedChoice(TREATMENT, 'crop', SECTOR_PLOTS, { ...chosen, date: '2027-03-01' });
    expect(crop?.options.map((o) => o.value)).toEqual(['Vite', OTHER_CHOICE]);
    expect(crop!.choose(OTHER_CHOICE)).toMatchObject({ crop: '' });
    expect(
      formToData(TREATMENT, { ...chosen, date: '2027-03-01', crop: 'Vite', product: 'Rame' }),
    ).toEqual({
      date: '2027-03-01',
      plot: 'Vigna alta',
      crop: 'Vite',
      product: 'Rame',
      plotId: 'v1',
    });
    // Written by hand: no plot of the company is sent.
    expect(
      formToData(TREATMENT, { [PLOT_KEY]: OTHER_CHOICE, plot: 'Orto', date: '2027-03-01' }),
    ).toEqual({ plot: 'Orto', date: '2027-03-01' });
    expect(dataToForm(TREATMENT, { plot: 'Orto' })[PLOT_KEY]).toBe(OTHER_CHOICE);
    expect(dataToForm(TREATMENT, { plot: 'Vigna alta', plotId: 'v1' })[PLOT_KEY]).toBe('v1');
    // Another register, or no plots: the field is written as usual.
    expect(linkedChoice({ ...TREATMENT, plotLink: false }, 'plot', SECTOR_PLOTS, {})).toBeNull();
    expect(linkedChoice(TREATMENT, 'plot', [], {})).toBeNull();
    expect(summarySource({ kind: 'draft' })).toBe('Dalla bozza: nessuna versione approvata.');
  });

  it('chooses plot and crop in a new treatment', async () => {
    api('ADMIN', {
      'POST /sector/field_book/records': () => ({
        status: 201,
        body: { success: true, data: { id: 'n1' } },
      }),
    });
    openAt('/settore/field_book');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Nuova voce' }));
    const form = screen.getByRole('form', { name: 'Nuova voce' });
    await user.type(within(form).getByLabelText('Data *'), '2027-03-01');
    await user.selectOptions(within(form).getByLabelText('Appezzamento *'), 'v1');
    await user.selectOptions(within(form).getByLabelText('Coltura *'), 'Vite');
    await user.type(within(form).getByLabelText('Prodotto commerciale *'), 'Rame');
    await user.click(within(form).getByRole('button', { name: 'Salva' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === '/sector/field_book/records')?.body,
      ).toEqual({
        kind: 'treatment',
        data: {
          date: '2027-03-01',
          plot: 'Vigna alta',
          crop: 'Vite',
          product: 'Rame',
          plotId: 'v1',
        },
      }),
    );
  });

  it('shows the checks of the field book, links an old entry and sums the areas', async () => {
    let linked: unknown;
    api('ADMIN', {
      'POST /land/field-book/matches/r1/confirm': (c) => {
        linked = c.body;
        return ok({ id: 'r1', plot: 'Vigna alta' });
      },
    });
    openAt('/terreni');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Da verificare' }));
    expect(
      await screen.findByText(
        'Quaderno, Rame · Soia del 03/04/2027: «Soia» non risulta su Vigna alta il 03/04/2027 nel piano colturale 2027',
      ),
    ).toBeTruthy();
    const list = await screen.findByRole('list', { name: 'Voci del quaderno da collegare' });
    expect(within(list).getByText(/scritto «vigna ALTA»/)).toBeTruthy();
    await user.click(within(list).getByRole('button', { name: 'Conferma «Vigna alta»' }));
    await waitFor(() => expect(linked).toEqual({ plotId: 'v1' }));

    await user.click(screen.getByRole('button', { name: 'Piano colturale' }));
    const crops = await screen.findByRole('table', { name: `Superfici per coltura ${YEAR}` });
    expect(within(crops).getByText('0,6000 ha')).toBeTruthy();
    expect(screen.getByText('Dalla versione 2 approvata.')).toBeTruthy();
    expect(
      screen.getByText(/Terreni condotti oggi \(superficie catastale\): 1,2345 ha/),
    ).toBeTruthy();
  });

  it('lets a member read the checks without linking entries', async () => {
    api('MEMBER');
    openAt('/terreni');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Da verificare' }));
    await screen.findByText(/non risulta su Vigna alta/);
    expect(screen.queryByRole('list', { name: 'Voci del quaderno da collegare' })).toBeNull();
    expect(calls.some((c) => c.path === '/land/field-book/matches')).toBe(false);
    expect(
      describeAnomaly({
        kind: 'FIELD_BOOK_PLOT_ARCHIVED',
        label: 'X',
        recordId: 'r',
        date: '2027-02-01',
      }),
    ).toBe("Quaderno, X: l'appezzamento era già archiviato il 01/02/2027");
  });
});
