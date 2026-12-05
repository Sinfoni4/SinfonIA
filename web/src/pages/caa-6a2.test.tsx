/**
 * Fase 6A-2: the company chooses the reminders and the communications of a CAA it delegated; a CAA
 * writes to the companies it assists, and goes back to them from a campaign, against a simulated API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const CAA = 'caa00000-0000-4000-8000-000000000003';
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

const GRANT = {
  id: 'g-1',
  granteeType: 'ORGANIZATION',
  grantee: { orgId: CAA, name: 'CAA Friuli (dato dimostrativo)', type: 'CAA' },
  operations: ['READ'],
  registers: [],
  pac: true,
  remindOverdue: false,
  infoCommunications: true,
  validFrom: '2026-12-01T00:00:00.000Z',
  validUntil: '2027-02-28T22:59:59.000Z',
  state: 'ACTIVE',
  revokedAt: null,
  beneficiaries: [],
};

describe('the CAA (Fase 6A-2)', () => {
  it('lets the company choose the reminders and the communications of the CAA', async () => {
    stub(
      { role: 'ADMIN', type: 'COMPANY', module: 'agri' },
      {
        'GET /grants/issued': () => ok([GRANT]),
        'POST /grants/g-1/overdue-reminders': () => ok({ remindOverdue: true }),
        'POST /grants/g-1/info-communications': () => ok({ infoCommunications: false }),
      },
    );
    openAt('/deleghe');
    const remind = await screen.findByLabelText<HTMLInputElement>(
      'Avvisa il delegato delle scadenze PAC scadute',
    );
    expect(remind.checked).toBe(false);
    await userEvent.click(remind);
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/grants/g-1/overdue-reminders')?.body).toEqual({
        enabled: true,
      }),
    );
    const info = screen.getByLabelText<HTMLInputElement>(/Ricevi le comunicazioni informative/);
    expect(info.checked).toBe(true);
    await userEvent.click(info);
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/grants/g-1/info-communications')?.body).toEqual({
        enabled: false,
      }),
    );
  });

  it('lets a CAA write to all the companies it assists', async () => {
    stub(
      { role: 'OPERATOR', type: 'CAA' },
      {
        'GET /network/communications/targets': () =>
          ok([
            {
              orgId: 'o-1',
              name: 'Azienda Carso (dato dimostrativo)',
              municipality: null,
              sector: null,
              infoCommunications: true,
            },
          ]),
        'GET /network/communications': () => ok([]),
      },
    );
    openAt('/comunicazioni/inviate');
    expect(await screen.findByText(/Tutte le aziende assistite \(1\)/)).toBeTruthy();
    expect(screen.getByText(/rinunciato alle informative del CAA/)).toBeTruthy();
    expect(screen.queryByText(/informative della rete/)).toBeNull();
  });

  it('goes back to «Aziende assistite» from a campaign opened there', async () => {
    stub({ role: 'OPERATOR', type: 'CAA' }, {});
    openAt('/deleghe/g-1/campagne-pac?campagna=c-1&da=assistite');
    expect(
      (await screen.findByRole('link', { name: '← Aziende assistite' })).getAttribute('href'),
    ).toBe('/app/aziende-assistite');
  });
});
