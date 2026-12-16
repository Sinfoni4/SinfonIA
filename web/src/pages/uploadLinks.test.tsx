/**
 * Fase b: upload links in the dashboard, against a simulated API: the box that makes a link and
 * its QR, the page an external person opens, and the proposal confirmed in «Da smistare».
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { uploadLinkAddress, uploadLinksQuery } from '../api/uploadLinks';
import { App } from '../App';
import { SessionProvider } from '../session/session';

import { UploadLinksBox } from './UploadLinks';

type Call = {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  headers: Record<string, string>;
};
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const PRACTICE = 'p0000000-0000-4000-8000-000000000001';
const DOC = 'd0000000-0000-4000-8000-000000000001';
const TOKEN = 'T'.repeat(43);
const ok = (data: unknown, status = 200): Answer => ({ status, body: { success: true, data } });

let calls: Call[];

function api(routes: Record<string, (c: Call) => Answer>) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'op@azienda.it',
        organizations: [
          { orgId: ORG, name: 'Azienda', role: 'OPERATOR', type: 'COMPANY', module: 'agri' },
        ],
        platform: false,
        current: { orgId: ORG, role: 'OPERATOR' },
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
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : init.body,
        headers: (init.headers ?? {}) as Record<string, string>,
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

function renderAt(path: string, children = <App />) {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('sinfonia.lastOrganization', ORG);
  window.history.pushState({}, '', `/app${path}`);
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <BrowserRouter basename="/app">
        <SessionProvider>{children}</SessionProvider>
      </BrowserRouter>
    </QueryClientProvider>,
  );
}

const LINK = {
  id: 'l-1',
  label: 'Studio Rossi',
  message: 'Le fatture di dicembre',
  target: { kind: 'practice', practiceId: PRACTICE, title: 'Rimborso spese' },
  expiresAt: '2026-12-23T09:00:00Z',
  maxFiles: 10,
  filesReceived: 0,
  lastUsedAt: null,
  revokedAt: null,
  state: 'active',
  createdBy: { id: 'u-1', label: 'op@azienda.it' },
  mine: true,
  createdAt: '2026-12-16T09:00:00Z',
};

describe('helpers of upload links', () => {
  it('builds the list query and the address with the token after #', () => {
    expect(uploadLinksQuery({ kind: 'practice', practiceId: PRACTICE })).toBe(
      `/upload-links?practiceId=${PRACTICE}`,
    );
    expect(uploadLinksQuery({ kind: 'record', feature: 'trade_licenses', recordId: 'r-1' })).toBe(
      '/upload-links?feature=trade_licenses&recordId=r-1',
    );
    expect(uploadLinkAddress('https://synfonia.test', TOKEN)).toBe(
      `https://synfonia.test/app/carica#${TOKEN}`,
    );
  });
});

describe('the box of the links of a practice', () => {
  it('makes a link, shows its address and QR once, and revokes it', async () => {
    let made = false;
    let revoked = false;
    api({
      'GET /upload-links': () =>
        ok(made ? [{ ...LINK, state: revoked ? 'revoked' : 'active' }] : []),
      'POST /upload-links': () => {
        made = true;
        return ok({ link: LINK, token: TOKEN }, 201);
      },
      'POST /upload-links/l-1/revoke': () => {
        revoked = true;
        return ok({ ...LINK, state: 'revoked' });
      },
    });
    renderAt(
      '/pratiche',
      <UploadLinksBox target={{ kind: 'practice', practiceId: PRACTICE }} title="Rimborso spese" />,
    );
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Per chi è'), 'Studio Rossi');
    await user.type(screen.getByLabelText('Messaggio (facoltativo)'), 'Le fatture di dicembre');
    await user.selectOptions(screen.getByLabelText('Scade tra'), '3');
    await user.click(screen.getByRole('button', { name: 'Crea link' }));

    const address = (await screen.findByLabelText<HTMLInputElement>('Indirizzo del link')).value;
    expect(address).toBe(`${window.location.origin}/app/carica#${TOKEN}`);
    expect(screen.getByRole('img', { name: 'QR del link di caricamento' })).toBeTruthy();
    const created = calls.find((c) => c.method === 'POST' && c.path === '/upload-links');
    expect(created?.body).toEqual({
      target: { kind: 'practice', practiceId: PRACTICE },
      label: 'Studio Rossi',
      message: 'Le fatture di dicembre',
      days: 3,
      maxFiles: 10,
    });

    await user.click(await screen.findByRole('button', { name: 'Revoca' }));
    await waitFor(() => expect(screen.queryByLabelText('Indirizzo del link')).toBeNull());
    expect(await screen.findByText('revocato')).toBeTruthy();
  });
});

describe('the page of a link, for a person with no account', () => {
  it('shows the organization and the message, and sends files with the token in a header', async () => {
    api({
      'POST /upload-links/open': () =>
        ok({
          organization: 'Azienda Agricola Prova',
          label: 'Studio Rossi',
          message: 'Le fatture di dicembre',
          expiresAt: '2026-12-23T09:00:00Z',
          remaining: 2,
        }),
      'POST /upload-links/upload': () => ok({ received: true, remaining: 1 }, 201),
    });
    renderAt(`/carica#${TOKEN}`);
    expect(await screen.findByText('Azienda Agricola Prova')).toBeTruthy();
    expect(screen.getByText('Le fatture di dicembre')).toBeTruthy();
    // The token leaves the address bar at once.
    expect(window.location.hash).toBe('');
    expect(calls.find((c) => c.path === '/upload-links/open')?.body).toEqual({ token: TOKEN });

    const user = userEvent.setup();
    const file = new File(['%PDF-1.4'], 'fattura.pdf', { type: 'application/pdf' });
    await user.upload(screen.getByLabelText('File'), file);
    await user.click(screen.getByRole('button', { name: 'Invia 1 file' }));
    expect(await screen.findByText(/fattura\.pdf: Ricevuto/)).toBeTruthy();
    const upload = calls.find((c) => c.path === '/upload-links/upload');
    expect(upload?.headers['x-upload-token']).toBe(TOKEN);
    expect(upload?.query.toString()).toBe('');
    expect(screen.getByText(/Puoi inviare ancora 1 file/)).toBeTruthy();
  });

  it('closes the form when the link is revoked while the page is open', async () => {
    api({
      'POST /upload-links/open': () =>
        ok({
          organization: 'Azienda Agricola Prova',
          label: 'Studio Rossi',
          message: null,
          expiresAt: '2026-12-23T09:00:00Z',
          remaining: 9,
        }),
      'POST /upload-links/upload': () => ({
        status: 404,
        body: {
          success: false,
          error: {
            code: 'UPLOAD_LINK_UNAVAILABLE',
            message: 'Questo link non è valido o non è più attivo.',
          },
        },
      }),
    });
    renderAt(`/carica#${TOKEN}`);
    const user = userEvent.setup();
    await user.upload(await screen.findByLabelText('File'), [
      new File(['%PDF-1.4'], 'uno.pdf', { type: 'application/pdf' }),
      new File(['%PDF-1.4'], 'due.pdf', { type: 'application/pdf' }),
    ]);
    await user.click(screen.getByRole('button', { name: 'Invia 2 file' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Questo link non è valido o non è più attivo.',
    );
    // No count of files left, no form; the second file is not even tried.
    expect(screen.queryByText(/Puoi inviare ancora/)).toBeNull();
    expect(screen.queryByLabelText('File')).toBeNull();
    expect(screen.getByText(/uno\.pdf: Non inviato/)).toBeTruthy();
    expect(calls.filter((c) => c.path === '/upload-links/upload')).toHaveLength(1);
    expect(sessionStorage.getItem('sinfonia.uploadLinkToken')).toBeNull();
  });

  it('gives the one message of the server for a link not in force', async () => {
    api({
      'POST /upload-links/open': () => ({
        status: 404,
        body: {
          success: false,
          error: {
            code: 'UPLOAD_LINK_UNAVAILABLE',
            message: 'Questo link non è valido o non è più attivo.',
          },
        },
      }),
    });
    renderAt(`/carica#${TOKEN}`);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Questo link non è valido o non è più attivo.',
    );
    expect(screen.queryByLabelText('File')).toBeNull();
  });
});

describe('Da smistare: a file from a link', () => {
  it('shows where it came from and confirms the proposed practice with one click', async () => {
    let sorted = false;
    const fromLink = {
      id: DOC,
      title: 'Fattura di dicembre',
      category: 'other',
      categoryLabel: 'Altro',
      documentDate: null,
      expiresOn: null,
      daysLeft: null,
      source: 'link',
      uploadedBy: { id: 'u-1', label: 'op@azienda.it' },
      mine: true,
      verification: 'TO_REVIEW',
      verifiedAt: null,
      rejectionReason: null,
      visibility: 'ORGANIZATION',
      retainUntil: null,
      practice: null,
      notes: null,
      archived: null,
      file: null,
      toSort: true,
      link: {
        label: 'Studio Rossi',
        proposal: { kind: 'practice', practiceId: PRACTICE, title: 'Rimborso spese' },
      },
      createdAt: '2026-12-16T09:00:00Z',
      updatedAt: '2026-12-16T09:00:00Z',
    };
    const page = (items: unknown[]) =>
      ok({
        items,
        page: 1,
        limit: 50,
        total: items.length,
        totalPages: 1,
        categories: [],
        can: { upload: true, manage: true, validate: true, confidential: false },
      });
    api({
      'GET /documents': (c) =>
        c.query.get('toSort') === 'true' && !sorted ? page([fromLink]) : page([]),
      'GET /email-intake': () => ok({ enabled: false, address: null, pending: [] }),
      'GET /practices': () => ok({ items: [], total: 0, page: 1, limit: 50, totalPages: 1 }),
      [`POST /documents/${DOC}/sort`]: () => {
        sorted = true;
        return ok({ ...fromLink, toSort: false });
      },
    });
    renderAt('/archivio');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Da smistare' }));
    expect(
      await screen.findByText(
        'Arrivato dal link «Studio Rossi» · proposta: pratica «Rimborso spese»',
      ),
    ).toBeTruthy();
    expect(screen.getByLabelText('Oppure altrove')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Conferma la proposta' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === `/documents/${DOC}/sort`)?.body).toEqual({
        kind: 'practice',
        practiceId: PRACTICE,
      }),
    );
  });
});
