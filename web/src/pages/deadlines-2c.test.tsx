/**
 * Fase 2C-1: where a deadline comes from, the log of the notices sent (staff only, never the
 * text) and the quiet hours in the settings, against a simulated API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { sourceLink } from '../api/compliance';
import { hourLabel } from '../api/organization';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; query: URLSearchParams; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const deadline = (over: Record<string, unknown> = {}) => ({
  id: 'd0000000-0000-4000-8000-000000000001',
  shortId: 'd0000000',
  category: 'ALTRO',
  title: 'Termine di presentazione: PAC 2026',
  dueDate: '2026-12-20',
  daysLeft: 21,
  status: 'OPEN',
  certainty: 'CONFIRMED',
  userId: null,
  notes: null,
  closedAt: null,
  createdAt: '2026-11-01T10:00:00.000Z',
  ...over,
});

const LOG = [
  {
    id: 'l1',
    eventType: 'COMPLIANCE_DEADLINE_REMINDER',
    notice: 'Promemoria di una scadenza',
    channel: 'telegram',
    outcome: 'DEFERRED',
    error: null,
    createdAt: '2026-11-29T21:30:00.000Z',
    person: { id: 'u-2', label: 'anna@coop.it' },
  },
  {
    id: 'l2',
    eventType: 'PRACTICE_STATUS_CHANGED',
    notice: 'Cambio di stato di una pratica',
    channel: 'webhook',
    outcome: 'FAILED',
    error: 'HTTP 410',
    createdAt: '2026-11-29T10:00:00.000Z',
    person: null,
  },
];

const SETTINGS = {
  id: ORG,
  name: 'Cooperativa',
  type: 'COMPANY',
  scheduledExport: { enabled: false, frequency: 'monthly' },
  reminderDays: [30, 15, 7, 1],
  miniAppBackground: null,
  quietHours: { enabled: true, from: 21, to: 8 },
};

let calls: Call[];

function api(role: 'ADMIN' | 'OPERATOR' | 'MEMBER', routes: Record<string, (c: Call) => Answer>) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'mario@coop.it',
        organizations: [{ orgId: ORG, name: 'Cooperativa', role }],
        current: { orgId: ORG, role },
      }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const call: Call = {
        method: init.method ?? 'GET',
        path: url.pathname,
        query: url.searchParams,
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

describe('linked deadlines and send log (Fase 2C)', () => {
  it('names where a linked deadline comes from', () => {
    expect(sourceLink({ kind: 'document', id: 'x' })).toEqual({
      label: 'Dal documento in archivio',
      to: '/archivio/x',
    });
    expect(sourceLink({ kind: 'practice', id: 'p' }).to).toBe('/pratiche/p');
    expect(sourceLink({ kind: 'register', id: 'r' }).to).toBeNull();
    expect(hourLabel(8)).toBe('08:00');
  });

  it('links a deadline to its practice and shows the send log to staff', async () => {
    api('OPERATOR', {
      'GET /compliance/deadlines': () =>
        ok([
          deadline({ source: { kind: 'practice', id: 'p0000000-0000-4000-8000-000000000001' } }),
        ]),
      'GET /notifications/log': () => ok(LOG),
    });
    openAt('/scadenze');
    const link = await screen.findByRole('link', { name: 'Dal termine della pratica' });
    expect(link.getAttribute('href')).toBe('/app/pratiche/p0000000-0000-4000-8000-000000000001');

    const log = await screen.findByRole('table', { name: 'Registro degli invii' });
    expect(within(log).getByText('Promemoria di una scadenza')).toBeTruthy();
    expect(within(log).getByText('anna@coop.it')).toBeTruthy();
    expect(within(log).getByText('Rimandato (fascia di silenzio)')).toBeTruthy();
    expect(within(log).getByText('Webhook')).toBeTruthy();
    expect(within(log).getByText('HTTP 410')).toBeTruthy();

    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText('Esito'), 'FAILED');
    await waitFor(() =>
      expect(
        calls
          .filter((c) => c.path === '/notifications/log')
          .at(-1)
          ?.query.get('outcome'),
      ).toBe('FAILED'),
    );
  });

  it('shows no send log to a member', async () => {
    api('MEMBER', {
      'GET /compliance/deadlines': () => ok([deadline()]),
      'GET /notifications/log': () => ok(LOG),
    });
    openAt('/scadenze');
    await screen.findByText('Termine di presentazione: PAC 2026');
    expect(screen.queryByRole('heading', { name: 'Invii' })).toBeNull();
    expect(calls.some((c) => c.path === '/notifications/log')).toBe(false);
  });

  it('changes the quiet hours in the settings', async () => {
    let sent: unknown;
    api('ADMIN', {
      'GET /organization': () => ok(SETTINGS),
      'PATCH /organization': (c) => {
        sent = c.body;
        return ok({ ...SETTINGS, ...(c.body as object) });
      },
    });
    openAt('/impostazioni');
    const from = await screen.findByLabelText('Dalle');
    const user = userEvent.setup();
    await user.selectOptions(from, '22');
    await user.selectOptions(screen.getByLabelText('Alle'), '22');
    expect(screen.getByText("L'inizio e la fine devono essere diversi.")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Salva' }).disabled).toBe(true);
    await user.selectOptions(screen.getByLabelText('Alle'), '7');
    await user.click(screen.getByRole('button', { name: 'Salva' }));
    await waitFor(() =>
      expect(sent).toMatchObject({ quietHours: { enabled: true, from: 22, to: 7 } }),
    );
  });

  it('sends no quiet hours to an older backend', async () => {
    let sent: Record<string, unknown> | undefined;
    const older = { ...SETTINGS, quietHours: undefined };
    api('ADMIN', {
      'GET /organization': () => ok(older),
      'PATCH /organization': (c) => {
        sent = c.body as Record<string, unknown>;
        return ok({ ...older, ...(c.body as object) });
      },
    });
    openAt('/impostazioni');
    const name = await screen.findByLabelText('Nome');
    expect(screen.queryByLabelText('Dalle')).toBeNull();
    const user = userEvent.setup();
    await user.type(name, ' bis');
    await user.click(screen.getByRole('button', { name: 'Salva' }));
    await waitFor(() => expect(sent).toBeDefined());
    expect(sent).not.toHaveProperty('quietHours');
  });
});
