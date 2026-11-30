/**
 * Fase 3B: conduct titles in the page «Terreni» against a simulated API: the title in force in the
 * list, the titles of a parcel with their contract, a new title, and what a member sees.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { sourceLink } from '../api/compliance';
import { describeAnomaly, percent, tenureSummary, toShare } from '../api/land';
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

const TENURES = [
  {
    id: 't1',
    parcelId: 'p1',
    kind: 'AFFITTO',
    validFrom: '2026-01-01',
    validTo: '2030-11-10',
    share: null,
    area: 8_000,
    grantor: 'Mario Rossi',
    document: { id: 'd1', title: 'Contratto di affitto' },
    notes: null,
    state: 'CURRENT',
    archivedAt: null,
  },
  {
    id: 't0',
    parcelId: 'p1',
    kind: 'COMODATO',
    validFrom: '2024-01-01',
    validTo: '2025-12-31',
    share: null,
    area: null,
    grantor: null,
    document: { hidden: true },
    notes: null,
    state: 'ENDED',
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
    'GET /land/anomalies': () => ok([]),
    'GET /land/parcels/p1/tenures': () => ok(TENURES),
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

describe('conduct titles (Fase 3B)', () => {
  it('writes shares, titles and problems in Italian', () => {
    expect(toShare('50')).toBe(5_000);
    expect(toShare('33,33%')).toBe(3_333);
    expect(toShare('0')).toBe('Quota: da 0,01% a 100%');
    expect(toShare('1,234')).toBe('Quota: al massimo 2 decimali');
    expect(percent(3_333)).toBe('33,33%');
    expect(tenureSummary([])).toBe('nessun titolo');
    expect(
      tenureSummary([
        { id: 'a', kind: 'AFFITTO', validTo: '2030-11-10', share: null },
        { id: 'b', kind: 'PROPRIETA', validTo: null, share: 5_000 },
      ]),
    ).toBe('Affitto fino al 10/11/2030, Proprietà 50%');
    expect(
      describeAnomaly({
        kind: 'TENURE_EXPIRED',
        label: 'Cormons, foglio 12',
        parcelId: 'p',
        validTo: '2026-10-31',
      }),
    ).toBe(
      'Cormons, foglio 12: titolo di conduzione finito il 31/10/2026, ma la particella è ancora in un appezzamento',
    );
    expect(
      describeAnomaly({
        kind: 'TENURE_OVER_SHARE',
        label: 'Cormons, foglio 12',
        parcelId: 'p',
        day: '2026-03-01',
        share: 11_000,
      }),
    ).toBe('Cormons, foglio 12: dal 01/03/2026 titoli insieme per il 110%, più del totale');
    expect(sourceLink({ kind: 'tenure', id: 't' })).toEqual({
      label: 'Dai terreni',
      to: '/terreni',
    });
  });

  it('shows the titles of a parcel and adds one with its contract', async () => {
    let sent: unknown;
    api('ADMIN', {
      'POST /land/parcels/p1/tenures': (c) => {
        sent = c.body;
        return { status: 201, body: { success: true, data: { id: 't2' } } };
      },
    });
    openAt('/terreni');
    const table = await screen.findByRole('table', { name: 'Particelle' });
    expect(within(table).getByText('Affitto fino al 10/11/2030')).toBeTruthy();
    const user = userEvent.setup();
    await user.click(
      screen.getByRole('button', { name: 'Titoli di Cormons, foglio 12, particella 345' }),
    );
    const list = await screen.findByRole('list', {
      name: 'Titoli di conduzione di Cormons, foglio 12, particella 345',
    });
    expect(
      within(list).getByText(
        /dal 01\/01\/2026 al 10\/11\/2030 · 0,8000 ha · concedente Mario Rossi/,
      ),
    ).toBeTruthy();
    expect(
      within(list).getByRole('link', { name: 'Contratto di affitto' }).getAttribute('href'),
    ).toBe('/app/archivio/d1');
    expect(within(list).getByText('documento riservato')).toBeTruthy();
    expect(within(list).getByText('finito')).toBeTruthy();

    await user.selectOptions(screen.getByLabelText('Tipo'), 'PROPRIETA');
    expect(screen.queryByLabelText('Concedente (facoltativo)')).toBeNull();
    await user.type(screen.getByLabelText('Dal'), '2026-06-01');
    await user.type(screen.getByLabelText('Quota di comproprietà in % (facoltativa)'), '50');
    await screen.findByRole('option', { name: 'Atto di acquisto' });
    await user.selectOptions(screen.getByLabelText('Documento (facoltativo)'), 'd2');
    await user.click(screen.getByRole('button', { name: 'Aggiungi il titolo' }));
    await waitFor(() =>
      expect(sent).toEqual({
        kind: 'PROPRIETA',
        from: '2026-06-01',
        to: null,
        share: 5_000,
        area: null,
        grantor: null,
        documentId: 'd2',
        notes: null,
      }),
    );
  });

  it('lets a member read the titles, without changing them', async () => {
    api('MEMBER');
    openAt('/terreni');
    await screen.findByRole('table', { name: 'Particelle' });
    const user = userEvent.setup();
    await user.click(
      screen.getByRole('button', { name: 'Titoli di Cormons, foglio 12, particella 345' }),
    );
    await screen.findByRole('list', {
      name: 'Titoli di conduzione di Cormons, foglio 12, particella 345',
    });
    expect(screen.queryByRole('button', { name: 'Aggiungi il titolo' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ritira' })).toBeNull();
    expect(calls.some((c) => c.path === '/documents')).toBe(false);
  });
});
