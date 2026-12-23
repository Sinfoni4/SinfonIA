/**
 * Fase ART-A2a (ART-32): the tab «Fatture» of «Rimborso accise» against a simulated API: the
 * invoices with their state, the upload of the PDF of Argo, the review (problems first, a line
 * fixed, a check let pass with its reason, validation, discard with a reason), Mistral OCR turned
 * off for the company, and a member who only reads. Dati di prova.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  numberLabel,
  type ExciseOverview,
  type InvoiceDetail,
  type InvoiceList,
  type Vehicle,
} from '../api/excise';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; search: string; body: unknown };
type Answer = { status: number; body?: unknown };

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
const LINE = 'l0000000-0000-4000-8000-000000000001';

const summary = {
  id: INV,
  number: '0001419/2026',
  issueDate: '2026-07-31',
  kind: 'INVOICE' as const,
  supplier: 'Consorzio S.A.V.O. (dato di prova)',
  total: '7346.91',
  dieselLiters: '3662.34',
  state: 'TO_REVIEW' as const,
  stateLabel: 'Da rivedere',
  readBy: 'MISTRAL',
  readByLabel: 'Mistral OCR',
  fileName: 'fattura.pdf',
  blocking: 1,
  warnings: 0,
  viaDelegation: false,
  createdAt: '2026-12-16T10:00:00Z',
};

const detail = (over: Partial<InvoiceDetail> = {}): InvoiceDetail => ({
  ...summary,
  supplierVat: '01234567890',
  taxable: '6022.06',
  vat: '1324.85',
  total: '7346.91',
  creditOf: null,
  format: 'PDF_IMAGE',
  pages: 1,
  documentId: 'd-1',
  discardReason: null,
  validatedAt: null,
  lines: [
    {
      id: LINE,
      position: 1,
      block: '470',
      plate: 'AA000AA',
      product: 'DIESEL',
      productLabel: 'Gasolio',
      refuelDate: '2026-07-03',
      refuelTime: '16:47',
      liters: '356.07',
      price: '1.4360',
      amount: '520.00',
      litersDerived: false,
      excludedReason: null,
      page: 1,
      sourceText: 'GASOLIO del 03.07.2026 - Ore 16:47 - Km 9 LT 356,07 1,4360 520,00',
      edited: false,
    },
  ],
  issues: [
    {
      code: 'LINE_MATH',
      severity: 'BLOCKING',
      message: 'Riga 1: 356,07 litri × 1,436 € fa 511,32 €, non 520,00 €.',
      ref: LINE,
      lineId: LINE,
      acceptable: true,
      accepted: null,
    },
  ],
  creditCandidates: [],
  ...over,
});

const list = (over: Partial<InvoiceList> = {}): InvoiceList => ({
  invoices: [summary],
  counts: { TO_REVIEW: 1, VALIDATED: 4, DISCARDED: 0 },
  cloudOcr: { available: true, on: true },
  canManage: true,
  ...over,
});

const openInvoices = async () => {
  await userEvent.click(await screen.findByRole('tab', { name: 'Fatture' }));
  return screen.findByRole('table', { name: 'Fatture' });
};

afterEach(() => vi.unstubAllGlobals());

describe('numbers in Italian', () => {
  it('groups the thousands', () => {
    expect(numberLabel('3662.34')).toBe('3.662,34');
    expect(numberLabel('-356.07')).toBe('-356,07');
    expect(numberLabel('1.4360', 4)).toBe('1,4360');
    expect(numberLabel(null)).toBe('—');
  });
});

describe('«Fatture» of the excise refund (ART-A2a)', () => {
  it('lists the invoices with their state and what is left to fix', async () => {
    stub('ADMIN', { 'GET /excise/invoices': () => ok(list()) });
    openAt('/rimborso-accise');
    const table = await openInvoices();
    expect(within(table).getByText('Da rivedere · 1 da risolvere')).toBeTruthy();
    expect(within(table).getByText('3.662,34')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Validate (4)' }));
    await waitFor(() =>
      expect(
        calls.some((c) => c.path === '/excise/invoices' && c.search === '?state=VALIDATED'),
      ).toBe(true),
    );
  });

  it('uploads the PDF and says how it went', async () => {
    stub('ADMIN', {
      'GET /excise/invoices': () => ok(list({ invoices: [] })),
      'POST /excise/invoices': () =>
        ok(detail({ state: 'VALIDATED', stateLabel: 'Validata', blocking: 0, issues: [] })),
    });
    openAt('/rimborso-accise');
    await userEvent.click(await screen.findByRole('tab', { name: 'Fatture' }));
    const form = await screen.findByRole('form', { name: 'Carica le fatture' });
    const file = new File(['%PDF-1.4'], 'fattura.pdf', { type: 'application/pdf' });
    await userEvent.upload(within(form).getByLabelText('PDF delle fatture'), file);
    await userEvent.click(within(form).getByRole('button', { name: 'Carica la fattura' }));
    const result = await screen.findByRole('list', { name: 'Esito del caricamento' });
    expect(result.textContent).toBe('fattura.pdf: validata: 3.662,34 litri di gasolio');
    expect(sent('POST', '/excise/invoices')).toHaveLength(1);
  });

  it('turns Mistral OCR off for the company', async () => {
    stub('ADMIN', {
      'GET /excise/invoices': () => ok(list()),
      'PUT /excise/settings': () => ok({ on: false }),
    });
    openAt('/rimborso-accise');
    await openInvoices();
    await userEvent.click(screen.getByRole('checkbox', { name: /Mistral OCR/ }));
    await waitFor(() =>
      expect(sent('PUT', '/excise/settings')[0]?.body).toEqual({ cloudOcr: false }),
    );
  });

  it('reviews an invoice: problems first, a line fixed, a check let pass, then validated', async () => {
    stub('ADMIN', {
      'GET /excise/invoices': () => ok(list()),
      [`GET /excise/invoices/${INV}`]: () => ok(detail()),
      [`PUT /excise/invoices/${INV}/lines/${LINE}`]: () => ok(detail()),
      [`POST /excise/invoices/${INV}/checks`]: () => ok(detail()),
    });
    openAt('/rimborso-accise');
    const table = await openInvoices();
    await userEvent.click(within(table).getByRole('button', { name: /n\. 0001419\/2026/ }));
    const checks = await screen.findByRole('region', { name: 'Controlli' });
    expect(checks.textContent).toContain(
      'Da risolvere: Riga 1: 356,07 litri × 1,436 € fa 511,32 €, non 520,00 €.',
    );
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Valida' }).disabled).toBe(true);

    await userEvent.click(screen.getByRole('button', { name: 'Correggi' }));
    const edit = screen.getByRole('form', { name: 'Correggi la riga' });
    const amount = within(edit).getByLabelText('Importo (€)');
    await userEvent.clear(amount);
    await userEvent.type(amount, '511,32');
    await userEvent.click(within(edit).getByRole('button', { name: 'Salva la riga' }));
    await waitFor(() =>
      expect(sent('PUT', `/excise/invoices/${INV}/lines/${LINE}`)[0]?.body).toEqual({
        plate: 'AA000AA',
        product: 'DIESEL',
        refuelDate: '2026-07-03',
        refuelTime: '16:47',
        liters: '356,07',
        price: '1,4360',
        amount: '511,32',
      }),
    );

    await userEvent.click(within(checks).getByRole('button', { name: 'Lascia passare…' }));
    const accept = screen.getByRole('form', { name: 'Lascia passare il controllo' });
    const go = within(accept).getByRole<HTMLButtonElement>('button', { name: 'Lascia passare' });
    expect(go.disabled).toBe(true);
    await userEvent.type(
      within(accept).getByLabelText('Perché va bene così'),
      'Arrotondamento del fornitore',
    );
    await userEvent.click(go);
    await waitFor(() =>
      expect(sent('POST', `/excise/invoices/${INV}/checks`)[0]?.body).toEqual({
        code: 'LINE_MATH',
        ref: LINE,
        reason: 'Arrotondamento del fornitore',
      }),
    );
  });

  it('shows the PDF beside the lines, and a line takes it to its page (ART-A4b)', async () => {
    const created: string[] = [];
    Object.assign(URL, {
      createObjectURL: () => {
        created.push('blob:fattura');
        return 'blob:fattura';
      },
      revokeObjectURL: () => undefined,
    });
    const two = detail();
    two.lines = [two.lines[0], { ...two.lines[0], id: 'l-2', position: 2, page: 2 }];
    stub('ADMIN', {
      'GET /excise/invoices': () => ok(list()),
      [`GET /excise/invoices/${INV}`]: () => ok(two),
      [`GET /excise/invoices/${INV}/file`]: () => ({ status: 200, body: '%PDF-1.7' }),
    });
    try {
      openAt('/rimborso-accise');
      const table = await openInvoices();
      await userEvent.click(within(table).getByRole('button', { name: /n\. 0001419\/2026/ }));
      const frame = await screen.findByTitle('PDF della fattura, pagina 1');
      expect(frame.getAttribute('src')).toBe('blob:fattura#page=1');
      await userEvent.click(
        screen.getByRole('button', { name: 'Mostra nel PDF la pagina 2 della riga 2' }),
      );
      expect((await screen.findByTitle('PDF della fattura, pagina 2')).getAttribute('src')).toBe(
        'blob:fattura#page=2',
      );
      expect(created).toHaveLength(1);
      await userEvent.click(screen.getByRole('button', { name: 'Nascondi il PDF' }));
      expect(screen.queryByTitle(/PDF della fattura/)).toBeNull();
      expect(screen.queryByRole('button', { name: /Mostra nel PDF/ })).toBeNull();
    } finally {
      Reflect.deleteProperty(URL, 'createObjectURL');
      Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });

  it('takes electronic invoices only when the server does (SPE F4)', async () => {
    stub('ADMIN', { 'GET /excise/invoices': () => ok(list({ xml: true })) });
    openAt('/rimborso-accise');
    await openInvoices();
    const input = screen.getByLabelText<HTMLInputElement>('PDF o XML delle fatture');
    expect(input.accept).toContain('.p7m');
    expect(screen.getByText(/per ora resta sempre da rivedere/)).toBeTruthy();
  });

  it('an invoice with nothing to fix that waits for a person says what to do (SPE F4)', async () => {
    stub('ADMIN', {
      'GET /excise/invoices': () => ok(list({ xml: true, invoices: [] })),
      'POST /excise/invoices': () => ok(detail({ format: 'XML', blocking: 0, issues: [] })),
    });
    openAt('/rimborso-accise');
    await userEvent.click(await screen.findByRole('tab', { name: 'Fatture' }));
    const input = await screen.findByLabelText('PDF o XML delle fatture');
    await userEvent.upload(input, new File(['<x/>'], 'IT01.xml', { type: 'text/xml' }));
    await userEvent.click(screen.getByRole('button', { name: 'Carica la fattura' }));
    const result = await screen.findByRole('list', { name: 'Esito del caricamento' });
    expect(result.textContent).toBe('IT01.xml: nessun controllo da risolvere: aprila e validala');
  });

  it('shows the text of an electronic invoice, never its XML (SPE F4)', async () => {
    stub('ADMIN', {
      'GET /excise/invoices': () => ok(list({ xml: true })),
      [`GET /excise/invoices/${INV}`]: () =>
        ok(detail({ format: 'XML', readBy: 'XML', readByLabel: 'XML', documentId: 'd-1' })),
      [`GET /excise/invoices/${INV}/text`]: () =>
        ok({ lines: ['FATTURA ELETTRONICA', '<b>Consorzio</b>'], signed: true }),
    });
    openAt('/rimborso-accise');
    const table = await openInvoices();
    await userEvent.click(within(table).getByRole('button', { name: /n\. 0001419\/2026/ }));
    const text = await screen.findByRole('region', { name: 'Testo della fattura elettronica' });
    expect(await within(text).findByText(/<b>Consorzio<\/b>/)).toBeTruthy();
    expect(within(text).getByText(/firma digitale del file non è stata verificata/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Scarica il file elettronico' })).toBeTruthy();
    expect(sent('GET', `/excise/invoices/${INV}/file`)).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Nascondi la fattura' }));
    expect(screen.queryByRole('region', { name: 'Testo della fattura elettronica' })).toBeNull();
  });

  it('validates when nothing is left, and discards only with a reason', async () => {
    stub('ADMIN', {
      'GET /excise/invoices': () => ok(list()),
      [`GET /excise/invoices/${INV}`]: () => ok(detail({ blocking: 0, issues: [] })),
      [`POST /excise/invoices/${INV}/validate`]: () =>
        ok(detail({ blocking: 0, issues: [], state: 'VALIDATED', stateLabel: 'Validata' })),
      [`POST /excise/invoices/${INV}/discard`]: () => ok(detail()),
    });
    openAt('/rimborso-accise');
    const table = await openInvoices();
    await userEvent.click(within(table).getByRole('button', { name: /n\. 0001419/ }));
    expect(await screen.findByText('Tutti i controlli sono passati.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Valida' }));
    expect(await screen.findByRole('heading', { name: /— Validata$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Riapri per correggerla' })).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Scarta…' }));
    const form = screen.getByRole('form', { name: 'Scarta la fattura' });
    const discard = within(form).getByRole<HTMLButtonElement>('button', {
      name: 'Scarta la fattura',
    });
    expect(discard.disabled).toBe(true);
    await userEvent.type(within(form).getByLabelText('Motivo dello scarto'), 'Fattura doppia');
    await userEvent.click(discard);
    await waitFor(() =>
      expect(sent('POST', `/excise/invoices/${INV}/discard`)[0]?.body).toEqual({
        reason: 'Fattura doppia',
      }),
    );
  });

  it('shows the reason of the server when the validation is refused', async () => {
    stub('ADMIN', {
      'GET /excise/invoices': () => ok(list()),
      [`GET /excise/invoices/${INV}`]: () => ok(detail({ blocking: 0, issues: [] })),
      [`POST /excise/invoices/${INV}/validate`]: () => ({
        status: 409,
        body: {
          success: false,
          error: {
            code: 'EXCISE_CHECKS_OPEN',
            message: 'Restano 1 controllo da risolvere: Riga 1.',
          },
        },
      }),
    });
    openAt('/rimborso-accise');
    const table = await openInvoices();
    await userEvent.click(within(table).getByRole('button', { name: /n\. 0001419/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Valida' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Restano 1 controllo da risolvere: Riga 1.',
    );
  });

  it('a member only reads', async () => {
    stub('MEMBER', {
      'GET /excise': () => ok(overview({ canManage: false })),
      'GET /excise/invoices': () => ok(list({ canManage: false })),
      [`GET /excise/invoices/${INV}`]: () => ok(detail()),
    });
    openAt('/rimborso-accise');
    const table = await openInvoices();
    expect(screen.queryByRole('form', { name: 'Carica le fatture' })).toBeNull();
    await userEvent.click(within(table).getByRole('button', { name: /n\. 0001419/ }));
    await screen.findByRole('region', { name: 'Controlli' });
    expect(screen.queryByRole('button', { name: 'Valida' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Correggi' })).toBeNull();
  });
});
