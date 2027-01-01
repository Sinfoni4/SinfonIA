/**
 * FE2: practices list with filters and pages, new practice, allowed state changes with
 * confirmation, attachments upload, download and data read, against a simulated API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; query: URLSearchParams; body: unknown };
// raw: a file body as text (a jsdom Blob is not accepted by the Response of every Node version).
type Answer = { status: number; body?: unknown; headers?: Record<string, string>; raw?: string };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ME = 'u0000000-0000-4000-8000-000000000001';
const OTHER = 'u0000000-0000-4000-8000-000000000002';
const P1 = 'p0000000-0000-4000-8000-000000000001';

const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const practice = (over: Record<string, unknown> = {}) => ({
  id: P1,
  userId: ME,
  status: 'CREATED',
  name: 'Mario Rossi',
  kind: 'generic',
  typeLabel: 'Generica',
  summary: '',
  createdAt: '2026-10-20T10:00:00.000Z',
  updatedAt: '2026-10-29T10:00:00.000Z',
  ...over,
});

/** What the server says of a collaborator, for the practices (src/core/authz/permissions.ts). */
const OWN = Object.fromEntries(
  [
    'practice.read',
    'practice.create',
    'practice.comment',
    'attachment.read',
    'attachment.create',
    'document.read',
    'document.create',
  ].map((p) => [p, 'own']),
);

let calls: Call[];

function api(role: 'ADMIN' | 'MEMBER', routes: Record<string, (c: Call) => Answer>) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: ME,
        email: 'mario@coop.it',
        organizations: [{ orgId: ORG, name: 'Cooperativa', role }],
        current: {
          orgId: ORG,
          role,
          ...(role === 'MEMBER' ? { scopes: OWN, permissions: Object.keys(OWN) } : {}),
        },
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
        body:
          init.body instanceof FormData
            ? Object.fromEntries(
                [...init.body.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : v.name]),
              )
            : typeof init.body === 'string'
              ? (JSON.parse(init.body) as unknown)
              : undefined,
      };
      calls.push(call);
      const key = `${call.method} ${call.path}`;
      const answer = (routes[key] ?? base[key])?.(call) ?? {
        status: 404,
        body: { success: false, error: { code: 'NOT_FOUND', message: 'x' } },
      };
      return Promise.resolve(
        new Response(answer.raw ?? JSON.stringify(answer.body), {
          status: answer.status,
          headers: answer.headers,
        }),
      );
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

