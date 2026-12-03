/**
 * Fase 4B: the review of the field book against a simulated API: the state of each entry, approve
 * and send back, save as a draft, the closures and the recorded exports of the register.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { reviewable, type SectorRecord, type SectorRecordKind } from '../api/sector';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const HARVEST: SectorRecordKind = {
  kind: 'harvest',
  label: 'Raccolta',
  titleFields: ['crop', 'plot'],
  dateField: 'date',
  review: true,
  fields: [
    { key: 'date', label: 'Data', type: 'date', required: true },
    { key: 'plot', label: 'Appezzamento', type: 'text', required: true, maxLength: 120 },
    { key: 'crop', label: 'Coltura', type: 'text', required: true, maxLength: 120 },
  ],
};

const entry = (id: string, title: string, review: SectorRecord['review']): SectorRecord => ({
  id,
  feature: 'field_book',
  kind: 'harvest',
  kindLabel: 'Raccolta',
  title,
  data: { date: '2026-03-02', plot: 'Vigna', crop: title },
  occurredOn: '2026-03-02',
  dueDate: null,
  daysLeft: null,
  author: { id: 'u-1', email: 'mario@azienda.it' },
  notify: null,
  mine: true,
  attachments: [],
  version: 1,
  voided: null,
  review,
  createdAt: '2026-03-02T10:00:00.000Z',
  updatedAt: '2026-03-02T10:00:00.000Z',
});

const ITEMS = [
  entry('r1', 'Vite', { state: 'IN_REVIEW', reasons: [], by: null, at: null, note: null }),
  entry('r2', 'Mais', {
    state: 'INCOMPLETE',
    reasons: ['Quantità senza unità di misura'],
    by: null,
    at: null,
    note: null,
  }),
  entry('r3', 'Soia', {
    state: 'APPROVED',
    reasons: [],
    by: 'anna@azienda.it',
    at: '2026-03-05T09:00:00.000Z',
    note: null,
  }),
  entry('r4', 'Orzo', {
    state: 'DRAFT',
    reasons: [],
    by: null,
    at: null,
    note: 'Manca la parcella',
  }),
];

let calls: Call[];
function api(
  review: { canReview: boolean; canReopen: boolean; closedUntil: string | null },
  routes: Record<string, (c: Call) => Answer> = {},
) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'mario@azienda.it',
        organizations: [{ orgId: ORG, name: 'Azienda', role: 'ADMIN', type: 'COMPANY' }],
        current: {
          orgId: ORG,
          role: 'ADMIN',
          sectorFeatures: [
            {
              id: 'field_book',
              label: 'Quaderno di campagna',
              description: '',
              ready: true,
              dashboard: true,
              miniApp: true,
            },
          ],
        },
      }),
    'GET /sector/field_book/records': () =>
      ok({
        feature: { id: 'field_book', label: 'Quaderno di campagna', description: '' },
        kinds: [HARVEST],
        canManage: true,
        canVoid: true,
        people: [],
        plots: [],
        review,
        items: ITEMS,
        page: 1,
        limit: 20,
        total: ITEMS.length,
        totalPages: 1,
      }),
    'GET /sector/field_book/closures': () =>
      ok([
        {
          id: 'c1',
          closedUntil: '2026-02-28',
          note: 'Febbraio',
          closedAt: '2026-03-01T09:00:00.000Z',
          closedBy: 'mario@azienda.it',
          reopenedAt: null,
          reopenReason: null,
        },
      ]),
    'GET /sector/field_book/exports': () =>
      ok([
        {
          id: 'x1',
          format: 'pdf',
          fileName: 'quaderno.pdf',
          sha256: 'ab'.repeat(32),
          rows: 3,
          createdAt: '2026-03-01T09:00:00.000Z',
          by: 'mario@azienda.it',
        },
      ]),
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

const answered = (data: unknown) => () => ok(data);

beforeEach(() => vi.unstubAllGlobals());

describe('review of the field book (Fase 4B)', () => {
  it('tells which entries a reviewer can approve', () => {
    expect(ITEMS.map(reviewable)).toEqual([true, false, false, false]);
    expect(reviewable({ ...ITEMS[0], voided: { at: '', reason: 'x', by: null } })).toBe(false);
  });

  it('shows the states and approves an entry with a note', async () => {
    api(
      { canReview: true, canReopen: true, closedUntil: '2026-02-28' },
      { 'POST /sector/field_book/records/r1/approve': answered(ITEMS[0]) },
    );
    openAt('/settore/field_book');
    const table = await screen.findByRole('table', { name: 'Registro: Quaderno di campagna' });
    expect(within(table).getByText('In revisione')).toBeTruthy();
    expect(within(table).getByText(/Quantità senza unità di misura/)).toBeTruthy();
    expect(within(table).getByText(/da anna@azienda.it/)).toBeTruthy();
    expect(within(table).getByText(/Rimandata indietro: Manca la parcella/)).toBeTruthy();
    // Approve only what is in review; send to review only drafts.
    expect(within(table).getAllByRole('button', { name: /^Approva / })).toHaveLength(1);
    expect(within(table).getByRole('button', { name: 'Invia in revisione Orzo' })).toBeTruthy();

    const user = userEvent.setup();
    await user.click(within(table).getByRole('button', { name: 'Approva Vite' }));
    const form = screen.getByRole('form', { name: 'Approva: Vite' });
    await user.type(within(form).getByLabelText('Nota (facoltativa)'), 'Visto in campo');
    await user.click(within(form).getByRole('button', { name: 'Conferma approvazione' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/sector/field_book/records/r1/approve')?.body).toEqual({
        note: 'Visto in campo',
        expectedVersion: 1,
      }),
    );
  });

  it('sends an entry back only with a reason', async () => {
    api(
      { canReview: true, canReopen: false, closedUntil: null },
      { 'POST /sector/field_book/records/r1/send-back': answered(ITEMS[0]) },
    );
    openAt('/settore/field_book');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Rimanda indietro Vite' }));
    const form = screen.getByRole('form', { name: 'Rimanda indietro: Vite' });
    await user.click(within(form).getByRole('button', { name: 'Conferma rinvio' }));
    expect(within(form).getByRole('alert').textContent).toContain('motivo del rinvio');
    await user.type(within(form).getByLabelText('Motivo del rinvio *'), 'Coltura sbagliata');
    await user.click(within(form).getByRole('button', { name: 'Conferma rinvio' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/sector/field_book/records/r1/send-back')?.body).toEqual(
        { reason: 'Coltura sbagliata', expectedVersion: 1 },
      ),
    );
  });

  it('saves a new entry as a draft', async () => {
    api(
      { canReview: false, canReopen: false, closedUntil: null },
      {
        'POST /sector/field_book/records': () => ({
          status: 201,
          body: { success: true, data: { id: 'n1' } },
        }),
      },
    );
    openAt('/settore/field_book');
    const user = userEvent.setup();
    // Without the review permission no approval is offered.
    await screen.findByRole('table', { name: 'Registro: Quaderno di campagna' });
    expect(screen.queryByRole('button', { name: 'Approva Vite' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Nuova voce' }));
    const form = screen.getByRole('form', { name: 'Nuova voce' });
    await user.type(within(form).getByLabelText('Data *'), '2026-03-01');
    await user.type(within(form).getByLabelText('Appezzamento *'), 'Vigna');
    await user.type(within(form).getByLabelText('Coltura *'), 'Vite');
    expect(within(form).getByRole('button', { name: 'Salva e invia in revisione' })).toBeTruthy();
    await user.click(within(form).getByRole('button', { name: 'Salva come bozza' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === '/sector/field_book/records')?.body,
      ).toEqual({
        kind: 'harvest',
        draft: true,
        data: { date: '2026-03-01', plot: 'Vigna', crop: 'Vite' },
      }),
    );
  });

  it('shows the closures and the recorded exports, and reopens with a reason', async () => {
    api(
      { canReview: true, canReopen: true, closedUntil: '2026-02-28' },
      { 'POST /sector/field_book/closures/reopen': answered({ closedUntil: null }) },
    );
    openAt('/settore/field_book');
    const section = await screen.findByRole('region', { name: 'Revisione, chiusure ed export' });
    expect(within(section).getByText(/Registro chiuso fino al 28\/02\/2026/)).toBeTruthy();
    expect(await within(section).findByText(/Fino al 28\/02\/2026/)).toBeTruthy();
    expect(await within(section).findByText(`SHA-256 ${'ab'.repeat(32)}`)).toBeTruthy();
    expect(within(section).getByText(/non un registro ufficiale convalidato/)).toBeTruthy();

    const user = userEvent.setup();
    await user.click(within(section).getByRole('button', { name: 'Riapri l’ultima chiusura' }));
    expect(within(section).getByRole('alert').textContent).toContain('della riapertura');
    await user.type(within(section).getByLabelText('Motivo della riapertura *'), 'Errore');
    await user.click(within(section).getByRole('button', { name: 'Riapri l’ultima chiusura' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/sector/field_book/closures/reopen')?.body).toEqual({
        reason: 'Errore',
      }),
    );
  });
});
