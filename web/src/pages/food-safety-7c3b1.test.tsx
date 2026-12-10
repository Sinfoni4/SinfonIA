/**
 * Fase 7C-3b-1 (AGR-07): withdrawals and recalls against a simulated API. From a lot, who manages
 * HACCP opens a withdrawal, confirms the lot it went into and the lots to block; in the recall,
 * marks a customer told, records the communication to the authority and turns it into a recall.
 * A member does not see the recalls.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { FoodLot, FoodLotDetail } from '../api/foodLots';
import type { FoodRecallDetail } from '../api/foodRecalls';
import type { FoodEstablishment, FoodSafetyOverview } from '../api/foodSafety';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const EST = 'e0000000-0000-4000-8000-000000000001';
const LOT = 'l0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

let calls: Call[];

function stub(
  role: 'ADMIN' | 'MEMBER',
  routes: Record<string, (c: Call) => Answer>,
  type: 'COMPANY' | 'CAA' = 'COMPANY',
) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'anna@esempio.local',
        organizations: [{ orgId: ORG, name: 'Azienda', role, type, module: 'agri' }],
        platform: false,
        current: {
          orgId: ORG,
          role,
          sectorFeatures: [
            {
              id: 'food_safety',
              label: 'HACCP e autocontrollo',
              description: '',
              ready: true,
              dashboard: true,
              miniApp: true,
            },
          ],
        },
      }),
    'GET /grants/issued': () => ok([]),
    'GET /grants/received': () => ok([]),
    'GET /documents': () => ok({ items: [{ id: 'd-1', title: 'Piano HACCP (dato di prova)' }] }),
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

const establishment = (over: Partial<FoodEstablishment> = {}): FoodEstablishment => ({
  id: EST,
  name: 'Caseificio (dato di prova)',
  address: null,
  municipality: 'Udine',
  province: 'UD',
  registrationNumber: null,
  approvalNumber: null,
  activities: ['PROCESSING'],
  notes: null,
  archivedAt: null,
  currentPlan: null,
  draftPlan: null,
  plans: [],
  points: [],
  warnings: ['Nessun piano di autocontrollo approvato registrato.'],
  openNonConformities: 0,
  ...over,
});

const overview = (est: FoodEstablishment[] = [establishment()]): FoodSafetyOverview => ({
  establishments: est,
  people: [{ id: 'u-2', label: 'socio@esempio.local' }],
  catalog: {
    activities: [{ value: 'PROCESSING', label: 'Trasformazione' }],
    kinds: {
      TEMPERATURE: 'Temperatura',
      CLEANING: 'Pulizia e sanificazione',
      PEST: 'Infestanti',
      RECEIPT: 'Controllo merci in arrivo',
      OTHER: 'Altro',
    },
    frequencies: {
      SHIFT: 'A ogni turno',
      DAILY: 'Ogni giorno',
      WEEKLY: 'Ogni settimana',
      MONTHLY: 'Ogni mese',
      BATCH: 'A ogni lotto',
    },
    ncStates: { OPEN: 'Da valutare', IN_PROGRESS: 'Azione in corso', CLOSED: 'Chiusa' },
    productDecisions: {
      NONE_INVOLVED: 'Nessun prodotto coinvolto',
      DISCARDED: 'Prodotto scartato',
      REWORKED: 'Prodotto rilavorato',
      RELEASED_AFTER_CHECK: 'Prodotto liberato dopo verifica',
      OTHER: 'Altro (descritto nelle note)',
    },
    examples: [{ kind: 'TEMPERATURE', name: 'Temperatura frigorifero / cella' }],
  },
  limits: 'SinfonIA non genera piani HACCP e non propone limiti di legge.',
  access: { canManage: true, seesAll: true },
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const lot = (over: Partial<FoodLot> = {}): FoodLot => ({
  id: LOT,
  establishmentId: EST,
  code: 'P-001',
  product: 'Pane (dato di prova)',
  producedOn: '2026-12-10',
  quantity: '80.5',
  unit: 'KG',
  bestBefore: '2026-12-13',
  bestBeforeKind: 'EXPIRY',
  state: 'ACTIVE',
  left: '30.5',
  warnings: [],
  ...over,
});

const detail = (): FoodLotDetail => ({
  ...lot({ warnings: ['Nessun ingresso registrato: da dove viene?'] }),
  notes: null,
  establishment: { id: EST, name: 'Caseificio (dato di prova)' },
  produced: '80.5',
  shipped: '50',
  usedInLots: '0',
  inputs: [],
  outputs: [
    {
      id: 'o-1',
      kind: 'CUSTOMER',
      customerName: 'Bottega (dato di prova)',
      customerVat: '09876543210',
      shippedOn: '2026-12-10',
      quantity: '50',
      document: null,
      notes: null,
      createdAt: '2026-12-10T10:00:00Z',
      voided: null,
      by: 'anna@esempio.local',
      viaDelegation: false,
    },
  ],
  usedIn: [],
  readings: [],
  nonConformities: [],
  events: [
    {
      eventType: 'CREATED',
      state: 'ACTIVE',
      reason: null,
      createdAt: '2026-12-10T09:00:00Z',
      by: 'anna@esempio.local',
      viaDelegation: false,
    },
  ],
});

const RECALL = 'r0000000-0000-4000-8000-000000000001';
const LOT2 = 'l0000000-0000-4000-8000-000000000002';

const recall = (over: Partial<FoodRecallDetail> = {}): FoodRecallDetail => ({
  id: RECALL,
  year: 2026,
  number: 1,
  kind: 'WITHDRAWAL',
  state: 'OPEN',
  reason: 'Corpo estraneo (dato di prova)',
  supplierLot: null,
  supplierVat: null,
  openedAt: '2026-12-10T10:00:00Z',
  openedBy: 'anna@esempio.local',
  closedAt: null,
  closedBy: null,
  deadlineOn: null,
  deadlineSource: null,
  outcome: null,
  destination: null,
  destinationNotes: null,
  lots: [{ id: LOT, code: 'P-001' }],
  toNotify: 2,
  authoritySent: false,
  lotRows: [
    {
      id: 'rl-1',
      lot: {
        id: LOT,
        code: 'P-001',
        product: 'Pane (dato di prova)',
        state: 'BLOCKED',
        unit: 'KG',
      },
      via: null,
      createdAt: '2026-12-10T10:00:00Z',
      by: 'anna@esempio.local',
      voidedAt: null,
      voidedBy: null,
      voidReason: null,
    },
  ],
  proposed: [],
  recipients: [
    {
      key: 'vat:09876543210',
      kind: 'CUSTOMER',
      customerName: 'Bottega (dato di prova)',
      customerVat: '09876543210',
      shipments: [{ lotCode: 'P-001', shippedOn: '2026-12-10', quantity: '50', unit: 'KG' }],
      noticeIds: [],
    },
    {
      key: 'public',
      kind: 'PUBLIC',
      customerName: null,
      customerVat: null,
      shipments: [{ lotCode: 'P-001', shippedOn: '2026-12-10', quantity: '3.5', unit: 'KG' }],
      noticeIds: [],
    },
  ],
  notices: [],
  authorities: [],
  deadline: { id: 'dl-1', dueDate: '2026-12-10', status: 'OPEN', certainty: 'TO_VERIFY' },
  events: [
    {
      id: 'ev-1',
      eventType: 'OPENED',
      kind: 'WITHDRAWAL',
      state: 'OPEN',
      note: null,
      by: 'anna@esempio.local',
      createdAt: '2026-12-10T10:00:00Z',
    },
  ],
  warnings: ['1 cliente ancora da avvisare', 'Nessuna comunicazione all’autorità registrata'],
  ...over,
});

describe('HACCP: ritiri e richiami (Fase 7C-3b-1)', () => {
  it('opens a withdrawal from a lot, with the lot it went into and the lots to block', async () => {
    const user = userEvent.setup();
    stub('ADMIN', {
      'GET /food-safety': () => ok(overview()),
      'GET /food-safety/lots': () => ok([lot()]),
      [`GET /food-safety/lots/${LOT}`]: () => ok(detail()),
      'GET /food-safety/lots/partners': () => ok({ suppliers: [], customers: [] }),
      'GET /food-safety/recalls/candidates': () =>
        ok([
          {
            lot: {
              id: LOT2,
              code: 'B-002',
              product: 'Bruschette (dato di prova)',
              state: 'ACTIVE',
              unit: 'PACKS',
            },
            via: { id: LOT, code: 'P-001' },
          },
        ]),
      'POST /food-safety/recalls': () => ({
        status: 201,
        body: { success: true, data: { id: RECALL, year: 2026, number: 1, blocked: 2 } },
      }),
      [`GET /food-safety/recalls/${RECALL}`]: () => ok(recall()),
    });
    openAt('/haccp');
    await user.click(await screen.findByRole('button', { name: 'Lotti' }));
    await user.click(await screen.findByRole('button', { name: 'Apri' }));
    await user.click(
      await screen.findByRole('button', { name: 'Apri un ritiro o richiamo da questo lotto' }),
    );
    await screen.findByRole('heading', { name: 'Apri un ritiro o richiamo' });
    // The lot it went into is proposed, not added: the person confirms it.
    const proposal = await screen.findByRole('checkbox', { name: /B-002 · Bruschette/ });
    expect((proposal as HTMLInputElement).checked).toBe(false);
    await user.click(proposal);
    await user.click(screen.getByRole('radio', { name: /^Ritiro/ }));
    await user.type(screen.getByLabelText('Motivo'), 'Corpo estraneo (dato di prova)');
    // Both active lots offered to block, ticked; the person leaves one out.
    const blockBread = screen.getByRole('checkbox', { name: 'Blocca P-001' });
    expect((blockBread as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole('checkbox', { name: 'Blocca B-002' }));
    await user.click(screen.getByRole('button', { name: 'Apri' }));
    await screen.findByRole('heading', { name: /Ritiro R 1\/2026/ });
    const sent = calls.find((c) => c.method === 'POST' && c.path === '/food-safety/recalls')!;
    expect(sent.body).toMatchObject({
      kind: 'WITHDRAWAL',
      lots: [
        { lotId: LOT, viaLotId: null },
        { lotId: LOT2, viaLotId: LOT },
      ],
      blockLotIds: [LOT],
    });
  });

  it('marks a customer told, records the authority and turns a withdrawal into a recall', async () => {
    const user = userEvent.setup();
    stub('ADMIN', {
      'GET /food-safety': () => ok(overview()),
      'GET /food-safety/recalls': () =>
        ok([
          {
            ...recall(),
          },
        ]),
      [`GET /food-safety/recalls/${RECALL}`]: () => ok(recall()),
      [`POST /food-safety/recalls/${RECALL}/notices`]: () => ({
        status: 201,
        body: { success: true, data: { id: 'n-1' } },
      }),
      [`POST /food-safety/recalls/${RECALL}/authorities`]: () => ({
        status: 201,
        body: { success: true, data: { id: 'a-1' } },
      }),
      [`POST /food-safety/recalls/${RECALL}/escalate`]: () => ok({ id: RECALL, kind: 'RECALL' }),
    });
    openAt('/haccp');
    await user.click(await screen.findByRole('button', { name: 'Richiami' }));
    expect(await screen.findByText('Ritiro R 1/2026')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Apri' }));
    await screen.findByText('1 cliente ancora da avvisare');
    expect(screen.getByText(/P-001 il 10\/12\/2026, 3,5 kg/)).toBeTruthy();
    expect(screen.getByText(/termine da verificare/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Segna avvisato' }));
    expect(screen.getByLabelText<HTMLInputElement>('Cliente').value).toBe(
      'Bottega (dato di prova)',
    );
    await user.selectOptions(screen.getByLabelText('Come'), 'PEC');
    await user.type(screen.getByLabelText('Avvisato da'), 'Anna (dato di prova)');
    await user.click(screen.getByRole('button', { name: 'Registra' }));
    await waitFor(() =>
      expect(calls.some((c) => c.path === `/food-safety/recalls/${RECALL}/notices`)).toBe(true),
    );
    const told = calls.find((c) => c.path === `/food-safety/recalls/${RECALL}/notices`)!;
    expect(told.body).toMatchObject({
      kind: 'CUSTOMER',
      customerName: 'Bottega (dato di prova)',
      customerVat: '09876543210',
      channel: 'PEC',
      notifiedBy: 'Anna (dato di prova)',
    });

    await user.click(screen.getByRole('button', { name: 'Registra la comunicazione inviata' }));
    await user.type(screen.getByLabelText('Autorità'), 'ASL di prova (dato di prova)');
    await user.type(screen.getByLabelText('Inviata da'), 'Anna (dato di prova)');
    await user.click(screen.getByRole('button', { name: 'Registra' }));
    await waitFor(() =>
      expect(calls.some((c) => c.path === `/food-safety/recalls/${RECALL}/authorities`)).toBe(true),
    );

    await user.click(
      screen.getByRole('button', {
        name: 'Il prodotto è arrivato ai consumatori: diventa richiamo',
      }),
    );
    await user.type(screen.getByLabelText('Perché diventa un richiamo'), 'Venduto (dato di prova)');
    await user.click(screen.getByRole('button', { name: 'Diventa richiamo' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === `/food-safety/recalls/${RECALL}/escalate`)?.body).toEqual(
        { reason: 'Venduto (dato di prova)' },
      ),
    );
  });

  it('does not show the recalls to a member', async () => {
    stub('MEMBER', {
      'GET /food-safety': () => ok({ ...overview(), access: { canManage: false, seesAll: false } }),
      'GET /food-safety/readings': () => ok([]),
      'GET /food-safety/non-conformities': () => ok([]),
    });
    openAt('/haccp');
    await screen.findByText(/non propone limiti di legge/);
    expect(screen.getByRole('button', { name: 'Lotti' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Richiami' })).toBeNull();
  });
});
