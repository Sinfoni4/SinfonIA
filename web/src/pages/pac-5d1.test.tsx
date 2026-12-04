/**
 * Fase 5D-1: the «Adempimenti» of a CAP campaign grouped by what the rule is about, the questions
 * the company answers (a «solo se» question appears with its answer), the critical evidence and
 * what keeps the campaign from «pronta»; in the console, scope, questions and critical evidence of
 * a draft.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../api/client';
import {
  describeChecklistEvent,
  describePacError,
  shownQuestionIds,
  type PacQuestion,
} from '../api/pac';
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
  state: 'CHECKING',
  stateLabel: 'In verifica',
  payingAgency: 'AGEA',
  interventions: 1,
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

const QUESTIONS: PacQuestion[] = [
  {
    id: 'q1',
    text: 'L’interfila è inerbita?',
    type: 'boolean',
    unit: null,
    options: [],
    showIf: null,
  },
  {
    id: 'q2',
    text: 'Per quanti mesi?',
    type: 'number',
    unit: 'mesi',
    options: [],
    showIf: { question: 'q1', equals: true },
  },
];

const ITEM = {
  ruleVersion: 1,
  summary: null,
  sources: [],
  certainty: 'CONFIRMED',
  certaintyLabel: 'Confermata',
  missing: [],
  decision: null,
  status: 'TO_DO',
  statusLabel: 'Da fare',
  statusReason: null,
  statusBy: null,
  statusAt: null,
  deadline: null,
  change: null,
  removed: false,
  reasons: [],
};

const CHECKLIST = {
  campaignId: 'c1',
  year: 2028,
  frozen: false,
  editable: true,
  evaluatedOn: '2026-12-04',
  counts: { applies: 1, toVerify: 1, notApplicable: 0, open: 2 },
  blocking: [
    {
      itemId: 'i1',
      ruleCode: 'ECO-INERBIMENTO',
      title: 'Inerbimento dell’interfila',
      evidence: ['Registro dell’inerbimento'],
    },
  ],
  items: [
    {
      ...ITEM,
      id: 'i1',
      ruleCode: 'ECO-INERBIMENTO',
      title: 'Inerbimento dell’interfila',
      scope: 'ECOSCHEME',
      scopeLabel: 'Ecoschema',
      reference: 'ECO-2',
      outcome: 'TO_VERIFY',
      outcomeLabel: 'Da verificare',
      effective: 'TO_VERIFY',
      effectiveLabel: 'Da verificare',
      missing: ['Risposta a «L’interfila è inerbita?»'],
      questions: QUESTIONS.map((q) => ({ ...q, shown: !q.showIf, answer: null, answerText: null })),
      evidence: [
        {
          label: 'Registro dell’inerbimento',
          critical: true,
          required: true,
          state: 'MISSING',
          documents: [],
        },
      ],
    },
    {
      ...ITEM,
      id: 'i2',
      ruleCode: 'HACCP',
      title: 'Manuale di autocontrollo',
      scope: 'OTHER_OBLIGATION',
      scopeLabel: 'Altro obbligo (non PAC)',
      reference: null,
      outcome: 'APPLIES',
      outcomeLabel: 'Si applica',
      effective: 'APPLIES',
      effectiveLabel: 'Si applica',
      questions: [],
      evidence: [],
    },
  ],
  events: [],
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
    'GET /pac/interventions': () => ok([]),
    'GET /documents': () => ok({ items: [], page: 1, total: 0 }),
    'POST /pac/checklist-items/i1/answers': () => ok({ id: 'i1' }),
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
    name: /ECO-INERBIMENTO · Inerbimento dell’interfila/,
  });
  return { user, section };
}

beforeEach(() => vi.unstubAllGlobals());

describe('conditionality and eco-schemes in the checklist (Fase 5D-1)', () => {
  it('asks a «solo se» question only with the answer it depends on', () => {
    expect([...shownQuestionIds(QUESTIONS, {})]).toEqual(['q1']);
    expect([...shownQuestionIds(QUESTIONS, { q1: false })]).toEqual(['q1']);
    expect([...shownQuestionIds(QUESTIONS, { q1: true })]).toEqual(['q1', 'q2']);
  });

  it('shows why the server refuses a step of a campaign, in its own words', () => {
    const blocked = new ApiError(409, 'PAC_CRITICAL_EVIDENCE', 'Mancano evidenze critiche: ECO-2');
    expect(describePacError(blocked)).toBe('Mancano evidenze critiche: ECO-2');
    expect(describePacError(new ApiError(409, 'CONFLICT', 'conflict'))).toBe(
      'Operazione non consentita nello stato attuale.',
    );
  });

  it('writes an answer in the history in Italian', () => {
    expect(
      describeChecklistEvent({
        id: 'e',
        kind: 'ANSWERED',
        ruleCode: 'ECO-INERBIMENTO',
        ruleVersion: 1,
        fromValue: 'no',
        toValue: 'sì',
        reason: 'L’interfila è inerbita?',
        changedBy: null,
        byDelegation: false,
        createdAt: '2026-12-04T08:00:00.000Z',
      }),
    ).toBe('ECO-INERBIMENTO v1: risposta a «L’interfila è inerbita?» «sì» (prima «no»)');
  });

  it('groups by scope, says what blocks «pronta», and saves the answers', async () => {
    companyApi('ADMIN');
    const { user, section } = await openCampaign();
    expect(within(section).getByRole('heading', { name: 'Ecoschema' })).toBeTruthy();
    const other = within(section).getByRole('region', { name: 'Altro obbligo (non PAC)' });
    expect(within(other).getByText(/Non sono requisiti della PAC/)).toBeTruthy();
    const note = within(section).getByRole('note', { name: 'Cosa blocca «pronta»' });
    expect(within(note).getByText(/ECO-INERBIMENTO · Inerbimento dell’interfila/)).toBeTruthy();
    expect(within(section).getByText('critica')).toBeTruthy();
    expect(within(section).getByText(/\(ECO-2\)/)).toBeTruthy();

    const form = within(section).getByRole('form', { name: 'Domande di ECO-INERBIMENTO' });
    expect(within(form).queryByLabelText(/Per quanti mesi/)).toBeNull();
    await user.selectOptions(within(form).getByLabelText('L’interfila è inerbita?'), 'true');
    await user.type(within(form).getByLabelText('Per quanti mesi? (mesi)'), '8,5');
    await user.click(within(form).getByRole('button', { name: 'Salva le risposte' }));
    await waitFor(() => {
      const post = calls.find((c) => c.path === '/pac/checklist-items/i1/answers');
      expect(post?.body).toEqual({ answers: { q1: true, q2: 8.5 } });
    });
  });

  it('shows the answers to a member, without a form', async () => {
    companyApi('MEMBER');
    const { section } = await openCampaign();
    expect(within(section).queryByRole('form', { name: /Domande di/ })).toBeNull();
    expect(within(section).getByText(/senza risposta/)).toBeTruthy();
  });
});

describe('scope, questions and critical evidence of a rule in the console (Fase 5D-1)', () => {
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

  it('saves scope, reference, a question with «solo se» and the critical evidence', async () => {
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
    await user.selectOptions(await screen.findByLabelText('Ambito'), 'ECOSCHEME');
    await user.type(screen.getByLabelText(/Riferimento breve/), 'ECO-2');
    await user.click(screen.getByRole('button', { name: 'Aggiungi una domanda' }));
    await user.type(screen.getByLabelText('Domanda q1'), 'L’interfila è inerbita?');
    await user.click(screen.getByRole('button', { name: 'Aggiungi una domanda' }));
    await user.type(screen.getByLabelText('Domanda q2'), 'Per quanti mesi?');
    await user.selectOptions(screen.getAllByLabelText('Tipo di risposta')[1], 'number');
    await user.type(screen.getByLabelText('Unità (facoltativa)'), 'mesi');
    await user.selectOptions(screen.getByLabelText('Solo se'), 'q1');
    await user.selectOptions(screen.getByLabelText('ha la risposta'), 'true');
    await user.click(screen.getByRole('checkbox', { name: 'Registro dell’inerbimento' }));
    // The answers can be used in the conditions.
    await user.click(screen.getAllByRole('button', { name: /Aggiungi una condizione/ })[0]);
    expect(
      screen.getAllByRole('option', { name: 'Risposta a «L’interfila è inerbita?»' }).length,
    ).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Salva la bozza' }));
    await waitFor(() => {
      const patch = calls.find((c) => c.method === 'PATCH');
      expect(patch?.body).toMatchObject({
        scope: 'ECOSCHEME',
        reference: 'ECO-2',
        criticalEvidence: ['Registro dell’inerbimento'],
        questions: [
          { id: 'q1', text: 'L’interfila è inerbita?', type: 'boolean', unit: null, showIf: null },
          {
            id: 'q2',
            text: 'Per quanti mesi?',
            type: 'number',
            unit: 'mesi',
            showIf: { question: 'q1', equals: true },
          },
        ],
      });
    });
  });
});
