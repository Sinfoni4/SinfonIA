/**
 * Fase 7A-1: the calls for grants of a company (compatibility only indicative, «mi interessa»),
 * the calls a network publishes with the companies that follow them, and the delegation that
 * covers the calls, against a simulated API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { CallVersion, CompanyCall, OwnedCall } from '../api/calls';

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

describe('the calls for grants (Fase 7A-1)', () => {
  it('shows a company its calls, only as an indication, and follows one', async () => {
    let followed = false;
    stub(
      { role: 'ADMIN', type: 'COMPANY', module: 'agri' },
      {
        'GET /calls': () => ok([companyCall(followed)]),
        [`POST /calls/${CALL}/follow`]: () => {
          followed = true;
          return { status: 201, body: { success: true, data: companyCall(true) } };
        },
      },
    );
    openAt('/bandi');
    expect(await screen.findByRole('heading', { name: 'Bandi e contributi' })).toBeTruthy();
    expect(screen.getByRole('note').textContent).toMatch(
      /non è una dichiarazione di ammissibilità/,
    );
    const card = (await screen.findByText('Macchinari agricoli (dato di prova)')).closest('li')!;
    expect(card.querySelector('.badge')?.textContent).toBe('Da verificare');
    expect(within(card).getByText(/1\.000\.000,00 €/)).toBeTruthy();
    expect(within(card).getByText(/Mancano dei dati/)).toBeTruthy();
    await userEvent.click(within(card).getByRole('button', { name: 'Mi interessa' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path === `/calls/${CALL}/follow`)).toBe(
        true,
      ),
    );
    expect(await screen.findByRole('button', { name: 'Non mi interessa più' })).toBeTruthy();
    // In the menu, among the functions of the sector.
    expect(screen.getByRole('link', { name: /Bandi e contributi/ })).toBeTruthy();
  });

  it('lets a member read the calls without following them', async () => {
    stub(
      { role: 'MEMBER', type: 'COMPANY', module: 'agri' },
      {
        'GET /calls': () => ok([companyCall(false)]),
      },
    );
    openAt('/bandi');
    await screen.findByText('Macchinari agricoli (dato di prova)');
    expect(screen.queryByRole('button', { name: 'Mi interessa' })).toBeNull();
  });

  it('shows a network the companies that follow its call, and refuses to publish without the source', async () => {
    const owned: OwnedCall = {
      id: CALL,
      versions: [
        version({
          id: 'v0000000-0000-4000-8000-000000000002',
          version: 2,
          state: 'DRAFT',
          stateLabel: 'Bozza',
          source: null,
          missing: ['il documento ufficiale del bando (PDF)'],
        }),
        version(),
      ],
      followers: 1,
      companies: [{ orgId: 'o-1', name: 'Azienda Collio', since: '2026-12-09', version: 1 }],
    };
    stub(
      { role: 'ADMIN', type: 'NETWORK', module: 'generic' },
      {
        [`GET /managed-calls/${CALL}`]: () => ok(owned),
        'GET /managed-calls/facts': () =>
          ok({
            facts: [{ id: 'land.area', label: 'Superficie', group: 'Terreni', type: 'number' }],
            ops: { number: ['gte'], choice: ['eq'], list: ['has'], boolean: ['is'] },
            regions: [{ value: 'friuli_venezia_giulia', label: 'Friuli Venezia Giulia' }],
            sectors: { agri: 'Agricoltura', artisan: 'Artigianato' },
          }),
        'PATCH /managed-calls/versions/v0000000-0000-4000-8000-000000000002': () =>
          ok(owned.versions[0]),
        'POST /managed-calls/versions/v0000000-0000-4000-8000-000000000002/publish': () => ({
          status: 400,
          body: {
            success: false,
            error: {
              code: 'CALL_INCOMPLETE',
              message: 'Per pubblicare manca: il documento ufficiale del bando (PDF)',
            },
          },
        }),
      },
    );
    openAt(`/bandi-pubblicati/${CALL}`);
    expect(await screen.findByText(/Azienda Collio \(v1\)/)).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /Bandi pubblicati/ }).length).toBeGreaterThan(0);
    expect(await screen.findByText(/Per pubblicare manca: il documento ufficiale/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Salva e pubblica' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/documento ufficiale/);
  });
});
