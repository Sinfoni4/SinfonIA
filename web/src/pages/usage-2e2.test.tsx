/**
 * Fase 2E-2: the boxes the home adds for a company and for a network, and the quotas and space on
 * the usage page, against a simulated API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readShare } from '../api/overview';
import { formatBytes } from '../api/usage';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const SUMMARY = {
  practices: {
    total: 1,
    byStatus: {
      DRAFT: 0,
      CREATED: 1,
      VALIDATED: 0,
      SUBMITTED: 0,
      FAILED: 0,
      COMPLETED: 0,
      CANCELLED: 0,
    },
  },
  deadlines: { overdue: 0, dueSoon: 0, upcoming: [] },
  documents: { toReview: 0, unreadable: 0, items: [] },
  recentPractices: [],
};

const USAGE = {
  period: { kind: 'month', previous: false, from: '2026-12-01', to: '2026-12-31' },
  totals: [
    { kind: 'OCR_PAGES', unit: 'page', quantity: 160 },
    { kind: 'NOTIFICATION_SENT', unit: 'notice', quantity: 12 },
  ],
  byOthers: [],
  storage: { practices: 1_200_000, archive: 300_000, registers: 0, total: 1_500_000 },
  quotas: [{ kind: 'OCR_PAGES', monthlyLimit: 200, used: 160, percent: 80 }],
};

function api(role: 'ADMIN' | 'OPERATOR', type: string, routes: Record<string, () => Answer>) {
  const base: Record<string, () => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'mario@coop.it',
        organizations: [{ orgId: ORG, name: 'Cooperativa', role, type }],
        current: { orgId: ORG, role },
      }),
    'GET /dashboard/summary': () => ok(SUMMARY),
    'GET /audit': () => ok({ items: [], total: 0, page: 1, limit: 10 }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const key = `${init.method ?? 'GET'} ${url.pathname}`;
      const answer = (routes[key] ?? base[key])?.() ?? {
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

describe('homes and usage (Fase 2E-2)', () => {
  it('writes sizes and shares in Italian', () => {
    expect(formatBytes(1_500_000)).toBe('1,5 MB');
    expect(formatBytes(850)).toBe('850 B');
    expect(readShare({ sent: 2, reached: 5, read: 2 })).toBe('40%');
    expect(readShare({ sent: 0, reached: 0, read: 0 })).toBe('—');
  });

  it('adds archive, communications, usage of the month and functions to the home of a company', async () => {
    api('ADMIN', 'COMPANY', {
      'GET /dashboard/overview': () =>
        ok({
          archive: { toVerify: 3, expiring: 1 },
          communicationsUnread: 2,
          modules: [{ id: 'field_book', label: 'Quaderno di campagna' }],
        }),
      'GET /usage': () => ok(USAGE),
    });
    openAt('/');
    const archive = await screen.findByRole('region', { name: 'Archivio' });
    expect(within(archive).getByText('3')).toBeTruthy();
    const communications = screen.getByRole('region', { name: 'Comunicazioni' });
    expect(within(communications).getByText('2')).toBeTruthy();
    const usage = await screen.findByRole('region', { name: 'Consumi del mese' });
    expect(within(usage).getByText('160 su 200 (80%)')).toBeTruthy();
    const modules = screen.getByRole('region', { name: 'Funzioni attive' });
    expect(within(modules).getByRole('link', { name: 'Quaderno di campagna' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'La rete' })).toBeNull();
  });

  it('gives a network its own box', async () => {
    api('OPERATOR', 'NETWORK', {
      'GET /dashboard/overview': () =>
        ok({ archive: null, communicationsUnread: null, modules: [] }),
      'GET /network/dashboard': () =>
        ok({
          members: { active: 12, pending: 2 },
          requests: { open: 5, overdue: 1, fulfilled30: 7 },
          grants: { active: 9, expiring: 1 },
          communications: { sent: 3, reached: 20, read: 15 },
          workload: [{ userId: 'u-2', email: 'anna@rete.it', open: 4 }],
        }),
    });
    openAt('/');
    const box = await screen.findByRole('region', { name: 'La rete' });
    expect(within(box).getByText('12 · 2 inviti in attesa')).toBeTruthy();
    expect(within(box).getByText('3 inviate · lette 75%')).toBeTruthy();
    expect(within(box).getByText('anna@rete.it: 4')).toBeTruthy();
    // No usage for an operator; no archive box without the archive.
    expect(screen.queryByRole('region', { name: 'Consumi del mese' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Archivio' })).toBeNull();
  });

  it('shows the quotas and the space on the usage page', async () => {
    api('ADMIN', 'COMPANY', { 'GET /usage': () => ok(USAGE) });
    openAt('/attivita/consumi');
    const quotas = await screen.findByRole('region', { name: 'Quote del mese' });
    expect(within(quotas).getByText(/160 su 200 \(80%\)/)).toBeTruthy();
    const space = screen.getByRole('region', { name: 'Spazio occupato oggi' });
    expect(within(space).getByText('1,5 MB')).toBeTruthy();
  });
});
