/**
 * Fase ART-A4a (ART-32): the declaration in the tab «Rimborso del trimestre» against a simulated
 * API: the km of each quadro confirmed only when they add up, the approval with the choice of F24
 * or money and the statement, who may approve, the version in force with its files, the sending,
 * a changed calculation that needs a version 2 with its reason. Dati di prova.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type ExciseOverview,
  type DeclarationSummary,
  type RefundView,
  type Vehicle,
} from '../api/excise';
import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { ReceivedGrant } from '../api/delegations';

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

const openRefund = async () => {
  await userEvent.click(await screen.findByRole('tab', { name: 'Rimborso del trimestre' }));
  return screen.findByRole('region', { name: 'Totale del trimestre' });
};

const DECL = 'd0000000-0000-4000-8000-000000000001';
const declaration = (over: Partial<DeclarationSummary> = {}): DeclarationSummary => ({
  id: DECL,
  quarter: '2026-Q3',
  version: 1,
  approvedAt: '2026-12-17T09:30:00Z',
  approvedBy: 'anna@esempio.local',
  viaDelegation: false,
  mode: 'COMPENSATION',
  modeLabel: 'compensazione in F24 (codice tributo 6740)',
  totalLiters: '3662.34',
  totalRefund: '899.95',
  rateTable: { version: 1, verified: false },
  ratesChecked: true,
  reason: null,
  superseded: false,
  supersededAt: null,
  sent: null,
  outcome: null,
  pdfSha256: 'a'.repeat(64),
  fingerprint: 'f'.repeat(64),
  ...over,
});
const ready = (over: Partial<RefundView> = {}) =>
  refund({
    anomalies: refund().anomalies.filter((a) => !a.blocking),
    blocking: 0,
    toReview: 0,
    kmPlan: [
      {
        plate: 'AA000AA',
        unit: 'km',
        total: 8000,
        source: 'DECLARED',
        quadri: [
          { quadro: 'A-1', km: 1452, liters: '664.92' },
          { quadro: 'A-2', km: 6548, liters: '2997.42' },
        ],
      },
    ],
    ...over,
  });

afterEach(() => vi.unstubAllGlobals());

describe('the declaration in «Rimborso del trimestre» (ART-A4a)', () => {
  it('confirms the km of each quadro only when they add up to those of the quarter', async () => {
    stub('ADMIN', {
      'GET /excise/refund': () =>
        ok(
          refund({
            kmPlan: [
              {
                plate: 'AA000AA',
                unit: 'km',
                total: 8000,
                source: 'PROPOSED',
                quadri: [
                  { quadro: 'A-1', km: 1452, liters: '664.92' },
                  { quadro: 'A-2', km: 6548, liters: '2997.42' },
                ],
              },
            ],
          }),
        ),
      'PUT /excise/refund/km': () => ok({}),
    });
    openAt('/rimborso-accise');
    await openRefund();
    const form = screen.getByRole('form', { name: 'Km di AA000AA per quadro' });
    expect(form.textContent).toContain('8.000 km nel trimestre · proposti in proporzione ai litri');
    const a1 = within(form).getByRole('textbox', { name: 'Km di AA000AA nel quadro A-1' });
    await userEvent.clear(a1);
    await userEvent.type(a1, '1.500');
    const button = within(form).getByRole('button', { name: 'Conferma i km di AA000AA' });
    expect(form.textContent).toContain('Somma: 8.048 su 8.000 km');
    expect((button as HTMLButtonElement).disabled).toBe(true);
    const a2 = within(form).getByRole('textbox', { name: 'Km di AA000AA nel quadro A-2' });
    await userEvent.clear(a2);
    await userEvent.type(a2, '6500');
    await userEvent.click(button);
    await waitFor(() => expect(sent('PUT', '/excise/refund/km')).toHaveLength(1));
    expect(sent('PUT', '/excise/refund/km')[0].body).toEqual({
      quarter: '2026-Q3',
      plate: 'AA000AA',
      km: [
        { quadro: 'A-1', km: 1500 },
        { quadro: 'A-2', km: 6500 },
      ],
    });
  });

  it('approves only with the use of the credit, the rates checked and the statement', async () => {
    stub('ADMIN', {
      'GET /excise/refund': () => ok(ready()),
      'POST /excise/declarations': () => ({
        status: 201,
        body: { success: true, data: declaration() },
      }),
    });
    openAt('/rimborso-accise');
    await openRefund();
    const form = screen.getByRole('form', { name: 'Approva la dichiarazione' });
    const button = within(form).getByRole('button', { name: 'Approva la dichiarazione' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(within(form).getByLabelText('Restituzione in denaro'));
    await userEvent.click(within(form).getByLabelText(/Ho controllato le aliquote/));
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(within(form).getByLabelText(/DPR 445\/2000/));
    await userEvent.click(button);
    await waitFor(() => expect(sent('POST', '/excise/declarations')).toHaveLength(1));
    expect(sent('POST', '/excise/declarations')[0].body).toEqual({
      quarter: '2026-Q3',
      fingerprint: 'f'.repeat(64),
      mode: 'CASH',
      statement: true,
      ratesChecked: true,
    });
  });

  it('with anomalies left, or without the right to approve, shows no approval', async () => {
    stub('ADMIN', { 'GET /excise/refund': () => ok(refund()) });
    openAt('/rimborso-accise');
    await openRefund();
    const section = screen.getByRole('region', { name: 'Dichiarazione del trimestre' });
    expect(section.textContent).toContain('Nessuna dichiarazione approvata per questo trimestre.');
    expect(section.textContent).toContain(
      'Si approva quando non resta nessuna anomalia da risolvere (ora 1).',
    );
    expect(within(section).queryByRole('form')).toBeNull();
  });

  it('says who approves when the person cannot', async () => {
    stub('ADMIN', { 'GET /excise/refund': () => ok(ready({ canApprove: false })) });
    openAt('/rimborso-accise');
    await openRefund();
    const section = screen.getByRole('region', { name: 'Dichiarazione del trimestre' });
    expect(section.textContent).toContain('la approva un amministratore dell’impresa');
    expect(within(section).queryByRole('form', { name: 'Approva la dichiarazione' })).toBeNull();
  });

  it('shows the version in force, its PDF, the sending, and a change that needs a version 2', async () => {
    const createObjectURL = vi.fn(() => 'blob:prova');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    stub('ADMIN', {
      'GET /excise/refund': () =>
        ok(
          ready({
            declarations: [declaration()],
            current: declaration(),
            changed: true,
            fingerprint: 'e'.repeat(64),
          }),
        ),
      [`GET /excise/declarations/${DECL}/export`]: () => ({
        status: 200,
        file: { name: 'dichiarazione.pdf', type: 'application/pdf' },
      }),
      [`POST /excise/declarations/${DECL}/sent`]: () => ok(declaration()),
      'POST /excise/declarations': () => ({
        status: 201,
        body: { success: true, data: declaration({ version: 2 }) },
      }),
    });
    openAt('/rimborso-accise');
    await openRefund();
    const section = screen.getByRole('region', { name: 'Dichiarazione del trimestre' });
    expect(section.textContent).toContain('Versione 1 approvata');
    expect(section.textContent).toContain(
      'da anna@esempio.local: 899,95 € su 3.662,34 litri, compensazione in F24 (codice tributo 6740).',
    );
    expect(within(section).getByRole('status').textContent).toContain(
      'Il calcolo di oggi è diverso dalla versione 1 approvata',
    );

    await userEvent.click(
      within(section).getByRole('button', { name: 'Scarica il PDF approvato' }),
    );
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(sent('GET', `/excise/declarations/${DECL}/export`)[0].search).toBe('?format=pdf');

    const sending = within(section).getByRole('form', { name: 'Segna come inviata' });
    // ART-A5: the compensation in F24 is sent only through E.D.I.
    const channel = within(sending).getByLabelText('Canale');
    expect(
      within(channel)
        .getAllByRole('option')
        .map((o) => o.getAttribute('value')),
    ).toEqual(['EDI']);
    expect(sending.textContent).toContain('si invia solo con il servizio telematico E.D.I.');
    await userEvent.type(within(sending).getByLabelText('Protocollo'), 'PROT-1');
    await userEvent.click(within(sending).getByRole('button', { name: 'Segna come inviata' }));
    await waitFor(() => expect(sent('POST', `/excise/declarations/${DECL}/sent`)).toHaveLength(1));
    expect(sent('POST', `/excise/declarations/${DECL}/sent`)[0].body).toMatchObject({
      channel: 'EDI',
      protocol: 'PROT-1',
    });

    // Version 2 needs its reason; the use of the credit starts from version 1.
    const form = within(section).getByRole('form', { name: 'Approva la dichiarazione' });
    await userEvent.click(within(form).getByLabelText(/Ho controllato le aliquote/));
    await userEvent.click(within(form).getByLabelText(/DPR 445\/2000/));
    const button = within(form).getByRole('button', { name: 'Approva la dichiarazione' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(
      within(form).getByLabelText(/Perché sostituisci la versione 1/),
      'Nota di credito arrivata dopo',
    );
    await userEvent.click(button);
    await waitFor(() => expect(sent('POST', '/excise/declarations')).toHaveLength(1));
    expect(sent('POST', '/excise/declarations')[0].body).toMatchObject({
      fingerprint: 'e'.repeat(64),
      mode: 'COMPENSATION',
      reason: 'Nota di credito arrivata dopo',
    });
    click.mockRestore();
  });
});

describe('the ADM window, the channels and the outcome (ART-A5)', () => {
  it('shows the window; the money in cash may go by PEC; paper is residual', async () => {
    const cash = declaration({ mode: 'CASH', modeLabel: 'rimborso in denaro' });
    stub('ADMIN', {
      'GET /excise/refund': () =>
        ok(
          ready({
            declarations: [cash],
            current: cash,
            window: { opens: '2026-10-01', closes: '2026-11-02' },
            delegationUntil: null,
          }),
        ),
    });
    openAt('/rimborso-accise');
    await openRefund();
    expect(screen.getByText(/Finestra ADM per la dichiarazione/).textContent).toContain(
      'dal 01/10/2026 al 02/11/2026',
    );
    expect(screen.queryByText(/La delega finisce/)).toBeNull();
    const sending = screen.getByRole('form', { name: 'Segna come inviata' });
    const options = within(within(sending).getByLabelText('Canale')).getAllByRole('option');
    expect(options.map((o) => o.getAttribute('value'))).toEqual(
      expect.arrayContaining(['EDI', 'PEC', 'PAPER']),
    );
    expect(options.find((o) => o.getAttribute('value') === 'PAPER')?.textContent).toContain(
      '(residuale)',
    );
  });

  it('notes that the Agency rejected the declaration', async () => {
    const done = declaration({
      sent: { date: '2026-10-20', channel: 'EDI', channelLabel: 'E.D.I.', protocol: null },
    });
    stub('ADMIN', {
      'GET /excise/refund': () => ok(ready({ declarations: [done], current: done })),
      [`POST /excise/declarations/${DECL}/outcome`]: () => ok(done),
    });
    openAt('/rimborso-accise');
    await openRefund();
    const form = screen.getByRole('form', { name: 'Esito dell’Agenzia delle Dogane' });
    await userEvent.type(within(form).getByRole('textbox'), 'Respinta (dato di prova)');
    await userEvent.click(within(form).getByLabelText('L’Agenzia ha respinto la dichiarazione'));
    await userEvent.click(within(form).getByRole('button', { name: 'Annota l’esito' }));
    await waitFor(() =>
      expect(sent('POST', `/excise/declarations/${DECL}/outcome`)).toHaveLength(1),
    );
    expect(sent('POST', `/excise/declarations/${DECL}/outcome`)[0].body).toEqual({
      outcome: 'Respinta (dato di prova)',
      rejected: true,
    });
  });

  it('through a delegation, warns when it ends before the window closes', async () => {
    const GRANT = 'g0000000-0000-4000-8000-000000000001';
    const grant: ReceivedGrant = {
      id: GRANT,
      grantor: { orgId: 'o-2', name: 'Autotrasporti Rossi (dato di prova)' },
      granteeType: 'ORGANIZATION',
      operations: ['READ', 'UPDATE'],
      excise: true,
      validUntil: '2026-10-15T00:00:00Z',
      state: 'ACTIVE',
      usable: true,
      beneficiaries: [],
    } as unknown as ReceivedGrant;
    stub('ADMIN', {
      'GET /grants/received': () => ok([grant]),
      [`GET /grants/${GRANT}/excise`]: () => ok(overview()),
      [`GET /grants/${GRANT}/excise/refund`]: () =>
        ok(
          ready({
            window: { opens: '2026-10-01', closes: '2026-11-02' },
            delegationUntil: '2026-10-15T00:00:00Z',
          }),
        ),
    });
    openAt(`/deleghe/${GRANT}/rimborso-accise`);
    await openRefund();
    expect(
      screen
        .getAllByRole('status')
        .some((s) =>
          s.textContent?.includes(
            'La delega finisce il 15/10/2026, prima della chiusura della finestra ADM',
          ),
        ),
    ).toBe(true);
  });
});
