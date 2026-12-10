/**
 * Fase 5B: the page «Regole PAC» of the platform console against a simulated API: the rules, a new
 * draft, a condition written with the blocks, a version in review that its author cannot publish,
 * the sample cases with an outcome that is not the expected one, and the platform log.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { describePlatformAction, type PlatformAuditRow } from '../api/platform';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const RULE = 'b0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const FACTS = {
  facts: [
    { id: 'campaign.year', label: 'Anno della campagna', group: 'Campagna PAC', type: 'number' },
    {
      id: 'company.region',
      label: 'Regione della sede',
      group: 'Azienda',
      type: 'choice',
      options: [
        { value: 'friuli_venezia_giulia', label: 'Friuli Venezia Giulia' },
        { value: 'veneto', label: 'Veneto' },
      ],
    },
    {
      id: 'land.area',
      label: 'Superficie degli appezzamenti in uso',
      group: 'Terreni',
      type: 'number',
      unit: 'ha',
    },
  ],
  ops: {
    number: ['eq', 'gt', 'gte', 'lt', 'lte', 'known'],
    choice: ['eq', 'ne', 'in', 'known'],
    list: ['has', 'hasAny', 'known'],
    boolean: ['is', 'known'],
  },
  regions: [
    { value: 'friuli_venezia_giulia', label: 'Friuli Venezia Giulia' },
    { value: 'veneto', label: 'Veneto' },
  ],
};

const VERSION = {
  id: 'v1',
  ruleId: RULE,
  version: 1,
  state: 'DRAFT',
  stateLabel: 'Bozza',
  title: 'Ecoschema vigneti',
  summary: null,
  sources: [],
  validFrom: null,
  validTo: null,
  fromYear: null,
  toYear: null,
  territory: [],
  interventionCodes: [],
  conditions: null,
  conditionsText: null,
  exceptions: [],
  evidence: [],
  certainty: 'TO_VERIFY',
  reviewedOn: null,
  copiedFrom: null,
  createdBy: 'gestore@sinfonia.it',
  publishedBy: null,
  publishedAt: null,
  updatedAt: '2026-12-03T10:00:00.000Z',
  next: [{ state: 'IN_REVIEW', label: 'In revisione', reason: false, allowed: true }],
  editable: true,
};

const DETAIL = {
  id: RULE,
  code: 'ECO4-VIGNE',
  versions: [VERSION],
  events: [
    {
      id: 'e1',
      version: 1,
      fromState: null,
      toState: 'DRAFT',
      reason: null,
      changedBy: 'gestore@sinfonia.it',
      createdAt: '2026-12-03T10:00:00.000Z',
    },
  ],
};

const SIMULATION = {
  onDate: '2027-03-01',
  version: { id: 'v1', version: 1 },
  published: null,
  cases: [
    {
      id: 'k1',
      name: 'Vigneto in Friuli',
      outcome: 'TO_VERIFY',
      reasons: [{ text: 'Territorio: Friuli Venezia Giulia', value: null }],
      missing: ['Regione della sede'],
      publishedOutcome: null,
      expected: 'APPLIES',
      mismatch: true,
      changed: false,
    },
  ],
};

let calls: Call[];

function api(routes: Record<string, (c: Call) => Answer> = {}) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/platform-token': () => ok({ accessToken: 'ptok', expiresIn: 600 }),
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'gestore@sinfonia.it',
        organizations: [{ orgId: ORG, name: 'Cooperativa Alfa', role: 'ADMIN' }],
        platform: true,
        current: { orgId: ORG, role: 'ADMIN' },
      }),
    'GET /platform/me': () =>
      ok({ userId: 'u-1', email: 'gestore@sinfonia.it', organizations: [] }),
    'GET /platform/pac-rules/facts': () => ok(FACTS),
    'GET /platform/pac-rules': () =>
      ok([
        {
          id: RULE,
          code: 'ECO4-VIGNE',
          title: 'Ecoschema vigneti',
          latest: { id: 'v1', version: 1, state: 'DRAFT', stateLabel: 'Bozza' },
          published: null,
          updatedAt: '2026-12-03T10:00:00.000Z',
        },
      ]),
    'GET /platform/pac-rule-cases': () => ok([]),
    [`GET /platform/pac-rules/${RULE}`]: () => ok(DETAIL),
    'GET /platform/pac-rule-versions/v1/simulation': () => ok(SIMULATION),
    'PATCH /platform/pac-rule-versions/v1': () => ok({ id: 'v1' }),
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
  localStorage.setItem('sinfonia.lastOrganization', 'platform');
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

describe('CAP rules in the console (Fase 5B)', () => {
  it('lists the rules and creates a draft with a code in capitals', async () => {
    api({
      'POST /platform/pac-rules': () => ({
        status: 201,
        body: { success: true, data: { id: RULE, versionId: 'v1' } },
      }),
    });
    openAt('/piattaforma/regole-pac');
    const user = userEvent.setup();
    expect(
      await screen.findByRole('link', { name: 'ECO4-VIGNE · Ecoschema vigneti' }),
    ).toBeTruthy();
    // The expected outcome of a case can be set per rule.
    expect(screen.getByLabelText('ECO4-VIGNE')).toBeTruthy();
    expect(screen.getByText(/nessuna versione pubblicata/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Regole PAC' })).toBeTruthy();
    await user.type(screen.getByLabelText('Codice'), 'eco4-prati');
    await user.type(screen.getByLabelText('Titolo'), 'Prati permanenti');
    await user.click(screen.getByRole('button', { name: 'Crea la bozza' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/platform/pac-rules',
        body: { code: 'ECO4-PRATI', title: 'Prati permanenti' },
      }),
    );
    expect(
      await screen.findByRole('heading', { name: 'ECO4-VIGNE · Ecoschema vigneti' }),
    ).toBeTruthy();
  });

  it('writes a condition with the blocks and saves the draft', async () => {
    api();
    openAt(`/piattaforma/regole-pac/${RULE}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Aggiungi una condizione' }));
    await user.selectOptions(
      screen.getByLabelText('Dato: Condizioni, condizione 1'),
      'Regione della sede',
    );
    await user.selectOptions(screen.getByLabelText('Valore: Condizioni, condizione 1'), 'Veneto');
    await user.click(screen.getByRole('button', { name: 'Aggiungi una fonte' }));
    await user.type(screen.getByLabelText('Estremi della fonte 1'), 'DM 1/2027');
    await user.click(screen.getByRole('button', { name: 'Salva la bozza' }));
    await waitFor(() => {
      const patch = calls.find((c) => c.method === 'PATCH');
      expect(patch?.body).toMatchObject({
        title: 'Ecoschema vigneti',
        conditions: { all: [{ fact: 'company.region', op: 'eq', value: 'veneto' }] },
        sources: [{ url: null, reference: 'DM 1/2027', publishedOn: null }],
        exceptions: [],
      });
    });
    expect(await screen.findByText('Bozza salvata.')).toBeTruthy();
  });

  it('lets only another person publish, and shows a case that expects another outcome', async () => {
    api({
      [`GET /platform/pac-rules/${RULE}`]: () =>
        ok({
          ...DETAIL,
          versions: [
            {
              ...VERSION,
              state: 'IN_REVIEW',
              stateLabel: 'In revisione',
              editable: false,
              conditionsText: 'Regione della sede è «Veneto»',
              next: [
                { state: 'PUBLISHED', label: 'Pubblicata', reason: false, allowed: false },
                { state: 'DRAFT', label: 'Bozza', reason: true, allowed: true },
                { state: 'REJECTED', label: 'Respinta', reason: true, allowed: false },
              ],
            },
          ],
        }),
      'POST /platform/pac-rule-versions/v1/state': () => ok({ id: 'v1', state: 'DRAFT' }),
    });
    openAt(`/piattaforma/regole-pac/${RULE}`);
    const user = userEvent.setup();
    expect(await screen.findByText('Regione della sede è «Veneto»')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Pubblica' }).disabled).toBe(true);
    expect(screen.getByText(/spetta a un’altra persona/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Salva la bozza' })).toBeNull();

    const table = await screen.findByRole('table');
    expect(within(table).getByText('Vigneto in Friuli')).toBeTruthy();
    expect(within(table).getByText('diverso')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Bozza' }));
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Passa a «Bozza»' });
    expect(save.disabled).toBe(true);
    await user.type(screen.getByLabelText('Motivo (obbligatorio)'), 'Manca una fonte');
    await user.click(save);
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/platform/pac-rule-versions/v1/state',
        body: { to: 'DRAFT', reason: 'Manca una fonte' },
      }),
    );
  });

  it('writes the steps of the rules in the platform log', () => {
    const row = {
      id: 'l1',
      action: 'PAC_RULE_PUBLISHED',
      createdAt: '2026-12-03T10:00:00.000Z',
      actorEmail: 'validatore@sinfonia.it',
      organization: null,
      targetEmail: null,
      details: { name: 'ECO4-VIGNE v2 – Ecoschema vigneti', reason: 'Caso atteso sbagliato' },
    } as unknown as PlatformAuditRow;
    expect(describePlatformAction(row)).toBe(
      'Regole PAC: pubblicata ECO4-VIGNE v2 – Ecoschema vigneti: Caso atteso sbagliato',
    );
  });
});

describe('rules on waste in the same console (Fase 7B-1)', () => {
  it('asks for the rules on waste and hides what belongs to a CAP campaign', async () => {
    api({
      'GET /platform/pac-rules/facts': () =>
        ok({
          ...FACTS,
          facts: [
            {
              id: 'waste.hazardous',
              label: 'Produce rifiuti pericolosi',
              group: 'Rifiuti',
              type: 'boolean',
            },
          ],
          scopes: [
            { value: 'WASTE_REGISTRATION', label: 'Iscrizione al RENTRI' },
            { value: 'WASTE_FIR', label: 'Formulario (FIR)' },
          ],
        }),
    });
    openAt(`/piattaforma/regole-rifiuti/${RULE}`);
    expect(await screen.findByRole('link', { name: '← Tutte le regole' })).toHaveProperty(
      'pathname',
      '/app/piattaforma/regole-rifiuti',
    );
    const scope = await screen.findByLabelText<HTMLSelectElement>('Ambito');
    await waitFor(() =>
      expect([...scope.options].map((o) => o.textContent)).toEqual([
        'Iscrizione al RENTRI',
        'Formulario (FIR)',
      ]),
    );
    expect(screen.queryByLabelText('Dalla campagna (facoltativo)')).toBeNull();
    expect(screen.queryByLabelText(/Interventi del catalogo/)).toBeNull();
    // Fase 7B-2: a rule on waste may have a deadline of every year, without the campaign year.
    expect(screen.getByText('Scadenza (facoltativa)')).toBeTruthy();
    expect(screen.queryByLabelText('Anno')).toBeNull();
    const urls = vi.mocked(fetch).mock.calls.map((c) => c[0] as string);
    expect(urls.some((u) => u.endsWith('/platform/pac-rules/facts?domain=WASTE'))).toBe(true);
  });
});
