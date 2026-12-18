/**
 * Fase MOD-2: the modules of the companies followed by a network or a CAA, against a simulated
 * API. Data in this file are «dato di prova».
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { companiesOnLabel, type MemberModules } from '../api/member-modules';
import { actorLabel, describeEvent, type AuditEvent } from '../api/organization';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const COLLE = 'c0000000-0000-4000-8000-000000000002';
const PIANA = 'c0000000-0000-4000-8000-000000000003';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const feature = (id: string, label: string, dashboard: string[], ready = true) => ({
  id,
  label,
  description: '',
  ready,
  dashboard,
  miniApp: [],
});

const MODULES: MemberModules = {
  kind: 'network',
  companies: 2,
  sectors: [
    {
      module: 'agri',
      label: 'Agricoltura',
      edition: '2026-11',
      companies: [
        { orgId: COLLE, name: 'Azienda Colle di prova' },
        { orgId: PIANA, name: 'Azienda Piana di prova' },
      ],
      modules: [
        {
          code: 'AGR-01',
          title: 'Quaderno di campagna e fitosanitari',
          description: 'Trattamenti e lavorazioni.',
          technical: 'IN_TESTING',
          compliance: 'NOT_VERIFIED',
          features: [feature('field_book', 'Quaderno di campagna', [COLLE])],
          companiesOn: 1,
        },
        {
          code: 'AGR-02',
          title: 'Magazzino',
          description: 'Da fare.',
          technical: 'DESIGNED',
          compliance: 'NOT_VERIFIED',
          features: [],
          companiesOn: 0,
        },
      ],
      extraFeatures: [
        feature('land', 'Terreni', []),
        feature('nuova', 'Funzione nuova', [], false),
      ],
    },
  ],
};

let calls: Call[];

function api(role: 'ADMIN' | 'OPERATOR', type: string, data: MemberModules = MODULES) {
  calls = [];
  const routes: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'direttore@prova.test',
        organizations: [{ orgId: ORG, name: 'Rete di prova', role, type }],
        platform: false,
        current: { orgId: ORG, role },
      }),
    'GET /network/member-modules': () => ok(data),
    [`POST /network/member-modules/${PIANA}/features`]: () =>
      ok({ dashboard: true, miniApp: false }),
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
      const answer = routes[`${call.method} ${call.path}`]?.(call) ?? {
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

describe('modules of the companies followed (MOD-2)', () => {
  it('says how many companies have a module on', () => {
    expect(companiesOnLabel(0, 3)).toBe('Non attivo per nessuna azienda');
    expect(companiesOnLabel(1, 3)).toBe('Attivo per 1 azienda su 3');
    expect(companiesOnLabel(2, 3)).toBe('Attivo per 2 aziende su 3');
  });

  it('shows a network the catalog with the counts and switches a function after a confirmation', async () => {
    api('ADMIN', 'NETWORK');
    openAt('/moduli-aziende');
    expect(await screen.findByRole('heading', { name: 'Agricoltura (2 aziende)' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Moduli delle aziende' })).toBeTruthy();
    const quaderno = screen.getByRole('heading', { name: /AGR-01/ }).closest('li') as HTMLElement;
    expect(within(quaderno).getByText('Attivo per 1 azienda su 2')).toBeTruthy();
    expect(screen.getByText(/Nessuna funzione ancora realizzata/)).toBeTruthy();
    // «Terreni» belongs to no module: it is listed apart.
    const extra = screen
      .getByRole('heading', { name: 'Altre funzioni del settore' })
      .closest('li') as HTMLElement;
    await userEvent.click(within(extra).getByText('Gestisci per azienda'));
    const table = within(extra).getByRole('table');
    const piana = within(table).getByRole('row', { name: /Azienda Piana/ });
    const [landDashboard, , newDashboard] = within(piana).getAllByRole('checkbox');
    // A function «in preparazione» is not switched on from here.
    expect((newDashboard as HTMLInputElement).disabled).toBe(true);
    await userEvent.click(landDashboard);
    expect(screen.getByRole('alertdialog').textContent).toContain(
      'Attivare Terreni nella dashboard di Azienda Piana di prova?',
    );
    expect(calls.some((c) => c.path.endsWith('/features'))).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Attiva' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path.endsWith(`${PIANA}/features`))?.body,
      ).toEqual({ feature: 'land', channel: 'dashboard', enabled: true }),
    );
    expect(await screen.findByRole('status')).toBeTruthy();
  });

  it('is in the menu of a CAA administrator, not of an operator', async () => {
    api('ADMIN', 'CAA', { ...MODULES, kind: 'caa' });
    const { unmount } = openAt('/moduli-aziende');
    expect(await screen.findByText(/hanno dato una delega al CAA/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Moduli delle aziende' })).toBeTruthy();
    unmount();
    api('OPERATOR', 'NETWORK');
    openAt('/moduli-aziende');
    expect(await screen.findByText(/per gli amministratori di reti/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Moduli delle aziende' })).toBeNull();
    expect(calls.some((c) => c.path === '/network/member-modules')).toBe(false);
  });

  it('writes the change in the activity of both sides', () => {
    const event = (type: string, details: AuditEvent['details']): AuditEvent => ({
      id: 'e-1',
      at: '2026-12-18T10:00:00Z',
      type,
      actor: null,
      target: null,
      practice: null,
      period: null,
      details,
    });
    const company = event('MEMBER_FEATURE_CHANGED', {
      name: 'Terreni',
      channel: 'miniapp',
      action: 'enabled',
      organization: 'Rete di prova',
      by: 'network',
    });
    expect(describeEvent(company)).toBe('«Terreni» attivata (Mini App) dalla rete «Rete di prova»');
    expect(actorLabel(company)).toBe('Rete di prova');
    const network = event('MEMBER_COMPANY_FEATURE_CHANGED', {
      name: 'Terreni',
      channel: 'dashboard',
      action: 'disabled',
      organization: 'Azienda Colle di prova',
    });
    expect(describeEvent(network)).toBe(
      '«Terreni» disattivata (dashboard) per «Azienda Colle di prova»',
    );
  });
});
