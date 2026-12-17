/**
 * Fase ART-A1-2b (ART-32): «Rimborso accise gasolio» against a simulated API: the vehicles with
 * whether they count, the decision of the office with its reason, the periods of possession, the
 * km of the quarter, and the same page for an association through a delegation. Dati di prova.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { meterLabel, shiftQuarter, type ExciseOverview, type Vehicle } from '../api/excise';
import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { ReceivedGrant } from '../api/delegations';

type Call = { method: string; path: string; search: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const GRANT = 'g0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

let calls: Call[];

const vehicle = (over: Partial<Vehicle> = {}): Vehicle => ({
  id: 'v-1',
  plate: 'AB123CD',
  kind: 'TRACTOR',
  kindLabel: 'Trattore stradale',
  euroClass: 6,
  maxMassKg: 44000,
  special: false,
  unit: 'KM',
  eligibility: null,
  eligibilityReason: null,
  eligibilityText: 'Ammesso.',
  eligibilityState: 'OK',
  status: 'CONFIRMED',
  statusLabel: 'Confermato',
  confirmedAt: '2026-12-10T10:00:00Z',
  notes: null,
  archived: false,
  possession: [{ id: 'p-1', from: '2026-01-01', to: null, basis: 'Leasing' }],
  ...over,
});

const OLD = vehicle({
  id: 'v-2',
  plate: 'EF456GH',
  kind: 'TRUCK',
  kindLabel: 'Motrice',
  euroClass: 4,
  maxMassKg: 18000,
  eligibilityText: 'Escluso: classe Euro 4 (ammessi solo Euro 5 e superiori).',
  eligibilityState: 'EXCLUDED',
  status: 'TO_CONFIRM',
  statusLabel: 'Da confermare',
  confirmedAt: null,
  possession: [],
});

const overview = (over: Partial<ExciseOverview> = {}): ExciseOverview => ({
  quarter: '2026-Q3',
  quarterStart: '2026-07-01',
  quarterEnd: '2026-09-30',
  vehicles: [vehicle(), OLD],
  readings: [
    {
      id: 'r-1',
      vehicleId: 'v-1',
      plate: 'AB123CD',
      quarter: '2026-Q3',
      start: '120500.0',
      end: '138300.5',
      total: '17800.5',
      unit: 'KM',
      unitLabel: 'km',
      source: 'Cronotachigrafo',
      partial: false,
      updatedAt: '2026-12-10T10:00:00Z',
    },
  ],
  missingReadings: [],
  canManage: true,
  ...over,
});

function stub(role: 'ADMIN' | 'MEMBER', routes: Record<string, (c: Call) => Answer>) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'anna@esempio.local',
        organizations: [
          { orgId: ORG, name: 'Autotrasporti', role, type: 'COMPANY', module: 'artisan' },
        ],
        platform: false,
        current: {
          orgId: ORG,
          role,
          sectorFeatures: [
            {
              id: 'excise_refund',
              label: 'Rimborso accise gasolio',
              description: '',
              ready: true,
              dashboard: true,
              miniApp: false,
            },
          ],
        },
      }),
    'GET /grants/issued': () => ok([]),
    'GET /grants/received': () => ok([]),
    'GET /excise': () => ok(overview()),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const call: Call = {
        method: init.method ?? 'GET',
        path: url.pathname,
        search: url.search,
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

const sent = (method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path);

afterEach(() => vi.unstubAllGlobals());

describe('excise helpers', () => {
  it('moves between quarters and writes readings in Italian', () => {
    expect(shiftQuarter('2026-Q1', -1)).toBe('2025-Q4');
    expect(shiftQuarter('2026-Q4', 1)).toBe('2027-Q1');
    expect(meterLabel('138300.5')).toBe('138.300,5');
    expect(meterLabel('17800.0')).toBe('17.800');
  });
});

describe('«Rimborso accise» for the company (ART-A1-2b)', () => {
  it('is in the menu and lists the vehicles with whether they count', async () => {
    stub('ADMIN', {});
    openAt('/rimborso-accise');
    const table = await screen.findByRole('table', { name: 'Mezzi' });
    expect(within(table).getByText('AB123CD')).toBeTruthy();
    expect(within(table).getByText('44.000 kg')).toBeTruthy();
    expect(within(table).getByText(/Escluso: classe Euro 4/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Rimborso accise gasolio' })).toBeTruthy();
  });

  it('adds a vehicle', async () => {
    stub('ADMIN', { 'POST /excise/vehicles': () => ok(vehicle({ id: 'v-3' })) });
    openAt('/rimborso-accise');
    const form = await screen.findByRole('form', { name: 'Nuovo mezzo' });
    await userEvent.type(within(form).getByLabelText('Targa'), 'ij 789 kl');
    await userEvent.selectOptions(within(form).getByLabelText('Tipo'), 'TRUCK');
    await userEvent.type(within(form).getByLabelText('Classe Euro'), '6');
    await userEvent.type(within(form).getByLabelText('Massa complessiva (kg)'), '26000');
    await userEvent.click(within(form).getByRole('button', { name: 'Aggiungi il mezzo' }));
    await waitFor(() =>
      expect(sent('POST', '/excise/vehicles')[0]?.body).toEqual({
        plate: 'ij 789 kl',
        kind: 'TRUCK',
        euroClass: '6',
        maxMassKg: '26000',
        special: false,
        notes: null,
      }),
    );
  });

  it('the office decides whether a vehicle counts, only with a reason', async () => {
    stub('ADMIN', { 'POST /excise/vehicles/v-2/eligibility': () => ok(OLD) });
    openAt('/rimborso-accise');
    await userEvent.click(await screen.findByRole('button', { name: 'EF456GH' }));
    expect(screen.getByText(/Nessun periodo: vale per tutto il trimestre/)).toBeTruthy();
    await userEvent.selectOptions(
      screen.getByLabelText('Il mezzo conta per il rimborso?'),
      'ELIGIBLE',
    );
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Salva la decisione' });
    expect(save.disabled).toBe(true);
    await userEvent.type(screen.getByLabelText('Motivo'), 'Retrofit omologato');
    await userEvent.click(save);
    await waitFor(() =>
      expect(sent('POST', '/excise/vehicles/v-2/eligibility')[0]?.body).toEqual({
        eligibility: 'ELIGIBLE',
        reason: 'Retrofit omologato',
      }),
    );
  });

  it('adds a period of possession', async () => {
    stub('ADMIN', { 'POST /excise/vehicles/v-2/possession': () => ok(OLD) });
    openAt('/rimborso-accise');
    await userEvent.click(await screen.findByRole('button', { name: 'EF456GH' }));
    await userEvent.type(screen.getByLabelText('Dal'), '2026-08-01');
    await userEvent.type(screen.getByLabelText(/Titolo/), 'Noleggio');
    await userEvent.click(screen.getByRole('button', { name: 'Aggiungi il periodo' }));
    await waitFor(() =>
      expect(sent('POST', '/excise/vehicles/v-2/possession')[0]?.body).toEqual({
        from: '2026-08-01',
        to: null,
        basis: 'Noleggio',
      }),
    );
  });

  it('shows the km of the quarter and saves new readings', async () => {
    stub('ADMIN', {
      'GET /excise': () => ok(overview({ missingReadings: ['EF456GH'] })),
      'POST /excise/km': () => ok({ id: 'r-2', total: '9000.0' }),
    });
    openAt('/rimborso-accise');
    await userEvent.click(await screen.findByRole('tab', { name: 'Km del trimestre' }));
    const table = await screen.findByRole('table', { name: 'Km del trimestre' });
    expect(within(table).getByText('138.300,5')).toBeTruthy();
    expect(within(table).getByText('17.800,5 km')).toBeTruthy();
    expect(screen.getByText('Mancano i km di: EF456GH.')).toBeTruthy();
    expect(screen.getByText(/3° trimestre 2026 \(dal 01\/07\/2026/)).toBeTruthy();

    await userEvent.selectOptions(screen.getByLabelText('Mezzo'), 'v-2');
    await userEvent.type(screen.getByLabelText('Inizio (km)'), '50.000');
    await userEvent.type(screen.getByLabelText('Fine (km)'), '59.000');
    await userEvent.click(screen.getByRole('button', { name: 'Salva le letture' }));
    await waitFor(() =>
      expect(sent('POST', '/excise/km')[0]?.body).toEqual({
        vehicleId: 'v-2',
        quarter: '2026-Q3',
        start: '50.000',
        end: '59.000',
        source: null,
      }),
    );

    await userEvent.click(screen.getByRole('button', { name: '← Trimestre prima' }));
    await waitFor(() =>
      expect(calls.some((c) => c.path === '/excise' && c.search === '?quarter=2026-Q2')).toBe(true),
    );
  });

  it('a member only reads', async () => {
    stub('MEMBER', { 'GET /excise': () => ok(overview({ canManage: false })) });
    openAt('/rimborso-accise');
    await screen.findByRole('table', { name: 'Mezzi' });
    expect(screen.queryByRole('form', { name: 'Nuovo mezzo' })).toBeNull();
  });

  it('shows the reason of the server when a step is refused', async () => {
    stub('ADMIN', {
      'POST /excise/vehicles': () => ({
        status: 409,
        body: {
          success: false,
          error: { code: 'EXCISE_DUPLICATE', message: 'Esiste già un mezzo con questa targa' },
        },
      }),
    });
    openAt('/rimborso-accise');
    const form = await screen.findByRole('form', { name: 'Nuovo mezzo' });
    await userEvent.type(within(form).getByLabelText('Targa'), 'AB123CD');
    await userEvent.click(within(form).getByRole('button', { name: 'Aggiungi il mezzo' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Esiste già un mezzo con questa targa',
    );
  });
});

describe('«Rimborso accise» through a delegation (ART-A1-2b)', () => {
  const grant = (over: Partial<ReceivedGrant> = {}): ReceivedGrant => ({
    id: GRANT,
    grantor: { orgId: 'o-2', name: 'Autotrasporti Rossi (dato di prova)' },
    granteeType: 'ORGANIZATION',
    operations: ['READ'],
    excise: true,
    validUntil: '2027-12-31T00:00:00Z',
    state: 'ACTIVE',
    usable: true,
    beneficiaries: [],
    ...over,
  });

  it('opens the page of the company; READ only reads', async () => {
    stub('ADMIN', {
      'GET /grants/received': () => ok([grant()]),
      [`GET /grants/${GRANT}/excise`]: () => ok(overview()),
    });
    openAt(`/deleghe/${GRANT}/rimborso-accise`);
    expect(
      await screen.findByRole('heading', {
        name: 'Rimborso accise gasolio per Autotrasporti Rossi (dato di prova)',
      }),
    ).toBeTruthy();
    await screen.findByRole('table', { name: 'Mezzi' });
    expect(screen.queryByRole('form', { name: 'Nuovo mezzo' })).toBeNull();
  });

  it('asks the company for the missing km in chat (ART-A5)', async () => {
    stub('ADMIN', {
      'GET /grants/received': () => ok([grant({ operations: ['READ', 'UPDATE'] })]),
      [`GET /grants/${GRANT}/excise`]: () => ok(overview({ missingReadings: ['EF456GH'] })),
      [`POST /grants/${GRANT}/excise/km/request`]: () =>
        ok({ missingKm: ['EF456GH'], toConfirm: [] }),
    });
    openAt(`/deleghe/${GRANT}/rimborso-accise`);
    await userEvent.click(await screen.findByRole('tab', { name: 'Km del trimestre' }));
    const ask = await screen.findByRole('button', { name: 'Chiedi i km all’impresa' });
    await userEvent.click(ask);
    expect((await screen.findByRole('status')).textContent).toContain(
      'Richiesta mandata in chat all’impresa: 1 km da scrivere, 0 mezzi da confermare.',
    );
    expect(sent('POST', `/grants/${GRANT}/excise/km/request`)[0].body).toEqual({
      quarter: shiftQuarter(overview().quarter, 0),
    });
    expect((ask as HTMLButtonElement).disabled).toBe(true);
  });

  it('the company itself has no button to ask for its own km (ART-A5)', async () => {
    stub('ADMIN', { 'GET /excise': () => ok(overview({ missingReadings: ['EF456GH'] })) });
    openAt('/rimborso-accise');
    await userEvent.click(await screen.findByRole('tab', { name: 'Km del trimestre' }));
    await screen.findByText(/Mancano i km di/);
    expect(screen.queryByRole('button', { name: 'Chiedi i km all’impresa' })).toBeNull();
  });

  it('points the company to its own page when it opens a delegation it did not receive', async () => {
    stub('ADMIN', { 'GET /grants/received': () => ok([]) });
    openAt(`/deleghe/${GRANT}/rimborso-accise`);
    expect(await screen.findByText(/non ha ricevuto questa delega/)).toBeTruthy();
    expect(screen.queryByText(/non comprende il rimborso accise/)).toBeNull();
  });

  it('says it when the delegation does not cover it', async () => {
    stub('ADMIN', { 'GET /grants/received': () => ok([grant({ excise: false })]) });
    openAt(`/deleghe/${GRANT}/rimborso-accise`);
    expect(await screen.findByText(/non comprende il rimborso accise/)).toBeTruthy();
  });
});
