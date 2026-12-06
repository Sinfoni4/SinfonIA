/**
 * Fase 5F-2A: the anomaly cases of a CAP campaign, against a simulated API: the company opens a
 * signal with its plots, person and deadline, assesses the evidence, uses a photo's position as
 * evidence and closes with the outcome; the delegate works the case but never closes it.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { describeCaseEvent, describePacCheck } from '../api/pac';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

function campaign(extra: object = {}) {
  return {
    id: 'c1',
    year: 2028,
    state: 'COLLECTING',
    stateLabel: 'Raccolta',
    payingAgency: 'AGEA',
    interventions: 1,
    area: 0,
    deliveredAt: null,
    notes: null,
    editable: true,
    next: [],
    delivery: null,
    deliveryPackage: null,
    lines: [],
    checks: [],
    events: [],
    practices: [],
    ...extra,
  };
}

const CHECKLIST = {
  campaignId: 'c1',
  year: 2028,
  frozen: false,
  editable: true,
  evaluatedOn: '2026-12-05',
  items: [],
  counts: { applies: 0, toVerify: 0, notApplicable: 0, open: 0 },
  blocking: [],
  events: [],
};

const photo = (flags: string[], hasPosition: boolean) => ({
  flags,
  takenAt: '2026-12-01T10:00:00.000Z',
  hasPosition,
  accuracy: hasPosition ? 4 : null,
  device: 'Samsung SM-A546B',
  software: null,
  nearestPlot: hasPosition ? { name: 'Vigna Cormons', distance: 30 } : null,
});

function evidence(id: string, title: string | null, extra: object = {}) {
  return {
    id,
    document: { id: `d-${id}`, title, fileName: null },
    quality: 'TO_ASSESS',
    qualityLabel: 'Da valutare',
    qualityNote: null,
    assessedAt: null,
    fromAnswer: false,
    photo: null,
    position: null,
    positionToConfirm: false,
    createdAt: '2026-12-05T10:00:00.000Z',
    ...extra,
  };
}

function anomaly(extra: object = {}) {
  return {
    id: 'k1',
    kind: 'AMS_SIGNAL',
    kindLabel: 'Segnalazione AMS',
    source: 'app AGEA',
    receivedOn: '2026-12-04',
    description: 'Coltura diversa da quella dichiarata (dato dimostrativo)',
    severity: 'HIGH',
    severityLabel: 'Alta',
    state: 'OPEN',
    stateLabel: 'Aperta',
    plots: [{ id: 'p1', name: 'Vigna Cormons' }],
    parcels: [],
    assignee: { id: 'u-2', label: 'Luca (dato dimostrativo)' },
    due: {
      date: '2026-12-20',
      source: 'messaggio nell’app',
      document: null,
      certainty: 'TO_VERIFY',
    },
    overdue: false,
    outcome: null,
    outcomeDocument: null,
    closedAt: null,
    openedBy: 'mario@azienda.it',
    byDelegation: false,
    evidence: [],
    requests: [],
    history: [
      {
        kind: 'OPENED',
        from: null,
        to: 'AMS_SIGNAL',
        note: null,
        by: 'mario@azienda.it',
        byDelegation: false,
        at: '2026-12-05T10:00:00.000Z',
      },
    ],
    createdAt: '2026-12-05T10:00:00.000Z',
    ...extra,
  };
}

function cases(rows: object[], extra: object = {}) {
  return {
    cases: rows,
    people: [{ id: 'u-2', label: 'Luca (dato dimostrativo)' }],
    plots: [
      { id: 'p1', name: 'Vigna Cormons' },
      { id: 'p2', name: 'Prato' },
    ],
    parcels: [{ id: 'f1', label: 'Cormons foglio 12 particella 345' }],
    can: { close: true },
    ...extra,
  };
}

let calls: Call[];

function feature(id: string, label: string) {
  return { id, label, description: '', ready: true, dashboard: true, miniApp: true };
}

function stub(
  role: 'ADMIN' | 'OPERATOR',
  type: string,
  routes: Record<string, (c: Call) => Answer>,
) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'mario@azienda.it',
        organizations: [{ orgId: ORG, name: 'Organizzazione', role, type }],
        current: {
          orgId: ORG,
          role,
          sectorFeatures: [feature('land', 'Terreni'), feature('pac_campaign', 'Campagne PAC')],
        },
      }),
    'GET /pac/interventions': () => ok([]),
    'GET /documents': () => ok({ items: [], page: 1, total: 0 }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const call: Call = {
        method: init.method ?? 'GET',
        path: url.pathname,
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : init.body,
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
  calls.find((c) => c.method === method && c.path === path)?.body;

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('anomaly cases of CAP campaigns (Fase 5F-2A)', () => {
  it('lets the company open a signal with its plots, person and a deadline with its source', async () => {
    let rows: object[] = [];
    stub('ADMIN', 'COMPANY', {
      'GET /pac/campaigns': () => ok([campaign()]),
      'GET /pac/campaigns/c1': () =>
        ok(campaign({ checks: [{ code: 'ANOMALY_OPEN', count: 1, overdue: 1 }] })),
      'GET /pac/campaigns/c1/checklist': () => ok(CHECKLIST),
      'GET /pac/campaigns/c1/requests': () => ok([]),
      'GET /pac/campaigns/c1/anomalies': () => ok(cases(rows)),
      'GET /documents': () =>
        ok({ items: [{ id: 'd1', title: 'Comunicazione AGEA' }], page: 1, total: 1 }),
      'POST /pac/campaigns/c1/anomalies': () => {
        rows = [anomaly()];
        return { status: 201, body: { success: true, data: { id: 'k1' } } };
      },
    });
    openAt('/campagne-pac');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Apri la campagna 2028' }));
    expect(await screen.findByText(/Un’anomalia è ancora aperta \(una scaduta\)/)).toBeTruthy();
    const section = await screen.findByRole('region', { name: 'Anomalie' });
    await within(section).findByText('Nessuna anomalia sulla campagna.');
    await user.click(within(section).getByRole('button', { name: 'Nuova anomalia' }));
    const form = within(section).getByRole('form', { name: 'Nuova anomalia' });
    await user.selectOptions(within(form).getByLabelText('Gravità'), 'Alta');
    await user.type(within(form).getByLabelText(/Da dove arriva/), 'app AGEA');
    await user.type(
      within(form).getByLabelText('Cosa dice'),
      'Coltura diversa da quella dichiarata (dato dimostrativo)',
    );
    await user.click(within(form).getByLabelText('Vigna Cormons'));
    await user.click(within(form).getByLabelText('Cormons foglio 12 particella 345'));
    await user.selectOptions(
      within(form).getByLabelText('Chi la segue'),
      'Luca (dato dimostrativo)',
    );
    await user.type(within(form).getByLabelText('Scadenza (facoltativa)'), '2026-12-20');
    const submit = within(form).getByRole('button', { name: 'Apri l’anomalia' });
    // A deadline needs where it is written.
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await user.type(
      within(form).getByLabelText('Dove è scritta la scadenza'),
      'messaggio nell’app',
    );
    await user.selectOptions(
      within(form).getByLabelText('Documento ufficiale'),
      'Comunicazione AGEA',
    );
    await user.click(submit);
    await waitFor(() =>
      expect(sent('POST', '/pac/campaigns/c1/anomalies')).toMatchObject({
        kind: 'AMS_SIGNAL',
        source: 'app AGEA',
        severity: 'HIGH',
        plotIds: ['p1'],
        parcelIds: ['f1'],
        assigneeId: 'u-2',
        dueDate: '2026-12-20',
        dueSource: 'messaggio nell’app',
        dueDocumentId: 'd1',
      }),
    );
    const list = await within(section).findByRole('list', { name: 'Anomalie' });
    expect(within(list).getByText(/la segue Luca/)).toBeTruthy();
    expect(within(list).getByText('da verificare')).toBeTruthy();
  });

  it('assesses evidence, confirms a position and closes only with the outcome', async () => {
    let row: Record<string, unknown> = anomaly({
      state: 'IN_REVIEW',
      stateLabel: 'In revisione',
      evidence: [
        evidence('e1', 'Foto vigna', {
          photo: photo([], true),
          positionToConfirm: true,
        }),
        evidence('e2', 'Foto da chat', { photo: photo(['NO_METADATA'], false) }),
        evidence('e3', null),
      ],
    });
    stub('ADMIN', 'COMPANY', {
      'GET /pac/campaigns': () => ok([campaign()]),
      'GET /pac/campaigns/c1': () => ok(campaign()),
      'GET /pac/campaigns/c1/checklist': () => ok(CHECKLIST),
      'GET /pac/campaigns/c1/requests': () => ok([]),
      'GET /pac/campaigns/c1/anomalies': () => ok(cases([row])),
      'POST /pac/anomaly-evidence/e2/assess': () => ok({ id: 'e2' }),
      'POST /pac/anomaly-evidence/e1/position': () => {
        row = {
          ...row,
          evidence: [
            evidence('e1', 'Foto vigna', {
              photo: photo([], true),
              position: {
                lat: 45.9502,
                lon: 13.4703,
                accuracy: 4,
                altitude: null,
                confirmedAt: '2026-12-05T11:00:00.000Z',
                confirmedBy: 'mario@azienda.it',
                version: 1,
              },
            }),
          ],
        };
        return ok({ id: 'e1' });
      },
      'POST /pac/anomaly-cases/k1/close': () => {
        row = { ...row, state: 'CLOSED', stateLabel: 'Chiusa', outcome: 'Domanda corretta' };
        return ok({ id: 'k1', state: 'CLOSED' });
      },
    });
    openAt('/campagne-pac');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Apri la campagna 2028' }));
    const list = await screen.findByRole('list', { name: 'Prove' });
    expect(within(list).getByText(/foto: foto senza metadati/)).toBeTruthy();
    expect(within(list).getByText('documento riservato')).toBeTruthy();
    // The position is never shown before it is confirmed.
    expect(within(list).queryByText(/45\.95020/)).toBeNull();

    const bare = within(list).getByText('Foto da chat').closest('li')!;
    await user.selectOptions(
      within(bare as HTMLElement).getByLabelText('Valutazione'),
      'Non sufficiente',
    );
    const save = within(bare as HTMLElement).getByRole('button', { name: 'Salva la valutazione' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await user.type(within(bare as HTMLElement).getByLabelText('Nota sulla prova'), 'senza data');
    await user.click(save);
    await waitFor(() =>
      expect(sent('POST', '/pac/anomaly-evidence/e2/assess')).toEqual({
        quality: 'INSUFFICIENT',
        note: 'senza data',
      }),
    );

    await user.click(within(list).getByRole('button', { name: 'Uso la posizione come prova' }));
    expect(
      await screen.findByText(/Posizione usata come prova: 45\.95020, 13\.47030/),
    ).toBeTruthy();

    const close = screen.getByRole('form', { name: 'Chiudi l’anomalia' });
    const button = within(close).getByRole('button', { name: 'Chiudi l’anomalia' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await user.type(within(close).getByLabelText('Esito'), 'Domanda corretta');
    await user.click(button);
    await waitFor(() =>
      expect(sent('POST', '/pac/anomaly-cases/k1/close')).toEqual({
        outcome: 'Domanda corretta',
        outcomeDocumentId: null,
      }),
    );
    expect(await screen.findByText(/Esito: Domanda corretta/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Riapri' })).toBeTruthy();
  });

  it('lets the delegate ask evidence, but never choose a person nor close', async () => {
    stub('OPERATOR', 'CAA', {
      'GET /grants/received': () =>
        ok([
          {
            id: 'g-1',
            grantor: { orgId: 'o-1', name: 'Azienda Carso (dato dimostrativo)' },
            granteeType: 'ORGANIZATION',
            operations: ['READ', 'UPDATE'],
            pac: true,
            documents: true,
            validUntil: '2027-03-01T22:59:59.000Z',
            state: 'ACTIVE',
            usable: true,
            beneficiaries: [],
          },
        ]),
      'GET /grants/g-1/pac/campaigns': () => ok([campaign()]),
      'GET /grants/g-1/pac/campaigns/c1': () => ok(campaign()),
      'GET /grants/g-1/pac/campaigns/c1/checklist': () => ok(CHECKLIST),
      'GET /grants/g-1/pac/campaigns/c1/requests': () => ok([]),
      'GET /grants/g-1/documents': () => ok({ items: [], page: 1, total: 0 }),
      'GET /grants/g-1/pac/campaigns/c1/anomalies': () =>
        ok(cases([anomaly({ assignee: null })], { people: [], can: { close: false } })),
      'POST /grants/g-1/pac/anomaly-cases/k1/evidence-requests': () => ({
        status: 201,
        body: { success: true, data: { id: 'r1' } },
      }),
    });
    openAt('/deleghe/g-1/campagne-pac?campagna=c1');
    const section = await screen.findByRole('region', { name: 'Anomalie' });
    expect(within(section).getByText(/Il caso lo chiude l’azienda/)).toBeTruthy();
    const user = userEvent.setup();
    const list = await within(section).findByRole('list', { name: 'Anomalie' });
    await user.type(within(list).getByLabelText('Chiedi una prova'), 'Una foto della vigna');
    await user.click(within(list).getByRole('button', { name: 'Invia la richiesta' }));
    await waitFor(() =>
      expect(sent('POST', '/grants/g-1/pac/anomaly-cases/k1/evidence-requests')).toEqual({
        message: 'Una foto della vigna',
      }),
    );
    expect(within(section).queryByRole('form', { name: 'Chiudi l’anomalia' })).toBeNull();
    await user.click(within(section).getByRole('button', { name: 'Nuova anomalia' }));
    expect(within(section).queryByLabelText('Chi la segue')).toBeNull();
  });
});

describe('the texts of the anomalies', () => {
  it('tells the open and overdue cases, and the history', () => {
    expect(describePacCheck({ code: 'ANOMALY_OPEN', count: 2, overdue: 0 })).toBe(
      '2 anomalie sono ancora aperte',
    );
    expect(describePacCheck({ code: 'ANOMALY_OPEN', count: 3, overdue: 2 })).toBe(
      '3 anomalie sono ancora aperte (2 scadute)',
    );
    const at = '2026-12-05T10:00:00.000Z';
    const base = { from: null, note: null, by: null, byDelegation: false, at };
    expect(describeCaseEvent({ ...base, kind: 'DEADLINE', to: '2026-12-20', note: 'PEC' })).toBe(
      'Scadenza 20/12/2026: PEC',
    );
    expect(describeCaseEvent({ ...base, kind: 'STATE', from: 'OPEN', to: 'IN_REVIEW' })).toBe(
      'Stato da «Aperta» a «In revisione»',
    );
    expect(
      describeCaseEvent({ ...base, kind: 'ASSESSED', to: 'INSUFFICIENT', note: 'sfocata' }),
    ).toBe('Prova valutata «Non sufficiente»: sfocata');
  });
});