describe('practices (FE2)', () => {
  it('lists practices with search, status, «solo le mie» and pages', async () => {
    api('ADMIN', {
      'GET /practices': (c) =>
        ok({
          items: [
            practice(),
            practice({ id: 'p2', name: 'Anna Bianchi', userId: OTHER, status: 'COMPLETED' }),
          ],
          total: 25,
          page: Number(c.query.get('page')),
          limit: 20,
          totalPages: 2,
        }),
    });
    openAt('/pratiche');
    const user = userEvent.setup();
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('link', { name: 'Mario Rossi' })).toBeTruthy();
    expect(within(table).getByText('Completata')).toBeTruthy();
    expect(within(table).getAllByText('mia')).toHaveLength(1);

    await user.type(screen.getByRole('searchbox'), 'Rossi');
    await user.selectOptions(screen.getByLabelText('Stato'), 'CREATED');
    await user.click(screen.getByLabelText('Solo le mie'));
    await user.click(screen.getByRole('button', { name: 'Cerca' }));
    await user.click(screen.getByRole('button', { name: 'Successiva' }));
    await waitFor(() => {
      const last = calls.filter((c) => c.path === '/practices').at(-1)!;
      expect(Object.fromEntries(last.query)).toMatchObject({
        search: 'Rossi',
        status: 'CREATED',
        userId: ME,
        page: '2',
      });
    });
  });

  it('hides a column from «Colonne» and asks for more rows per page', async () => {
    api('ADMIN', {
      'GET /practices': (c) =>
        ok({
          items: [practice()],
          total: 1,
          page: 1,
          limit: Number(c.query.get('limit')),
          totalPages: 1,
        }),
    });
    openAt('/pratiche');
    const user = userEvent.setup();
    const table = await screen.findByRole('table', { name: 'Elenco delle pratiche' });
    expect(within(table).getByRole('columnheader', { name: 'Tipo' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Colonne' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Tipo' }));
    expect(within(table).queryByRole('columnheader', { name: 'Tipo' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(
      calls
        .filter((c) => c.path === '/practices')
        .at(-1)!
        .query.get('limit'),
    ).toBe('20');
    await user.selectOptions(screen.getByLabelText('Righe per pagina'), '50');
    await waitFor(() =>
      expect(
        calls
          .filter((c) => c.path === '/practices')
          .at(-1)!
          .query.get('limit'),
      ).toBe('50'),
    );
  });

  it('does not offer «solo le mie» to a MEMBER, who sees only their own anyway', async () => {
    api('MEMBER', {
      'GET /practices': () =>
        ok({ items: [practice()], total: 1, page: 1, limit: 20, totalPages: 1 }),
    });
    openAt('/pratiche');
    await screen.findByRole('table');
    expect(screen.queryByLabelText('Solo le mie')).toBeNull();
  });

  it('creates a practice and opens it', async () => {
    api('ADMIN', {
      'POST /practices': () => ({ status: 201, body: { success: true, data: practice() } }),
      'GET /practices/:id': () => ok({}),
      [`GET /practices/${P1}`]: () => ok({ ...practice(), allowedTransitions: [] }),
      [`GET /practices/${P1}/attachments`]: () => ok([]),
    });
    openAt('/pratiche/nuova');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Nome'), 'Mario Rossi');
    await user.click(screen.getByRole('button', { name: 'Crea pratica' }));
    expect(await screen.findByRole('heading', { name: 'Mario Rossi' })).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST' && c.path === '/practices')?.body).toEqual({
      name: 'Mario Rossi',
      kind: 'generic',
    });
  });

  it('offers only the allowed state changes, and asks before applying one', async () => {
    let status = 'CREATED';
    api('ADMIN', {
      [`GET /practices/${P1}`]: () =>
        ok({
          ...practice({ status }),
          allowedTransitions: status === 'CREATED' ? ['VALIDATED', 'SUBMITTED'] : [],
        }),
      [`GET /practices/${P1}/attachments`]: () => ok([]),
      [`POST /practices/${P1}/transition`]: (c) => {
        status = (c.body as { nextState: string }).nextState;
        return ok(practice({ status }));
      },
    });
    openAt(`/pratiche/${P1}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Valida' }));
    expect(screen.getByText('Confermi «Valida» per questa pratica?')).toBeTruthy();
    expect(calls.some((c) => c.path.endsWith('/transition'))).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Conferma' }));
    expect(await screen.findByText('In verifica (validata)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Valida' })).toBeNull();
  });

  it('shows the data read from an attachment and downloads it as a file', async () => {
    const created = vi.fn(() => 'blob:x');
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() }),
    );
    api('ADMIN', {
      [`GET /practices/${P1}`]: () =>
        ok({ ...practice({ userId: OTHER }), allowedTransitions: [] }),
      [`GET /practices/${P1}/attachments`]: () =>
        ok([
          {
            id: 'att-1',
            practiceId: P1,
            fileName: 'fattura.pdf',
            mimeType: 'application/pdf',
            fileSize: 20480,
            ocrStatus: 'COMPLETED',
            ocrResult: {
              documentType: 'invoice',
              supplierName: 'Ferramenta Srl',
              totalAmount: 122,
              currency: 'EUR',
              reviewRequired: true,
              warnings: ['Data non leggibile'],
            },
            createdAt: '2026-10-29T10:00:00.000Z',
          },
        ]),
      [`GET /practices/${P1}/attachments/att-1/download`]: () => ({
        status: 200,
        raw: '%PDF-1.4 test',
        headers: { 'content-disposition': 'attachment; filename="fattura.pdf"' },
      }),
    });
    openAt(`/pratiche/${P1}`);
    const user = userEvent.setup();
    expect(await screen.findByText('fattura.pdf')).toBeTruthy();
    expect(screen.getByText(/Dati letti: Fattura/)).toBeTruthy();
    expect(screen.getByText('Ferramenta Srl')).toBeTruthy();
    expect(screen.getByText('da verificare')).toBeTruthy();
    // Someone else's practice: no upload form (attachments go only to one's own practices).
    expect(screen.queryByRole('button', { name: 'Carica' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Scarica' }));
    await waitFor(() => expect(created).toHaveBeenCalled());
  });

  it('uploads a document with its hint on an own practice', async () => {
    let uploaded = false;
    api('MEMBER', {
      [`GET /practices/${P1}`]: () => ok({ ...practice(), allowedTransitions: [] }),
      [`GET /practices/${P1}/attachments`]: () => ok([]),
      [`POST /practices/${P1}/attachments`]: () => {
        uploaded = true;
        return { status: 201, body: { success: true, data: {} } };
      },
    });
    openAt(`/pratiche/${P1}`);
    const user = userEvent.setup();
    const file = new File(['%PDF'], 'ricevuta.pdf', { type: 'application/pdf' });
    await user.upload(await screen.findByLabelText('File (PDF o immagine)'), file);
    await user.type(screen.getByLabelText('Che documento è? (facoltativo)'), 'ricevuta');
    await user.click(screen.getByRole('button', { name: 'Carica' }));
    expect(await screen.findByText('Documento caricato.')).toBeTruthy();
    expect(uploaded).toBe(true);
    const post = calls.find((c) => c.method === 'POST' && c.path.endsWith('/attachments'));
    expect(post?.body).toEqual({ hint: 'ricevuta', file: 'ricevuta.pdf' });
  });

  it('asks before uploading a file already sent, and sends it again on request (AGX-01)', async () => {
    api('MEMBER', {
      [`GET /practices/${P1}`]: () => ok({ ...practice(), allowedTransitions: [] }),
      [`GET /practices/${P1}/attachments`]: () => ok([]),
      [`POST /practices/${P1}/attachments`]: (c) =>
        c.query.get('allowDuplicate') === 'true'
          ? { status: 201, body: { success: true, data: {} } }
          : {
              status: 409,
              body: {
                success: false,
                error: {
                  code: 'DUPLICATE_ATTACHMENT',
                  message: 'Hai già caricato questo file il 01/11/2026 nella pratica «Rossi».',
                },
              },
            },
    });
    openAt(`/pratiche/${P1}`);
    const user = userEvent.setup();
    const file = new File(['%PDF'], 'ricevuta.pdf', { type: 'application/pdf' });
    await user.upload(await screen.findByLabelText('File (PDF o immagine)'), file);
    await user.click(screen.getByRole('button', { name: 'Carica' }));
    expect(await screen.findByText(/Hai già caricato questo file/)).toBeTruthy();
    expect(screen.queryByText('Documento caricato.')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Carica comunque' }));
    expect(await screen.findByText('Documento caricato.')).toBeTruthy();
    const posts = calls.filter((c) => c.method === 'POST' && c.path.endsWith('/attachments'));
    expect(posts.map((c) => c.query.get('allowDuplicate'))).toEqual([null, 'true']);
  });
  it('shows the fields of the module with their labels, and the step', async () => {
    api('ADMIN', {
      [`GET /practices/${P1}`]: () =>
        ok({
          ...practice({
            kind: 'agri',
            status: 'SUBMITTED',
            subState: 'under_review',
            fields: { dueDate: '2027-01-31', procedure: 'csr', unknown: 'x' },
          }),
          allowedTransitions: [],
        }),
      [`GET /practices/${P1}/attachments`]: () => ok([]),
      'GET /modules/current': () =>
        ok({
          id: 'agri',
          label: 'Agricoltura',
          description: '',
          defaultKind: 'agri',
          deadlineCategories: [],
          practiceTypes: [
            {
              kind: 'agri',
              label: 'Agricola',
              typeLabel: 'agricultural practice',
              fields: [
                {
                  key: 'procedure',
                  label: 'Procedimento',
                  type: 'choice',
                  options: [{ value: 'csr', label: 'Bando di sviluppo rurale' }],
                },
                { key: 'campaignYear', label: 'Anno della campagna', type: 'number' },
                { key: 'dueDate', label: 'Termine di presentazione', type: 'date' },
              ],
              subStates: [{ key: 'under_review', label: 'In istruttoria', during: ['SUBMITTED'] }],
              expectedDocuments: [],
            },
          ],
        }),
    });
    openAt(`/pratiche/${P1}`);
    const facts = await screen.findByText('Procedimento');
    const list = facts.closest('dl')!;
    expect(within(list).getByText('Bando di sviluppo rurale')).toBeTruthy();
    expect(within(list).getByText('31/01/2027')).toBeTruthy();
    expect(within(list).getByText('In istruttoria')).toBeTruthy();
    // Not given, or not declared by the module: not shown.
    expect(within(list).queryByText('Anno della campagna')).toBeNull();
    expect(within(list).queryByText('x')).toBeNull();
  });

  it('opens a practice for another person of the organization (AGX-03)', async () => {
    api('ADMIN', {
      'GET /practices/holders': () =>
        ok([
          { userId: ME, email: 'mario@coop.it', role: 'ADMIN' },
          { userId: OTHER, email: 'anna@azienda.it', role: 'MEMBER' },
        ]),
      'POST /practices': () => ({
        status: 201,
        body: { success: true, data: practice({ holderUserId: OTHER }) },
      }),
      [`GET /practices/${P1}`]: () =>
        ok({ ...practice({ holderUserId: OTHER }), allowedTransitions: [] }),
      [`GET /practices/${P1}/attachments`]: () => ok([]),
    });
    openAt('/pratiche/nuova');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Nome'), 'Domanda PAC');
    const holder = await screen.findByLabelText('Aperta per');
    // The creator is not offered: «Me stesso» is the default.
    expect(within(holder).queryByText('mario@coop.it')).toBeNull();
    await user.selectOptions(holder, OTHER);
    expect(screen.getByText(/La persona vedrà la pratica/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Crea pratica' }));
    expect(await screen.findByRole('heading', { name: 'Mario Rossi' })).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST' && c.path === '/practices')?.body).toEqual({
      name: 'Domanda PAC',
      kind: 'generic',
      holderUserId: OTHER,
    });
  });

  it('shows the farmer a practice opened for them, with the upload form (AGX-03)', async () => {
    api('MEMBER', {
      [`GET /practices/${P1}`]: () =>
        ok({ ...practice({ userId: OTHER, holderUserId: ME }), allowedTransitions: [] }),
      [`GET /practices/${P1}/attachments`]: () => ok([]),
    });
    openAt(`/pratiche/${P1}`);
    expect(await screen.findByText('tu')).toBeTruthy();
    expect(screen.getByLabelText('File (PDF o immagine)')).toBeTruthy();
    // A member does not choose the holder, and does not ask for the list.
    expect(calls.some((c) => c.path === '/practices/holders')).toBe(false);
  });

  it('lets an administrator change the holder of a practice (AGX-03)', async () => {
    let holderUserId: string | null = null;
    api('ADMIN', {
      'GET /practices/holders': () =>
        ok([
          { userId: ME, email: 'mario@coop.it', role: 'ADMIN' },
          { userId: OTHER, email: 'anna@azienda.it', role: 'MEMBER' },
        ]),
      [`GET /practices/${P1}`]: () => ok({ ...practice({ holderUserId }), allowedTransitions: [] }),
      [`GET /practices/${P1}/attachments`]: () => ok([]),
      [`POST /practices/${P1}/holder`]: (c) => {
        holderUserId = (c.body as { userId: string | null }).userId;
        return ok({ holderUserId });
      },
    });
    openAt(`/pratiche/${P1}`);
    const user = userEvent.setup();
    const select = await screen.findByRole('combobox', { name: 'Aperta per' });
    await user.selectOptions(select, OTHER);
    expect(await screen.findByText('anna@azienda.it', { selector: 'dd' })).toBeTruthy();
    expect(calls.find((c) => c.path === `/practices/${P1}/holder`)?.body).toEqual({
      userId: OTHER,
    });
  });

  it('shows the document checklist and lets staff link and reject a file (AGX-05)', async () => {
    const module = {
      id: 'agri',
      label: 'Agricoltura',
      description: '',
      defaultKind: 'agri',
      deadlineCategories: [],
      practiceTypes: [
        {
          kind: 'agri',
          label: 'Agricola',
          typeLabel: 'agricultural practice',
          fields: [],
          subStates: [],
          expectedDocuments: [
            { key: 'farm_file', label: 'Fascicolo aziendale aggiornato', required: true },
            { key: 'identity', label: "Documento d'identità del titolare", required: true },
          ],
        },
      ],
    };
    api('ADMIN', {
      'GET /modules/current': () => ok(module),
      [`GET /practices/${P1}`]: () => ok({ ...practice({ kind: 'agri' }), allowedTransitions: [] }),
      [`GET /practices/${P1}/checklist`]: () =>
        ok({
          complete: false,
          counts: { missing: 1, to_verify: 0, valid: 0, rejected: 1 },
          items: [
            {
              key: 'farm_file',
              label: 'Fascicolo aziendale aggiornato',
              required: true,
              state: 'rejected',
              attachment: { id: 'a-1', fileName: 'fascicolo.pdf' },
              rejectionReason: 'Pagina mancante',
            },
            {
              key: 'identity',
              label: "Documento d'identità del titolare",
              required: true,
              state: 'missing',
              attachment: null,
              rejectionReason: null,
            },
          ],
        }),
      [`GET /practices/${P1}/attachments`]: () =>
        ok([
          {
            id: 'a-2',
            practiceId: P1,
            fileName: 'carta.pdf',
            mimeType: 'application/pdf',
            fileSize: 1000,
            ocrStatus: 'COMPLETED',
            ocrResult: null,
            validatedData: null,
            validatedAt: null,
            expectedKey: null,
            rejectedAt: null,
            rejectionReason: null,
            createdAt: '2026-11-02T10:00:00.000Z',
          },
        ]),
      [`POST /practices/${P1}/attachments/a-2/expected`]: () => ok({ expectedKey: 'identity' }),
      [`POST /practices/${P1}/attachments/a-2/rejection`]: () => ok({ rejectedAt: 'x' }),
      [`POST /practices/${P1}/attachments`]: () => ({
        status: 201,
        body: { success: true, data: {} },
      }),
    });
    openAt(`/pratiche/${P1}`);
    const user = userEvent.setup();
    const list = await screen.findByRole('region', { name: 'Documenti previsti' });
    expect(within(list).getByText('Documenti obbligatori validi: 0 su 2.')).toBeTruthy();
    expect(within(list).getByText('respinto')).toBeTruthy();
    expect(within(list).getByText('Motivo: Pagina mancante')).toBeTruthy();
    expect(within(list).getByText('mancante')).toBeTruthy();

    await user.selectOptions(await screen.findByLabelText('Documento previsto'), 'identity');
    await waitFor(() =>
      expect(calls.find((c) => c.path.endsWith('/a-2/expected'))?.body).toEqual({
        expectedKey: 'identity',
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Rifiuta' }));
    const confirm = screen.getByRole('button', { name: 'Conferma rifiuto' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText('Motivo del rifiuto'), 'Illeggibile');
    await user.click(confirm);
    await waitFor(() =>
      expect(calls.find((c) => c.path.endsWith('/a-2/rejection'))?.body).toEqual({
        reason: 'Illeggibile',
      }),
    );

    // The upload says which expected document the file is.
    const file = new File(['%PDF'], 'id.pdf', { type: 'application/pdf' });
    await user.upload(screen.getByLabelText('File (PDF o immagine)'), file);
    await user.selectOptions(
      screen.getByLabelText('Quale documento previsto è? (facoltativo)'),
      'identity',
    );
    await user.click(screen.getByRole('button', { name: 'Carica' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === `/practices/${P1}/attachments`)?.body,
      ).toEqual({ expectedKey: 'identity', file: 'id.pdf' }),
    );
  });

  it('asks for a document, and lets the holder answer it with a file (AGX-06)', async () => {
    const request = {
      id: 'r-1',
      practiceId: P1,
      expectedKey: 'identity',
      expectedLabel: "Documento d'identità del titolare",
      message: 'Fronte e retro',
      dueDate: '2026-11-20',
      status: 'OPEN',
      createdAt: '2026-11-05T10:00:00.000Z',
      fulfilledAt: null,
      fulfilledAttachmentId: null,
      cancelledAt: null,
    };
    const module = {
      id: 'agri',
      label: 'Agricoltura',
      description: '',
      defaultKind: 'agri',
      deadlineCategories: [],
      practiceTypes: [
        {
          kind: 'agri',
          label: 'Agricola',
          typeLabel: 'agricultural practice',
          fields: [],
          subStates: [],
          expectedDocuments: [
            { key: 'identity', label: "Documento d'identità del titolare", required: true },
          ],
        },
      ],
    };
    api('ADMIN', {
      'GET /modules/current': () => ok(module),
      [`GET /practices/${P1}`]: () => ok({ ...practice({ kind: 'agri' }), allowedTransitions: [] }),
      [`GET /practices/${P1}/attachments`]: () => ok([]),
      [`GET /practices/${P1}/document-requests`]: () => ok([]),
      [`POST /practices/${P1}/document-requests`]: () => ({
        status: 201,
        body: { success: true, data: request },
      }),
    });
    const first = openAt(`/pratiche/${P1}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Chiedi un documento' }));
    await user.selectOptions(screen.getByLabelText('Documento'), 'identity');
    await user.type(screen.getByLabelText('Cosa serve'), 'Fronte e retro');
    await user.click(screen.getByRole('button', { name: 'Invia la richiesta' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === `/practices/${P1}/document-requests`)
          ?.body,
      ).toEqual({ expectedKey: 'identity', message: 'Fronte e retro', dueDate: null }),
    );
    first.unmount();

    // The holder sees the open request and says the file answers it.
    api('MEMBER', {
      'GET /modules/current': () => ok(module),
      [`GET /practices/${P1}`]: () => ok({ ...practice({ kind: 'agri' }), allowedTransitions: [] }),
      [`GET /practices/${P1}/attachments`]: () => ok([]),
      [`GET /practices/${P1}/document-requests`]: () => ok([request]),
      [`POST /practices/${P1}/attachments`]: () => ({
        status: 201,
        body: { success: true, data: {} },
      }),
    });
    openAt(`/pratiche/${P1}`);
    const list = await screen.findByRole('region', { name: 'Richieste di documenti' });
    expect(within(list).getByText('Fronte e retro')).toBeTruthy();
    expect(within(list).getByText('aperta')).toBeTruthy();
    expect(within(list).queryByRole('button', { name: 'Chiedi un documento' })).toBeNull();
    const file = new File(['%PDF'], 'carta.pdf', { type: 'application/pdf' });
    await user.upload(screen.getByLabelText('File (PDF o immagine)'), file);
    await user.selectOptions(
      screen.getByLabelText('Risponde a una richiesta? (facoltativo)'),
      'r-1',
    );
    await user.click(screen.getByRole('button', { name: 'Carica' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === `/practices/${P1}/attachments`)?.body,
      ).toEqual({ requestId: 'r-1', file: 'carta.pdf' }),
    );
  });

  it('sets the priority, cancels with a reason and keeps comments and notes (Fase 2B)', async () => {
    let state = { status: 'CREATED', priority: 'NORMAL', cancelReason: null as string | null };
    const comments: Array<Record<string, unknown>> = [
      {
        id: 'c-1',
        body: 'Manca la visura',
        internal: false,
        author: { id: OTHER, label: 'anna@coop.it' },
        delegated: false,
        mine: false,
        createdAt: '2026-11-20T10:00:00.000Z',
        withdrawnAt: null,
      },
    ];
    api('ADMIN', {
      [`GET /practices/${P1}`]: () =>
        ok({
          ...practice(state),
          waitingOnCompany: state.status === 'CREATED',
          allowedTransitions: state.status === 'CREATED' ? ['VALIDATED'] : [],
          actions: {
            cancel: state.status !== 'CANCELLED',
            prioritize: true,
            comment: true,
            note: true,
          },
        }),
      [`GET /practices/${P1}/attachments`]: () => ok([]),
      [`GET /practices/${P1}/comments`]: () => ok(comments),
      [`POST /practices/${P1}/comments`]: (c) => {
        const body = c.body as { body: string; internal: boolean };
        comments.push({
          id: 'c-2',
          body: body.body,
          internal: body.internal,
          author: { id: ME, label: 'mario@coop.it' },
          delegated: false,
          mine: true,
          createdAt: '2026-11-21T10:00:00.000Z',
          withdrawnAt: null,
        });
        return { status: 201, body: { success: true, data: comments[1] } };
      },
      [`POST /practices/${P1}/priority`]: (c) => {
        state = { ...state, priority: (c.body as { priority: string }).priority };
        return ok(practice(state));
      },
      [`POST /practices/${P1}/cancel`]: (c) => {
        state = {
          ...state,
          status: 'CANCELLED',
          cancelReason: (c.body as { reason: string }).reason,
        };
        return ok(practice(state));
      },
    });
    openAt(`/pratiche/${P1}`);
    const user = userEvent.setup();
    expect(await screen.findByText("In attesa dell'azienda")).toBeTruthy();
    expect(await screen.findByText('Manca la visura')).toBeTruthy();

    await user.selectOptions(screen.getByLabelText('Priorità'), 'URGENT');
    await waitFor(() =>
      expect(calls.find((c) => c.path.endsWith('/priority'))?.body).toEqual({ priority: 'URGENT' }),
    );

    await user.type(screen.getByLabelText('Nuovo commento'), 'Sollecitare');
    await user.click(screen.getByRole('checkbox', { name: /Nota interna/ }));
    await user.click(screen.getByRole('button', { name: 'Aggiungi la nota' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/comments'))?.body).toEqual({
        body: 'Sollecitare',
        internal: true,
      }),
    );
    expect(await screen.findByText('Sollecitare')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Annulla la pratica…' }));
    const submit = screen.getByRole('button', { name: 'Annulla la pratica' });
    // A reason is required.
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText('Motivo dell’annullamento'), 'Domanda ritirata');
    await user.click(submit);
    await waitFor(() =>
      expect(calls.find((c) => c.path.endsWith('/cancel'))?.body).toEqual({
        reason: 'Domanda ritirata',
      }),
    );
    expect(await screen.findByText(/Domanda ritirata/)).toBeTruthy();
    expect(screen.getAllByText('Annullata').length).toBeGreaterThan(0);
  });
});
