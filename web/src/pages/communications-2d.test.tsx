/**
 * Fase 2D: a network writes to its companies, a company reads and answers, and refuses the
 * informative ones, against a simulated API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { choicesOf, filterTargets, type Target } from '../api/communications';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ID = 'c0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const TARGETS: Target[] = [
  {
    orgId: 'o1',
    name: 'Az. Collio',
    municipality: 'Cormons',
    sector: 'viticoltura',
    infoCommunications: true,
  },
  {
    orgId: 'o2',
    name: 'Az. Carso',
    municipality: 'Sgonico',
    sector: 'olivicoltura',
    infoCommunications: false,
  },
  {
    orgId: 'o3',
    name: 'Az. Friuli',
    municipality: 'Cormons',
    sector: 'cereali',
    infoCommunications: true,
  },
];

let calls: Call[];

function api(
  role: 'ADMIN' | 'OPERATOR' | 'MEMBER',
  type: string,
  routes: Record<string, (c: Call) => Answer>,
) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'mario@rete.it',
        organizations: [{ orgId: ORG, name: 'TerreFVG', role, type }],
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

describe('communications (Fase 2D)', () => {
  it('filters the companies by name, municipality and sector', () => {
    expect(filterTargets(TARGETS, { text: 'car', municipality: '', sector: '' })).toHaveLength(1);
    expect(
      filterTargets(TARGETS, { text: '', municipality: 'Cormons', sector: '' }).map((t) => t.orgId),
    ).toEqual(['o1', 'o3']);
    expect(choicesOf(TARGETS, 'municipality')).toEqual(['Cormons', 'Sgonico']);
  });

  it('lets a network write to chosen companies, skipping who refused the informative ones', async () => {
    let sent: unknown;
    api('OPERATOR', 'NETWORK', {
      'GET /network/communications/targets': () => ok(TARGETS),
      'GET /network/communications': () => ok([]),
      'POST /network/communications': (c) => {
        sent = c.body;
        return {
          status: 201,
          body: { success: true, data: { id: ID, recipients: 1, skipped: 1 } },
        };
      },
    });
    openAt('/comunicazioni/inviate');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('radio', { name: /Informativa/ }));
    await user.type(screen.getByLabelText('Titolo'), 'Fiera di primavera');
    await user.type(screen.getByLabelText('Testo'), 'Vi aspettiamo.');
    await user.click(screen.getByRole('radio', { name: /Aziende scelte/ }));
    await user.selectOptions(screen.getByLabelText('Comune'), 'Cormons');
    expect(screen.queryByRole('checkbox', { name: /Az. Carso/ })).toBeNull();
    await user.selectOptions(screen.getByLabelText('Comune'), '');
    await user.click(screen.getByRole('checkbox', { name: /Az. Collio/ }));
    await user.click(screen.getByRole('checkbox', { name: /Az. Carso/ }));
    // Az. Carso refused the informative ones: one company only.
    expect(screen.getByText(/La riceveranno 1 azienda/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Invia' }));
    await screen.findByText(/Comunicazione inviata a 1 azienda; 1 non ricevono/);
    expect(sent).toEqual({
      kind: 'INFO',
      title: 'Fiera di primavera',
      body: 'Vi aspettiamo.',
      confidential: false,
      recipients: { orgIds: ['o1', 'o2'] },
    });
  });

  it('shows a network who read and what was answered, and withdraws', async () => {
    let withdrawn = false;
    const detail = () => ({
      id: ID,
      shortId: 'c0000000',
      kind: 'SERVICE',
      title: 'Riunione dei soci',
      body: 'Il 15 dicembre.',
      confidential: false,
      createdAt: '2026-12-01T09:00:00.000Z',
      withdrawnAt: withdrawn ? '2026-12-01T10:00:00.000Z' : null,
      recipients: 2,
      read: 1,
      replies: 1,
      companies: [
        {
          orgId: 'o1',
          name: 'Az. Collio',
          municipality: 'Cormons',
          readAt: '2026-12-01T09:30:00.000Z',
        },
        { orgId: 'o3', name: 'Az. Friuli', municipality: 'Cormons', readAt: null },
      ],
      answers: [
        {
          id: 'r1',
          orgId: 'o1',
          organization: 'Az. Collio',
          body: 'Ci saremo.',
          createdAt: '2026-12-01T09:40:00.000Z',
        },
      ],
    });
    api('ADMIN', 'NETWORK', {
      [`GET /network/communications/${ID}`]: () => ok(detail()),
      'GET /network/communications': () => ok([]),
      [`POST /network/communications/${ID}/withdraw`]: () => {
        withdrawn = true;
        return ok({ withdrawnAt: '2026-12-01T10:00:00.000Z' });
      },
    });
    openAt(`/comunicazioni/inviate/${ID}`);
    const table = await screen.findByRole('table', { name: 'Lettura per azienda' });
    expect(within(table).getByText('non ancora letta')).toBeTruthy();
    expect(screen.getByText('Ci saremo.')).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Ritira la comunicazione' }));
    await user.click(screen.getByRole('button', { name: 'Sì, ritira' }));
    await waitFor(() =>
      expect(calls.some((c) => c.path === `/network/communications/${ID}/withdraw`)).toBe(true),
    );
  });

  it('lets a company read a communication and answer it', async () => {
    let sent: unknown;
    api('ADMIN', 'COMPANY', {
      'GET /communications': () =>
        ok([
          {
            id: ID,
            shortId: 'c0000000',
            network: 'TerreFVG',
            kind: 'SERVICE',
            title: 'Riunione dei soci',
            confidential: false,
            createdAt: '2026-12-01T09:00:00.000Z',
            readAt: null,
            withdrawn: false,
          },
        ]),
      [`GET /communications/${ID}`]: () =>
        ok({
          id: ID,
          shortId: 'c0000000',
          network: 'TerreFVG',
          kind: 'SERVICE',
          title: 'Riunione dei soci',
          body: 'Il 15 dicembre alle 18.',
          confidential: false,
          createdAt: '2026-12-01T09:00:00.000Z',
          readAt: '2026-12-01T09:30:00.000Z',
          withdrawn: false,
          canReply: true,
          answers: [],
        }),
      [`POST /communications/${ID}/replies`]: (c) => {
        sent = c.body;
        return { status: 201, body: { success: true, data: { id: 'r1' } } };
      },
    });
    openAt('/comunicazioni');
    const user = userEvent.setup();
    const table = await screen.findByRole('table', { name: 'Comunicazioni ricevute' });
    expect(within(table).getByText('da leggere')).toBeTruthy();
    // A company cannot write to companies.
    expect(screen.queryByRole('link', { name: /Scrivi alle aziende/ })).toBeNull();
    await user.click(within(table).getByRole('link', { name: 'Riunione dei soci' }));
    await screen.findByText('Il 15 dicembre alle 18.');
    await user.type(screen.getByLabelText('Rispondi'), 'Ci saremo.');
    await user.click(screen.getByRole('button', { name: 'Invia la risposta' }));
    await screen.findByText('Risposta inviata.');
    expect(sent).toEqual({ body: 'Ci saremo.' });
  });

  it('lets a company refuse the informative communications of a network', async () => {
    let sent: unknown;
    api('ADMIN', 'COMPANY', {
      'GET /memberships': () =>
        ok([
          {
            relationId: 'r-1',
            networkId: 'n-1',
            name: 'TerreFVG',
            type: 'NETWORK',
            status: 'ACTIVE',
            invitedAt: '2026-10-01T09:00:00.000Z',
            startedAt: '2026-10-02T09:00:00.000Z',
            infoCommunications: true,
          },
        ]),
      'PATCH /memberships/r-1/communications': (c) => {
        sent = c.body;
        return ok({ infoCommunications: false });
      },
    });
    openAt('/adesioni');
    const box = await screen.findByRole('checkbox', {
      name: 'Ricevi le comunicazioni informative',
    });
    const user = userEvent.setup();
    await user.click(box);
    await screen.findByText(/Non riceverai più le comunicazioni informative/);
    expect(sent).toEqual({ enabled: false });
  });
});
