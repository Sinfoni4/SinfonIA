/**
 * Fase 6C-2: the processing times, the workloads (only for who manages the people) and the CSV of
 * the work on the assisted companies, against a simulated API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

let calls: Call[];

function feature(id: string, label: string) {
  return { id, label, description: '', ready: true, dashboard: true, miniApp: true };
}

function stub(
  me: { role: 'ADMIN' | 'OPERATOR'; type: string; module?: string },
  routes: Record<string, (c: Call) => Answer>,
) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'anna@esempio.local',
        organizations: [
          { orgId: ORG, name: 'Organizzazione', role: me.role, type: me.type, module: me.module },
        ],
        platform: false,
        current: {
          orgId: ORG,
          role: me.role,
          sectorFeatures: [
            feature('field_book', 'Quaderno di campagna'),
            feature('land', 'Terreni'),
            feature('pac_campaign', 'Campagne PAC'),
          ],
        },
      }),
    'GET /grants/issued': () => ok([]),
    'GET /grants/received': () => ok([]),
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

const company = (id: string, name: string, canExport: boolean) => ({
  grantId: `g-${id}`,
  orgId: `o-${id}`,
  name,
  validUntil: '2027-01-20T22:59:59.000Z',
  pac: true,
  pacOff: false,
  campaign: null,
  requests: { waiting: 0, oldestWaitingDays: null },
  packages: { toApprove: 0, toDownload: 0 },
  anomalies: { open: 0, overdue: 0 },
  nextDeadline: null,
  canExport,
});

const dashboard = ok({
  summary: {
    companies: 2,
    withPac: 2,
    campaigns: [],
    blocked: 0,
    requestsWaiting: 0,
    packagesToApprove: 0,
    packagesToDownload: 0,
    anomaliesOpen: 0,
    anomaliesOverdue: 0,
    deadlinesOverdue: 0,
    deadlinesNext: 0,
  },
  companies: [
    company('1', 'Azienda Collio (dato dimostrativo)', true),
    company('2', 'Azienda Carso (dato dimostrativo)', false),
  ],
  queues: { requests: [], packages: [], anomalies: [] },
  deadlines: [],
  horizonDays: 30,
});

const times = (c: Call) => {
  const quarter = c.path.endsWith('/times');
  return ok({
    period: { kind: 'quarter', previous: false, from: '2026-10-01', to: '2026-12-31' },
    threshold: 5,
    firstAnswer: quarter
      ? { median: 2.5, p90: 7, items: 12, companies: 6 }
      : { median: null, p90: null, items: 0, companies: 0 },
    packageReceived: { median: null, p90: null, items: 3, companies: 2 },
  });
};

const workloads = () =>
  ok({
    delegations: 2,
    people: [
      {
        userId: 'u-2',
        email: 'operatore@esempio.local',
        role: 'OPERATOR',
        delegations: 2,
        requestsWaiting: 3,
        packagesWaiting: 1,
        anomaliesOpen: 0,
      },
    ],
  });

describe('the work dashboard of a CAA, second part (Fase 6C-2)', () => {
  beforeEach(() => vi.unstubAllGlobals());

  it('shows the times from 5 companies and the workloads to an administrator', async () => {
    stub(
      { role: 'ADMIN', type: 'CAA' },
      {
        'GET /grants/work-dashboard': () => dashboard,
        'GET /grants/work-dashboard/times': times,
        'GET /grants/work-dashboard/workloads': workloads,
      },
    );
    openAt('/lavoro-aziende');
    const table = await screen.findByRole('table', { name: 'Tempi di lavorazione' });
    const answer = within(table)
      .getByText('Dalla richiesta alla prima risposta dell’azienda')
      .closest('tr')!;
    expect(answer.textContent).toContain('2,5 giorni');
    expect(answer.textContent).toContain('7 giorni');
    const received = within(table)
      .getByText('Dal pacchetto preparato al pacchetto ricevuto')
      .closest('tr')!;
    expect(received.textContent).toContain('non disponibile');
    expect(received.textContent).toContain('servono almeno 5 aziende');
    expect(calls.some((c) => c.path === '/grants/work-dashboard/times')).toBe(true);
    const loads = await screen.findByRole('table', { name: 'Carichi del gruppo' });
    expect(within(loads).getByText('operatore@esempio.local').closest('tr')!.textContent).toBe(
      'operatore@esempio.local2310',
    );
  });

  it('does not ask the workloads for an operator, and exports only what the delegations allow', async () => {
    const created = vi.fn(() => 'blob:csv');
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() }),
    );
    stub(
      { role: 'OPERATOR', type: 'CAA' },
      {
        'GET /grants/work-dashboard': () => dashboard,
        'GET /grants/work-dashboard/times': times,
        'GET /grants/work-dashboard/export': () =>
          ok({
            fileName: 'lavoro-aziende-2026-12-09.csv',
            csv: 'Azienda',
            sha256: 'a'.repeat(64),
            companies: 1,
            excluded: 1,
          }),
      },
    );
    openAt('/lavoro-aziende');
    expect(
      await screen.findByText(/1 azienda resta fuori perché la delega non consente l’esportazione/),
    ).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'Carichi del gruppo' })).toBeNull();
    expect(calls.some((c) => c.path === '/grants/work-dashboard/workloads')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Esporta l’avanzamento (CSV)' }));
    await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
    expect(calls.some((c) => c.path === '/grants/work-dashboard/export')).toBe(true);
  });
});
