/**
 * Fase 6A-1: a delegation to a CAA proposes its scopes, and a CAA sees the companies it assists,
 * against a simulated API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { endDateIn } from '../api/delegations';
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

describe('the CAA (Fase 6A-1)', () => {
  it('names the organization of the code and proposes the scopes of a CAA', async () => {
    stub(
      { role: 'ADMIN', type: 'COMPANY', module: 'agri' },
      {
        [`GET /grants/grantee/${CAA}`]: () =>
          ok({ orgId: CAA, name: 'CAA Friuli (dato dimostrativo)', type: 'CAA' }),
        'POST /grants': () => ({ status: 201, body: { success: true, data: { id: 'g-9' } } }),
      },
    );
    openAt('/deleghe');
    await userEvent.type(await screen.findByLabelText("Codice dell'organizzazione"), CAA);
    expect(
      await screen.findByText(
        'CAA Friuli (dato dimostrativo) · CAA (centro di assistenza agricola)',
      ),
    ).toBeTruthy();
    expect(screen.getByText(/È un CAA: sono già scelti gli ambiti/)).toBeTruthy();
    const checked = (label: RegExp | string) =>
      screen.getByLabelText<HTMLInputElement>(label).checked;
    expect(checked(/Comprende le campagne PAC/)).toBe(true);
    expect(checked(/Comprende l'archivio dei documenti/)).toBe(true);
    expect(checked(/Comprende i terreni/)).toBe(true);
    expect(checked(/Comprende il profilo aziendale/)).toBe(true);
    expect(checked('Quaderno di campagna')).toBe(true);
    // The company can take any of them away.
    await userEvent.click(screen.getByLabelText(/Comprende i terreni/));
    await userEvent.click(screen.getByRole('button', { name: 'Concedi la delega' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST' && c.path === '/grants')?.body).toEqual({
        grantee: { orgId: CAA },
        operations: ['READ', 'UPDATE', 'EXPORT'],
        validUntil: endDateIn(3),
        registers: ['field_book'],
        profile: true,
        documents: true,
        pac: true,
      }),
    );
  });

  it('says when a code belongs to no active organization', async () => {
    stub({ role: 'ADMIN', type: 'COMPANY', module: 'agri' }, {});
    openAt('/deleghe');
    await userEvent.type(await screen.findByLabelText("Codice dell'organizzazione"), CAA);
    expect(
      await screen.findByText('Nessuna organizzazione attiva con questo codice.'),
    ).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>(/Comprende le campagne PAC/).checked).toBe(
      false,
    );
  });

  it('lists the companies a CAA assists, with their campaign of the year', async () => {
    stub(
      { role: 'OPERATOR', type: 'CAA' },
      {
        'GET /grants/assisted': () =>
          ok([
            {
              grantId: 'g-1',
              orgId: 'o-1',
              name: 'Azienda Collio (dato dimostrativo)',
              validUntil: '2027-01-20T22:59:59.000Z',
              daysLeft: 47,
              operations: ['READ', 'UPDATE', 'EXPORT'],
              pac: true,
              documents: true,
              land: false,
              profile: false,
              registers: [{ id: 'field_book', label: 'Quaderno di campagna' }],
              pacOff: false,
              campaign: {
                id: 'c-1',
                year: 2026,
                state: 'COLLECTING',
                stateLabel: 'In raccolta',
                interventions: 2,
                area: 35_000,
                blockers: 1,
              },
            },
            {
              grantId: 'g-2',
              orgId: 'o-2',
              name: 'Azienda Carso (dato dimostrativo)',
              validUntil: '2026-12-20T22:59:59.000Z',
              daysLeft: 16,
              operations: ['READ'],
              pac: true,
              documents: false,
              land: false,
              profile: false,
              registers: [],
              pacOff: true,
              campaign: null,
            },
          ]),
      },
    );
    openAt('/aziende-assistite');
    expect(
      await screen.findByRole('heading', { name: 'Aziende assistite', level: 1 }),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Aziende assistite' })).toBeTruthy();
    expect(await screen.findByText('Azienda Collio (dato dimostrativo)')).toBeTruthy();
    expect(
      screen.getByText(
        'Delega: campagne PAC, documenti, Quaderno di campagna, pratiche · fino al 20/01/2027',
      ),
    ).toBeTruthy();
    expect(screen.getByText(/1 adempimento blocca «pronta»/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Apri la campagna 2026' }).getAttribute('href')).toBe(
      '/app/deleghe/g-1/campagne-pac?campagna=c-1&da=assistite',
    );
    expect(
      screen.getByText('Delega: campagne PAC, pratiche · scade il 20/12/2026, tra 16 giorni'),
    ).toBeTruthy();
    expect(screen.getByText('L’azienda non ha attivato le campagne PAC.')).toBeTruthy();
  });
});
