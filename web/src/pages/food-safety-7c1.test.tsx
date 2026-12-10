/**
 * Fase 7C-1 (AGR-07): «HACCP e autocontrollo» against a simulated API: the plants with what is
 * missing, the plan recorded as approved by its responsible, the control points with the limits
 * of the plan, and the same page for a CAA through a delegation that covers «HACCP».
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { ReceivedGrant } from '../api/delegations';
import type { FoodEstablishment, FoodSafetyOverview } from '../api/foodSafety';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const EST = 'e0000000-0000-4000-8000-000000000001';
const PLAN = 'p0000000-0000-4000-8000-000000000001';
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

describe('HACCP e autocontrollo (Fase 7C-1)', () => {
  it('shows the plants with what is missing and records the approval of the plan', async () => {
    const user = userEvent.setup();
    const draft = {
      id: PLAN,
      version: 1,
      state: 'DRAFT' as const,
      document: null,
      responsibleName: null,
      responsibleRole: null,
      approvedOn: null,
      reviewDueOn: null,
      notes: null,
      recordedAt: null,
      createdAt: '2026-12-01T10:00:00Z',
    };
    stub('ADMIN', {
      'GET /food-safety': () => ok(overview([establishment({ draftPlan: draft, plans: [draft] })])),
      [`PUT /food-safety/plans/${PLAN}`]: () => ok({ id: PLAN }),
      [`POST /food-safety/plans/${PLAN}/approve`]: () => ok({ id: PLAN, version: 1 }),
    });
    openAt('/haccp');
    expect(await screen.findByText(/Nessun piano di autocontrollo approvato/)).toBeTruthy();
    expect(screen.getByText(/non genera piani HACCP/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Piano di autocontrollo' }));
    await user.selectOptions(
      await screen.findByLabelText('Documento del piano (dall’archivio)'),
      'd-1',
    );
    await user.type(screen.getByLabelText('Responsabile (nome e cognome)'), 'Maria Rossi');
    await user.type(screen.getByLabelText('Ruolo del responsabile'), 'Titolare');
    await user.click(screen.getByRole('button', { name: 'Registra l’approvazione' }));
    await waitFor(() =>
      expect(calls.some((c) => c.path === `/food-safety/plans/${PLAN}/approve`)).toBe(true),
    );
    const saved = calls.find((c) => c.method === 'PUT' && c.path === `/food-safety/plans/${PLAN}`);
    expect(saved?.body).toMatchObject({
      documentId: 'd-1',
      responsibleName: 'Maria Rossi',
      responsibleRole: 'Titolare',
    });
  });

  it('adds a control point with the limits of the plan; a member only reads', async () => {
    const user = userEvent.setup();
    stub('ADMIN', {
      'GET /food-safety': () => ok(overview()),
      'POST /food-safety/points': () => ({
        status: 201,
        body: { success: true, data: { id: 'x' } },
      }),
    });
    openAt('/haccp');
    await user.click(await screen.findByRole('button', { name: 'Punti di controllo' }));
    await user.click(screen.getByRole('button', { name: 'Aggiungi punto di controllo' }));
    await user.type(screen.getByLabelText('Nome'), 'Cella formaggi');
    await user.type(screen.getByLabelText('Limite massimo (dal piano)'), '4');
    await user.type(screen.getByLabelText('Unità'), '°C');
    await user.selectOptions(screen.getByLabelText('Incaricato del controllo'), 'u-2');
    await user.click(screen.getByRole('button', { name: 'Salva' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === '/food-safety/points')?.body,
      ).toMatchObject({
        establishmentId: EST,
        name: 'Cella formaggi',
        kind: 'TEMPERATURE',
        maxValue: '4',
        minValue: null,
        unit: '°C',
        assigneeId: 'u-2',
      }),
    );

    vi.unstubAllGlobals();
    stub('MEMBER', { 'GET /food-safety': () => ok(overview()) });
    openAt('/haccp');
    expect(await screen.findAllByText(/Caseificio \(dato di prova\)/)).not.toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Aggiungi stabilimento' })).toBeNull();
  });

  it('opens the page of the company for a CAA with a delegation that covers HACCP', async () => {
    const grant: ReceivedGrant = {
      id: 'g-1',
      grantor: { orgId: 'o-2', name: 'Caseificio Rossi' },
      granteeType: 'ORGANIZATION',
      operations: ['READ'],
      foodSafety: true,
      validUntil: '2027-12-31',
      state: 'ACTIVE',
      usable: true,
    } as ReceivedGrant;
    stub(
      'ADMIN',
      {
        'GET /grants/received': () => ok([grant]),
        'GET /grants/g-1/food-safety': () => ok({ ...overview(), people: [] }),
      },
      'CAA',
    );
    openAt('/deleghe/g-1/haccp');
    expect(
      await screen.findByRole('heading', { name: 'HACCP e autocontrollo per Caseificio Rossi' }),
    ).toBeTruthy();
    // READ only: nothing to change.
    expect(screen.queryByRole('button', { name: 'Aggiungi stabilimento' })).toBeNull();
    expect(calls.some((c) => c.path === '/food-safety')).toBe(false);
  });
});
