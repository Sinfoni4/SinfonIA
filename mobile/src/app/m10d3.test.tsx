/** M10d-3: terreni, campagne PAC e bandi nella web app, in sola lettura (dati di prova). */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';

import { LAST_ORG, SessionProvider } from '@/session/session';

const IDS = ['land', 'pac_campaign', 'grants'];
const YEAR = new Date().getFullYear();

type Answer = object | null | 'fallisce';
let calls: Array<{ method: string; path: string }>;
let role: string;
let on: boolean;
/** Le risposte del server, per percorso senza parametri: qui si legge soltanto. */
let server: Record<string, Answer>;

const answer = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));
const ok = (data: unknown) => answer({ success: true, data });
const failure = (status: number, code: string) =>
  answer({ success: false, error: { code, message: 'x' } }, status);

const plot = (id: string, name: string, area: number) => ({
  id,
  name,
  notes: null,
  reference: null,
  area,
  links: [
    {
      id: `l-${id}`,
      parcelId: 'pa-1',
      parcelLabel: 'Comune di prova, foglio 1, particella 2',
      area,
      validFrom: '2026-01-01',
      validTo: null,
    },
  ],
  archivedAt: null,
});
const line = (plotId: string, crop: string) => ({
  id: `c-${plotId}-${crop}`,
  plotId,
  plotName: 'x',
  crop,
  variety: 'Varietà di prova',
  area: 5000,
  start: 'SEMINA',
  startDate: `${YEAR}-03-15`,
  harvestDate: null,
  notes: null,
});
const campaign = {
  id: 'k-1',
  year: 2026,
  state: 'TO_INTEGRATE',
  stateLabel: 'Da integrare',
  payingAgency: null,
  interventions: 1,
  area: 12345,
  deliveredAt: null,
};
const item = (id: string, more: object = {}) => ({
  id,
  title: `Adempimento ${id}`,
  effective: 'APPLIES',
  effectiveLabel: 'Si applica',
  status: 'TO_DO',
  missing: [],
  deadline: { text: 'x', date: '2026-05-15', certainty: 'TO_VERIFY' },
  removed: false,
  ...more,
});
const call = (more: object = {}, version: object = {}) => ({
  callId: 'b-1',
  publisher: 'SinfonIA',
  version: {
    title: 'Bando di prova',
    funder: 'Ente di prova',
    summary: 'Macchine nuove',
    regionLabel: 'Tutta Italia',
    opensOn: null,
    closesOn: '2027-01-02',
    totalBudget: '1000000.00',
    ratePercent: '40.5',
    maxGrant: '50000.00',
    expenseCategories: [{ key: 'a', label: 'Macchine' }],
    documents: [{ key: 'd', label: 'Visura', required: false }],
    sourceUrl: 'https://ente.prova.test/bando',
    state: 'PUBLISHED',
    withdrawReason: null,
    ...version,
  },
  compatibility: {
    outcome: 'NOT_COMPATIBLE',
    label: 'Non compatibile',
    requirements: [
      { id: 'r-1', text: 'Sede in regione', result: 'NOT_MET', reason: 'Sede altrove' },
    ],
  },
  followed: null,
  closed: false,
  daysLeft: 6,
  ...more,
});
const application = {
  id: 'a-1',
  callId: 'b-1',
  title: 'Domanda di prova',
  state: 'SUBMITTED',
  stateLabel: 'Presentata',
  submittedOn: '2026-12-01',
  protocolNumber: 'P-77',
  reportingDueOn: null,
  contribution: { kind: 'ESTIMATE', amount: '1234.5', capped: false },
  updatedAt: '2026-12-01T09:00:00Z',
};

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(LAST_ORG, 'org-a');
  calls = [];
  role = 'ADMIN';
  on = true;
  server = {
    '/land/plots': [plot('p-1', 'Campo grande', 12345), plot('p-2', 'Orto', 1000)],
    [`/land/crop-plans/${YEAR}`]: {
      draft: [line('p-1', 'Bozza')],
      versions: [{ id: 'v-2', version: 2 }],
    },
    '/land/crop-plan-versions/v-2': { lines: [line('p-1', 'Mais'), line('p-1', 'Mais')] },
    [`/land/crop-plans/${YEAR - 1}`]: { draft: [line('p-2', 'Orzo')], versions: [] },
    '/land/anomalies': [{ kind: 'PLOT_WITHOUT_PARCELS', label: 'Orto', plotId: 'p-2' }],
    '/pac/campaigns': [campaign],
    '/pac/campaigns/k-1': {
      ...campaign,
      checks: [{ code: 'NO_PAYING_AGENCY' }],
      lines: [
        {
          id: 'i-1',
          code: 'E1',
          name: 'Ecoschema',
          statusLabel: 'Richiesto',
          verified: false,
          area: 100,
        },
      ],
    },
    '/pac/campaigns/k-1/checklist': {
      items: [
        item('uno', { missing: ['Superficie'] }),
        item('fatto', { status: 'DONE' }),
        item('escluso', { effective: 'NOT_APPLICABLE' }),
        item('tolto', { removed: true }),
      ],
    },
    '/pac/campaigns/k-1/requests': [
      {
        id: 'q-1',
        message: 'Manda la visura',
        state: 'OPEN',
        openedBy: 'CAA di prova',
        item: null,
        dueDate: '2026-12-31',
      },
      {
        id: 'q-2',
        message: 'Già risposta',
        state: 'ANSWERED',
        openedBy: null,
        item: null,
        dueDate: null,
      },
    ],
    '/pac/campaigns/k-1/anomalies': {
      cases: [
        {
          id: 'x-1',
          description: 'Coltura diversa',
          kindLabel: 'Segnalazione AMS',
          state: 'OPEN',
          stateLabel: 'Aperta',
          plots: [{ id: 'p-1', name: 'Campo grande' }],
          due: { date: '2026-12-01' },
          overdue: true,
        },
        { id: 'x-2', description: 'Vecchia', state: 'CLOSED', plots: [], due: null },
      ],
    },
    '/calls': [call()],
    '/calls/b-1': call(),
    '/grant-applications': [application],
    '/organization/logo': null,
    '/organization/features': { features: [] },
    '/miniapp/summary': {
      documents: { confirmed: 0, expected: 0, percent: null },
      practices: [],
      requests: [],
      toConfirm: [],
      deadlines: [],
      feed: [],
    },
  };
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal(
    'fetch',
    vi.fn((address: string, init: RequestInit = {}) => {
      const path = address.split('?')[0];
      calls.push({ method: init.method ?? 'GET', path });
      if (path === '/auth/token') return ok({ accessToken: 'h.e.s', expiresIn: 600 });
      if (path === '/auth/me') {
        return ok({
          userId: 'u-1',
          email: 'persona@prova.test',
          organizations: [{ orgId: 'org-a', name: 'Azienda di prova', role }],
          current: {
            orgId: 'org-a',
            role,
            permissions: IDS.map((id) => `${id}.read`),
            disabledFeatures: [],
            sectorFeatures: IDS.map((id) => ({
              id,
              label: `Modulo ${id}`,
              ready: true,
              dashboard: on,
              miniApp: !on,
            })),
          },
        });
      }
      const found = server[path];
      if (found === 'fallisce') return failure(500, 'INTERNAL');
      return found === undefined ? failure(404, 'NOT_FOUND') : ok(found);
    }),
  );
});

