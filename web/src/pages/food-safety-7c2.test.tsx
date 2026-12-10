/**
 * Fase 7C-2 (AGR-07): readings and non-conformities against a simulated API. The person a point
 * is given to starts from the readings and records one; a value out of the limits says that a
 * non-conformity was opened; who manages HACCP closes it with the action and the product.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import type {
  FoodEstablishment,
  FoodNonConformity,
  FoodPoint,
  FoodSafetyOverview,
} from '../api/foodSafety';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const EST = 'e0000000-0000-4000-8000-000000000001';
const POINT = 'c0000000-0000-4000-8000-000000000001';
const NC = 'n0000000-0000-4000-8000-000000000001';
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

describe('HACCP: rilevazioni e non conformità (Fase 7C-2)', () => {
  it('lets the assignee record a reading and says a non-conformity was opened', async () => {
    const user = userEvent.setup();
    const view = {
      ...overview([establishment({ points: [point()] })]),
      access: { canManage: false, seesAll: false },
    };
    stub('MEMBER', {
      'GET /food-safety': () => ok(view),
      'GET /food-safety/readings': () => ok([]),
      'POST /food-safety/readings': () => ({
        status: 201,
        body: {
          success: true,
          data: {
            id: 'r-1',
            conform: false,
            late: false,
            nonConformity: { id: NC, year: 2026, number: 3 },
          },
        },
      }),
    });
    openAt('/haccp');
    await screen.findByRole('heading', { name: /Rilevazioni –/ });
    // A member does not see the registers of the whole company.
    expect(screen.queryByRole('button', { name: 'Registri ed export' })).toBeNull();
    await user.type(screen.getByLabelText('Valore (°C)'), '7,2');
    await user.click(screen.getByRole('button', { name: 'Registra' }));
    await screen.findByText(/Aperta la non conformità 3\/2026/);
    const sent = calls.find((c) => c.method === 'POST' && c.path === '/food-safety/readings')!;
    expect(sent.body).toMatchObject({ pointId: POINT, value: '7,2', measuredAt: null });
  });

  it('closes a non-conformity with the action taken and the decision on the product', async () => {
    const user = userEvent.setup();
    const nc: FoodNonConformity = {
      id: NC,
      year: 2026,
      number: 3,
      establishmentId: EST,
      point: {
        id: POINT,
        code: 'T1',
        name: 'Cella frigo (dato di prova)',
        correctiveAction: 'Spostare il prodotto',
        ccp: true,
      },
      reading: { id: 'r-1', measuredAt: '2026-12-10T07:00:00Z', voided: false },
      lot: null,
      description: 'Valore 7,2 °C fuori dai limiti (≤ 4 °C)',
      state: 'OPEN',
      actionTaken: null,
      productDecision: null,
      productNotes: null,
      openedAt: '2026-12-10T07:00:00Z',
      closedAt: null,
      viaDelegation: false,
      events: [
        {
          eventType: 'OPENED',
          state: 'OPEN',
          note: null,
          by: null,
          viaDelegation: false,
          createdAt: '2026-12-10T07:00:00Z',
        },
      ],
    };
    stub('ADMIN', {
      'GET /food-safety': () => ok(overview([establishment({ points: [point()] })])),
      'GET /food-safety/non-conformities': () => ok([nc]),
      [`POST /food-safety/non-conformities/${NC}/close`]: () => ok({ id: NC }),
    });
    openAt('/haccp');
    await user.click(await screen.findByRole('button', { name: 'Non conformità' }));
    await screen.findByText(/Azione correttiva prevista dal piano: Spostare il prodotto/);
    // Opened from a reading: when it was measured comes first.
    expect(screen.getByText(/Misura del .* · aperta il /)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Chiudi' }));
    await user.type(screen.getByLabelText('Azione fatta'), 'Riparata la cella');
    await user.selectOptions(screen.getByLabelText('Cosa si è deciso del prodotto'), 'DISCARDED');
    await user.click(screen.getByRole('button', { name: 'Chiudi la non conformità' }));
    await waitFor(() =>
      expect(calls.some((c) => c.path === `/food-safety/non-conformities/${NC}/close`)).toBe(true),
    );
    const sent = calls.find((c) => c.path === `/food-safety/non-conformities/${NC}/close`)!;
    expect(sent.body).toEqual({
      actionTaken: 'Riparata la cella',
      productDecision: 'DISCARDED',
      productNotes: null,
    });
  });
});
