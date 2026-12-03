/**
 * Fase 5A: the page «Campagne PAC» against a simulated API: the campaigns, one campaign with what
 * to check, an intervention from the catalog, surfaces from the crop plan, the delivery with its
 * receipt, what a member sees, and the option of a delegation.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { miniAppSectorFeatures, sectorPath, type Me } from '../api/client';
import { describePacCheck, yearsText } from '../api/pac';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const SUMMARY = {
  id: 'c1',
  year: 2027,
  state: 'READY',
  stateLabel: 'Pronta per la consegna',
  payingAgency: 'AGEA',
  interventions: 1,
  area: 12_000,
  deliveredAt: null,
};

const CAMPAIGN = {
  ...SUMMARY,
  notes: null,
  editable: false,
  next: [
    { state: 'DELIVERED', label: 'Consegnata', reason: false, document: true },
    { state: 'CHECKING', label: 'In verifica', reason: true, document: false },
  ],
  delivery: null,
  lines: [
    {
      id: 'l1',
      interventionId: 'i1',
      code: 'ECO-4',
      name: 'Sistemi foraggeri estensivi',
      status: 'REQUESTED',
      statusLabel: 'Richiesto',
      notes: null,
      verified: true,
      own: false,
      area: 12_000,
      surfaces: [{ id: 's1', plotId: 'v1', plotName: 'Prato', crop: 'Erba medica', area: 12_000 }],
    },
  ],
  checks: [
    {
      code: 'SURFACE_OVER_PLOT',
      interventionId: 'l1',
      label: 'ECO-4 Sistemi foraggeri estensivi',
      plotId: 'v1',
      plotName: 'Prato',
      area: 12_000,
      plotArea: 10_000,
    },
  ],
  events: [
    {
      id: 'e1',
      fromState: null,
      toState: 'DRAFT',
      reason: null,
      documentId: null,
      changedBy: 'mario@azienda.it',
      byDelegation: false,
      createdAt: '2026-12-01T10:00:00.000Z',
    },
  ],
  practices: [{ id: 'pr1', name: 'Domanda PAC 2027', status: 'CREATED' }],
};

let calls: Call[];

function feature(id: string, label: string) {
  return { id, label, description: '', ready: true, dashboard: true, miniApp: true };
}

function api(role: 'ADMIN' | 'MEMBER', routes: Record<string, (c: Call) => Answer> = {}) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'mario@azienda.it',
        organizations: [{ orgId: ORG, name: 'Azienda', role, type: 'COMPANY' }],
        current: {
          orgId: ORG,
          role,
          sectorFeatures: [feature('land', 'Terreni'), feature('pac_campaign', 'Campagne PAC')],
        },
      }),
    'GET /pac/campaigns': () => ok([SUMMARY]),
    'GET /pac/campaigns/c1': () => ok(CAMPAIGN),
    'GET /documents': () =>
      ok({ items: [{ id: 'd1', title: 'Ricevuta domanda PAC' }], page: 1, total: 1 }),
    'POST /pac/campaigns/c1/state': () => ok({ id: 'c1', state: 'DELIVERED' }),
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

beforeEach(() => vi.unstubAllGlobals());

describe('CAP campaigns (Fase 5A)', () => {
  it('writes the checks in Italian and keeps the page out of the Mini App', () => {
    expect(
      describePacCheck({
        code: 'PLOT_WITHOUT_TENURE',
        plotId: 'v1',
        plotName: 'Prato',
        parcels: ['Cormons, foglio 7, particella 88'],
      }),
    ).toBe('Prato: nessun titolo di conduzione nell’anno per Cormons, foglio 7, particella 88');
    expect(describePacCheck({ code: 'NO_PAYING_AGENCY' })).toBe('Manca l’organismo pagatore');
    expect(yearsText({ fromYear: 2023, toYear: 2027 })).toBe('2023–2027');
    expect(yearsText({ fromYear: null, toYear: null })).toBe('tutte le campagne');
    expect(sectorPath('pac_campaign')).toBe('/campagne-pac');
    expect(sectorPath('field_book')).toBe('/settore/field_book');
    const me = {
      current: {
        sectorFeatures: [
          feature('land', 'Terreni'),
          feature('pac_campaign', 'Campagne PAC'),
          feature('field_book', 'Quaderno'),
        ],
      },
    } as unknown as Me;
    expect(miniAppSectorFeatures(me).map((f) => f.id)).toEqual(['field_book']);
  });

  it('opens a campaign, shows what to check and marks it delivered with the receipt', async () => {
    api('ADMIN');
    openAt('/campagne-pac');
    const user = userEvent.setup();
    expect(await screen.findByText('Campagna 2027')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Apri la campagna 2027' }));

    expect(
      await screen.findByText(/Prato: superficie 1,2000 ha, più dell’appezzamento oggi/),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Domanda PAC 2027' }).getAttribute('href')).toBe(
      '/app/pratiche/pr1',
    );
    // Ready: the data are locked, the intervention is shown without the controls.
    expect(screen.getByText(/per cambiarne i dati riportala in verifica/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Togli l’intervento' })).toBeNull();
    const line = screen.getByRole('article', { name: 'Intervento ECO-4' });
    expect(within(line).getByText(/Prato · Erba medica · 1,2000 ha/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Consegnata' }));
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Passa a «Consegnata»' });
    expect(save.disabled).toBe(true);
    await user.selectOptions(
      await screen.findByLabelText('Ricevuta della consegna (dall’archivio)'),
      await screen.findByRole('option', { name: 'Ricevuta domanda PAC' }),
    );
    await user.click(save);
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/pac/campaigns/c1/state',
        body: { to: 'DELIVERED', reason: null, documentId: 'd1' },
      }),
    );
  });

  it('asks a reason to go back to «verifica»', async () => {
    api('ADMIN');
    openAt('/campagne-pac');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Apri la campagna 2027' }));
    await user.click(await screen.findByRole('button', { name: 'In verifica' }));
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Passa a «In verifica»' });
    expect(save.disabled).toBe(true);
    await user.type(screen.getByLabelText('Motivo (obbligatorio)'), 'Manca una superficie');
    expect(save.disabled).toBe(false);
  });

  it('lets a member read but not create', async () => {
    api('MEMBER');
    openAt('/campagne-pac');
    expect(await screen.findByText('Campagna 2027')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Crea la campagna' })).toBeNull();
  });

  it('creates a campaign of the year', async () => {
    api('ADMIN', {
      'GET /pac/campaigns': () => ok([]),
      'POST /pac/campaigns': () => ({ status: 201, body: { success: true, data: { id: 'c9' } } }),
      'GET /pac/campaigns/c9': () =>
        ok({ ...CAMPAIGN, id: 'c9', year: 2028, state: 'DRAFT', editable: true, next: [] }),
      'GET /pac/interventions': () => ok([]),
    });
    openAt('/campagne-pac');
    const user = userEvent.setup();
    expect(await screen.findByText('Nessuna campagna ancora.')).toBeTruthy();
    const year = screen.getByLabelText('Anno');
    await user.clear(year);
    await user.type(year, '2028');
    await user.type(screen.getByLabelText('Organismo pagatore (facoltativo)'), 'ARPEA');
    await user.click(screen.getByRole('button', { name: 'Crea la campagna' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/pac/campaigns',
        body: { year: 2028, payingAgency: 'ARPEA' },
      }),
    );
    expect(await screen.findByRole('heading', { name: /Campagna 2028/ })).toBeTruthy();
  });
});
