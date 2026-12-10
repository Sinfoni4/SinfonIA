/**
 * Fase 7B-2 (AGR-09): the register, the stock, the FIRs and the deliveries of «Rifiuti e RENTRI»
 * against a simulated API: only types with a confirmed code can be written, a line is voided with
 * a reason, the warnings of a FIR are read and accepted by a person before it is saved.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import type {
  RegisterEntry,
  StockLine,
  WasteForm,
  WasteOverview,
  WastePartner,
  WasteType,
} from '../api/waste';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const SITE = 's0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

let calls: Call[];

function stub(role: 'ADMIN' | 'MEMBER', routes: Record<string, (c: Call) => Answer>) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'anna@esempio.local',
        organizations: [{ orgId: ORG, name: 'Azienda', role, type: 'COMPANY', module: 'agri' }],
        platform: false,
        current: {
          orgId: ORG,
          role,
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

const PLANT = 'p0000000-0000-4000-8000-000000000001';
const TYPE = 't0000000-0000-4000-8000-000000000001';

const oil: WasteType = {
  id: TYPE,
  siteId: SITE,
  siteName: 'Centro aziendale',
  description: 'Olio esausto',
  origin: null,
  catalogId: null,
  catalogNote: null,
  physicalState: 'LIQUID',
  physicalStateLabel: 'Liquido',
  proposedEer: '13 02 05*',
  eerCode: '13 02 05*',
  hazardous: true,
  hazardClasses: [],
  destinationOp: 'R13',
  analysisDocument: null,
  analysisOn: null,
  confirmed: true,
  confirmedBy: 'anna@esempio.local',
  confirmedAt: '2026-12-01T09:00:00.000Z',
  confirmNote: 'Scheda di sicurezza',
  warnings: [],
  archivedAt: null,
};
const unconfirmed: WasteType = {
  ...oil,
  id: 't0000000-0000-4000-8000-000000000002',
  description: 'Teli agricoli',
  eerCode: null,
  confirmed: false,
  confirmedAt: null,
};

const plant = {
  id: PLANT,
  kind: 'PLANT',
  name: 'Impianto di prova',
  archivedAt: null,
} as unknown as WastePartner;

const entry: RegisterEntry = {
  id: 'e-1',
  siteId: SITE,
  siteName: 'Centro aziendale',
  typeId: TYPE,
  typeDescription: 'Olio esausto',
  year: 2026,
  number: 1,
  movement: 'LOAD',
  movementLabel: 'Carico',
  operationOn: '2026-11-02',
  quantity: '100',
  unit: 'L',
  unitLabel: 'litri',
  eerCode: '13 02 05*',
  hazardous: true,
  physicalStateLabel: 'Liquido',
  destinationOp: null,
  form: null,
  deliveryId: null,
  notes: null,
  createdAt: '2026-11-02T09:00:00.000Z',
  voided: null,
};

describe('Rifiuti e RENTRI: registro, giacenze e FIR (Fase 7B-2)', () => {
  it('writes only confirmed types in the register and voids a line with a reason', async () => {
    stub('ADMIN', {
      'GET /waste': () => ok(overview()),
      'GET /waste/types': () => ok([oil, unconfirmed]),
      'GET /waste/register': () => ok([entry]),
      'POST /waste/register': () => ({ status: 201, body: { success: true, data: { id: 'e-2' } } }),
      'POST /waste/register/e-1/void': () => ok({ id: 'e-1' }),
    });
    openAt('/rifiuti');
    await userEvent.click(await screen.findByRole('button', { name: 'Registro' }));
    const table = await screen.findByRole('table', { name: 'Registro di carico e scarico' });
    expect(within(table).getByText('1/2026')).toBeTruthy();

    await userEvent.selectOptions(screen.getAllByLabelText('Sede')[1], SITE);
    const type = screen.getByLabelText<HTMLSelectElement>(/Tipologia/);
    await waitFor(() => expect(within(type).getByText('Olio esausto (13 02 05*)')).toBeTruthy());
    expect(within(type).queryByText(/Teli agricoli/)).toBeNull();
    await userEvent.selectOptions(type, TYPE);
    await userEvent.type(screen.getByLabelText('Quantità'), '20,5');
    await userEvent.selectOptions(screen.getByLabelText('Unità'), 'L');
    await userEvent.click(screen.getByRole('button', { name: 'Scrivi nel registro' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === '/waste/register')?.body,
      ).toMatchObject({
        siteId: SITE,
        typeId: TYPE,
        movement: 'LOAD',
        quantity: '20,5',
        unit: 'L',
        destinationOp: null,
      }),
    );

    await userEvent.click(within(table).getByRole('button', { name: 'Annulla la riga 1/2026' }));
    const form = within(table).getByRole('form', { name: 'Annulla la riga' });
    await userEvent.type(within(form).getByLabelText('Motivo'), 'Quantità sbagliata');
    await userEvent.click(within(form).getByRole('button', { name: 'Annulla la riga' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/waste/register/e-1/void')?.body).toEqual({
        reason: 'Quantità sbagliata',
      }),
    );
  });

  it('shows the stock with the date by which the oldest waste must leave', async () => {
    const line: StockLine = {
      siteId: SITE,
      siteName: 'Centro aziendale',
      typeId: TYPE,
      typeDescription: 'Olio esausto',
      eerCode: '13 02 05*',
      hazardous: true,
      unit: 'L',
      unitLabel: 'litri',
      loaded: '100',
      unloaded: '0',
      balance: '100',
      oldestOn: '2026-09-20',
      leaveBy: '2026-12-20',
      warnings: ['Il deposito temporaneo scade il 20/12/2026'],
    };
    stub('ADMIN', {
      'GET /waste': () => ok(overview()),
      'GET /waste/stock': () => ok([line]),
    });
    openAt('/rifiuti');
    await userEvent.click(await screen.findByRole('button', { name: 'Giacenze' }));
    expect(await screen.findByText(/Da avviare entro il 20\/12\/2026/)).toBeTruthy();
    expect(screen.getByText('Il deposito temporaneo scade il 20/12/2026')).toBeTruthy();
  });

  it('asks a person to read the warnings of a FIR before saving it', async () => {
    let tries = 0;
    stub('ADMIN', {
      'GET /waste': () =>
        ok(
          overview({
            counts: {
              types: 1,
              toConfirm: 0,
              partners: 1,
              partnerWarnings: 0,
              openForms: 1,
              overdueForms: 1,
            },
          }),
        ),
      'GET /waste/types': () => ok([oil]),
      'GET /waste/partners': () => ok([plant]),
      'GET /waste/forms': () => ok([] as WasteForm[]),
      'POST /waste/forms': () =>
        ++tries === 1
          ? {
              status: 409,
              body: {
                success: false,
                error: {
                  code: 'WASTE_FORM_WARNINGS',
                  message: 'Controlla prima di salvare: trasporto in conto proprio',
                },
              },
            }
          : { status: 201, body: { success: true, data: { id: 'f-1', warnings: [] } } },
    });
    openAt('/rifiuti');
    await userEvent.click(await screen.findByRole('button', { name: 'FIR' }));
    expect(await screen.findByText(/1 FIR senza quarta copia/)).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Numero del FIR'), 'XRAB 123');
    await userEvent.selectOptions(screen.getByLabelText('Sede'), SITE);
    await waitFor(() =>
      expect(within(screen.getByLabelText(/Tipologia/)).getByText(/Olio esausto/)).toBeTruthy(),
    );
    await userEvent.selectOptions(screen.getByLabelText(/Tipologia/), TYPE);
    await userEvent.type(screen.getByLabelText('Quantità'), '50');
    await userEvent.type(screen.getByLabelText(/Operazione di destino/), 'R13');
    await userEvent.click(screen.getByLabelText('Trasporto in conto proprio'));
    await waitFor(() =>
      expect(
        within(screen.getByLabelText('Impianto di destinazione')).getByText('Impianto di prova'),
      ).toBeTruthy(),
    );
    await userEvent.selectOptions(screen.getByLabelText('Impianto di destinazione'), PLANT);
    const save = screen.getByRole('button', { name: 'Salva il FIR' });
    await userEvent.click(save);
    expect(await screen.findByText(/Controlla prima di salvare/)).toBeTruthy();
    expect(save).toHaveProperty('disabled', true);
    await userEvent.click(screen.getByLabelText('Ho letto gli avvisi e salvo lo stesso'));
    await userEvent.click(save);
    await waitFor(() => expect(tries).toBe(2));
    const posts = calls.filter((c) => c.method === 'POST' && c.path === '/waste/forms');
    expect(posts[0].body).toMatchObject({ acceptWarnings: false, ownTransport: true });
    expect(posts[1].body).toMatchObject({
      number: 'XRAB 123',
      siteId: SITE,
      typeId: TYPE,
      plantId: PLANT,
      transporterId: null,
      destinationOp: 'R13',
      acceptWarnings: true,
    });
  });
});
