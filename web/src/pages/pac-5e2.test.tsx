/**
 * Fase 5E-2: the requests on a CAP campaign, against a simulated API: the delegate (a CAA) asks and
 * closes; the company answers with a document of the archive, a new file or a note; a campaign «da
 * integrare» shows what still waits.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import { toName } from './PacRequests';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

function campaign(state: string, extra: object = {}) {
  return {
    id: 'c1',
    year: 2028,
    state,
    stateLabel: state === 'TO_INTEGRATE' ? 'Da integrare' : 'Raccolta',
    payingAgency: 'AGEA',
    interventions: 1,
    area: 0,
    deliveredAt: null,
    notes: null,
    editable: true,
    next: [],
    delivery: null,
    deliveryPackage: null,
    lines: [],
    checks: [],
    events: [],
    practices: [],
    ...extra,
  };
}

const CHECKLIST = {
  campaignId: 'c1',
  year: 2028,
  frozen: false,
  editable: true,
  evaluatedOn: '2026-12-05',
  items: [{ id: 'i1', ruleCode: 'BCAA-7', title: 'Rotazione delle colture' }],
  counts: { applies: 1, toVerify: 0, notApplicable: 0, open: 1 },
  blocking: [],
  events: [],
};

function request(extra: object = {}) {
  return {
    id: 'r1',
    message: 'Serve il registro dei trattamenti',
    item: { id: 'i1', ruleCode: 'BCAA-7', title: 'Rotazione delle colture' },
    dueDate: '2026-12-10',
    state: 'OPEN',
    stateLabel: 'Aperta',
    openedBy: 'CAA Friuli (dato dimostrativo)',
    byDelegation: true,
    openedByUs: false,
    canClose: false,
    createdAt: '2026-12-05T10:00:00.000Z',
    answeredAt: null,
    closedAt: null,
    closeNote: null,
    answers: [],
    ...extra,
  };
}

let calls: Call[];

function feature(id: string, label: string) {
  return { id, label, description: '', ready: true, dashboard: true, miniApp: true };
}

function stub(
  role: 'ADMIN' | 'OPERATOR',
  type: string,
  routes: Record<string, (c: Call) => Answer>,
) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'mario@azienda.it',
        organizations: [{ orgId: ORG, name: 'Organizzazione', role, type }],
        current: {
          orgId: ORG,
          role,
          sectorFeatures: [feature('land', 'Terreni'), feature('pac_campaign', 'Campagne PAC')],
        },
      }),
    'GET /pac/interventions': () => ok([]),
    'GET /documents': () => ok({ items: [], page: 1, total: 0 }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const call: Call = {
        method: init.method ?? 'GET',
        path: url.pathname,
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : init.body,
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
  calls.find((c) => c.method === method && c.path === path)?.body;

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('requests on CAP campaigns (Fase 5E-2)', () => {
  it('lets the delegate ask for an item by a date, and close the request', async () => {
    let rows: object[] = [];
    stub('OPERATOR', 'CAA', {
      'GET /grants/received': () =>
        ok([
          {
            id: 'g-1',
            grantor: { orgId: 'o-1', name: 'Azienda Carso (dato dimostrativo)' },
            granteeType: 'ORGANIZATION',
            operations: ['READ', 'UPDATE'],
            pac: true,
            documents: true,
            validUntil: '2027-03-01T22:59:59.000Z',
            state: 'ACTIVE',
            usable: true,
            beneficiaries: [],
          },
        ]),
      'GET /grants/g-1/pac/campaigns': () => ok([campaign('COLLECTING')]),
      'GET /grants/g-1/pac/campaigns/c1': () => ok(campaign('COLLECTING')),
      'GET /grants/g-1/pac/campaigns/c1/checklist': () => ok(CHECKLIST),
      'GET /grants/g-1/pac/campaigns/c1/requests': () => ok(rows),
      'POST /grants/g-1/pac/campaigns/c1/requests': () => {
        rows = [request({ openedByUs: true, canClose: true, openedBy: 'CAA' })];
        return { status: 201, body: { success: true, data: { id: 'r1' } } };
      },
      'POST /grants/g-1/pac/campaign-requests/r1/close': () => {
        rows = [
          request({
            state: 'CLOSED',
            stateLabel: 'Chiusa',
            openedByUs: true,
            closedAt: '2026-12-06T10:00:00.000Z',
            closeNote: 'Ricevuto',
          }),
        ];
        return ok({ id: 'r1', state: 'CLOSED' });
      },
    });
    openAt('/deleghe/g-1/campagne-pac?campagna=c1');
    const section = await screen.findByRole('region', { name: 'Richieste' });
    expect(
      within(section).getByText(/^Chiedi ad Azienda Carso \(dato dimostrativo\) un documento/),
    ).toBeTruthy();
    expect(within(section).getByText(/gli amministratori lo sanno in chat/)).toBeTruthy();
    await within(section).findByText('Nessuna richiesta sulla campagna.');
    const user = userEvent.setup();
    await user.type(
      within(section).getByLabelText('Cosa serve'),
      'Serve il registro dei trattamenti',
    );
    await user.selectOptions(
      await within(section).findByLabelText('Adempimento'),
      'BCAA-7 · Rotazione delle colture',
    );
    await user.type(within(section).getByLabelText('Entro (facoltativo)'), '2026-12-10');
    await user.click(within(section).getByRole('button', { name: 'Apri la richiesta' }));
    await waitFor(() =>
      expect(sent('POST', '/grants/g-1/pac/campaigns/c1/requests')).toEqual({
        message: 'Serve il registro dei trattamenti',
        itemId: 'i1',
        dueDate: '2026-12-10',
      }),
    );
    const list = await within(section).findByRole('list', { name: 'Richieste' });
    expect(within(list).getByText(/entro il 10\/12\/2026/)).toBeTruthy();
    expect(within(list).getByText(/da voi/)).toBeTruthy();
    // The delegate does not answer: that is for the company.
    expect(within(list).queryByRole('button', { name: 'Rispondi' })).toBeNull();
    await user.type(within(list).getByLabelText('Nota di chiusura'), 'Ricevuto');
    await user.click(within(list).getByRole('button', { name: 'Chiudi la richiesta' }));
    await waitFor(() =>
      expect(sent('POST', '/grants/g-1/pac/campaign-requests/r1/close')).toEqual({
        note: 'Ricevuto',
      }),
    );
    expect(await within(section).findByText('Chiusa')).toBeTruthy();
    expect(within(section).queryByRole('button', { name: 'Chiudi la richiesta' })).toBeNull();
  });

  it('shows the company what still waits when the campaign is to integrate, and lets it answer', async () => {
    let rows: object[] = [request()];
    stub('ADMIN', 'COMPANY', {
      'GET /pac/campaigns': () => ok([campaign('TO_INTEGRATE')]),
      'GET /pac/campaigns/c1': () =>
        ok(campaign('TO_INTEGRATE', { checks: [{ code: 'REQUEST_OPEN', count: 1 }] })),
      'GET /pac/campaigns/c1/checklist': () => ok(CHECKLIST),
      'GET /pac/campaigns/c1/requests': () => ok(rows),
      'GET /documents': () =>
        ok({ items: [{ id: 'd1', title: 'Registro trattamenti 2028' }], page: 1, total: 1 }),
      'POST /pac/campaign-requests/r1/answers': () => {
        rows = [
          request({
            state: 'ANSWERED',
            stateLabel: 'Risposta data',
            answers: [
              {
                id: 'a1',
                document: { id: 'd1', title: 'Registro trattamenti 2028' },
                note: 'Eccolo',
                answeredBy: 'mario@azienda.it',
                createdAt: '2026-12-05T11:00:00.000Z',
              },
            ],
          }),
        ];
        return { status: 201, body: { success: true, data: { id: 'a1', state: 'ANSWERED' } } };
      },
    });
    openAt('/campagne-pac');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Apri la campagna 2028' }));
    expect(await screen.findByText(/Una richiesta aspetta la risposta dell’azienda/)).toBeTruthy();
    const section = await screen.findByRole('region', { name: 'Richieste' });
    expect((await within(section).findByRole('note')).textContent).toContain(
      'una richiesta aspetta ancora la risposta',
    );
    const list = await within(section).findByRole('list', { name: 'Richieste' });
    expect(
      within(list).getByText(/da CAA Friuli \(dato dimostrativo\) \(tramite la delega\)/),
    ).toBeTruthy();
    // Only who opened it closes it.
    expect(within(list).queryByRole('button', { name: 'Chiudi la richiesta' })).toBeNull();
    await user.selectOptions(
      await within(list).findByLabelText('Documento dell’archivio'),
      'Registro trattamenti 2028',
    );
    await user.type(within(list).getByLabelText('Nota (facoltativa)'), 'Eccolo');
    await user.click(within(list).getByRole('button', { name: 'Rispondi' }));
    await waitFor(() =>
      expect(sent('POST', '/pac/campaign-requests/r1/answers')).toEqual({
        documentId: 'd1',
        note: 'Eccolo',
      }),
    );
    expect(await within(section).findByText('Risposta data')).toBeTruthy();
    expect(
      within(section).getByText(/documento: Registro trattamenti 2028 · «Eccolo»/),
    ).toBeTruthy();
  });

  it('puts a new file in the archive before answering with it', async () => {
    stub('ADMIN', 'COMPANY', {
      'GET /pac/campaigns': () => ok([campaign('COLLECTING')]),
      'GET /pac/campaigns/c1': () => ok(campaign('COLLECTING')),
      'GET /pac/campaigns/c1/checklist': () => ok(CHECKLIST),
      'GET /pac/campaigns/c1/requests': () => ok([request()]),
      'POST /documents': () => ({ status: 201, body: { success: true, data: { id: 'd9' } } }),
      'POST /pac/campaign-requests/r1/answers': () => ({
        status: 201,
        body: { success: true, data: { id: 'a1', state: 'ANSWERED' } },
      }),
    });
    openAt('/campagne-pac');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Apri la campagna 2028' }));
    const list = await screen.findByRole('list', { name: 'Richieste' });
    await user.upload(
      within(list).getByLabelText('oppure un file nuovo'),
      new File(['registro'], 'registro.pdf', { type: 'application/pdf' }),
    );
    await user.click(within(list).getByRole('button', { name: 'Rispondi' }));
    await waitFor(() =>
      expect(sent('POST', '/pac/campaign-requests/r1/answers')).toEqual({
        documentId: 'd9',
        note: null,
      }),
    );
    expect(calls.findIndex((c) => c.method === 'POST' && c.path === '/documents')).toBeLessThan(
      calls.findIndex((c) => c.path === '/pac/campaign-requests/r1/answers'),
    );
  });
});

describe('the preposition before a name', () => {
  it('writes «ad» before a vowel and «a» otherwise', () => {
    expect(toName('Azienda Carso')).toBe('ad Azienda Carso');
    expect(toName('Erbe del Collio')).toBe('ad Erbe del Collio');
    expect(toName('Cantina Rossi')).toBe('a Cantina Rossi');
  });
});
