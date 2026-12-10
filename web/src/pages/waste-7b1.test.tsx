/**
 * Fase 7B-1 (AGR-09): the page «Rifiuti e RENTRI» against a simulated API: the guided check of a
 * site shows a suggestion with its reasons and a person confirms the regime with a note; a waste
 * from the typical list is only proposed until someone confirms its code; a member only reads.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { Screening, WasteOverview, WasteType } from '../api/waste';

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

const screening: Screening = {
  id: 'sc-1',
  siteId: SITE,
  facts: { 'profile.form': 'AGRI_ENTREPRENEUR', 'waste.hazardous': true },
  results: [
    {
      code: 'RENTRI-ISCR',
      versionId: 'rv-1',
      version: 1,
      title: 'Iscrizione dei produttori di rifiuti pericolosi',
      scope: 'WASTE_REGISTRATION',
      scopeLabel: 'Iscrizione al RENTRI',
      outcome: 'NOT_APPLICABLE',
      outcomeLabel: 'Non si applica',
      reasons: [{ text: 'Eccezione «Imprenditore agricolo»', value: false }],
      missing: [],
      sources: [{ url: 'https://www.rentri.gov.it/', reference: 'D.M. 59/2023' }],
    },
  ],
  suggested: 'NOT_REGISTERED',
  suggestedLabel: 'Non iscritta: FIR dall’area dei produttori non iscritti',
  suggestedReason: 'Probabilmente esclusa dall’iscrizione, ma il FIR resta.',
  confirmed: null,
  confirmedLabel: null,
  confirmNote: null,
  confirmDocument: null,
  confirmedBy: null,
  confirmedAt: null,
  createdBy: 'anna@esempio.local',
  createdAt: '2026-12-10T09:00:00.000Z',
};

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
      storageCriterion: null,
      employees: 3,
      regime: null,
      regimeLabel: null,
      regimeConfirmedAt: null,
      notes: null,
      archivedAt: null,
      types: 1,
      lastScreening: screening,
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

const proposed: WasteType = {
  id: 't-1',
  siteId: SITE,
  siteName: 'Centro aziendale',
  description: 'Contenitori di prodotti fitosanitari non bonificati',
  origin: null,
  catalogId: 'plant_protection_containers',
  catalogNote: 'Bonificati possono avere un codice non pericoloso.',
  physicalState: 'SOLID',
  physicalStateLabel: 'Solido non pulverulento',
  proposedEer: '15 01 10*',
  eerCode: null,
  hazardous: null,
  hazardClasses: [],
  destinationOp: null,
  analysisDocument: null,
  analysisOn: null,
  confirmed: false,
  confirmedBy: null,
  confirmedAt: null,
  confirmNote: null,
  warnings: ['Codice EER proposto: va confermato da una persona'],
  archivedAt: null,
};

describe('Rifiuti e RENTRI (Fase 7B-1)', () => {
  it('shows the suggestion with its reasons and confirms the regime with a note', async () => {
    stub('ADMIN', {
      'GET /waste': () => ok(overview()),
      'POST /waste/screenings/sc-1/confirm': () => ok({ id: 'sc-1', regime: 'NOT_REGISTERED' }),
    });
    openAt('/rifiuti');
    expect(await screen.findByRole('heading', { name: 'Rifiuti e RENTRI' })).toBeTruthy();
    expect(screen.getByText(/non fa l’iscrizione al RENTRI/)).toBeTruthy();
    const site = (await screen.findByText('Centro aziendale')).closest('li')!;
    expect(within(site).getByText('Regime non confermato')).toBeTruthy();
    expect(within(site).getByText(/il FIR resta/)).toBeTruthy();
    await userEvent.click(within(site).getByText(/Regole usate/));
    expect(within(site).getByText(/Imprenditore agricolo/)).toBeTruthy();

    const form = within(site).getByRole('form', { name: 'Conferma il regime di Centro aziendale' });
    const button = within(form).getByRole('button', { name: 'Conferma il regime' });
    expect(button).toHaveProperty('disabled', true);
    await userEvent.type(
      within(form).getByLabelText('Su che cosa si basa la conferma'),
      'Verificato con l’associazione',
    );
    await userEvent.selectOptions(within(form).getByLabelText('Documento (facoltativo)'), 'd-1');
    await userEvent.click(button);
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/waste/screenings/sc-1/confirm')?.body).toEqual({
        regime: 'NOT_REGISTERED',
        note: 'Verificato con l’associazione',
        documentId: 'd-1',
      }),
    );
  });

  it('adds a typical waste with its proposed code and confirms the code', async () => {
    stub('ADMIN', {
      'GET /waste': () => ok(overview()),
      'GET /waste/types': () => ok([proposed]),
      'POST /waste/types': () => ({ status: 201, body: { success: true, data: { id: 't-2' } } }),
      'POST /waste/types/t-1/confirm': () => ok({ id: 't-1', hazardous: true }),
    });
    openAt('/rifiuti');
    await userEvent.click(await screen.findByRole('button', { name: 'Tipologie di rifiuto' }));
    const card = (await screen.findAllByText(/Contenitori di prodotti fitosanitari/))[0].closest(
      'li',
    )!;
    expect(within(card).getByText('EER proposto 15 01 10*')).toBeTruthy();
    expect(within(card).getByText(/va confermato da una persona/)).toBeTruthy();

    await userEvent.selectOptions(
      screen.getByLabelText('Rifiuto tipico del settore (facoltativo)'),
      'plant_protection_containers',
    );
    expect(screen.getByLabelText<HTMLInputElement>(/Codice EER proposto/).value).toBe('15 01 10*');
    await userEvent.click(screen.getByRole('button', { name: 'Aggiungi la tipologia' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === '/waste/types')?.body,
      ).toMatchObject({
        catalogId: 'plant_protection_containers',
        proposedEer: '15 01 10*',
        physicalState: 'SOLID',
      }),
    );

    await userEvent.click(within(card).getByRole('button', { name: 'Conferma il codice' }));
    const confirm = within(card).getByRole('form', {
      name: 'Conferma il codice di Contenitori di prodotti fitosanitari non bonificati',
    });
    expect(within(confirm).getByText(/rifiuto pericoloso/)).toBeTruthy();
    await userEvent.type(within(confirm).getByLabelText(/Caratteristiche di pericolo/), 'hp14');
    await userEvent.type(
      within(confirm).getByLabelText(/Su che cosa si basa/),
      'Scheda di sicurezza',
    );
    await userEvent.click(within(confirm).getByRole('button', { name: 'Conferma' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/waste/types/t-1/confirm')?.body).toMatchObject({
        eerCode: '15 01 10*',
        hazardClasses: ['HP14'],
        note: 'Scheda di sicurezza',
      }),
    );
  });

  it('lets a member read without forms to change', async () => {
    stub('MEMBER', { 'GET /waste': () => ok(overview()) });
    openAt('/rifiuti');
    const site = (await screen.findByText('Centro aziendale')).closest('li')!;
    expect(within(site).queryByRole('form')).toBeNull();
    expect(within(site).queryByRole('button', { name: /verifica/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Salva' })).toBeNull();
  });
});
