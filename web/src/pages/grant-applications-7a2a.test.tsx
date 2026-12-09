/**
 * Fase 7A-2a: the application of a company for a call it follows: «Prepara la domanda», the
 * budget with the estimated contribution, the next state with the documents of the authority, and
 * the budget frozen at the submission, against a simulated API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { CallVersion, CompanyCall } from '../api/calls';
import type { Application, Expenses } from '../api/grant-applications';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const CALL = 'c0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

let calls: Call[];

function feature(id: string, label: string) {
  return { id, label, description: '', ready: true, dashboard: true, miniApp: true };
}

function stub(
  me: { role: 'ADMIN' | 'OPERATOR' | 'MEMBER'; type: string; module?: string },
  routes: Record<string, (c: Call) => Answer>,
) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'anna@esempio.local',
        organizations: [
          { orgId: ORG, name: 'Organizzazione', role: me.role, type: me.type, module: me.module },
        ],
        platform: false,
        current: {
          orgId: ORG,
          role: me.role,
          sectorFeatures: me.module === 'agri' ? [feature('grants', 'Bandi e contributi')] : [],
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

const version = (over: Partial<CallVersion> = {}): CallVersion => ({
  id: 'v0000000-0000-4000-8000-000000000001',
  callId: CALL,
  version: 1,
  state: 'PUBLISHED',
  stateLabel: 'Pubblicato',
  title: 'Macchinari agricoli (dato di prova)',
  funder: 'Regione di prova',
  summary: 'Contributi per macchinari.',
  region: 'friuli_venezia_giulia',
  regionLabel: 'Friuli Venezia Giulia',
  sectors: ['agri'],
  sectorLabels: ['Agricoltura'],
  opensOn: '2026-12-01',
  closesOn: '2027-01-31',
  totalBudget: '1000000.00',
  ratePercent: '40.00',
  maxGrant: '25000.50',
  expenseCategories: [{ key: 'macchinari', label: 'Macchinari' }],
  documents: [{ key: 'preventivi', label: 'Preventivi', required: true }],
  requirements: [],
  sourceUrl: 'https://www.example.org/bando.pdf',
  source: { fileName: 'bando.pdf', size: 10, sha256: 'a'.repeat(64) },
  publishedAt: '2026-12-02T10:00:00.000Z',
  withdrawnAt: null,
  withdrawReason: null,
  missing: [],
  ...over,
});

const companyCall = (followed: boolean): CompanyCall => ({
  callId: CALL,
  publisher: 'SinfonIA',
  version: version(),
  compatibility: {
    outcome: 'TO_VERIFY',
    label: 'Da verificare',
    requirements: [
      { id: 'region', text: 'Sede in Friuli Venezia Giulia', result: 'MET', reason: 'Sede in FVG' },
      {
        id: 'ettari',
        text: 'Almeno 2 ettari',
        result: 'TO_VERIFY',
        reason: 'Mancano dei dati: Superficie degli appezzamenti in uso',
      },
    ],
  },
  followed: followed ? { since: '2026-12-09T10:00:00.000Z', version: 1 } : null,
  closed: false,
  daysLeft: 53,
});

const APP = 'd0000000-0000-4000-8000-000000000001';

const application = (over: Partial<Application> = {}): Application => ({
  id: APP,
  callId: CALL,
  title: 'Macchinari agricoli (dato di prova)',
  state: 'INTEREST',
  stateLabel: 'Interesse',
  submittedOn: null,
  protocolNumber: null,
  reportingDueOn: null,
  contribution: { kind: 'ESTIMATE', amount: '4938.27', capped: false },
  updatedAt: '2026-12-09T10:00:00.000Z',
  version: 1,
  newerVersion: null,
  closesOn: '2027-01-31',
  ratePercent: '40.00',
  maxGrant: '25000.50',
  categories: [{ key: 'macchinari', label: 'Macchinari' }],
  practice: null,
  practiceChoices: [],
  vatEligible: false,
  vatNote: null,
  odooRef: null,
  receiptDocument: null,
  outcomeOn: null,
  outcomeDocument: null,
  admittedAmount: null,
  reportedOn: null,
  reportDocument: null,
  withdrawReason: null,
  eligibleFrom: null,
  eligibleTo: null,
  deadline: null,
  budget: {
    lines: [
      {
        categoryKey: 'macchinari',
        categoryLabel: 'Macchinari',
        description: 'Trattore',
        amount: '12345.67',
        vatAmount: '0.00',
      },
    ],
    totalAmount: '12345.67',
    totalVat: '0.00',
    eligibleTotal: '12345.67',
    frozen: null,
  },
  budgetEditable: true,
  next: [
    { state: 'PREPARING', label: 'In preparazione' },
    { state: 'WITHDRAWN', label: 'Rinuncia' },
  ],
  events: [
    {
      kind: 'CREATED',
      from: null,
      to: 'INTEREST',
      note: null,
      document: null,
      by: 'anna@esempio.local',
      byDelegation: false,
      at: '2026-12-09T10:00:00.000Z',
    },
  ],
  createdAt: '2026-12-09T10:00:00.000Z',
  ...over,
});

describe('the applications for grants (Fase 7A-2a)', () => {
  it('prepares an application from a followed call and moves it on', async () => {
    let created = false;
    stub(
      { role: 'ADMIN', type: 'COMPANY', module: 'agri' },
      {
        'GET /calls': () => ok([companyCall(true)]),
        'GET /grant-applications': () => ok(created ? [application()] : []),
        'POST /grant-applications': () => {
          created = true;
          return { status: 201, body: { success: true, data: application() } };
        },
        [`GET /grant-applications/${APP}`]: () => ok(application()),
        [`POST /grant-applications/${APP}/state`]: () =>
          ok(application({ state: 'PREPARING', stateLabel: 'In preparazione' })),
        'GET /documents': () => ok({ items: [] }),
      },
    );
    openAt('/bandi');
    await userEvent.click(await screen.findByRole('button', { name: 'Prepara la domanda' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === '/grant-applications')?.body,
      ).toEqual({ callId: CALL }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Domanda: Macchinari agricoli (dato di prova)' }),
    ).toBeTruthy();
    // Only an estimate until the outcome, and SinfonIA never sends the application.
    expect(screen.getAllByText(/Contributo stimato: 4\.938,27 €/).length).toBeGreaterThan(0);
    expect(screen.getByText(/non invia la domanda/)).toBeTruthy();
    expect(screen.getByDisplayValue('Trattore')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Passa a «In preparazione»' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === `/grant-applications/${APP}/state`)
          ?.body,
      ).toEqual({ to: 'PREPARING' }),
    );
  });

  it('shows the budget frozen at the submission and asks the document of the outcome', async () => {
    stub(
      { role: 'ADMIN', type: 'COMPANY', module: 'agri' },
      {
        [`GET /grant-applications/${APP}`]: () =>
          ok(
            application({
              state: 'SUBMITTED',
              stateLabel: 'Presentata',
              submittedOn: '2026-12-05',
              protocolNumber: 'PROT-42',
              receiptDocument: { id: 'doc-1', title: 'Ricevuta (dato di prova)' },
              budgetEditable: false,
              budget: {
                ...application().budget,
                frozen: { at: '2026-12-05T10:00:00.000Z', sha256: 'b'.repeat(64) },
              },
              next: [
                { state: 'ADMITTED', label: 'Ammessa' },
                { state: 'PARTIALLY_ADMITTED', label: 'Ammessa in parte' },
                { state: 'REJECTED', label: 'Respinta' },
                { state: 'WITHDRAWN', label: 'Rinuncia' },
              ],
            }),
          ),
        'GET /documents': () =>
          ok({ items: [{ id: 'doc-2', title: 'Decreto di ammissione (dato di prova)' }] }),
      },
    );
    openAt(`/bandi/domande/${APP}`);
    expect(await screen.findByText(/Fissato alla presentazione/)).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Voci di budget' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Salva il budget' })).toBeNull();
    expect(screen.getByText(/protocollo PROT-42/)).toBeTruthy();
    expect(screen.getByLabelText('Importo ammesso (dal documento dell’ente)')).toBeTruthy();
    expect(
      await screen.findByRole('option', { name: 'Decreto di ammissione (dato di prova)' }),
    ).toBeTruthy();
  });
});

// --- Fase 7A-2b: the expenses with their checks, and the reporting dossier --------------------------

const expensesView = (over: Partial<Expenses> = {}): Expenses => ({
  editable: true,
  eligibleFrom: '2026-11-01',
  eligibleTo: '2027-06-30',
  vatEligible: false,
  categories: [{ key: 'macchinari', label: 'Macchinari' }],
  expenses: [
    {
      id: 'e0000000-0000-4000-8000-000000000001',
      expenseDate: '2026-12-01',
      supplier: 'Bianchi (dato di prova)',
      supplierVat: null,
      invoiceNumber: '3',
      description: 'Attrezzi',
      categoryKey: 'macchinari',
      categoryLabel: 'Macchinari',
      amount: '199.91',
      vatAmount: '0.00',
      eligible: '199.91',
      paidOn: '2026-12-02',
      paymentMethod: 'CASH',
      paymentMethodLabel: 'Contanti',
      invoiceDocument: null,
      paymentDocument: { id: null, title: 'Documento riservato' },
      odooRef: null,
      checks: [
        { code: 'PERIOD', label: 'Periodo', result: 'OK', reason: 'Nel periodo ammissibile' },
        {
          code: 'PAYMENT',
          label: 'Pagamento',
          result: 'WARNING',
          reason: 'Pagata in contanti: pagamento non tracciabile',
        },
      ],
      outcome: 'WARNING',
      verified: null,
      cancelled: null,
    },
  ],
  summary: {
    categories: [
      {
        key: 'macchinari',
        label: 'Macchinari',
        budget: '12345.67',
        amount: '199.91',
        vat: '0.00',
        eligible: '199.91',
        difference: '12145.76',
        percent: 2,
      },
    ],
    budget: '12345.67',
    amount: '199.91',
    vat: '0.00',
    eligible: '199.91',
    percent: 2,
    estimatedGrant: '79.96',
    counts: { OK: 0, WARNING: 1, TO_VERIFY: 0 },
  },
  ...over,
});

describe('the reporting of an application (Fase 7A-2b)', () => {
  const admitted = () =>
    application({
      state: 'ADMITTED',
      stateLabel: 'Ammessa',
      submittedOn: '2026-11-20',
      protocolNumber: '7',
      budgetEditable: false,
      eligibleFrom: '2026-11-01',
      eligibleTo: '2027-06-30',
      next: [],
    });

  it('records an expense to the cent, shows its checks and cancels one with a reason', async () => {
    const id = 'e0000000-0000-4000-8000-000000000001';
    stub(
      { role: 'ADMIN', type: 'COMPANY', module: 'agri' },
      {
        [`GET /grant-applications/${APP}`]: () => ok(admitted()),
        [`GET /grant-applications/${APP}/expenses`]: () => ok(expensesView()),
        [`POST /grant-applications/${APP}/expenses`]: () => ({
          status: 201,
          body: { success: true, data: expensesView() },
        }),
        [`POST /grant-applications/${APP}/expenses/${id}/cancel`]: () => ok(expensesView()),
        [`GET /grant-applications/${APP}/report-dossiers`]: () => ok([]),
        'GET /documents': () =>
          ok({ items: [{ id: 'doc-9', title: 'Fattura 12 (dato di prova)' }] }),
      },
    );
    openAt(`/bandi/domande/${APP}`);
    expect(await screen.findByRole('heading', { name: 'Spese e controlli' })).toBeTruthy();
    expect(await screen.findByText(/Pagata in contanti: pagamento non tracciabile/)).toBeTruthy();
    expect(screen.getByText(/Contributo stimato sulle spese: 79,96 €/)).toBeTruthy();
    // A reserved document is named as such, never by its title.
    expect(screen.getByText('Documento riservato')).toBeTruthy();
    expect(screen.getByText('Spese ammissibili')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Registra una spesa' }));
    const form = screen.getByRole('form', { name: 'Nuova spesa' });
    const field = (label: string) => within(form).getByLabelText<HTMLElement>(label);
    await userEvent.type(field('Data della fattura'), '2026-12-03');
    await userEvent.type(field('Fornitore'), 'Rossi (dato di prova)');
    await userEvent.type(field('Numero di fattura'), 'FT 12/2026');
    await userEvent.type(field('Descrizione'), 'Trattore');
    await userEvent.selectOptions(field('Spesa ammissibile'), 'macchinari');
    await userEvent.type(field('Imponibile (€)'), '1.234,56');
    await userEvent.type(field('IVA (€)'), '271,60');
    await userEvent.selectOptions(field('Modo di pagamento'), 'BANK_TRANSFER');
    await userEvent.selectOptions(await within(form).findByLabelText('Fattura'), 'doc-9');
    await userEvent.click(within(form).getByRole('button', { name: 'Registra la spesa' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === `/grant-applications/${APP}/expenses`)
          ?.body,
      ).toMatchObject({
        expenseDate: '2026-12-03',
        supplier: 'Rossi (dato di prova)',
        invoiceNumber: 'FT 12/2026',
        categoryKey: 'macchinari',
        amount: '1234.56',
        vatAmount: '271.60',
        paymentMethod: 'BANK_TRANSFER',
        invoiceDocumentId: 'doc-9',
      }),
    );

    await userEvent.click(await screen.findByRole('button', { name: 'Annulla la spesa' }));
    const cancel = screen.getByRole('form', { name: 'Annulla la spesa' });
    await userEvent.type(within(cancel).getByRole('textbox'), 'Registrata due volte');
    await userEvent.click(within(cancel).getByRole('button', { name: 'Annulla la spesa' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.path === `/grant-applications/${APP}/expenses/${id}/cancel`)?.body,
      ).toEqual({ reason: 'Registrata due volte' }),
    );
  });

  it('offers the dossier as a draft, and a member only reads the expenses', async () => {
    stub(
      { role: 'MEMBER', type: 'COMPANY', module: 'agri' },
      {
        [`GET /grant-applications/${APP}`]: () => ok(admitted()),
        [`GET /grant-applications/${APP}/expenses`]: () => ok(expensesView()),
        [`GET /grant-applications/${APP}/report-dossiers`]: () =>
          ok([
            {
              id: 'r1',
              fileName: 'bozza-rendicontazione.zip',
              format: 'zip',
              sha256: 'c'.repeat(64),
              draft: true,
              createdAt: '2026-12-09T10:00:00.000Z',
              by: null,
            },
          ]),
      },
    );
    openAt(`/bandi/domande/${APP}`);
    expect(
      await screen.findByRole('button', { name: 'Scarica la bozza del dossier (ZIP)' }),
    ).toBeTruthy();
    expect(await screen.findByText(`SHA-256 ${'c'.repeat(64)}`)).toBeTruthy();
    expect(screen.getByText(/il dossier è una bozza/)).toBeTruthy();
    expect(await screen.findByText(/Pagata in contanti/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Registra una spesa' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Annulla la spesa' })).toBeNull();
  });
});
