/**
 * Fase 7A-2a: the application of a company for a call it follows: «Prepara la domanda», the
 * budget with the estimated contribution, the next state with the documents of the authority, and
 * the budget frozen at the submission, against a simulated API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { CallVersion, CompanyCall } from '../api/calls';
import type { Application } from '../api/grant-applications';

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
