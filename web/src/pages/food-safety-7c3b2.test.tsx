/**
 * Fase 7C-3b-2 (AGR-07): photos on the readings and the dossier for an audit, against a simulated
 * API. In the register a reading shows its photos (title, shooting date) and who may adds one from
 * the archive (only photos or PDFs); «Registri ed export» creates the dossier of the plant in the
 * period; in the Mini App a photo from the camera goes into the archive and onto the reading.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import type {
  FoodEstablishment,
  FoodPoint,
  FoodReading,
  FoodSafetyOverview,
} from '../api/foodSafety';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const EST = 'e0000000-0000-4000-8000-000000000001';
const POINT = 'c0000000-0000-4000-8000-000000000001';
const READING = 'r0000000-0000-4000-8000-000000000001';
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
    'GET /documents': () =>
      ok({
        items: [
          {
            id: 'd-1',
            title: 'Piano HACCP (dato di prova)',
            file: { mimeType: 'application/pdf' },
          },
          { id: 'd-2', title: 'Foto cella (dato di prova)', file: { mimeType: 'image/jpeg' } },
          { id: 'd-3', title: 'Nota (dato di prova)', file: { mimeType: 'text/plain' } },
        ],
      }),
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
  assignee: null,
  notes: null,
  version: 1,
  archivedAt: null,
  updatedAt: '2026-12-01T10:00:00Z',
  lastReading: null,
  due: true,
  canRecord: true,
  ...over,
});

const reading = (over: Partial<FoodReading> = {}): FoodReading => ({
  id: READING,
  establishmentId: EST,
  point: { id: POINT, code: 'T1', name: 'Cella frigo (dato di prova)' },
  pointVersion: 1,
  measuredAt: new Date(Date.now() - 3_600_000).toISOString(),
  value: '3',
  minValue: null,
  maxValue: '4',
  unit: '°C',
  conform: true,
  late: false,
  notes: null,
  by: 'anna@esempio.local',
  viaDelegation: false,
  mine: true,
  createdAt: new Date(Date.now() - 3_600_000).toISOString(),
  voided: null,
  nonConformity: null,
  lot: null,
  photos: [
    {
      id: 'ph-1',
      document: { id: 'd-1', title: 'Piano HACCP (dato di prova)' },
      mimeType: 'application/pdf',
      takenAt: null,
      notes: null,
      createdAt: new Date().toISOString(),
    },
    {
      id: 'ph-2',
      document: { id: 'd-9', title: null },
      mimeType: null,
      takenAt: null,
      notes: null,
      createdAt: new Date().toISOString(),
    },
  ],
  ...over,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('HACCP: foto delle rilevazioni e dossier per l’audit (Fase 7C-3b-2)', () => {
  it('shows the photos of a reading and adds one from the archive', async () => {
    const user = userEvent.setup();
    stub('ADMIN', {
      'GET /food-safety': () => ok(overview([establishment({ points: [point()] })])),
      'GET /food-safety/readings': () => ok([reading()]),
      [`POST /food-safety/readings/${READING}/photos`]: () => ({
        status: 201,
        body: { success: true, data: { added: 1 } },
      }),
    });
    openAt('/haccp');
    await user.click(await screen.findByRole('button', { name: 'Rilevazioni' }));
    const row = (await screen.findByText(/📷 2 foto/)).closest('tr')!;
    await user.click(within(row).getByText(/📷 2 foto/));
    expect(within(row).getByText(/documento riservato/)).toBeTruthy();
    await user.click(within(row).getByRole('button', { name: 'Aggiungi foto' }));
    const choice = within(row).getByLabelText('Foto o PDF (dall’archivio)');
    // Only photos and PDFs not attached yet: the plan already is, the text note never.
    const options = within(choice)
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).toEqual(['— scegli —', 'Foto cella (dato di prova)']);
    await user.selectOptions(choice, 'd-2');
    await user.type(within(row).getByLabelText('Nota (facoltativa)'), 'Display (dato di prova)');
    await user.click(within(row).getByRole('button', { name: 'Allega' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === `/food-safety/readings/${READING}/photos`)?.body).toEqual(
        { documentIds: ['d-2'], notes: 'Display (dato di prova)' },
      ),
    );
  });

  it('offers no photo on a voided reading or one older than 7 days', async () => {
    const user = userEvent.setup();
    const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
    stub('ADMIN', {
      'GET /food-safety': () => ok(overview([establishment({ points: [point()] })])),
      'GET /food-safety/readings': () =>
        ok([
          reading({ id: 'r-old', measuredAt: old, photos: [] }),
          reading({
            id: 'r-void',
            voided: { at: new Date().toISOString(), reason: 'Errore' },
            photos: [],
          }),
        ]),
    });
    openAt('/haccp');
    await user.click(await screen.findByRole('button', { name: 'Rilevazioni' }));
    await screen.findByText(/Annullata il/);
    expect(screen.queryByRole('button', { name: 'Aggiungi foto' })).toBeNull();
  });

  it('creates the dossier of the plant in the period', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:zip'), revokeObjectURL: vi.fn() }),
    );
    stub('ADMIN', {
      'GET /food-safety': () => ok(overview()),
      'GET /food-safety/exports': () =>
        ok([
          {
            id: 'x-1',
            kind: 'package',
            fileName: 'Dossier_HACCP.zip',
            format: 'zip',
            sha256: 'abc',
            createdAt: new Date().toISOString(),
            by: 'anna@esempio.local',
          },
        ]),
      'GET /food-safety/dossier': () => ({ status: 200, body: 'zip' }),
    });
    openAt('/haccp');
    await user.click(await screen.findByRole('button', { name: 'Registri ed export' }));
    expect(await screen.findByText(/Dossier per l’audit \(pacchetto ZIP\)/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Crea il dossier per l’audit' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'GET' && c.path === '/food-safety/dossier')).toBe(true),
    );
  });
});
