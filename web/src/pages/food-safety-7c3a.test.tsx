/**
 * Fase 7C-3a (AGR-07): lots and traceability against a simulated API. Who manages HACCP creates a
 * lot and opens it (checks, what went in and out, one step back and forward); a point checked «a
 * ogni lotto» asks the lot, and a non-conformity on an active lot proposes blocking it.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { FoodLot, FoodLotDetail } from '../api/foodLots';
import type { FoodEstablishment, FoodPoint, FoodSafetyOverview } from '../api/foodSafety';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const EST = 'e0000000-0000-4000-8000-000000000001';
const POINT = 'c0000000-0000-4000-8000-000000000001';
const NC = 'n0000000-0000-4000-8000-000000000001';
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

const point = (over: Partial<FoodPoint> = {}): FoodPoint => ({
  id: POINT,
  code: 'T1',
  name: 'Cella frigo (dato di prova)',
  kind: 'TEMPERATURE',
  ccp: true,
  hazard: null,
  minValue: null,
  maxValue: '4',
  unit: '°C',
  frequency: 'DAILY',
  correctiveAction: 'Spostare il prodotto',
  assignee: { id: 'u-1', label: 'anna@esempio.local' },
  notes: null,
  version: 1,
  archivedAt: null,
  updatedAt: '2026-12-01T10:00:00Z',
  lastReading: null,
  due: true,
  canRecord: true,
  ...over,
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

describe('HACCP: lotti e tracciabilità (Fase 7C-3a)', () => {
  it('creates a lot and opens it with its checks, outputs and traceability', async () => {
    const user = userEvent.setup();
    stub('ADMIN', {
      'GET /food-safety': () => ok(overview()),
      'GET /food-safety/lots': () => ok([]),
      'POST /food-safety/lots': () => ({ status: 201, body: { success: true, data: { id: LOT } } }),
      [`GET /food-safety/lots/${LOT}`]: () => ok(detail()),
      'GET /food-safety/lots/partners': () => ok({ suppliers: [], customers: [] }),
      [`GET /food-safety/lots/${LOT}/trace`]: () =>
        ok({
          lot: {
            id: LOT,
            code: 'P-001',
            product: 'Pane (dato di prova)',
            state: 'ACTIVE',
            producedOn: '2026-12-10',
            unit: 'KG',
          },
          from: [],
          to: [
            {
              kind: 'CUSTOMER',
              customerName: 'Bottega (dato di prova)',
              customerVat: '09876543210',
              shippedOn: '2026-12-10',
              quantity: '50',
            },
            {
              kind: 'LOT',
              quantity: '20',
              node: {
                lot: {
                  id: 'l-2',
                  code: 'B-002',
                  product: 'Bruschette (dato di prova)',
                  state: 'ACTIVE',
                  producedOn: '2026-12-10',
                  unit: 'PACKS',
                },
                from: [],
                to: [
                  {
                    kind: 'DIRECT_SALE',
                    customerName: null,
                    customerVat: null,
                    shippedOn: '2026-12-10',
                    quantity: '12',
                  },
                ],
              },
            },
          ],
        }),
    });
    openAt('/haccp');
    await user.click(await screen.findByRole('button', { name: 'Lotti' }));
    await screen.findByText('Nessun lotto.');
    await user.click(screen.getByRole('button', { name: 'Nuovo lotto' }));
    await user.type(screen.getByLabelText('Codice lotto'), 'P-001');
    await user.type(screen.getByLabelText('Prodotto'), 'Pane (dato di prova)');
    await user.type(screen.getByLabelText('Quantità'), '80,5');
    await user.click(screen.getByRole('button', { name: 'Crea il lotto' }));
    await screen.findByRole('heading', { name: /Lotto P-001/ });
    const sent = calls.find((c) => c.method === 'POST' && c.path === '/food-safety/lots')!;
    expect(sent.body).toMatchObject({
      establishmentId: EST,
      code: 'P-001',
      quantity: '80,5',
      unit: 'KG',
      bestBefore: null,
    });
    expect(screen.getByText('Nessun ingresso registrato: da dove viene?')).toBeTruthy();
    expect(screen.getByText(/Bottega \(dato di prova\) \(P.IVA\/CF 09876543210\)/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Un passo indietro, un passo avanti' }));
    // Every level of the chain with the unit of its own lot.
    await screen.findByText(/Entrato nel lotto, 20 kg/);
    expect(screen.getByText(/Vendita diretta · il 10\/12\/2026 · 12 confezioni/)).toBeTruthy();
  });

  it('asks the lot of a point checked at every batch and proposes blocking it', async () => {
    const user = userEvent.setup();
    const batch = point({ frequency: 'BATCH', minValue: '75', maxValue: null, due: false });
    stub('ADMIN', {
      'GET /food-safety': () => ok(overview([establishment({ points: [batch] })])),
      'GET /food-safety/readings': () => ok([]),
      'GET /food-safety/lots': () =>
        ok([lot(), lot({ id: 'l-closed', code: 'OLD', state: 'CLOSED' })]),
      'POST /food-safety/readings': () => ({
        status: 201,
        body: {
          success: true,
          data: {
            id: 'r-1',
            conform: false,
            late: false,
            nonConformity: { id: NC, year: 2026, number: 4 },
            lot: { id: LOT, code: 'P-001', state: 'ACTIVE' },
            proposeBlock: true,
          },
        },
      }),
      [`POST /food-safety/lots/${LOT}/block`]: () => ok({ id: LOT, state: 'BLOCKED' }),
    });
    openAt('/haccp');
    await user.click(await screen.findByRole('button', { name: 'Rilevazioni' }));
    const picker = await screen.findByLabelText('Lotto');
    await waitFor(() => expect(screen.getByRole('option', { name: /P-001/ })).toBeTruthy());
    expect(screen.queryByRole('option', { name: /OLD/ })).toBeNull();
    await user.selectOptions(picker, LOT);
    await user.type(screen.getByLabelText('Valore (°C)'), '70');
    await user.click(screen.getByRole('button', { name: 'Registra' }));
    await screen.findByText(/lotto P-001: fuori limite/);
    const sent = calls.find((c) => c.method === 'POST' && c.path === '/food-safety/readings')!;
    expect(sent.body).toMatchObject({ pointId: POINT, value: '70', lotId: LOT });
    await user.type(screen.getByLabelText('Motivo'), 'Cottura sotto il limite');
    await user.click(screen.getByRole('button', { name: 'Blocca il lotto' }));
    await waitFor(() =>
      expect(
        calls.some((c) => c.method === 'POST' && c.path === `/food-safety/lots/${LOT}/block`),
      ).toBe(true),
    );
    const block = calls.find((c) => c.path === `/food-safety/lots/${LOT}/block`)!;
    expect(block.body).toEqual({ reason: 'Cottura sotto il limite' });
  });
});
