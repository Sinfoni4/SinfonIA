/**
 * Fase 6C-1: the work on the assisted companies, for a person of a CAA, against a simulated API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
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

describe('the work dashboard of a CAA (Fase 6C-1)', () => {
  beforeEach(() => vi.unstubAllGlobals());

  it('shows the summary, the queues, the deadlines and the companies', async () => {
    const deadline = {
      orgId: 'o-1',
      company: 'Azienda Collio (dato dimostrativo)',
      grantId: 'g-1',
      title: 'Domanda unica',
      dueDate: '2026-12-05',
      overdue: true,
      certainty: 'CONFIRMED',
    };
    stub(
      { role: 'OPERATOR', type: 'CAA' },
      {
        'GET /grants/work-dashboard': () =>
          ok({
            summary: {
              companies: 2,
              withPac: 1,
              campaigns: [{ state: 'COLLECTING', label: 'In raccolta', count: 1 }],
              blocked: 1,
              requestsWaiting: 1,
              packagesToApprove: 1,
              packagesToDownload: 0,
              anomaliesOpen: 1,
              anomaliesOverdue: 0,
              deadlinesOverdue: 1,
              deadlinesNext: 0,
            },
            companies: [
              {
                grantId: 'g-1',
                orgId: 'o-1',
                name: 'Azienda Collio (dato dimostrativo)',
                validUntil: '2027-01-20T22:59:59.000Z',
                pac: true,
                pacOff: false,
                campaign: {
                  id: 'c-1',
                  year: 2026,
                  state: 'COLLECTING',
                  stateLabel: 'In raccolta',
                  blockers: 1,
                },
                requests: { waiting: 1, oldestWaitingDays: 4 },
                packages: { toApprove: 1, toDownload: 0 },
                anomalies: { open: 1, overdue: 0 },
                nextDeadline: deadline,
                canExport: true,
              },
              {
                grantId: 'g-2',
                orgId: 'o-2',
                name: 'Azienda Carso (dato dimostrativo)',
                validUntil: '2027-01-20T22:59:59.000Z',
                pac: false,
                pacOff: false,
                campaign: null,
                requests: { waiting: 0, oldestWaitingDays: null },
                packages: { toApprove: 0, toDownload: 0 },
                anomalies: { open: 0, overdue: 0 },
                nextDeadline: null,
                canExport: false,
              },
            ],
            queues: {
              requests: [
                {
                  id: 'r-1',
                  company: 'Azienda Collio (dato dimostrativo)',
                  grantId: 'g-1',
                  campaignId: 'c-1',
                  year: 2026,
                  message: 'Manca il contratto di affitto',
                  ageDays: 4,
                  dueDate: '2026-12-20',
                  overdue: false,
                },
              ],
              packages: [
                {
                  id: 'p-1',
                  company: 'Azienda Collio (dato dimostrativo)',
                  grantId: 'g-1',
                  campaignId: 'c-1',
                  year: 2026,
                  state: 'PREPARED',
                  stateLabel: 'Da approvare',
                  createdAt: '2026-12-08T10:00:00.000Z',
                },
              ],
              anomalies: [
                {
                  id: 'a-1',
                  company: 'Azienda Collio (dato dimostrativo)',
                  grantId: 'g-1',
                  campaignId: 'c-1',
                  year: 2026,
                  kindLabel: 'Segnalazione AMS',
                  source: 'app AGEA',
                  dueDate: null,
                  overdue: false,
                },
              ],
            },
            deadlines: [deadline],
            horizonDays: 30,
          }),
      },
    );
    openAt('/lavoro-aziende');
    expect(
      await screen.findByRole('heading', { name: 'Il lavoro sulle aziende', level: 1 }),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Il lavoro sulle aziende' })).toBeTruthy();
    const summary = await screen.findByLabelText('Riepilogo del lavoro');
    expect(within(summary).getByText('Richieste senza risposta')).toBeTruthy();
    expect(screen.getByText(/In raccolta 1/)).toBeTruthy();
    const requests = screen.getByRole('list', { name: 'Richieste senza risposta' });
    expect(within(requests).getByText(/Manca il contratto di affitto/)).toBeTruthy();
    expect(
      within(requests).getByRole('link', {
        name: 'Azienda Collio (dato dimostrativo), campagna 2026',
      }),
    ).toHaveProperty(
      'href',
      expect.stringContaining('/deleghe/g-1/campagne-pac?campagna=c-1&da=cruscotto'),
    );
    expect(
      within(screen.getByRole('list', { name: 'Pacchetti in attesa' })).getByText(/da approvare/),
    ).toBeTruthy();
    expect(
      within(screen.getByRole('list', { name: 'Anomalie aperte' })).getByText(/app AGEA/),
    ).toBeTruthy();
    expect(
      within(screen.getByRole('list', { name: 'Scadenze PAC' })).getByText(
        /scaduta il 05\/12\/2026/,
      ),
    ).toBeTruthy();
    const companies = screen.getByRole('list', { name: 'Avanzamento per azienda' });
    expect(within(companies).getByText('La delega non comprende le campagne PAC.')).toBeTruthy();
    expect(within(companies).getByText(/1 adempimento blocca «pronta»/)).toBeTruthy();
  });

  it('says when there is no company to follow', async () => {
    stub(
      { role: 'OPERATOR', type: 'CAA' },
      {
        'GET /grants/work-dashboard': () =>
          ok({
            summary: {
              companies: 0,
              withPac: 0,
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
            companies: [],
            queues: { requests: [], packages: [], anomalies: [] },
            deadlines: [],
            horizonDays: 30,
          }),
      },
    );
    openAt('/lavoro-aziende');
    expect(await screen.findByText('Nessuna azienda da seguire, per ora.')).toBeTruthy();
  });

  it('is not in the menu of a company', async () => {
    stub({ role: 'ADMIN', type: 'COMPANY' }, {});
    openAt('/');
    await screen.findByRole('link', { name: 'Deleghe' });
    expect(screen.queryByRole('link', { name: 'Il lavoro sulle aziende' })).toBeNull();
  });
});
