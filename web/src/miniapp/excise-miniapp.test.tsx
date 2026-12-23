/**
 * Fase ART-A4b: the excise refund in the Mini App against a simulated API. The refund of the
 * quarter read only, an invoice validated from the phone, photos of an invoice uploaded, a vehicle
 * confirmed and the km of the quarter. Every figure is a «dato di prova».
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown; files: number };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const INV = 'i0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

let calls: Call[];

const sectorFeatures = [
  {
    id: 'excise_refund',
    label: 'Rimborso accise gasolio',
    description: '',
    ready: true,
    dashboard: true,
    miniApp: true,
  },
];

const refund = {
  quarter: '2026-Q3',
  rateTable: { quarter: '2026-Q3', version: 1, verified: true },
  totals: { liters: '3662.34', refund: '899.95' },
  blocking: 1,
  anomalies: [
    {
      code: 'KM_TO_CONFIRM',
      blocking: true,
      message: 'Km di AA000AA da confermare (dato di prova).',
    },
  ],
  current: null,
  changed: false,
  declarations: [],
};

const vehicle = {
  id: 'v-2',
  plate: 'EF456GH',
  kind: 'TRUCK',
  kindLabel: 'Motrice',
  euroClass: 6,
  maxMassKg: 18000,
  special: false,
  unit: 'KM',
  status: 'TO_CONFIRM',
  notes: 'Nota di prova',
  archived: false,
};

const overview = {
  quarter: '2026-Q3',
  vehicles: [vehicle],
  readings: [],
  missingReadings: ['EF456GH'],
  canManage: true,
};

const summary = {
  id: INV,
  number: '0001419/2026',
  issueDate: '2026-07-31',
  kind: 'INVOICE',
  supplier: 'Consorzio S.A.V.O. (dato di prova)',
  dieselLiters: '3662.34',
  state: 'TO_REVIEW',
  stateLabel: 'Da rivedere',
  blocking: 0,
  warnings: 1,
};

function stub(routes: Record<string, (c: Call) => Answer> = {}) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/telegram-webapp': () =>
      ok({
        userId: 'u-1',
        organizations: [{ orgId: ORG, name: 'Autotrasporti', role: 'ADMIN', type: 'COMPANY' }],
      }),
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'anna@esempio.local',
        organizations: [{ orgId: ORG, name: 'Autotrasporti', role: 'ADMIN', type: 'COMPANY' }],
        platform: false,
        current: { orgId: ORG, role: 'ADMIN', sectorFeatures },
      }),
    'GET /excise/refund': () => ok(refund),
    'GET /excise': () => ok(overview),
    'GET /excise/invoices': () =>
      ok({
        invoices: [summary],
        counts: {},
        cloudOcr: { available: true, on: true },
        canManage: true,
      }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const form = init.body instanceof FormData ? init.body : null;
      const call: Call = {
        method: init.method ?? 'GET',
        path: url.pathname,
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
        files: form ? form.getAll('file').length : 0,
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

function openFromTelegram() {
  localStorage.clear();
  window.history.pushState(
    {},
    '',
    `/app/tg/settore/excise_refund#tgWebAppData=${encodeURIComponent('user=%7B%22id%22%3A42%7D&hash=abc')}`,
  );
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

afterEach(() => vi.unstubAllGlobals());

describe('Rimborso accise in the Mini App (ART-A4b)', () => {
  it('shows the refund of the quarter and what blocks the declaration, read only', async () => {
    stub();
    openFromTelegram();
    const box = await screen.findByRole('region', { name: 'Rimborso del trimestre' });
    await waitFor(() => expect(box.textContent).toContain('899,95 €'));
    expect(box.textContent).toContain('3° trimestre 2026');
    expect(box.textContent).toContain('1 anomalia da risolvere');
    expect(box.textContent).toContain('Km di AA000AA da confermare (dato di prova).');
    expect(screen.getByText(/approvazione della dichiarazione si fanno/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Approva/ })).toBeNull();
  });

  it('opens an invoice to review and validates it when nothing blocks', async () => {
    stub({
      [`GET /excise/invoices/${INV}`]: () =>
        ok({
          ...summary,
          issues: [
            {
              code: 'PRICE',
              severity: 'WARNING',
              message: 'Prezzo insolito (dato di prova).',
              accepted: null,
            },
          ],
        }),
      [`POST /excise/invoices/${INV}/validate`]: () => ok({ ...summary, state: 'VALIDATED' }),
    });
    openFromTelegram();
    const list = await screen.findByRole('region', { name: 'Fatture da rivedere' });
    await userEvent.click(await within(list).findByRole('button', { name: /n\. 0001419\/2026/ }));
    expect(await screen.findByText(/Avviso: Prezzo insolito/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Valida la fattura' }));
    await waitFor(() => expect(sent('POST', `/excise/invoices/${INV}/validate`)).toHaveLength(1));
  });

  it('uploads two photos of the same invoice as one', async () => {
    stub({
      'POST /excise/invoices/photos': () =>
        ok({ ...summary, id: 'i-2', number: 'F1', state: 'TO_REVIEW', blocking: 1 }),
    });
    openFromTelegram();
    const form = await screen.findByRole('form', { name: 'Carica una fattura' });
    await userEvent.upload(within(form).getByLabelText(/Il PDF della fattura/), [
      new File(['a'], 'p1.png', { type: 'image/png' }),
      new File(['b'], 'p2.png', { type: 'image/png' }),
    ]);
    await userEvent.click(within(form).getByRole('button', { name: 'Carica' }));
    await waitFor(() => expect(sent('POST', '/excise/invoices/photos')).toHaveLength(1));
    expect(sent('POST', '/excise/invoices/photos')[0].files).toBe(2);
    expect(await within(form).findByText(/Fattura n\. F1 .*: da rivedere/)).toBeTruthy();
  });

  it('sends an electronic invoice as a document, and shows its text (SPE F4)', async () => {
    const xml = { ...summary, id: 'i-3', format: 'XML', documentId: 'd-3', issues: [], lines: [] };
    stub({
      'GET /excise/invoices': () =>
        ok({
          invoices: [],
          counts: {},
          cloudOcr: { available: false, on: true },
          xml: true,
          canManage: true,
        }),
      'POST /excise/invoices': () => ok(xml),
      'GET /excise/invoices/i-3': () => ok(xml),
      'GET /excise/invoices/i-3/text': () => ok({ lines: ['Numero documento: X1'], signed: false }),
    });
    openFromTelegram();
    const form = await screen.findByRole('form', { name: 'Carica una fattura' });
    // A phone may not know the type of the file.
    const file = new File(['<x/>'], 'IT01.xml.p7m', { type: '' });
    await userEvent.upload(await within(form).findByLabelText(/Il PDF o l’XML/), file, {
      applyAccept: false,
    });
    await userEvent.click(within(form).getByRole('button', { name: 'Carica' }));
    await waitFor(() => expect(sent('POST', '/excise/invoices')).toHaveLength(1));
    await userEvent.click(await within(form).findByRole('button', { name: 'Apri' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Leggi la fattura' }));
    expect(await screen.findByText('Numero documento: X1')).toBeTruthy();
  });

  it('confirms a vehicle, keeping its notes, and saves the km of the quarter', async () => {
    stub({
      'PUT /excise/vehicles/v-2': () => ok(vehicle),
      'POST /excise/vehicles/v-2/confirm': () => ok(vehicle),
      'POST /excise/km': () => ok({}),
    });
    openFromTelegram();
    const confirm = await screen.findByRole('form', { name: 'Conferma EF456GH' });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Conferma EF456GH' }));
    await waitFor(() => expect(sent('POST', '/excise/vehicles/v-2/confirm')).toHaveLength(1));
    expect(sent('PUT', '/excise/vehicles/v-2')[0].body).toEqual({
      plate: 'EF456GH',
      kind: 'TRUCK',
      euroClass: 6,
      maxMassKg: '18000',
      special: false,
      notes: 'Nota di prova',
    });

    const km = screen.getByRole('form', { name: 'Km di EF456GH' });
    await userEvent.type(within(km).getByLabelText('Km a inizio trimestre'), '100.000');
    await userEvent.type(within(km).getByLabelText('Km a fine trimestre'), '108.000,5');
    await userEvent.click(within(km).getByRole('button', { name: 'Salva i km di EF456GH' }));
    await waitFor(() =>
      expect(sent('POST', '/excise/km')[0]?.body).toEqual({
        vehicleId: 'v-2',
        quarter: '2026-Q3',
        start: '100000',
        end: '108000.5',
        source: 'Mini App',
      }),
    );
  });
});