function open(entry: string) {
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <SessionProvider>
            <App />
          </SessionProvider>
        ),
      },
    ],
    { initialEntries: [entry] },
  );
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const list = (name: string) => screen.findByRole('list', { name });

describe('terreni, PAC e bandi: sola lettura', () => {
  it.each(IDS)('%s si apre qui e non scrive nulla', async (id) => {
    const router = open(`/moduli/${id}/nuova`);
    expect(await screen.findByRole('heading', { name: `Modulo ${id}` })).toBeTruthy();
    await waitFor(() => expect(router.state.location.pathname).toBe(`/moduli/${id}`));
    await waitFor(() => expect(screen.queryByText('Caricamento…')).toBeNull());
    expect(calls.filter((c) => c.method !== 'GET' && !c.path.startsWith('/auth/'))).toEqual([]);
    expect(
      screen.getByRole('link', { name: 'Completa nella dashboard' }).getAttribute('href'),
    ).toBe(`/app/settore/${id}#org=org-a`);
  });

  it('accesi solo nella Mini App non si aprono', async () => {
    on = false;
    const router = open('/moduli/land');
    await screen.findByRole('button', { name: 'Moduli aziendali' });
    expect(router.state.location.pathname).toBe('/');
    expect(calls.some((c) => c.path.startsWith('/land'))).toBe(false);
  });

  it('un collaboratore legge, senza il rimando alla dashboard', async () => {
    role = 'MEMBER';
    open('/moduli/land');
    expect(await screen.findByRole('link', { name: /Campo grande/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Completa nella dashboard' })).toBeNull();
  });
});

describe('terreni', () => {
  it('superficie e coltura dell’ultima versione approvata, non della bozza', async () => {
    open('/moduli/land');
    const plots = await list('Appezzamenti');
    await within(plots).findByText('Mais');
    expect(within(plots).getByText('1,2345 ha')).toBeTruthy();
    expect(within(plots).getByText(`nessuna coltura nel ${YEAR}`)).toBeTruthy();
    expect(within(plots).queryByText('Bozza')).toBeNull();
    expect(screen.getByText(/versione 2 approvata/)).toBeTruthy();
    expect(screen.getByText('Appezzamento «Orto» senza particelle')).toBeTruthy();
  });

  it('l’anno scelto resta aprendo un appezzamento', async () => {
    const router = open('/moduli/land');
    await userEvent.selectOptions(await screen.findByLabelText('Campagna'), String(YEAR - 1));
    expect(await screen.findByText(/nessuna versione approvata/)).toBeTruthy();
    await userEvent.click(screen.getByRole('link', { name: /Orto/ }));
    expect(router.state.location.search).toBe(`?campagna=${YEAR - 1}`);
    expect(await screen.findByRole('heading', { name: `Colture ${YEAR - 1}` })).toBeTruthy();
    expect(screen.getByText('Orzo · Varietà di prova')).toBeTruthy();
    expect(screen.getByText('Comune di prova, foglio 1, particella 2')).toBeTruthy();
  });

  it('se il piano non si legge non dice che manca la coltura', async () => {
    server[`/land/crop-plans/${YEAR}`] = 'fallisce';
    open('/moduli/land');
    expect(await screen.findByRole('link', { name: /Campo grande/ })).toBeTruthy();
    expect(await screen.findByRole('button', { name: /Riprova/ })).toBeTruthy();
    expect(screen.queryByText(/nessuna coltura/)).toBeNull();
  });

  it('un appezzamento che non c’è più lo dice', async () => {
    open('/moduli/land/altro');
    expect(await screen.findByText(/Appezzamento non trovato/)).toBeTruthy();
  });
});

describe('campagne PAC', () => {
  it('lo stato e che cosa manca, senza ciò che è fatto o non si applica', async () => {
    open('/moduli/pac_campaign');
    await userEvent.click(await screen.findByRole('link', { name: /Campagna 2026/ }));
    expect(await screen.findByText('Manca l’organismo pagatore')).toBeTruthy();
    const toDo = await list('Adempimenti da fare');
    expect(within(toDo).getAllByRole('listitem')).toHaveLength(1);
    expect(within(toDo).getByText('Mancano: Superficie')).toBeTruthy();
    expect(within(toDo).getByText('15/05/2026')).toBeTruthy();
    expect(await screen.findByText('Manda la visura')).toBeTruthy();
    expect(screen.queryByText('Già risposta')).toBeNull();
    expect(await screen.findByText('Coltura diversa')).toBeTruthy();
    expect(screen.queryByText('Vecchia')).toBeNull();
    expect(screen.getByText('E1 · Ecoschema')).toBeTruthy();
  });

  it('se una parte non si legge, le altre si vedono e quella non sembra vuota', async () => {
    server['/pac/campaigns/k-1/checklist'] = 'fallisce';
    open('/moduli/pac_campaign/k-1');
    expect(await screen.findByText('Manda la visura')).toBeTruthy();
    expect(await screen.findByRole('button', { name: /Riprova/ })).toBeTruthy();
    expect(screen.queryByText('Nessun adempimento da fare.')).toBeNull();
  });
});

describe('bandi', () => {
  it('dalla domanda al bando: scadenza, importi, requisiti e fonte', async () => {
    open('/moduli/grants');
    const calls = await list('Bandi');
    expect(within(calls).getByText('tra 6 giorni')).toBeTruthy();
    const mine = await list('Le tue domande');
    expect(within(mine).getByText('Contributo stimato: 1.234,50 €')).toBeTruthy();
    await userEvent.click(within(mine).getByRole('link', { name: /Domanda di prova/ }));
    expect(await screen.findByRole('heading', { name: 'Bando di prova' })).toBeTruthy();
    expect(screen.getByText('50.000,00 €')).toBeTruthy();
    expect(screen.getByText('40,5%')).toBeTruthy();
    expect(screen.getByText('Visura (facoltativo)')).toBeTruthy();
    expect(screen.getByText('Non soddisfatto')).toBeTruthy();
    expect(await screen.findByText('protocollo P-77')).toBeTruthy();
    const source = screen.getByRole('link', { name: 'Apri la fonte ufficiale' });
    expect(source.getAttribute('href')).toBe('https://ente.prova.test/bando');
    expect(source.getAttribute('rel')).toContain('noreferrer');
  });

  it('un elenco lungo si apre un po’ per volta', async () => {
    server['/calls'] = Array.from({ length: 23 }, (_, i) => call({ callId: `b-${i}` }));
    open('/moduli/grants');
    const rows = async () => within(await list('Bandi')).getAllByRole('listitem').length;
    expect(await rows()).toBe(10);
    const more = () => screen.getByRole('button', { name: 'Mostra altri, Bandi' });
    expect(more().textContent).toBe('Mostra altri (13)');
    await userEvent.click(more());
    await userEvent.click(more());
    expect(await rows()).toBe(23);
    expect(screen.queryByRole('button', { name: /Mostra altri/ })).toBeNull();
  });

  it('un bando chiuso o ritirato lo dice, e un indirizzo strano non diventa un collegamento', async () => {
    server['/calls/b-1'] = call(
      { closed: true, daysLeft: null },
      { state: 'WITHDRAWN', withdrawReason: 'Fondi finiti', sourceUrl: 'javascript:alert(1)' },
    );
    open('/moduli/grants/b-1');
    expect(await screen.findByText('chiuso')).toBeTruthy();
    expect(screen.getByText('Fondi finiti')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Apri la fonte ufficiale' })).toBeNull();
  });
});
