/**
 * Fase 7B-3 (AGR-09): «Export e fascicolo» of «Rifiuti e RENTRI» against a simulated API (the
 * summary for the MUD, the register and the dossier downloaded), and the same pages for a CAA
 * through a delegation that covers «rifiuti».
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { ReceivedGrant } from '../api/delegations';
import type { WasteOverview, WasteSummary } from '../api/waste';

type Call = { method: string; path: string; query: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const SITE = 's0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

let calls: Call[];

function stub(
  role: 'ADMIN' | 'MEMBER',
  routes: Record<string, (c: Call) => Answer>,
  type: 'COMPANY' | 'CAA' = 'COMPANY',
  scopes?: Record<string, string>,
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
          ...(scopes ? { scopes, permissions: Object.keys(scopes) } : {}),
          sectorFeatures: [
            {
              id: 'waste_records',
              label: 'Rifiuti e RENTRI',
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
    'GET /documents': () => ok({ items: [{ id: 'd-1', title: 'Analisi (dato di prova)' }] }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const call: Call = {
        method: init.method ?? 'GET',
        path: url.pathname,
        query: url.search,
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

const overview = (over: Partial<WasteOverview> = {}): WasteOverview => ({
  module: 'agri',
  profile: {
    answers: {},
    rentriNumber: null,
    rentriRegisteredOn: null,
    rentriCancelledOn: null,
    managedBy: null,
    annualFee: null,
    feePaidOn: null,
    registrationDocument: null,
    notes: null,
    updatedAt: null,
  },
  questions: [
    {
      id: 'profile.form',
      label: 'Forma dell’impresa',
      group: 'Azienda',
      type: 'choice',
      options: [{ value: 'AGRI_ENTREPRENEUR', label: 'Imprenditore agricolo (art. 2135 c.c.)' }],
    },
    {
      id: 'waste.hazardous',
      label: 'Produce rifiuti pericolosi',
      group: 'Rifiuti',
      type: 'boolean',
    },
  ],
  sites: [
    {
      id: SITE,
      name: 'Centro aziendale',
      address: null,
      municipality: 'Udine',
      province: 'UD',
      region: 'friuli_venezia_giulia',
      registeredOffice: true,
      storage: null,
      storageCriterion: 'TIME',
      employees: 3,
      regime: null,
      regimeLabel: null,
      regimeConfirmedAt: null,
      notes: null,
      archivedAt: null,
      types: 1,
      lastScreening: null,
    },
  ],
  catalog: [
    {
      id: 'plant_protection_containers',
      label: 'Contenitori di prodotti fitosanitari non bonificati',
      eer: '15 01 10*',
      physicalState: 'SOLID',
      modules: ['agri'],
      note: 'Bonificati possono avere un codice non pericoloso.',
      hazardous: true,
    },
  ],
  counts: { types: 1, toConfirm: 1, partners: 0, partnerWarnings: 0 },
  rules: 2,
  regions: [{ value: 'friuli_venezia_giulia', label: 'Friuli Venezia Giulia' }],
  ...over,
});

const GRANT = 'g0000000-0000-4000-8000-000000000001';
const YEAR = new Date().getMonth() < 6 ? new Date().getFullYear() - 1 : new Date().getFullYear();

const summary: WasteSummary = {
  year: YEAR,
  lines: [
    {
      eerCode: '13 02 05*',
      hazardous: true,
      description: 'Olio esausto',
      unit: 'L',
      unitLabel: 'litri',
      stockAtStart: '40',
      produced: '100',
      withForms: '120',
      withDeliveries: '5',
      otherUnloads: '0',
      stockAtEnd: '15',
      destinations: [{ name: 'Impianto di prova', operation: 'R13', quantity: '118', via: 'FIR' }],
    },
  ],
  forms: 1,
  deliveries: 1,
  notes: ['Un aiuto per compilare il MUD: SinfonIA non presenta il MUD.'],
};

const received = (operations: ReceivedGrant['operations'], waste = true): ReceivedGrant => ({
  id: GRANT,
  grantor: { orgId: 'o-farm', name: 'Azienda Agricola Rossi' },
  granteeType: 'ORGANIZATION',
  operations,
  documents: false,
  waste,
  validUntil: '2027-12-31',
  state: 'ACTIVE',
  usable: true,
  beneficiaries: [],
});

const file = (): Answer => ({ status: 200, body: 'dati' });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Export e fascicolo (Fase 7B-3)', () => {
  it('shows the summary for the MUD and downloads the register and the dossier', async () => {
    const created = vi.fn(() => 'blob:x');
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() });
    stub('ADMIN', {
      'GET /waste': () => ok(overview()),
      'GET /waste/summary': () => ok(summary),
      'GET /waste/exports': () => ok([]),
      'GET /waste/register/export': file,
      'GET /waste/dossier': file,
    });
    openAt('/rifiuti');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Export e fascicolo' }));
    expect(await screen.findByText('Olio esausto')).toBeTruthy();
    expect(screen.getByText(/SinfonIA non presenta il MUD/)).toBeTruthy();
    expect(screen.getByText('Impianto di prova (R13): 118 litri')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Scarica il registro' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/waste/register/export')).toBe(true));
    const exported = calls.find((c) => c.path === '/waste/register/export')!;
    expect(new URLSearchParams(exported.query).get('format')).toBe('csv');
    expect(new URLSearchParams(exported.query).get('year')).toBe(String(YEAR));
    await user.click(screen.getByRole('button', { name: 'Scarica il fascicolo (ZIP)' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/waste/dossier')).toBe(true));
    await waitFor(() => expect(created).toHaveBeenCalledTimes(2));
  });

  it('shows the data but no download to who may not export, who still checks a file (A4-2)', async () => {
    stub(
      'ADMIN',
      {
        'GET /waste': () => ok(overview()),
        'GET /waste/summary': () => ok(summary),
        'GET /waste/exports': () => ok([]),
        'POST /waste/exports/verify': () => ok({ sha256: 'x', match: null }),
      },
      'COMPANY',
      { 'waste_records.read': 'tenant' },
    );
    openAt('/rifiuti');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Export e fascicolo' }));
    expect(await screen.findByText('Olio esausto')).toBeTruthy();
    expect(screen.getByText(/Il tuo ruolo permette di leggere, non di esportare/)).toBeTruthy();
    for (const name of ['Scarica il registro', 'Scarica il fascicolo (ZIP)'])
      expect(screen.getByRole('button', { name })).toHaveProperty('disabled', true);
    await user.upload(
      document.querySelector<HTMLInputElement>('input[type="file"]')!,
      new File(['x'], 'registro.pdf', { type: 'application/pdf' }),
    );
    await user.click(screen.getByRole('button', { name: 'Verifica' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/waste/exports/verify')).toBe(true));
  });

  it('opens the waste of an assisted company for a CAA, read only without UPDATE and EXPORT', async () => {
    stub(
      'ADMIN',
      {
        'GET /grants/received': () => ok([received(['READ'])]),
        [`GET /grants/${GRANT}/waste`]: () => ok(overview()),
        [`GET /grants/${GRANT}/waste/summary`]: () => ok(summary),
        [`GET /grants/${GRANT}/waste/exports`]: () => ok([]),
      },
      'CAA',
    );
    openAt(`/deleghe/${GRANT}/rifiuti`);
    expect(
      await screen.findByRole('heading', { name: 'Rifiuti e RENTRI per Azienda Agricola Rossi' }),
    ).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Export e fascicolo' }));
    expect(await screen.findByText(/serve l’operazione «Esportare»/)).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Scarica il registro' }).disabled,
    ).toBe(true);
    expect(calls.some((c) => c.path === `/grants/${GRANT}/waste`)).toBe(true);
    // Never the waste of the CAA itself, nor its archive without «documenti» in the delegation.
    expect(calls.some((c) => c.path === '/waste' || c.path.startsWith('/waste/'))).toBe(false);
    expect(calls.some((c) => c.path.endsWith('/documents'))).toBe(false);
  });

  it('says when a delegation does not cover the waste', async () => {
    stub('ADMIN', { 'GET /grants/received': () => ok([received(['READ'], false)]) }, 'CAA');
    openAt(`/deleghe/${GRANT}/rifiuti`);
    expect(await screen.findByText('Questa delega non comprende i rifiuti.')).toBeTruthy();
  });
});
