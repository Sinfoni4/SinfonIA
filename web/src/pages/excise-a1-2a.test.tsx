/**
 * Fase ART-A1-2a (ART-32): the excise refund rates and the fuel suppliers in the platform console,
 * against a simulated API. Dati di prova.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { describePlatformAction } from '../api/platform';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const TABLE = 'b0000000-0000-4000-8000-000000000002';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });
const failure = (status: number, code: string, message = 'x'): Answer => ({
  status,
  body: { success: false, error: { code, message } },
});

const SUMMARY = {
  id: TABLE,
  quarter: '2026-Q3',
  version: 1,
  state: 'IN_REVIEW',
  verified: false,
  source: 'Fonti di settore sull’informativa ADM 642547',
  createdBy: 'autore@sinfonia.it',
  publishedBy: null,
  publishedAt: null,
  createdAt: '2026-12-16T10:00:00Z',
};

const DETAIL = {
  ...SUMMARY,
  reducedRatePer1000L: '403.22',
  sourceUrl: null,
  notes: null,
  rows: [
    {
      productClass: 'DIESEL',
      productLabel: 'Gasolio o HVO non conforme',
      quadro: 'A-1',
      from: '2026-07-01',
      to: '2026-07-03',
      normalRatePer1000L: '622.90',
      refundPer1000L: '219.68',
    },
    {
      productClass: 'DIESEL',
      productLabel: 'Gasolio o HVO non conforme',
      quadro: 'A-2',
      from: '2026-07-04',
      to: '2026-09-30',
      normalRatePer1000L: '672.90',
      refundPer1000L: '269.68',
    },
  ],
  problems: [],
  isAuthor: false,
  next: [
    { to: 'PUBLISHED', reason: false },
    { to: 'DRAFT', reason: true },
    { to: 'REJECTED', reason: true },
  ],
  events: [
    {
      fromState: null,
      toState: 'DRAFT',
      reason: null,
      changedBy: 'autore@sinfonia.it',
      at: '2026-12-16T10:00:00Z',
    },
    {
      fromState: 'DRAFT',
      toState: 'IN_REVIEW',
      reason: null,
      changedBy: 'autore@sinfonia.it',
      at: '2026-12-16T10:05:00Z',
    },
  ],
};

const SUPPLIER = {
  id: 'c0000000-0000-4000-8000-000000000003',
  name: 'Consorzio di prova',
  vatNumber: '01234567890',
  plantType: 'PRIVATE',
  plantLabel: 'Impianto privato (distribuzione automatica)',
  dateRule: 'EDAS',
  dateRuleLabel: 'Giorno di arrivo del gasolio (e-DAS)',
  reader: 'GENERIC',
  notes: null,
  archived: false,
  updatedAt: '2026-12-16T10:00:00Z',
};

let calls: Call[];

function api(routes: Record<string, (c: Call) => Answer>) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/platform-token': () => ok({ accessToken: 'ptok', expiresIn: 600 }),
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'gestore@sinfonia.it',
        organizations: [{ orgId: ORG, name: 'Cooperativa Alfa', role: 'ADMIN' }],
        platform: true,
        current: { orgId: ORG, role: 'ADMIN' },
      }),
    'GET /platform/me': () =>
      ok({
        userId: 'u-1',
        email: 'gestore@sinfonia.it',
        organizations: [{ orgId: ORG, name: 'Cooperativa Alfa', role: 'ADMIN' }],
      }),
    'GET /platform/excise/rate-tables': () => ok([SUMMARY]),
    [`GET /platform/excise/rate-tables/${TABLE}`]: () => ok(DETAIL),
    'GET /platform/excise/suppliers': () => ok([SUPPLIER]),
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
      const answer = (routes[key] ?? base[key])?.(call) ?? failure(404, 'NOT_FOUND');
      return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
    }),
  );
}

function openAt(path: string) {
  localStorage.clear();
  localStorage.setItem('sinfonia.lastOrganization', 'platform');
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

const sent = (method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path);

beforeEach(() => vi.unstubAllGlobals());

describe('excise rates in the platform console (ART-A1-2a)', () => {
  it('lists the tables with their state and whether they are verified', async () => {
    api({});
    openAt('/piattaforma/accise');
    const table = await screen.findByRole('table', { name: 'Tabelle delle aliquote' });
    expect(within(table).getByRole('link', { name: '3° trimestre 2026' })).toBeTruthy();
    expect(within(table).getByText('non verificata')).toBeTruthy();
    expect(within(table).getByText(/In revisione/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Aliquote accise' })).toBeTruthy();
  });

  it('loads a JSON file as a draft and opens it', async () => {
    let created: unknown;
    api({
      'POST /platform/excise/rate-tables': (c) => {
        created = c.body;
        return ok({ id: TABLE, quarter: '2026-Q3', version: 2, problems: [] });
      },
    });
    openAt('/piattaforma/accise');
    const file = new File([JSON.stringify({ quarter: '2026-Q3', rows: [] })], 'q3.json', {
      type: 'application/json',
    });
    await userEvent.upload(await screen.findByLabelText('File (.json)'), file);
    await userEvent.click(screen.getByRole('button', { name: 'Carica come bozza' }));
    await waitFor(() => expect(created).toEqual({ quarter: '2026-Q3', rows: [] }));
    expect(await screen.findByRole('heading', { name: /versione 1/ })).toBeTruthy();
  });

  it('says it when the file is not JSON', async () => {
    api({});
    openAt('/piattaforma/accise');
    const file = new File(['non è json'], 'q3.json', { type: 'application/json' });
    await userEvent.upload(await screen.findByLabelText('File (.json)'), file);
    await userEvent.click(screen.getByRole('button', { name: 'Carica come bozza' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/non è un JSON/);
    expect(sent('POST', '/platform/excise/rate-tables')).toHaveLength(0);
  });

  it('shows the rows in Italian and publishes; rejecting asks a reason', async () => {
    api({
      [`POST /platform/excise/rate-tables/${TABLE}/state`]: () =>
        ok({ id: TABLE, state: 'PUBLISHED' }),
    });
    openAt(`/piattaforma/accise/${TABLE}`);
    const rows = await screen.findByRole('table', { name: 'Righe della tabella' });
    expect(within(rows).getByText('04/07/2026')).toBeTruthy();
    expect(within(rows).getByText('269,68')).toBeTruthy();
    expect(screen.getByText(/403,22 € per 1.000 litri/)).toBeTruthy();
    expect(screen.getByText(/Controlli superati/)).toBeTruthy();
    const reject = screen.getByRole<HTMLButtonElement>('button', { name: 'Respingi' });
    expect(reject.disabled).toBe(true);
    await userEvent.type(screen.getByLabelText(/Motivo/), 'Importi da ricontrollare');
    expect(reject.disabled).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Pubblica' }));
    await waitFor(() =>
      expect(sent('POST', `/platform/excise/rate-tables/${TABLE}/state`)[0]?.body).toEqual({
        to: 'PUBLISHED',
        reason: 'Importi da ricontrollare',
      }),
    );
  });

  it('shows the reason of the server when a step is refused', async () => {
    api({
      [`POST /platform/excise/rate-tables/${TABLE}/state`]: () =>
        failure(409, 'EXCISE_RATES_SAME_PERSON', 'Serve un’altra persona per pubblicarla'),
    });
    openAt(`/piattaforma/accise/${TABLE}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Pubblica' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Serve un’altra persona per pubblicarla',
    );
  });

  it('tells the author that someone else publishes, and lists the failed checks', async () => {
    api({
      [`GET /platform/excise/rate-tables/${TABLE}`]: () =>
        ok({
          ...DETAIL,
          isAuthor: true,
          next: [{ to: 'DRAFT', reason: true }],
          problems: ['Gasolio o HVO non conforme: nessuna aliquota dal 2026-09-26 al 2026-09-30.'],
        }),
    });
    openAt(`/piattaforma/accise/${TABLE}`);
    expect(await screen.findByText(/la pubblica o la respinge un’altra persona/)).toBeTruthy();
    expect(screen.getByText(/nessuna aliquota dal 2026-09-26/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Pubblica' })).toBeNull();
  });
});

describe('fuel suppliers in the platform console (ART-A1-2a)', () => {
  it('lists the suppliers and adds a road station, whose day is always the refuelling', async () => {
    api({ 'POST /platform/excise/suppliers': () => ok(SUPPLIER) });
    openAt('/piattaforma/fornitori-carburante');
    const table = await screen.findByRole('table', { name: 'Fornitori di carburante' });
    expect(within(table).getByText('Consorzio di prova')).toBeTruthy();
    expect(within(table).getByText('Giorno di arrivo del gasolio (e-DAS)')).toBeTruthy();

    await userEvent.type(
      screen.getByLabelText('Nome', { selector: '#new-supplier-name' }),
      'Stazione di prova',
    );
    await userEvent.type(
      screen.getByLabelText('Partita IVA', { selector: '#new-supplier-vat' }),
      '09876543210',
    );
    expect(
      screen.getByLabelText<HTMLSelectElement>('Giorno che decide l’aliquota', {
        selector: '#new-supplier-rule',
      }).disabled,
    ).toBe(true);
    await userEvent.selectOptions(
      screen.getByLabelText('Lettura delle fatture', { selector: '#new-supplier-reader' }),
      'SAVO',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Aggiungi il fornitore' }));
    await waitFor(() =>
      expect(sent('POST', '/platform/excise/suppliers')[0]?.body).toEqual({
        name: 'Stazione di prova',
        vatNumber: '09876543210',
        plantType: 'ROAD',
        dateRule: 'REFUEL',
        reader: 'SAVO',
        notes: null,
      }),
    );
  });

  it('archives a supplier', async () => {
    api({
      [`POST /platform/excise/suppliers/${SUPPLIER.id}/archive`]: () =>
        ok({ ...SUPPLIER, archived: true }),
    });
    openAt('/piattaforma/fornitori-carburante');
    await userEvent.click(await screen.findByRole('button', { name: 'Archivia' }));
    await waitFor(() =>
      expect(sent('POST', `/platform/excise/suppliers/${SUPPLIER.id}/archive`)).toHaveLength(1),
    );
  });

  it('the console log speaks of excise tables and suppliers', () => {
    const row = (action: string, details: Record<string, string>) => ({
      id: 'r',
      at: '2026-12-16T10:00:00Z',
      action,
      actorEmail: 'gestore@sinfonia.it',
      organization: null,
      targetEmail: null,
      details,
    });
    expect(
      describePlatformAction(row('EXCISE_RATES_PUBLISHED', { name: 'Aliquote accise 2026-Q3 v1' })),
    ).toBe('Aliquote accise 2026-Q3 v1: pubblicata');
    expect(
      describePlatformAction(
        row('EXCISE_RATES_REJECTED', { name: 'Aliquote accise 2026-Q3 v2', reason: 'Da rifare' }),
      ),
    ).toBe('Aliquote accise 2026-Q3 v2: respinta: Da rifare');
    expect(describePlatformAction(row('EXCISE_SUPPLIER_CREATED', { name: 'SAVO' }))).toBe(
      'Fornitori carburante: aggiunto SAVO',
    );
  });
});
