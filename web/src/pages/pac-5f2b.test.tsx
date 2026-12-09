/**
 * Fase 5F-2B: the PDF of an anomaly case, against a simulated API: downloaded from the card of
 * the case, and the server's refusal shown when a delegation does not let export.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

type Answer = {
  status: number;
  body?: unknown;
  file?: { name: string; bytes: string };
};

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const CAMPAIGN = {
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
};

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

const CASES = {
  cases: [
    {
      id: 'k1',
      kind: 'AMS_SIGNAL',
      kindLabel: 'Segnalazione AMS',
      source: 'app AGEA',
      receivedOn: '2026-12-04',
      description: 'Coltura diversa da quella dichiarata (dato dimostrativo)',
      severity: 'MEDIUM',
      severityLabel: 'Media',
      state: 'OPEN',
      stateLabel: 'Aperta',
      plots: [],
      parcels: [],
      assignee: null,
      due: null,
      overdue: false,
      outcome: null,
      outcomeDocument: null,
      closedAt: null,
      openedBy: null,
      byDelegation: false,
      evidence: [],
      requests: [],
      history: [],
      createdAt: '2026-12-05T10:00:00.000Z',
    },
  ],
  people: [],
  plots: [],
  parcels: [],
  can: { close: true },
};

function feature(id: string, label: string) {
  return { id, label, description: '', ready: true, dashboard: true, miniApp: true };
}

function stub(pdf: () => Answer) {
  const routes: Record<string, () => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'mario@azienda.it',
        organizations: [{ orgId: ORG, name: 'Organizzazione', role: 'ADMIN', type: 'COMPANY' }],
        current: {
          orgId: ORG,
          role: 'ADMIN',
          sectorFeatures: [feature('land', 'Terreni'), feature('pac_campaign', 'Campagne PAC')],
        },
      }),
    'GET /pac/interventions': () => ok([]),
    'GET /documents': () => ok({ items: [], page: 1, total: 0 }),
    'GET /pac/campaigns': () => ok([CAMPAIGN]),
    'GET /pac/campaigns/c1': () => ok(CAMPAIGN),
    'GET /pac/campaigns/c1/checklist': () => ok(CHECKLIST),
    'GET /pac/campaigns/c1/requests': () => ok([]),
    'GET /pac/campaigns/c1/anomalies': () => ok(CASES),
    'GET /pac/anomaly-cases/k1/pdf': pdf,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const answer = routes[`${init.method ?? 'GET'} ${url.pathname}`]?.() ?? {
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

async function openCase() {
  localStorage.clear();
  localStorage.setItem('sinfonia.lastOrganization', ORG);
  window.history.pushState({}, '', '/app/campagne-pac');
  render(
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
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Apri la campagna 2028' }));
  const list = await screen.findByRole('list', { name: 'Anomalie' });
  return { user, list };
}

beforeEach(() => vi.unstubAllGlobals());

describe('the PDF of an anomaly case (Fase 5F-2B)', () => {
  it('downloads the PDF of the case and says its fingerprint stays recorded', async () => {
    const created = vi.fn(() => 'blob:pdf');
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() }),
    );
    stub(() => ({
      status: 200,
      file: { name: 'anomalia-pac-2028.pdf', bytes: '%PDF-1.7 prova' },
    }));
    const { user, list } = await openCase();
    await user.click(within(list).getByRole('button', { name: 'Scarica il PDF dell’anomalia' }));
    expect((await within(list).findByRole('status')).textContent).toContain(
      '«Verifica un file» nel dossier lo riconosce',
    );
    expect(created).toHaveBeenCalledTimes(1);
  });

  it('shows why the PDF is refused', async () => {
    stub(() => ({
      status: 403,
      body: {
        success: false,
        error: { code: 'FORBIDDEN', message: 'La delega non permette di esportare' },
      },
    }));
    const { user, list } = await openCase();
    await user.click(within(list).getByRole('button', { name: 'Scarica il PDF dell’anomalia' }));
    expect(await within(list).findByRole('alert')).toBeTruthy();
  });
});
