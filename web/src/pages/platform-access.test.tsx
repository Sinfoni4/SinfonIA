/**
 * A3-4: a company lets who works on SinfonIA read its data: the request and the reading in the
 * console, the answer, the notice and the log in the dashboard, against a simulated API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

import type { PlatformAccess } from '../api/platform-access';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ID = 'b0000000-0000-4000-8000-000000000001';
const PRACTICE = 'c0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });
const PRACTICES = { id: 'practices', label: 'Pratiche' };
const DOCUMENTS = { id: 'documents', label: 'Archivio dei documenti (solo l’elenco)' };
const pending: PlatformAccess = {
  id: ID,
  organization: { id: ORG, name: 'Cooperativa Alfa' },
  requester: { email: 'tecnico@sinfonia.it', staff: 'TECHNICIAN' },
  reason: 'La scadenza non si vede',
  requestedParts: [PRACTICES, DOCUMENTS],
  requestedHours: 4,
  status: 'PENDING',
  createdAt: '2027-01-02T09:00:00Z',
  answerBy: '2027-01-05T09:00:00Z',
  decidedBy: null,
  decidedAt: null,
  grantedParts: [],
  validUntil: null,
  closedBy: null,
  closedAt: null,
};
const active: PlatformAccess = {
  ...pending,
  status: 'ACTIVE',
  decidedBy: 'capo@alfa.it',
  decidedAt: '2027-01-02T10:00:00Z',
  grantedParts: [PRACTICES],
  validUntil: '2027-01-02T12:00:00Z',
};
const ORGANIZATION = {
  id: ORG,
  name: 'Cooperativa Alfa',
  type: 'COOPERATIVE',
  status: 'ACTIVE',
  module: 'generic',
  createdAt: '2026-10-01T10:00:00Z',
  members: 4,
  practices: 12,
  lastActivityAt: null,
  scheduledExport: false,
  webhook: false,
  deactivatedAt: null,
  administrators: [],
  pendingInvitations: 0,
};

let calls: Call[];
const posted = (path: string) => calls.filter((c) => c.method === 'POST' && c.path === path);

function open(path: string, routes: Record<string, () => Answer>, role = 'ADMIN') {
  calls = [];
  const console_ = path.startsWith('/piattaforma');
  const base: Record<string, () => Answer> = {
    'POST /auth/platform-token': () => ok({ accessToken: 'ptok', expiresIn: 600 }),
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'capo@alfa.it',
        organizations: [{ orgId: ORG, name: 'Cooperativa Alfa', role }],
        platform: console_,
        current: { orgId: ORG, role },
      }),
    'GET /platform/me': () =>
      ok({ userId: 'u-1', email: 'tecnico@sinfonia.it', staff: 'TECHNICIAN', organizations: [] }),
    [`GET /platform/organizations/${ORG}`]: () => ok(ORGANIZATION),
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
      const answer = (routes[key] ?? base[key])?.() ?? {
        status: 404,
        body: { success: false, error: { code: 'NOT_FOUND', message: 'x' } },
      };
      return Promise.resolve(
        new Response(answer.status === 204 ? null : JSON.stringify(answer.body), {
          status: answer.status,
        }),
      );
    }),
  );
  localStorage.clear();
  localStorage.setItem('sinfonia.lastOrganization', console_ ? 'platform' : ORG);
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

describe('the company (A3-4)', () => {
  it('reduces the parts and the hours, then accepts', async () => {
    let now = pending;
    open('/accesso-sinfonia', {
      'GET /sinfonia-access': () => ok({ items: [now], mayAnswer: true }),
      [`POST /sinfonia-access/${ID}/accept`]: () => {
        now = active;
        return ok(active);
      },
    });
    const card = within(await screen.findByRole('region', { name: 'Richiesta di accesso' }));
    expect(card.getByText(/La scadenza non si vede/)).toBeTruthy();
    await userEvent.click(card.getByLabelText(DOCUMENTS.label));
    await userEvent.selectOptions(card.getByLabelText('Per quanto'), '2');
    // Never more hours than asked.
    expect(card.queryByRole('option', { name: '5 ore' })).toBeNull();
    await userEvent.click(card.getByRole('button', { name: 'Accetta' }));
    await waitFor(() =>
      expect(posted(`/sinfonia-access/${ID}/accept`)[0]?.body).toEqual({
        parts: ['practices'],
        hours: 2,
      }),
    );
    const notice = within(await screen.findByRole('region', { name: 'Accesso di SinfonIA' }));
    expect(await notice.findByText(/può consultare i dati/)).toBeTruthy();
  });

  it('cannot accept nothing, and refuses', async () => {
    open('/accesso-sinfonia', {
      'GET /sinfonia-access': () => ok({ items: [pending], mayAnswer: true }),
      [`POST /sinfonia-access/${ID}/refuse`]: () => ok({ ...pending, status: 'REFUSED' }),
    });
    const card = within(await screen.findByRole('region', { name: 'Richiesta di accesso' }));
    await userEvent.click(card.getByLabelText(PRACTICES.label));
    await userEvent.click(card.getByLabelText(DOCUMENTS.label));
    const accept = card.getByRole('button', { name: 'Accetta' });
    expect((accept as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(card.getByRole('button', { name: 'Rifiuta' }));
    await waitFor(() => expect(posted(`/sinfonia-access/${ID}/refuse`)).toHaveLength(1));
  });

  it('closes from the notice on any page, and reads what was looked at', async () => {
    let now: PlatformAccess = active;
    open('/accesso-sinfonia', {
      'GET /sinfonia-access': () => ok({ items: [now], mayAnswer: false }),
      [`GET /sinfonia-access/${ID}/readings`]: () =>
        ok([
          { at: '2027-01-02T10:05:00Z', part: PRACTICES, action: 'read', object: 'Bando 2027' },
          { at: '2027-01-02T10:04:00Z', part: PRACTICES, action: 'list', object: null },
        ]),
      [`POST /sinfonia-access/${ID}/close`]: () => {
        now = { ...active, status: 'CLOSED', closedAt: '2027-01-02T10:10:00Z' };
        return { status: 204 };
      },
    });
    await userEvent.click(
      await screen.findByRole('button', { name: 'Mostra che cosa è stato letto' }),
    );
    expect(await screen.findByText(/Pratiche: «Bando 2027»/)).toBeTruthy();
    expect(screen.getByText(/Pratiche: elenco/)).toBeTruthy();
    const notice = within(screen.getByRole('region', { name: 'Accesso di SinfonIA' }));
    await userEvent.click(notice.getByRole('button', { name: 'Chiudi l’accesso' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Accesso di SinfonIA' })).toBeNull(),
    );
  });

  it('asks nothing for a collaborator, who has no such page in the menu', async () => {
    open('/', {}, 'MEMBER');
    await screen.findByRole('navigation', { name: 'Sezioni' });
    expect(screen.queryByText('Accesso di SinfonIA')).toBeNull();
    expect(calls.some((c) => c.path === '/sinfonia-access')).toBe(false);
  });
});

describe('the console (A3-4)', () => {
  it('asks with parts, hours, reason and a code', async () => {
    open(`/piattaforma/organizzazioni/${ORG}`, {
      'GET /platform/access': () => ok([]),
      [`GET /platform/organizations/${ORG}/access`]: () =>
        ok({ parts: [PRACTICES, DOCUMENTS], items: [] }),
      [`POST /platform/organizations/${ORG}/access`]: () => ok(pending),
    });
    const card = within(await screen.findByRole('region', { name: 'Consultare i dati' }));
    await userEvent.click(card.getByRole('button', { name: 'Chiedi l’accesso…' }));
    const send = card.getByRole('button', { name: 'Invia la richiesta' });
    await userEvent.click(card.getByLabelText(PRACTICES.label));
    await userEvent.type(card.getByLabelText(/^Motivo/), 'La scadenza non si vede');
    expect((send as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(card.getByLabelText('Codice di conferma'), '654321');
    await userEvent.click(send);
    await waitFor(() =>
      expect(posted(`/platform/organizations/${ORG}/access`)[0]?.body).toEqual({
        parts: ['practices'],
        hours: 4,
        reason: 'La scadenza non si vede',
        verification: { code: '654321' },
      }),
    );
  });

  it('reads the parts granted under a notice, and takes the data away at the end', async () => {
    let list = [active];
    const row = {
      id: PRACTICE,
      name: 'Bando 2027',
      typeLabel: 'Contributo',
      status: 'CREATED',
      priority: 'NORMAL',
      waitingOnCompany: false,
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    };
    open(`/piattaforma/accessi/${ID}`, {
      'GET /platform/access': () => ok(list),
      [`GET /platform/access/${ID}/practices`]: () =>
        ok({ items: [row], total: 1, page: 1, totalPages: 1 }),
      [`GET /platform/access/${ID}/practices/${PRACTICE}`]: () =>
        ok({
          ...row,
          subState: null,
          cancelledAt: null,
          cancelReason: null,
          fields: [{ label: 'Importo', value: 1200 }],
          attachments: [
            {
              id: 'x',
              fileName: 'visura.pdf',
              mimeType: 'application/pdf',
              fileSize: 2048,
              createdAt: '2026-12-01T10:00:00Z',
              validatedAt: null,
              rejectedAt: null,
            },
          ],
          checklist: [{ key: 'v', label: 'Visura', required: true, state: 'to_verify' }],
        }),
      [`POST /platform/access/${ID}/end`]: () => {
        list = [];
        return { status: 204 };
      },
    });
    const notice = within(await screen.findByRole('region', { name: 'Accessi aperti' }));
    expect(screen.queryByRole('link', { name: DOCUMENTS.label })).toBeNull();
    await userEvent.click(await screen.findByRole('link', { name: 'Bando 2027' }));
    expect(await screen.findByText('1200')).toBeTruthy();
    expect(screen.getByText(/Visura: da verificare/)).toBeTruthy();
    // The name of the file, never a way to open it.
    expect(screen.getByText(/visura\.pdf/).closest('a')).toBeNull();
    await userEvent.click(notice.getByRole('button', { name: 'Chiudi l’accesso' }));
    expect(await screen.findByRole('heading', { name: 'Accesso non aperto' })).toBeTruthy();
    expect(screen.queryByText('1200')).toBeNull();
  });

  it('reads a module as the server tells it, by year and one object at a time', async () => {
    const LAND = { id: 'land', label: 'Terreni' };
    const PAC = { id: 'pac', label: 'Campagne PAC' };
    const BOOK = { id: 'sector:field_book', label: 'Quaderno di campagna' };
    open(`/piattaforma/accessi/${ID}/land`, {
      'GET /platform/access': () => ok([{ ...active, grantedParts: [LAND, PAC, BOOK] }]),
      [`GET /platform/access/${ID}/parts/land`]: () =>
        ok({
          choice: { key: 'year', label: 'Campagna', value: '2027', options: ['2027', '2026'] },
          sections: [
            { title: 'Superfici', facts: [{ label: 'In conduzione', value: '12,5 ha' }] },
            { title: 'Particelle', columns: ['Particella'], rows: [] },
          ],
        }),
      [`GET /platform/access/${ID}/parts/pac`]: () =>
        ok({
          sections: [
            {
              title: 'Campagne',
              columns: ['Anno', 'Stato'],
              rows: [{ id: PRACTICE, cells: ['2027', 'In preparazione'] }],
            },
          ],
        }),
      [`GET /platform/access/${ID}/parts/pac/${PRACTICE}`]: () =>
        ok({ title: 'Campagna PAC 2027', sections: [] }),
      [`GET /platform/access/${ID}/parts/sector-field_book`]: () =>
        ok({ page: 1, totalPages: 2, sections: [] }),
    });
    expect(await screen.findByText('12,5 ha')).toBeTruthy();
    expect(screen.getByText('Nessuna voce.')).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText('Campagna'), '2026');
    const landCalls = () => calls.filter((c) => c.path.endsWith('/parts/land'));
    await waitFor(() => expect(landCalls()).toHaveLength(2));
    const parts = within(screen.getByRole('navigation', { name: 'Parti concesse' }));
    await userEvent.click(parts.getByRole('link', { name: 'Campagne PAC' }));
    await userEvent.click(await screen.findByRole('link', { name: '2027' }));
    expect(await screen.findByRole('heading', { name: 'Campagna PAC 2027' })).toBeTruthy();
    await userEvent.click(parts.getByRole('link', { name: 'Quaderno di campagna' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Successiva' }));
    await waitFor(() =>
      expect(calls.filter((c) => c.path.endsWith('/sector-field_book'))).toHaveLength(2),
    );
  });
});
