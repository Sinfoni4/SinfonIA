/**
 * Fase ART-A2b (ART-32): the tab «Rimborso del trimestre» against a simulated API: the total, the
 * quadri with their rows, a row opened on its refuellings, an invoice opened from an anomaly, the
 * lines left out, the PDF and Excel files, and a quarter without a published table. Dati di prova.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type ExciseOverview,
  type InvoiceDetail,
  type InvoiceList,
  type RefundView,
  type Vehicle,
} from '../api/excise';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; search: string; body: unknown };
type Answer = { status: number; body?: unknown; file?: { name: string; type: string } };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

let calls: Call[];

const vehicle = (over: Partial<Vehicle> = {}): Vehicle => ({
  id: 'v-1',
  plate: 'AB123CD',
  kind: 'TRACTOR',
  kindLabel: 'Trattore stradale',
  euroClass: 6,
  maxMassKg: 44000,
  special: false,
  unit: 'KM',
  eligibility: null,
  eligibilityReason: null,
  eligibilityText: 'Ammesso.',
  eligibilityState: 'OK',
  status: 'CONFIRMED',
  statusLabel: 'Confermato',
  confirmedAt: '2026-12-10T10:00:00Z',
  notes: null,
  archived: false,
  possession: [{ id: 'p-1', from: '2026-01-01', to: null, basis: 'Leasing' }],
  ...over,
});

const OLD = vehicle({
  id: 'v-2',
  plate: 'EF456GH',
  kind: 'TRUCK',
  kindLabel: 'Motrice',
  euroClass: 4,
  maxMassKg: 18000,
  eligibilityText: 'Escluso: classe Euro 4 (ammessi solo Euro 5 e superiori).',
  eligibilityState: 'EXCLUDED',
  status: 'TO_CONFIRM',
  statusLabel: 'Da confermare',
  confirmedAt: null,
  possession: [],
});

const overview = (over: Partial<ExciseOverview> = {}): ExciseOverview => ({
  quarter: '2026-Q3',
  quarterStart: '2026-07-01',
  quarterEnd: '2026-09-30',
  vehicles: [vehicle(), OLD],
  readings: [
    {
      id: 'r-1',
      vehicleId: 'v-1',
      plate: 'AB123CD',
      quarter: '2026-Q3',
      start: '120500.0',
      end: '138300.5',
      total: '17800.5',
      unit: 'KM',
      unitLabel: 'km',
      source: 'Cronotachigrafo',
      partial: false,
      updatedAt: '2026-12-10T10:00:00Z',
    },
  ],
  missingReadings: [],
  canManage: true,
  ...over,
});

function stub(role: 'ADMIN' | 'MEMBER', routes: Record<string, (c: Call) => Answer>) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'anna@esempio.local',
        organizations: [
          { orgId: ORG, name: 'Autotrasporti', role, type: 'COMPANY', module: 'artisan' },
        ],
        platform: false,
        current: {
          orgId: ORG,
          role,
          sectorFeatures: [
            {
              id: 'excise_refund',
              label: 'Rimborso accise gasolio',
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
    'GET /excise': () => ok(overview()),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const call: Call = {
        method: init.method ?? 'GET',
        path: url.pathname,
        search: url.search,
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      };
      calls.push(call);
      const key = `${call.method} ${call.path}`;
      const answer = (routes[key] ?? base[key])?.(call) ?? {
        status: 404,
        body: { success: false, error: { code: 'NOT_FOUND', message: 'x' } },
      };
      if (answer.file) {
        return Promise.resolve(
          new Response('contenuto di prova', {
            status: 200,
            headers: {
              'content-type': answer.file.type,
              'content-disposition': `attachment; filename="${answer.file.name}"`,
            },
          }),
        );
      }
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

const sent = (method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path);

const INV = 'i0000000-0000-4000-8000-000000000001';
const PENDING = 'i0000000-0000-4000-8000-000000000002';

const line = (n: number, day: string, liters: string) => ({
  lineId: `l-${n}`,
  invoiceId: INV,
  invoiceNumber: '0001419/2026',
  invoiceDate: '2026-07-31',
  creditNote: false,
  plate: 'AA000AA',
  product: 'DIESEL' as const,
  refuelDate: day,
  refuelTime: '16:47',
  liters,
});

const refund = (over: Partial<RefundView> = {}): RefundView => ({
  quarter: '2026-Q3',
  orgName: 'Autotrasporti (dato di prova)',
  vatNumber: '09876543210',
  rateTable: { quarter: '2026-Q3', version: 1, verified: false },
  rounding: 'per mezzo e quadro (mezzo centesimo per eccesso)',
  computedAt: '2026-12-17T10:00:00Z',
  totals: { liters: '3662.34', refund: '899.95' },
  byQuadro: [
    { quadro: 'A-1', liters: '664.92', refund: '146.07' },
    { quadro: 'A-2', liters: '2997.42', refund: '753.88' },
  ],
  rows: [
    {
      plate: 'AA000AA',
      quadro: 'A-1',
      liters: '664.92',
      km: 1800,
      kmSource: 'PROPOSED',
      unit: 'km',
      refundPer1000L: '219.68',
      refund: '146.07',
      special: false,
      possessionFrom: '2026-07-01',
      possessionTo: '2026-09-30',
      refuels: 2,
      firstRefuel: '2026-07-03',
      lastRefuel: '2026-07-03',
      lines: [line(1, '2026-07-03', '356.07'), line(2, '2026-07-03', '308.85')],
    },
    {
      plate: 'AA000AA',
      quadro: 'A-2',
      liters: '2997.42',
      km: 6200,
      kmSource: 'PROPOSED',
      unit: 'km',
      refundPer1000L: '269.68',
      refund: '753.88',
      special: false,
      possessionFrom: '2026-07-01',
      possessionTo: '2026-09-30',
      refuels: 1,
      firstRefuel: '2026-07-10',
      lastRefuel: '2026-07-10',
      lines: [line(3, '2026-07-10', '2997.42')],
    },
  ],
  excluded: [
    {
      ...line(9, '2026-07-03', '173.32'),
      product: 'ADBLUE',
      reason: 'AdBlue: non è gasolio.',
    },
  ],
  anomalies: [
    {
      code: 'INVOICE_TO_REVIEW',
      blocking: true,
      message: 'Fattura n. 0001502/2026 del 31/07/2026: da rivedere, non entra nel calcolo.',
      plate: null,
      quadro: null,
      invoices: [{ id: PENDING, label: 'Fattura n. 0001502/2026 del 31/07/2026' }],
    },
    {
      code: 'RATES_NOT_VERIFIED',
      blocking: false,
      message: 'Le aliquote del 2026-Q3 non sono ancora verificate sull’informativa ufficiale ADM.',
      plate: null,
      quadro: null,
      invoices: [],
    },
  ],
  blocking: 1,
  toReview: 1,
  kmPlan: [],
  fingerprint: 'f'.repeat(64),
  declarations: [],
  current: null,
  changed: false,
  canApprove: true,
  canManage: true,
  ...over,
});

const pendingInvoice = {
  id: PENDING,
  number: '0001502/2026',
  issueDate: '2026-07-31',
  kind: 'INVOICE',
  supplier: 'Consorzio S.A.V.O. (dato di prova)',
  supplierVat: '01234567890',
  taxable: '6022.06',
  vat: '1324.85',
  total: '7346.91',
  dieselLiters: '3662.34',
  creditOf: null,
  format: 'PDF_TEXT',
  readBy: 'TEXT',
  readByLabel: 'testo del PDF',
  pages: 1,
  fileName: 'fattura.pdf',
  documentId: null,
  state: 'TO_REVIEW',
  stateLabel: 'Da rivedere',
  discardReason: null,
  validatedAt: null,
  viaDelegation: false,
  createdAt: '2026-12-16T10:00:00Z',
  blocking: 1,
  warnings: 0,
  lines: [],
  issues: [],
  creditCandidates: [],
} as unknown as InvoiceDetail;

const emptyList: InvoiceList = {
  invoices: [],
  counts: { TO_REVIEW: 1, VALIDATED: 1, DISCARDED: 0 },
  cloudOcr: { available: false, on: false },
  canManage: true,
};

const openRefund = async () => {
  await userEvent.click(await screen.findByRole('tab', { name: 'Rimborso del trimestre' }));
  return screen.findByRole('region', { name: 'Totale del trimestre' });
};

afterEach(() => vi.unstubAllGlobals());

describe('«Rimborso del trimestre» (ART-A2b)', () => {
  it('shows the total, the quadri and the anomalies, blocking first', async () => {
    stub('ADMIN', { 'GET /excise/refund': () => ok(refund()) });
    openAt('/rimborso-accise');
    const total = await openRefund();
    expect(within(total).getByRole('heading').textContent).toBe(
      'Rimborso: 899,95 € su 3.662,34 litri di gasolio',
    );
    expect(total.textContent).toContain('(non ancora verificata sull’informativa ADM)');
    expect(calls.some((c) => c.path === '/excise/refund' && c.search === '?quarter=2026-Q3')).toBe(
      true,
    );
    const a1 = screen.getByRole('table', { name: 'Righe del quadro A-1' });
    expect(within(a1).getByText('1.800 km (proposti, da confermare)')).toBeTruthy();
    // The row and the total of the quadro.
    expect(within(a1).getAllByText('146,07')).toHaveLength(2);
    const anomalies = screen.getByRole('region', { name: 'Anomalie del trimestre' });
    const items = within(anomalies).getAllByRole('listitem');
    expect(items[0].textContent).toMatch(/^Da risolvere: Fattura n\. 0001502/);
    expect(items[1].textContent).toMatch(/^Avviso: Le aliquote/);
  });

  it('opens a row on its refuellings, and an invoice from an anomaly', async () => {
    stub('ADMIN', {
      'GET /excise/refund': () => ok(refund()),
      'GET /excise/invoices': () => ok(emptyList),
      [`GET /excise/invoices/${PENDING}`]: () => ok(pendingInvoice),
    });
    openAt('/rimborso-accise');
    await openRefund();
    const a1 = screen.getByRole('table', { name: 'Righe del quadro A-1' });
    await userEvent.click(within(a1).getByRole('button', { name: '664,92' }));
    const refuels = screen.getByRole('list', { name: 'Rifornimenti di AA000AA nel quadro A-1' });
    expect(
      within(refuels)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      '03/07/2026 16:47 · 356,07 litri · Fattura n. 0001419/2026 del 31/07/2026',
      '03/07/2026 16:47 · 308,85 litri · Fattura n. 0001419/2026 del 31/07/2026',
    ]);
    await userEvent.click(
      screen.getByRole('button', { name: 'Apri Fattura n. 0001502/2026 del 31/07/2026' }),
    );
    expect(
      await screen.findByRole('heading', { name: /^Fattura n\. 0001502\/2026 .* Da rivedere$/ }),
    ).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Fatture' }).getAttribute('aria-selected')).toBe('true');
  });

  it('lists the lines left out, with their reason', async () => {
    stub('ADMIN', { 'GET /excise/refund': () => ok(refund()) });
    openAt('/rimborso-accise');
    await openRefund();
    await userEvent.click(screen.getByText('Righe lasciate fuori dal calcolo (1)'));
    expect(
      screen.getByRole('list', { name: 'Righe lasciate fuori dal calcolo' }).textContent,
    ).toContain('AA000AA · AdBlue · 03/07/2026 · 173,32 litri: AdBlue: non è gasolio.');
  });

  it('downloads the PDF and the Excel of the quarter', async () => {
    const createObjectURL = vi.fn(() => 'blob:prova');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    stub('ADMIN', {
      'GET /excise/refund': () => ok(refund()),
      'GET /excise/refund/export': (c) => ({
        status: 200,
        file: {
          name: `rimborso.${new URLSearchParams(c.search).get('format')}`,
          type: 'application/octet-stream',
        },
      }),
    });
    openAt('/rimborso-accise');
    await openRefund();
    await userEvent.click(screen.getByRole('button', { name: 'Scarica il PDF' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Scarica l’Excel' }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(2));
    expect(sent('GET', '/excise/refund/export').map((c) => c.search)).toEqual([
      '?quarter=2026-Q3&format=pdf',
      '?quarter=2026-Q3&format=xlsx',
    ]);
    click.mockRestore();
  });

  it('says why a delegation without EXPORT cannot download', async () => {
    stub('ADMIN', {
      'GET /excise/refund': () => ok(refund()),
      'GET /excise/refund/export': () => ({
        status: 403,
        body: {
          success: false,
          error: {
            code: 'DELEGATION_FORBIDDEN',
            message: 'La delega non comprende l’esportazione',
          },
        },
      }),
    });
    openAt('/rimborso-accise');
    await openRefund();
    await userEvent.click(screen.getByRole('button', { name: 'Scarica il PDF' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'La delega non comprende l’esportazione',
    );
  });

  it('a quarter without a published table computes nothing, and moves to the next', async () => {
    stub('ADMIN', {
      'GET /excise/refund': (c) =>
        c.search === '?quarter=2026-Q4'
          ? ok(
              refund({
                quarter: '2026-Q4',
                rateTable: null,
                rows: [],
                byQuadro: [],
                anomalies: [],
                blocking: 0,
                toReview: 0,
              }),
            )
          : ok(refund()),
      'GET /excise': (c) =>
        ok(
          overview(
            c.search.includes('2026-Q4')
              ? { quarter: '2026-Q4', quarterStart: '2026-10-01', quarterEnd: '2026-12-31' }
              : {},
          ),
        ),
    });
    openAt('/rimborso-accise');
    await openRefund();
    await userEvent.click(screen.getByRole('button', { name: 'Trimestre dopo →' }));
    expect((await screen.findByRole('status')).textContent).toContain('non è ancora pubblicata');
    expect(screen.queryByRole('button', { name: 'Scarica il PDF' })).toBeNull();
  });
});
