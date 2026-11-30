/**
 * Fase 3C: the crop plan in the page «Terreni» against a simulated API: the draft with the year
 * before, what to check, a new line, the approval and an approved version.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cropStartText, describeCropCheck } from '../api/land';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const PARCELS = [
  {
    id: 'p1',
    municipality: 'Cormons',
    municipalityCode: 'D014',
    sheet: '12',
    number: '345',
    sub: null,
    label: 'Cormons, foglio 12, particella 345',
    cadastralArea: 12_345,
    usedArea: 6_000,
    plots: [{ id: 'v1', name: 'Vigna alta', area: 6_000 }],
    tenures: [{ id: 't1', kind: 'AFFITTO', validTo: '2030-11-10', share: null }],
    notes: null,
    archivedAt: null,
  },
];
const PLOTS = [
  {
    id: 'v1',
    name: 'Vigna alta',
    notes: null,
    area: 6_000,
    links: [
      {
        id: 'l1',
        parcelId: 'p1',
        parcelLabel: 'Cormons, foglio 12, particella 345',
        area: 6_000,
        validFrom: '2026-01-01',
        validTo: null,
      },
    ],
    archivedAt: null,
  },
];

const YEAR = new Date().getFullYear();
const PLAN = {
  campaign: YEAR,
  draft: [
    {
      id: 'c1',
      plotId: 'v1',
      plotName: 'Vigna alta',
      crop: 'Grano tenero',
      variety: 'Bologna',
      area: 6_000,
      start: 'SEMINA',
      startDate: `${YEAR}-03-10`,
      harvestDate: `${YEAR}-07-01`,
      notes: null,
    },
  ],
  versions: [
    {
      id: 'ver1',
      version: 1,
      approvedAt: `${YEAR}-02-01T10:00:00.000Z`,
      approvedBy: 'mario@azienda.it',
      lines: 1,
    },
  ],
  changed: true,
  previous: { v1: ['Soia'] },
  checks: [{ kind: 'PLOT_WITHOUT_PARCELS', label: 'Prato', plotId: 'x' }],
  cropNames: ['Grano tenero', 'Soia'],
};
const VERSION = {
  id: 'ver1',
  campaign: YEAR,
  version: 1,
  approvedAt: `${YEAR}-02-01T10:00:00.000Z`,
  approvedBy: 'mario@azienda.it',
  lines: [{ ...PLAN.draft[0], id: 'old', crop: 'Orzo', variety: null }],
};

let calls: Call[];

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
          sectorFeatures: [
            {
              id: 'land',
              label: 'Terreni',
              description: '',
              ready: true,
              dashboard: true,
              miniApp: true,
            },
          ],
        },
      }),
    'GET /land/parcels': () => ok(PARCELS),
    'GET /land/plots': () => ok(PLOTS),
    'GET /land/anomalies': () => ok([]),
    [`GET /land/crop-plans/${YEAR}`]: () => ok(PLAN),
    'GET /land/crop-plan-versions/ver1': () => ok(VERSION),
    'GET /documents': () =>
      ok({ items: [{ id: 'd2', title: 'Atto di acquisto' }], page: 1, total: 1 }),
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

describe('crop plan (Fase 3C)', () => {
  it('writes checks and dates in Italian', () => {
    expect(
      describeCropCheck({
        kind: 'AREA_OVER_PLOT',
        label: 'Campo',
        plotId: 'p',
        area: 25_000,
        plotArea: 20_000,
      }),
    ).toBe("Campo: colture nello stesso periodo per 2,5000 ha, più dell'appezzamento (2,0000 ha)");
    expect(
      describeCropCheck({
        kind: 'HARVEST_OUTSIDE_CAMPAIGN',
        label: 'Soia su Campo',
        lineId: 'l',
        harvestDate: '2029-01-10',
      }),
    ).toBe("Soia su Campo: raccolta il 10/01/2029, fuori dall'anno della campagna");
    expect(cropStartText({ start: 'TRAPIANTO', startDate: '2027-04-02' })).toBe(
      'Trapianto 02/04/2027',
    );
    expect(cropStartText({ start: null, startDate: null })).toBe('—');
  });

  it('shows the draft, adds a line, approves and opens a version', async () => {
    let sent: unknown;
    let approved = false;
    api('ADMIN', {
      [`POST /land/crop-plans/${YEAR}/lines`]: (c) => {
        sent = c.body;
        return { status: 201, body: { success: true, data: { id: 'c2' } } };
      },
      [`POST /land/crop-plans/${YEAR}/approve`]: () => {
        approved = true;
        return { status: 201, body: { success: true, data: { id: 'ver2', version: 2 } } };
      },
    });
    openAt('/terreni');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Piano colturale' }));
    const draft = await screen.findByRole('table', { name: `Bozza del piano colturale ${YEAR}` });
    expect(within(draft).getByText(/l'anno prima: Soia/)).toBeTruthy();
    expect(within(draft).getByText('0,6000 ha')).toBeTruthy();
    expect(within(draft).getByText(`Semina 10/03/${YEAR}`)).toBeTruthy();
    expect(
      screen.getByText(/Versione 1 approvata il 01\/02\/\d{4} da mario@azienda.it/),
    ).toBeTruthy();
    expect(screen.getByText(/La bozza ha modifiche non ancora approvate/)).toBeTruthy();
    expect(screen.getByText(/Prato: nessuna particella collegata oggi/)).toBeTruthy();

    await user.selectOptions(screen.getByLabelText('Appezzamento'), 'v1');
    expect(screen.getByText("L'anno prima: Soia")).toBeTruthy();
    await user.type(screen.getByLabelText('Coltura'), 'Orzo');
    await user.type(screen.getByLabelText('Superficie'), '0,5');
    await user.selectOptions(screen.getByLabelText('Semina o trapianto (facoltativo)'), 'SEMINA');
    await user.type(screen.getByLabelText('Raccolta prevista (facoltativa)'), `${YEAR}-06-30`);
    await user.click(screen.getByRole('button', { name: 'Aggiungi alla bozza' }));
    await waitFor(() =>
      expect(sent).toEqual({
        plotId: 'v1',
        crop: 'Orzo',
        variety: null,
        area: 5_000,
        start: 'SEMINA',
        startDate: null,
        harvestDate: `${YEAR}-06-30`,
        notes: null,
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Approva la versione 2' }));
    expect(screen.getByText('La versione 2 non si potrà più modificare.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Sì, approva' }));
    await waitFor(() => expect(approved).toBe(true));

    await user.click(screen.getByRole('button', { name: 'Versione 1' }));
    const v1 = await screen.findByRole('table', {
      name: `Versione 1 del piano colturale ${YEAR}`,
    });
    expect(within(v1).getByText('Orzo')).toBeTruthy();
    expect(within(v1).queryByRole('button')).toBeNull();
  });

  it('lets a member read the plan, without changing or approving it', async () => {
    api('MEMBER');
    openAt('/terreni');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Piano colturale' }));
    await screen.findByRole('table', { name: `Bozza del piano colturale ${YEAR}` });
    expect(screen.queryByRole('button', { name: 'Aggiungi alla bozza' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Approva/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Togli' })).toBeNull();
  });
});
