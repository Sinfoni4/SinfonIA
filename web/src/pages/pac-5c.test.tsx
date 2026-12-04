/**
 * Fase 5C: the checklist «Adempimenti» of a CAP campaign against a simulated API (why a rule
 * applies, the deadline, an evidence from the archive, the decision on «da verificare» with its
 * reason, a change of the rule to look at) and the deadline of a version in the console.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { describeChecklistEvent, type ChecklistEvent } from '../api/pac';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const RULE = 'b0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const CAMPAIGN = {
  id: 'c1',
  year: 2027,
  state: 'COLLECTING',
  stateLabel: 'Raccolta dati',
  payingAgency: 'AGEA',
  interventions: 0,
  area: 0,
  deliveredAt: null,
  notes: null,
  editable: true,
  next: [],
  delivery: null,
  lines: [],
  checks: [],
  events: [],
  practices: [],
};

const ITEM = {
  ruleVersion: 2,
  summary: null,
  sources: [{ url: null, reference: 'DM 12/2026 (dato dimostrativo)', publishedOn: null }],
  certainty: 'CONFIRMED',
  certaintyLabel: 'Confermata',
  missing: [],
  decision: null,
  status: 'TO_DO',
  statusLabel: 'Da fare',
  statusReason: null,
  statusBy: null,
  statusAt: null,
  evidence: [],
  change: null,
  removed: false,
  scope: 'APPLICATION',
  scopeLabel: 'Adempimento della domanda',
  reference: null,
  questions: [],
};

const CHECKLIST = {
  campaignId: 'c1',
  year: 2027,
  frozen: false,
  editable: true,
  evaluatedOn: '2026-12-04',
  counts: { applies: 1, toVerify: 1, notApplicable: 1, open: 2 },
  blocking: [],
  items: [
    {
      ...ITEM,
      id: 'i1',
      ruleCode: 'ECO-VIGNE',
      title: 'Vigneti del Friuli',
      outcome: 'APPLIES',
      outcomeLabel: 'Si applica',
      effective: 'APPLIES',
      effectiveLabel: 'Si applica',
      reasons: [{ text: 'Territorio: Friuli Venezia Giulia', value: true }],
      deadline: {
        text: 'Presentazione della domanda: 15 maggio dell’anno della campagna',
        date: '2027-05-15',
        certainty: 'CONFIRMED',
      },
      evidence: [
        {
          label: 'Fascicolo aziendale',
          critical: false,
          required: true,
          state: 'MISSING',
          documents: [],
        },
      ],
      change: { kind: 'RULE', at: '2026-12-04T08:00:00.000Z' },
    },
    {
      ...ITEM,
      id: 'i2',
      ruleCode: 'SOPRA-10HA',
      title: 'Aziende sopra i 10 ettari',
      certainty: 'PROBABLE',
      certaintyLabel: 'Probabile',
      outcome: 'TO_VERIFY',
      outcomeLabel: 'Da verificare',
      effective: 'TO_VERIFY',
      effectiveLabel: 'Da verificare',
      reasons: [{ text: 'Superficie degli appezzamenti in uso almeno 10', value: null }],
      missing: ['Superficie degli appezzamenti in uso'],
      deadline: null,
    },
    {
      ...ITEM,
      id: 'i3',
      ruleCode: 'SOLO-VENETO',
      title: 'Solo Veneto',
      outcome: 'NOT_APPLICABLE',
      outcomeLabel: 'Non si applica',
      effective: 'NOT_APPLICABLE',
      effectiveLabel: 'Non si applica',
      reasons: [{ text: 'Territorio: Veneto', value: false }],
      deadline: null,
    },
  ],
  events: [
    {
      id: 'e1',
      kind: 'CHANGED',
      ruleCode: 'ECO-VIGNE',
      ruleVersion: 2,
      fromValue: 'APPLIES',
      toValue: 'APPLIES',
      reason: 'Nuova versione della regola',
      changedBy: null,
      byDelegation: false,
      createdAt: '2026-12-04T08:00:00.000Z',
    },
  ],
};

let calls: Call[];

function feature(id: string, label: string) {
  return { id, label, description: '', ready: true, dashboard: true, miniApp: true };
}

function stub(
  base: Record<string, (c: Call) => Answer>,
  routes: Record<string, (c: Call) => Answer>,
) {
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
      const key = `${call.method} ${call.path}`;
      const answer = (routes[key] ?? base[key])?.(call) ?? {
        status: 404,
        body: { success: false, error: { code: 'NOT_FOUND', message: 'x' } },
      };
      return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
    }),
  );
}

function companyApi(role: 'ADMIN' | 'MEMBER', routes: Record<string, (c: Call) => Answer> = {}) {
  stub(
    {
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
      'GET /pac/interventions': () => ok([]),
      'GET /documents': () =>
        ok({ items: [{ id: 'd1', title: 'Fascicolo 2027' }], page: 1, total: 1 }),
      'POST /pac/checklist-items/i1/evidence': () => ({
        status: 201,
        body: { success: true, data: { id: 'x1' } },
      }),
      'POST /pac/checklist-items/i1/seen': () => ok({ id: 'i1' }),
      'POST /pac/checklist-items/i1/status': () => ok({ id: 'i1' }),
      'POST /pac/checklist-items/i2/decision': () => ok({ id: 'i2' }),
    },
    routes,
  );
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
  await user.click(await screen.findByRole('button', { name: 'Apri la campagna 2027' }));
  const section = await screen.findByRole('region', { name: 'Adempimenti' });
  await within(section).findByText(/ECO-VIGNE · Vigneti del Friuli/);
  return { user, section };
}

beforeEach(() => vi.unstubAllGlobals());

describe('checklist of a CAP campaign (Fase 5C)', () => {
  it('writes the history of the checklist in Italian', () => {
    const e = (over: Partial<ChecklistEvent>): ChecklistEvent => ({
      id: 'e',
      kind: 'ADDED',
      ruleCode: 'ECO-VIGNE',
      ruleVersion: 1,
      fromValue: null,
      toValue: 'TO_VERIFY',
      reason: null,
      changedBy: null,
      byDelegation: false,
      createdAt: '2026-12-04T08:00:00.000Z',
      ...over,
    });
    expect(describeChecklistEvent(e({}))).toBe(
      'ECO-VIGNE v1 entra nella checklist (Da verificare)',
    );
    expect(
      describeChecklistEvent(
        e({ kind: 'DECIDED', toValue: 'NOT_APPLICABLE', reason: 'Fascicolo: 4 ettari' }),
      ),
    ).toBe('ECO-VIGNE v1: decisione «Non si applica»: Fascicolo: 4 ettari');
    expect(describeChecklistEvent(e({ kind: 'NOTIFIED', ruleCode: null }))).toBe(
      'Avvisati gli amministratori del cambio delle regole',
    );
  });

  it('says why, with the deadline, and links an evidence from the archive', async () => {
    companyApi('ADMIN');
    const { user, section } = await openCampaign();
    expect(
      within(section).getByText(/1 si applica, 1 da verificare, 1 non si applica/),
    ).toBeTruthy();
    const vine = within(section).getByRole('article', { name: /ECO-VIGNE/ });
    expect(within(vine).getByText(/La regola è cambiata/)).toBeTruthy();
    expect(within(vine).getByText(/15 maggio dell’anno della campagna/)).toBeTruthy();
    expect(within(vine).getByText(/DM 12\/2026/)).toBeTruthy();
    // What does not apply stays folded.
    expect(within(section).getByText('Non si applicano (1)')).toBeTruthy();

    await user.selectOptions(within(vine).getByLabelText('Evidenza'), 'Fascicolo aziendale');
    await user.selectOptions(
      within(vine).getByLabelText('Documento dell’archivio'),
      await within(vine).findByRole('option', { name: 'Fascicolo 2027' }),
    );
    await user.click(within(vine).getByRole('button', { name: 'Collega' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/pac/checklist-items/i1/evidence',
        body: { evidence: 'Fascicolo aziendale', documentId: 'd1' },
      }),
    );
    await user.click(within(vine).getByRole('button', { name: 'Ho visto' }));
    await user.click(within(vine).getByRole('button', { name: 'Segna come fatto' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/pac/checklist-items/i1/status',
        body: { status: 'DONE' },
      }),
    );
    expect(calls.some((c) => c.path === '/pac/checklist-items/i1/seen')).toBe(true);
  });

  it('closes «da verificare» only with a reason', async () => {
    companyApi('ADMIN');
    const { user, section } = await openCampaign();
    const land = within(section).getByRole('article', { name: /SOPRA-10HA/ });
    const save = within(land).getByRole<HTMLButtonElement>('button', {
      name: 'Salva la decisione',
    });
    expect(save.disabled).toBe(true);
    await user.selectOptions(
      within(land).getByLabelText('Decisione dopo la verifica'),
      'NOT_APPLICABLE',
    );
    expect(save.disabled).toBe(true);
    await user.type(within(land).getByLabelText('Motivo (obbligatorio)'), 'Fascicolo: 4 ettari');
    await user.click(save);
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/pac/checklist-items/i2/decision',
        body: { decision: 'NOT_APPLICABLE', reason: 'Fascicolo: 4 ettari' },
      }),
    );
  });

  it('lets a member read the checklist without working on it', async () => {
    companyApi('MEMBER');
    const { section } = await openCampaign();
    expect(within(section).queryByRole('button', { name: 'Segna come fatto' })).toBeNull();
    expect(within(section).queryByRole('button', { name: 'Ho visto' })).toBeNull();
    expect(within(section).queryByLabelText('Decisione dopo la verifica')).toBeNull();
  });

  it('says that a delivered campaign keeps its checklist', async () => {
    companyApi('ADMIN', {
      'GET /pac/campaigns/c1/checklist': () => ok({ ...CHECKLIST, frozen: true, editable: false }),
    });
    const { section } = await openCampaign();
    expect(within(section).getByText(/la checklist resta com’era allora/)).toBeTruthy();
    expect(within(section).queryByRole('button', { name: 'Collega' })).toBeNull();
  });
});

describe('CAP deadlines in «Scadenze» (Fase 5C)', () => {
  it('leaves how sure they are to the rule, except «informativa»', async () => {
    companyApi('ADMIN', {
      'GET /compliance/deadlines': () =>
        ok([
          {
            id: 'k1',
            shortId: 'K1',
            category: 'PAC',
            title: 'PAC 2027 – Presentazione della domanda (SOPRA-10HA)',
            dueDate: '2027-06-30',
            daysLeft: 208,
            status: 'OPEN',
            certainty: 'TO_VERIFY',
            verifiedAt: null,
            userId: null,
            notes: null,
            closedAt: null,
            createdAt: '2026-12-04T08:00:00.000Z',
            source: { kind: 'pac', id: 'i2' },
          },
        ]),
      'GET /notifications/log': () => ok([]),
    });
    openAt('/scadenze');
    const title = 'PAC 2027 – Presentazione della domanda (SOPRA-10HA)';
    const select = await screen.findByLabelText<HTMLSelectElement>(`Affidabilità di ${title}`);
    expect([...select.options].map((o) => o.value)).toEqual(['TO_VERIFY', 'INFORMATIONAL']);
    expect(screen.queryByRole('button', { name: `Conferma ${title}` })).toBeNull();
    expect(screen.getByText('Da una regola PAC della campagna')).toBeTruthy();
  });
});

describe('deadline of a CAP rule in the console (Fase 5C)', () => {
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
    deadline: null,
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

  it('saves the day of the year of the deadline with the draft', async () => {
    stub(
      {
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
            facts: [],
            ops: { number: [], choice: [], list: [], boolean: [] },
            regions: [],
          }),
        'GET /platform/pac-rule-cases': () => ok([]),
        [`GET /platform/pac-rules/${RULE}`]: () =>
          ok({ id: RULE, code: 'ECO4-VIGNE', versions: [VERSION], events: [] }),
        'GET /platform/pac-rule-versions/v1/simulation': () =>
          ok({
            onDate: '2027-03-01',
            version: { id: 'v1', version: 1 },
            published: null,
            cases: [],
          }),
        'PATCH /platform/pac-rule-versions/v1': () => ok({ id: 'v1' }),
      },
      {},
    );
    openAt(`/piattaforma/regole-pac/${RULE}`, 'platform');
    const user = userEvent.setup();
    // Day and month appear once the deadline has a name.
    expect(screen.queryByLabelText('Giorno')).toBeNull();
    await user.type(await screen.findByLabelText('Nome della scadenza'), 'Domanda unica');
    await user.type(screen.getByLabelText('Giorno'), '15');
    await user.selectOptions(screen.getByLabelText('Mese'), '5');
    await user.selectOptions(screen.getByLabelText('Anno'), '-1');
    await user.click(screen.getByRole('button', { name: 'Salva la bozza' }));
    await waitFor(() => {
      const patch = calls.find((c) => c.method === 'PATCH');
      expect(patch?.body).toMatchObject({
        deadline: { label: 'Domanda unica', day: 15, month: 5, yearShift: -1 },
      });
    });
  });
});
