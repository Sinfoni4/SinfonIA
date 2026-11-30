/**
 * Fase 2C-2: the reminder and «sollecito» days in the settings, and where one's notices go in the
 * profile, against a simulated API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { describeEvent, daysLabel } from '../api/organization';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const SETTINGS = {
  id: ORG,
  name: 'Cooperativa',
  type: 'COMPANY',
  scheduledExport: { enabled: false, frequency: 'monthly' },
  reminderDays: [30, 15, 7, 1],
  reminders: { days: [30, 15, 7, 1], overdueDays: [7], operators: false },
  miniAppBackground: null,
  quietHours: { enabled: true, from: 21, to: 8 },
};

let calls: Call[];

function api(role: 'ADMIN' | 'MEMBER', routes: Record<string, (c: Call) => Answer>) {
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
    'GET /me/channels': () => ok({ links: [], linkingAvailable: false }),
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

describe('reminders and notices (Fase 2C-2)', () => {
  it('says the days and the changes in Italian', () => {
    expect(daysLabel(1)).toBe('1 giorno');
    expect(daysLabel(15)).toBe('15 giorni');
    const event = (details: Record<string, unknown>, type = 'ORGANIZATION_SETTINGS_CHANGED') =>
      describeEvent({
        id: 'e',
        at: '2026-12-01T08:00:00.000Z',
        type,
        actor: null,
        target: null,
        practice: null,
        period: null,
        details,
      });
    expect(event({ reminderDays: '60, 7', overdueDays: 'nessuno', remindOperators: true })).toBe(
      'Impostazioni: promemoria 60, 7 giorni prima, solleciti spenti, solleciti anche agli operatori',
    );
    expect(event({ from: 'ALL', to: 'WHATSAPP' }, 'NOTICE_CHANNEL_CHANGED')).toBe(
      'Avvisi personali: solo whatsapp',
    );
  });

  it('lets an administrator choose the reminder and «sollecito» days', async () => {
    let sent: unknown;
    api('ADMIN', {
      'GET /organization': () => ok(SETTINGS),
      'PATCH /organization': (c) => {
        sent = c.body;
        return ok({ ...SETTINGS, ...(c.body as object) });
      },
    });
    openAt('/impostazioni');
    const sixty = await screen.findByRole('checkbox', { name: '60 giorni prima' });
    const user = userEvent.setup();
    await user.click(sixty);
    await user.click(screen.getByRole('checkbox', { name: '15 giorni prima' }));
    await user.click(screen.getByRole('checkbox', { name: '3 giorni dopo' }));
    await user.click(
      screen.getByRole('checkbox', { name: 'Manda i solleciti anche agli operatori' }),
    );
    await user.click(screen.getByRole('button', { name: 'Salva' }));
    await waitFor(() =>
      expect(sent).toMatchObject({
        reminders: { days: [60, 30, 7, 1], overdueDays: [7, 3], operators: true },
      }),
    );
  });

  it('keeps the old line and sends no days to an older backend', async () => {
    let sent: Record<string, unknown> | undefined;
    const older = { ...SETTINGS, reminders: undefined };
    api('ADMIN', {
      'GET /organization': () => ok(older),
      'PATCH /organization': (c) => {
        sent = c.body as Record<string, unknown>;
        return ok({ ...older, ...(c.body as object) });
      },
    });
    openAt('/impostazioni');
    const name = await screen.findByLabelText('Nome');
    expect(screen.queryByRole('checkbox', { name: '60 giorni prima' })).toBeNull();
    expect(screen.getByText(/30, 15, 7, 1 giorni prima/)).toBeTruthy();
    const user = userEvent.setup();
    await user.type(name, ' bis');
    await user.click(screen.getByRole('button', { name: 'Salva' }));
    await waitFor(() => expect(sent).toBeDefined());
    expect(sent).not.toHaveProperty('reminders');
  });

  it('lets a person choose where the notices go, from the profile', async () => {
    let channel = 'ALL';
    api('MEMBER', {
      'GET /me/notice-channel': () => ok({ channel }),
      'PUT /me/notice-channel': (c) => {
        channel = (c.body as { channel: string }).channel;
        return ok({ channel });
      },
    });
    openAt('/profilo');
    const both = await screen.findByRole<HTMLInputElement>('radio', {
      name: 'Telegram e WhatsApp',
    });
    expect(both.checked).toBe(true);
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: 'Solo Telegram' }));
    await screen.findByText('Scelta salvata.');
    expect(channel).toBe('TELEGRAM');
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Solo Telegram' }).checked).toBe(
      true,
    );
  });

  it('hides the choice when the backend does not know it', async () => {
    api('MEMBER', {});
    openAt('/profilo');
    await screen.findByRole('heading', { name: 'Uscita' });
    await waitFor(() => expect(calls.some((c) => c.path === '/me/notice-channel')).toBe(true));
    expect(screen.queryByRole('heading', { name: 'Dove ricevere gli avvisi' })).toBeNull();
  });
});
