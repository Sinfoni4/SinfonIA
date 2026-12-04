/**
 * Fase 5D-2B: the dossier of a CAP campaign: download the PDF, see the dossiers made with their
 * SHA-256, check whether a file is one of them; the history says when one was made.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type PacControls } from '../api/pac';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown; file?: { name: string; bytes: string } };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });
const SHA = 'c3'.repeat(32);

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
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : init.body,
      };
      calls.push(call);
      const answer = routes[`${call.method} ${call.path}`]?.(call) ?? {
        status: 404,
        body: { success: false, error: { code: 'NOT_FOUND', message: 'x' } },
      };
      if (answer.file) {
        return Promise.resolve(
          new Response(answer.file.bytes, {
            status: 200,
            headers: {
              'content-type': 'application/pdf',
              'content-disposition': `attachment; filename="${answer.file.name}"`,
            },
          }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
    }),
  );
}

function companyApi(dossier: () => Answer) {
  let made = false;
  stub({
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'mario@azienda.it',
        organizations: [{ orgId: ORG, name: 'Azienda', role: 'MEMBER', type: 'COMPANY' }],
        current: {
          orgId: ORG,
          role: 'MEMBER',
          sectorFeatures: [feature('land', 'Terreni'), feature('pac_campaign', 'Campagne PAC')],
        },
      }),
    'GET /pac/campaigns': () => ok([CAMPAIGN]),
    'GET /pac/campaigns/c1': () => ok(CAMPAIGN),
    'GET /pac/campaigns/c1/checklist': () => ok(CHECKLIST),
    'GET /pac/campaigns/c1/controls': () => ok(CONTROLS),
    'GET /pac/interventions': () => ok([]),
    'GET /documents': () => ok({ items: [], page: 1, total: 0 }),
    'GET /pac/campaigns/c1/dossiers': () =>
      ok(
        made
          ? [
              {
                id: 'd1',
                fileName: 'dossier-pac-2028-azienda-2026-12-04.pdf',
                sha256: SHA,
                rows: 12,
                createdAt: '2026-12-04T11:00:00.000Z',
                by: 'mario@azienda.it',
              },
            ]
          : [],
      ),
    'GET /pac/campaigns/c1/dossier': () => {
      const answer = dossier();
      if (answer.file) made = true;
      return answer;
    },
    'POST /pac/campaigns/c1/dossiers/verify': () =>
      ok({
        sha256: SHA,
        match: made
          ? {
              fileName: 'dossier-pac-2028-azienda-2026-12-04.pdf',
              createdAt: '2026-12-04T11:00:00.000Z',
            }
          : null,
      }),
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

async function openDossier() {
  openAt('/campagne-pac');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Apri la campagna 2028' }));
  const section = await screen.findByRole('region', { name: 'Dossier' });
  await within(section).findByText('Nessun dossier scaricato ancora.');
  return { user, section };
}

beforeEach(() => vi.unstubAllGlobals());

describe('the dossier of a campaign (Fase 5D-2B)', () => {
  it('downloads the PDF, then lists it with its SHA-256 and recognizes the file', async () => {
    const created = vi.fn(() => 'blob:pdf');
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() }),
    );
    companyApi(() => ({
      status: 200,
      file: { name: 'dossier-pac-2028-azienda-2026-12-04.pdf', bytes: '%PDF-1.7 prova' },
    }));
    const { user, section } = await openDossier();
    expect(within(section).getByText(/non un attestato di conformità/)).toBeTruthy();
    await user.click(within(section).getByRole('button', { name: 'Scarica il dossier PDF' }));
    expect(await within(section).findByRole('status')).toBeTruthy();
    expect(within(section).getByRole('status').textContent).toContain(SHA);
    expect(created).toHaveBeenCalledTimes(1);
    const list = within(section).getByRole('list', { name: 'Dossier scaricati' });
    expect(within(list).getByText(`SHA-256 ${SHA}`)).toBeTruthy();

    await user.upload(
      within(section).getByLabelText('Verifica un file'),
      new File(['%PDF-1.7 prova'], 'dossier.pdf', { type: 'application/pdf' }),
    );
    await user.click(within(section).getByRole('button', { name: 'Verifica' }));
    await waitFor(() => {
      expect(calls.some((c) => c.path === '/pac/campaigns/c1/dossiers/verify')).toBe(true);
    });
    expect(
      await within(section).findByText(
        /È il dossier «dossier-pac-2028-azienda-2026-12-04.pdf» del .*, senza modifiche\./,
      ),
    ).toBeTruthy();
  });

  it('says why the server refuses it', async () => {
    companyApi(() => ({
      status: 403,
      body: {
        success: false,
        error: { code: 'FEATURE_DISABLED', message: 'FEATURE_DISABLED: exports' },
      },
    }));
    const { user, section } = await openDossier();
    await user.click(within(section).getByRole('button', { name: 'Scarica il dossier PDF' }));
    expect(await within(section).findByRole('alert')).toBeTruthy();
  });
});
