/**
 * Fase 5D-2A: the verifications of an item of a CAP checklist (with the periodic one, internal and
 * never of law), the controls of the paying agency, the non-conformities with their corrective
 * actions, and in the console the periodic verification a rule asks for.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { describeChecklistEvent, type PacControls } from '../api/pac';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const RULE = 'b0000000-0000-4000-8000-000000000002';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const CAMPAIGN = {
  id: 'c1',
  year: 2028,
  state: 'DELIVERED',
  stateLabel: 'Consegnata',
  payingAgency: 'AGEA',
  interventions: 1,
  area: 0,
  deliveredAt: '2028-05-10',
  notes: null,
  editable: false,
  next: [],
  delivery: null,
  lines: [],
  checks: [],
  events: [],
  practices: [],
};

const CHECKLIST = {
  campaignId: 'c1',
  year: 2028,
  state: 'DELIVERED',
  frozen: true,
  editable: false,
  evaluatedOn: '2026-12-04',
  counts: { applies: 1, toVerify: 0, notApplicable: 0, open: 1 },
  blocking: [],
  items: [
    {
      id: 'i1',
      ruleCode: 'CGO-NITRATI',
      title: 'Registro delle concimazioni',
      ruleVersion: 1,
      summary: null,
      sources: [],
      scope: 'CONDITIONALITY',
      scopeLabel: 'Condizionalità',
      reference: 'CGO-2',
      outcome: 'APPLIES',
      outcomeLabel: 'Si applica',
      effective: 'APPLIES',
      effectiveLabel: 'Si applica',
      certainty: 'CONFIRMED',
      certaintyLabel: 'Confermata',
      missing: [],
      reasons: [],
      questions: [],
      decision: null,
      status: 'TO_DO',
      statusLabel: 'Da fare',
      statusReason: null,
      statusBy: null,
      statusAt: null,
      deadline: null,
      review: {
        everyMonths: 3,
        last: { date: '2026-10-01', outcome: 'NO_FINDINGS' },
        next: '2027-01-01',
      },
      evidence: [],
      change: null,
      removed: false,
    },
  ],
  events: [],
};

const CONTROLS: PacControls = {
  campaignId: 'c1',
  state: 'DELIVERED',
  stateLabel: 'Consegnata',
  canCheck: true,
  checks: [
    {
      id: 'k1',
      itemId: 'i1',
      ruleCode: 'CGO-NITRATI',
      checkedOn: '2026-10-01',
      outcome: 'NO_FINDINGS',
      outcomeLabel: 'Senza rilievi',
      notes: 'Registro aggiornato',
      by: 'mario@azienda.it',
      byDelegation: false,
      createdAt: '2026-10-01T09:00:00.000Z',
      cancelled: null,
      documents: [],
      nonconformityId: null,
    },
  ],
  inspections: [
    {
      id: 'x1',
      inspectedOn: '2026-11-20',
      body: 'AGEA',
      kind: 'ON_SITE',
      kindLabel: 'In azienda',
      outcome: 'FINDINGS',
      outcomeLabel: 'Con rilievi',
      notes: null,
      items: [{ id: 'i1', ruleCode: 'CGO-NITRATI', title: 'Registro delle concimazioni' }],
      documents: [],
      createdBy: 'mario@azienda.it',
    },
  ],
  nonconformities: [
    {
      id: 'n1',
      itemId: 'i1',
      ruleCode: 'CGO-NITRATI',
      source: 'INSPECTION',
      sourceLabel: 'Da un controllo',
      checkId: null,
      inspectionId: 'x1',
      description: 'Concimazioni di ottobre non registrate',
      state: 'IN_PROGRESS',
      stateLabel: 'Azione in corso',
      openedBy: 'mario@azienda.it',
      openedAt: '2026-11-20T10:00:00.000Z',
      resolved: null,
      closedReason: null,
      actions: [
        {
          id: 'a1',
          description: 'Registrare le concimazioni di ottobre',
          responsible: { userId: null, label: 'Luigi (contoterzista)' },
          dueDate: '2026-11-30',
          status: 'TO_DO',
          statusLabel: 'Da fare',
          late: true,
          doneOn: null,
          doneBy: null,
          doneNote: null,
          documents: [],
        },
      ],
    },
    {
      id: 'n2',
      itemId: null,
      ruleCode: null,
      source: 'MANUAL',
      sourceLabel: 'Aperta a mano',
      checkId: null,
      inspectionId: null,
      description: 'Cartellonistica mancante',
      state: 'RESOLVED',
      stateLabel: 'Risolta',
      openedBy: 'mario@azienda.it',
      openedAt: '2026-11-01T10:00:00.000Z',
      resolved: {
        by: 'mario@azienda.it',
        at: '2026-11-15T10:00:00.000Z',
        note: 'Cartelli messi',
        selfVerified: true,
      },
      closedReason: null,
      actions: [],
    },
  ],
  people: [{ id: 'u-1', label: 'mario@azienda.it' }],
};

let calls: Call[];

function feature(id: string, label: string) {
  return { id, label, description: '', ready: true, dashboard: true, miniApp: true };
}

function stub(routes: Record<string, (c: Call) => Answer>) {
  calls = [];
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
      const answer = routes[`${call.method} ${call.path}`]?.(call) ?? {
        status: 404,
        body: { success: false, error: { code: 'NOT_FOUND', message: 'x' } },
      };
      return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
    }),
  );
}

function companyApi(role: 'ADMIN' | 'MEMBER') {
  stub({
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
    'GET /pac/campaigns': () => ok([CAMPAIGN]),
    'GET /pac/campaigns/c1': () => ok(CAMPAIGN),
    'GET /pac/campaigns/c1/checklist': () => ok(CHECKLIST),
    'GET /pac/campaigns/c1/controls': () => ok(CONTROLS),
    'GET /pac/interventions': () => ok([]),
    'GET /documents': () => ok({ items: [], page: 1, total: 0 }),
    'POST /pac/checklist-items/i1/checks': () => ok({ id: 'k2' }),
    'POST /pac/nonconformities/n1/actions': () => ok({ id: 'a2' }),
    'POST /pac/corrective-actions/a1/done': () => ok({ id: 'a1' }),
  });
}

function openAt(path: string, organization = ORG) {
  localStorage.clear();
  localStorage.setItem('sinfonia.lastOrganization', organization);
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

async function openCampaign() {
  openAt('/campagne-pac');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Apri la campagna 2028' }));
  const section = await screen.findByRole('region', { name: 'Adempimenti' });
  await within(section).findByRole('heading', {
    name: /CGO-NITRATI · Registro delle concimazioni/,
  });
  const controls = await screen.findByRole('region', { name: 'Controlli e non conformità' });
  await within(controls).findByText(/Concimazioni di ottobre non registrate/);
  return { user, section, controls };
}

beforeEach(() => vi.unstubAllGlobals());

describe('verifications, controls and non-conformities of a campaign (Fase 5D-2A)', () => {
  it('writes the new steps of the history in Italian', () => {
    const event = {
      id: 'e',
      ruleCode: 'CGO-NITRATI',
      ruleVersion: 1,
      fromValue: null,
      byDelegation: false,
      changedBy: null,
      createdAt: '2026-12-04T08:00:00.000Z',
    };
    expect(
      describeChecklistEvent({
        ...event,
        kind: 'CHECKED',
        toValue: 'NON_CONFORMITY',
        reason: '2026-12-01',
      }),
    ).toBe('CGO-NITRATI v1: verifica del 01/12/2026, «Non conformità»');
    expect(
      describeChecklistEvent({
        ...event,
        kind: 'ACTION_DONE',
        toValue: '2026-12-03',
        reason: 'Registro aggiornato',
      }),
    ).toBe('CGO-NITRATI v1: azione correttiva fatta il 03/12/2026: Registro aggiornato');
  });

  it('says the periodic verification is internal and records one after the delivery', async () => {
    companyApi('ADMIN');
    const { user, section } = await openCampaign();
    expect(within(section).getByText(/periodica ogni 3 mesi/)).toBeTruthy();
    expect(within(section).getByText(/non è una scadenza di legge/)).toBeTruthy();
    expect(within(section).getByText('01/01/2027')).toBeTruthy();
    await user.click(within(section).getByRole('button', { name: 'Registra una verifica' }));
    const form = within(section).getByRole('form', { name: 'Verifica di CGO-NITRATI' });
    const save = within(form).getByRole('button', { name: 'Salva la verifica' });
    await user.selectOptions(within(form).getByLabelText('Esito'), 'NON_CONFORMITY');
    // A non-conformity needs to say what is wrong.
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(within(form).getByText(/si apre una non conformità/)).toBeTruthy();
    await user.type(
      within(form).getByLabelText('Cosa non è in regola (obbligatorio)'),
      'Manca novembre',
    );
    await user.click(save);
    await waitFor(() => {
      const post = calls.find((c) => c.path === '/pac/checklist-items/i1/checks');
      expect(post?.body).toMatchObject({
        outcome: 'NON_CONFORMITY',
        notes: 'Manca novembre',
        documentIds: [],
      });
    });
  });

  it('shows the controls and the non-conformities, a late action and a self-verification', async () => {
    companyApi('ADMIN');
    const { user, controls } = await openCampaign();
    expect(within(controls).getByRole('heading', { name: /AGEA · In azienda/ })).toBeTruthy();
    expect(within(controls).getByText('Voci controllate: CGO-NITRATI')).toBeTruthy();
    expect(within(controls).getByText('in ritardo')).toBeTruthy();
    expect(within(controls).getByText('autoverifica')).toBeTruthy();

    const work = within(controls).getByRole('group', {
      name: 'Lavoro sulla non conformità Concimazioni di ottobre non registrate',
    });
    // Not resolved while an action is still to do.
    expect(within(work).getByRole<HTMLButtonElement>('button', { name: 'Risolvi…' }).disabled).toBe(
      true,
    );
    await user.click(within(work).getByRole('button', { name: 'Aggiungi un’azione correttiva' }));
    const form = within(controls).getByRole('form', { name: 'Nuova azione correttiva' });
    await user.type(within(form).getByLabelText('Che cosa va fatto'), 'Formare il contoterzista');
    await user.selectOptions(within(form).getByLabelText('Responsabile'), 'u-1');
    await user.type(within(form).getByLabelText('Entro quando'), '2026-12-20');
    await user.click(within(form).getByRole('button', { name: 'Aggiungi l’azione' }));
    await waitFor(() => {
      const post = calls.find((c) => c.path === '/pac/nonconformities/n1/actions');
      expect(post?.body).toEqual({
        description: 'Formare il contoterzista',
        dueDate: '2026-12-20',
        responsibleUserId: 'u-1',
      });
    });

    await user.click(within(controls).getByRole('button', { name: 'Segna come fatta…' }));
    const done = within(controls).getByRole('form', {
      name: 'Azione fatta: Registrare le concimazioni di ottobre',
    });
    await user.click(within(done).getByRole('button', { name: 'Segna come fatta' }));
    await waitFor(() => {
      expect(calls.some((c) => c.path === '/pac/corrective-actions/a1/done')).toBe(true);
    });
  });

  it('shows the records to a member, without buttons to change them', async () => {
    companyApi('MEMBER');
    const { section, controls } = await openCampaign();
    expect(within(section).getByText(/periodica ogni 3 mesi/)).toBeTruthy();
    expect(within(section).queryByRole('button', { name: 'Registra una verifica' })).toBeNull();
    expect(within(controls).queryByRole('button', { name: 'Registra un controllo' })).toBeNull();
    expect(
      within(controls).queryByRole('group', { name: /Lavoro sulla non conformità/ }),
    ).toBeNull();
  });
});

describe('the periodic verification of a rule in the console (Fase 5D-2A)', () => {
  const VERSION = {
    id: 'v1',
    ruleId: RULE,
    version: 1,
    state: 'DRAFT',
    stateLabel: 'Bozza',
    title: 'Inerbimento',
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
    evidence: ['Registro dell’inerbimento', 'Foto'],
    criticalEvidence: [],
    scope: 'APPLICATION',
    scopeLabel: 'Adempimento della domanda',
    reference: null,
    questions: [],
    deadline: null,
    certainty: 'TO_VERIFY',
    reviewedOn: null,
    copiedFrom: null,
    createdBy: 'gestore@sinfonia.it',
    publishedBy: null,
    publishedAt: null,
    updatedAt: '2026-12-04T10:00:00.000Z',
    next: [{ state: 'IN_REVIEW', label: 'In revisione', reason: false, allowed: true }],
    editable: true,
  };

  it('saves how often the company verifies itself', async () => {
    stub({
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
      'GET /platform/pac-rules/facts': () =>
        ok({
          facts: [
            {
              id: 'campaign.year',
              label: 'Anno della campagna',
              group: 'Campagna PAC',
              type: 'number',
            },
          ],
          ops: { number: ['eq'], choice: ['eq'], list: ['has'], boolean: ['is'] },
          regions: [],
        }),
      'GET /platform/pac-rule-cases': () => ok([]),
      [`GET /platform/pac-rules/${RULE}`]: () =>
        ok({ id: RULE, code: 'ECO-INERBIMENTO', versions: [VERSION], events: [] }),
      'GET /platform/pac-rule-versions/v1/simulation': () =>
        ok({ onDate: '2027-03-01', version: { id: 'v1', version: 1 }, published: null, cases: [] }),
      'PATCH /platform/pac-rule-versions/v1': () => ok({ id: 'v1' }),
    });
    openAt(`/piattaforma/regole-pac/${RULE}`, 'platform');
    const user = userEvent.setup();
    await user.selectOptions(
      await screen.findByLabelText('Verifica periodica dell’azienda (facoltativa)'),
      '6',
    );
    await user.click(screen.getByRole('button', { name: 'Salva la bozza' }));
    await waitFor(() => {
      const patch = calls.find((c) => c.method === 'PATCH');
      expect(patch?.body).toMatchObject({ reviewEveryMonths: 6 });
    });
  });
});
