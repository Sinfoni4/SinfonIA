/** M10d-1: i registri dei moduli nella web app (dati di prova). */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';

import { LAST_ORG, SessionProvider } from '@/session/session';

const BASE = '/mobile/sector/field_book/records';
const KINDS = [
  {
    kind: 'tillage',
    label: 'Lavorazione',
    fields: [
      { key: 'date', label: 'Data', type: 'date', required: true },
      { key: 'plot', label: 'Appezzamento', type: 'text', required: true, maxLength: 200 },
      { key: 'area', label: 'Superficie', type: 'number', min: 0, decimals: 4 },
      { key: 'low', label: 'Minima (°C)', type: 'number', min: -60, max: 60, decimals: 1 },
      { key: 'notes', label: 'Note', type: 'text', maxLength: 1000 },
    ],
    titleFields: ['plot'],
    dateField: 'date',
    review: true,
  },
  {
    kind: 'treatment',
    label: 'Trattamento',
    fields: [
      { key: 'date', label: 'Data', type: 'date', required: true },
      { key: 'plot', label: 'Appezzamento', type: 'text', required: true, maxLength: 200 },
      { key: 'product', label: 'Prodotto', type: 'text', required: true, maxLength: 200 },
    ],
    titleFields: ['product'],
    dateField: 'date',
    productLink: ['ppp'],
    review: true,
  },
];
const entry = (more: object = {}) => ({
  id: 'r-1',
  kind: 'tillage',
  kindLabel: 'Lavorazione',
  title: 'Campo di prova',
  data: { date: '2026-12-20', plot: 'Campo di prova' },
  occurredOn: '2026-12-20',
  dueDate: null,
  daysLeft: null,
  createdAt: '2026-12-20T09:00:00Z',
  author: { email: 'persona@prova.test' },
  mine: true,
  notify: null,
  attachments: [],
  version: 3,
  voided: null,
  review: { state: 'DRAFT', reasons: [], note: null },
  ...more,
});

type Call = { method: string; path: string; body: Record<string, unknown>; form: FormData | null };
let calls: Call[];
let role: string;
let canManage: boolean;
let modules: object[];
let current: ReturnType<typeof entry>;
let write: () => Promise<Response>;

const answer = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));
const ok = (data: unknown) => answer({ success: true, data });
const failure = (status: number, code: string, message = 'x') =>
  answer({ success: false, error: { code, message } }, status);

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(LAST_ORG, 'org-a');
  calls = [];
  role = 'ADMIN';
  canManage = true;
  modules = [{ id: 'field_book', label: 'Quaderno', ready: true, dashboard: true, miniApp: false }];
  current = entry();
  write = () => ok(current);
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal(
    'fetch',
    vi.fn((address: string, init: RequestInit = {}) => {
      const path = address.split('?')[0];
      const method = init.method ?? 'GET';
      calls.push({
        method,
        path: address,
        body: (typeof init.body === 'string' ? JSON.parse(init.body) : {}) as Call['body'],
        form: init.body instanceof FormData ? init.body : null,
      });
      if (path.startsWith(BASE) && method !== 'GET') return write();
      if (path.startsWith(`${BASE}/`)) return ok(current);
      switch (path) {
        case '/auth/token':
          return ok({ accessToken: 'h.e.s', expiresIn: 600 });
        case '/auth/me':
          return ok({
            userId: 'u-1',
            email: 'persona@prova.test',
            organizations: [{ orgId: 'org-a', name: 'Azienda di prova', role }],
            current: {
              orgId: 'org-a',
              role,
              permissions: ['field_book.read', 'field_book.manage', 'land.read'],
              disabledFeatures: [],
              sectorFeatures: modules,
            },
          });
        case BASE:
          return ok({
            feature: {
              id: 'field_book',
              label: 'Quaderno',
              description: 'Le operazioni in campo.',
            },
            kinds: KINDS,
            canManage,
            canVoid: canManage,
            people: [],
            plots: [],
            items: [current],
            total: 1,
            page: 1,
            totalPages: 1,
          });
        case '/products/choices':
          return ok([
            {
              id: 'prod-1',
              name: 'Rame di prova',
              registrationNumber: '123',
              kind: 'ppp',
              verified: true,
              own: false,
            },
          ]);
        case '/organization/appearance':
          return ok({ background: null });
        case '/organization/logo':
          return ok(null);
        case '/miniapp/summary':
          return ok({
            documents: { confirmed: 0, expected: 0, percent: null },
            practices: [],
            requests: [],
            toConfirm: [],
            deadlines: [],
            feed: [],
          });
        default:
          return failure(404, 'NOT_FOUND');
      }
    }),
  );
});

function open(...entries: string[]) {
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <SessionProvider>
            <App />
          </SessionProvider>
        ),
      },
    ],
    { initialEntries: entries },
  );
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const writes = () => calls.filter((c) => c.method !== 'GET' && c.path.startsWith(BASE));
const click = async (name: string | RegExp) =>
  userEvent.click(await screen.findByRole('button', { name }));

describe('aprire un modulo', () => {
  it('dal pannello si entra nel registro, e «Indietro» riporta al pannello', async () => {
    const router = open('/');
    await click('Moduli aziendali');
    await userEvent.click(await screen.findByRole('link', { name: /Quaderno/ }));
    expect(router.state.location.pathname).toBe('/moduli/field_book');
    const list = await screen.findByRole('list', { name: 'Voci' });
    expect(within(list).getByText('Campo di prova')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Completa nella dashboard' }).getAttribute('href'),
    ).toBe('/app/settore/field_book#org=org-a');
    await click('Indietro');
    expect(await screen.findByRole('dialog', { name: 'Moduli aziendali' })).toBeTruthy();
  });

  it.each([
    ['spento', []],
    ['ancora da fare', [{ id: 'land', label: 'Terreni', ready: false }]],
  ])('un modulo %s non si apre dall’indirizzo', async (_name, list) => {
    modules = list;
    const router = open(list.length ? '/moduli/land' : '/moduli/field_book');
    await screen.findByRole('button', { name: 'Moduli aziendali' });
    expect(router.state.location.pathname).toBe('/');
    expect(calls.some((c) => c.path.startsWith('/mobile/'))).toBe(false);
  });

  it('un collaboratore non vede la dashboard; chi può solo leggere non scrive', async () => {
    role = 'MEMBER';
    canManage = false;
    const router = open('/moduli/field_book/nuova');
    await screen.findByRole('list', { name: 'Voci' });
    expect(router.state.location.pathname).toBe('/moduli/field_book');
    expect(screen.queryByRole('link', { name: 'Nuova voce' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Completa nella dashboard' })).toBeNull();
  });
});

describe('una voce nuova', () => {
  it('chiede i campi obbligatori, salva una volta e porta alla voce senza domande', async () => {
    const router = open('/moduli/field_book', '/moduli/field_book/nuova');
    await click('Salva e manda in revisione');
    expect(screen.getByRole('alert').textContent).toBe('Compila «Appezzamento».');
    expect(writes()).toHaveLength(0);
    await userEvent.type(screen.getByLabelText('Appezzamento *'), 'Campo di prova');
    await userEvent.type(screen.getByLabelText('Superficie'), '1,5');
    await click('Salva e manda in revisione');
    expect(await screen.findByText(/^Voce salvata/)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(router.state.location.pathname).toBe('/moduli/field_book/r-1');
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatchObject({
      method: 'POST',
      path: BASE,
      body: { kind: 'tillage', draft: false, data: { plot: 'Campo di prova', area: 1.5 } },
    });
  });

  it('mette sotto zero solo i numeri che possono esserlo (M11)', async () => {
    open('/moduli/field_book/nuova');
    await userEvent.type(await screen.findByLabelText('Appezzamento *'), 'Vigna');
    await userEvent.type(screen.getByLabelText('Minima (°C)'), '3,5');
    expect(screen.queryByRole('button', { name: 'Sotto zero: Superficie' })).toBeNull();
    const sign = screen.getByRole('button', { name: 'Sotto zero: Minima (°C)' });
    await userEvent.click(sign);
    expect(sign.getAttribute('aria-pressed')).toBe('true');
    await click('Salva come bozza');
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toMatchObject({ data: { low: -3.5 } });
  });

  it('salva come bozza, col prodotto dal catalogo', async () => {
    open('/moduli/field_book/nuova');
    await userEvent.type(await screen.findByLabelText('Appezzamento *'), 'Vigna');
    await userEvent.selectOptions(screen.getByLabelText('Tipo di voce'), 'treatment');
    // Ciò che i due tipi hanno in comune resta.
    expect(screen.getByLabelText<HTMLInputElement>('Appezzamento *').value).toBe('Vigna');
    const product = screen.getByLabelText(/Prodotto \*/);
    await userEvent.type(product, 'Rame');
    await waitFor(() => expect(document.querySelector('datalist option')).not.toBeNull());
    fireEvent.change(product, { target: { value: 'Rame di prova (reg. 123)' } });
    expect(screen.getByText('Dal catalogo')).toBeTruthy();
    await click('Salva come bozza');
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toMatchObject({
      kind: 'treatment',
      draft: true,
      data: { plot: 'Vigna', product: 'Rame di prova', productId: 'prod-1' },
    });
  });

  it('se la rete cade non dice né sì né no, mostra le ultime voci e non rimanda da sola', async () => {
    write = () => Promise.reject(new TypeError('rete'));
    open('/moduli/field_book/nuova');
    await userEvent.type(await screen.findByLabelText('Appezzamento *'), 'Campo');
    await click('Salva e manda in revisione');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Non so se la voce è arrivata/);
    const latest = await screen.findByRole('list', { name: 'Le tue ultime voci' });
    expect(latest.textContent).toContain('Campo di prova');
    expect(screen.getByLabelText<HTMLInputElement>('Appezzamento *').value).toBe('Campo');
    expect(writes()).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Salva di nuovo' })).toBeTruthy();
  });

  it('dice il motivo del server', async () => {
    write = () => failure(409, 'PERIOD_CLOSED', 'Il periodo è chiuso');
    open('/moduli/field_book/nuova');
    await userEvent.type(await screen.findByLabelText('Appezzamento *'), 'Campo');
    await click('Salva e manda in revisione');
    expect((await screen.findByRole('alert')).textContent).toContain('Il periodo è chiuso');
  });

  it('chiede prima di uscire con dati non salvati', async () => {
    const router = open('/moduli/field_book', '/moduli/field_book/nuova');
    await userEvent.type(await screen.findByLabelText('Appezzamento *'), 'Campo');
    await click('Indietro');
    await screen.findByRole('dialog', { name: 'Esci senza salvare?' });
    await click('Resta qui');
    expect(screen.getByLabelText<HTMLInputElement>('Appezzamento *').value).toBe('Campo');
    await click('Annulla');
    await click('Esci senza salvare');
    await screen.findByRole('list', { name: 'Voci' });
    expect(router.state.location.pathname).toBe('/moduli/field_book');
    expect(writes()).toHaveLength(0);
  });
});

describe('una voce scritta', () => {
  it('una bozza si completa, con la versione letta', async () => {
    open('/moduli/field_book/r-1');
    expect(await screen.findByText(/Stato: Bozza/)).toBeTruthy();
    await click('Completa la bozza');
    await userEvent.type(screen.getByLabelText('Note'), 'fatto');
    await click('Salva e manda in revisione');
    await screen.findByText('Bozza aggiornata.');
    expect(writes()[0]).toMatchObject({
      method: 'PATCH',
      path: `${BASE}/r-1`,
      body: { expectedVersion: 3, draft: false, reason: 'Completamento della bozza' },
    });
  });

  it('una rettifica vuole il motivo, e lasciarla a metà chiede prima', async () => {
    current = entry({ review: { state: 'APPROVED', reasons: [], note: null } });
    open('/moduli/field_book/r-1');
    await click('Rettifica');
    await userEvent.type(screen.getByLabelText('Note'), 'x');
    await click('Salva e manda in revisione');
    expect(screen.getByRole('alert').textContent).toMatch(/motivo/i);
    await click('Annulla');
    await screen.findByRole('dialog', { name: 'Esci senza salvare?' });
    await click('Esci senza salvare');
    expect(await screen.findByRole('button', { name: 'Rettifica' })).toBeTruthy();
    expect(writes()).toHaveLength(0);
  });

  it('si annulla col motivo, non si cancella', async () => {
    open('/moduli/field_book/r-1');
    await click('Annulla la voce');
    await click('Conferma l’annullamento');
    expect(screen.getByRole('alert').textContent).toMatch(/motivo/i);
    await userEvent.type(screen.getByLabelText(/Motivo/), 'Inserita per errore');
    await click('Conferma l’annullamento');
    await screen.findByText(/^Voce annullata/);
    expect(writes()).toMatchObject([
      { method: 'POST', path: `${BASE}/r-1/void`, body: { reason: 'Inserita per errore' } },
    ]);
  });

  it('riceve una foto, e rifiuta un file non ammesso', async () => {
    open('/moduli/field_book/r-1');
    const pick = (file: File) =>
      fireEvent.change(screen.getByLabelText('Scegli una foto o un PDF'), {
        target: { files: [file] },
      });
    await screen.findByText('Nessun file.');
    pick(new File(['x'], 'nota.docx', { type: 'application/msword' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Tipo di file non accettato/);
    pick(new File(['x'], 'foto.jpg', { type: 'image/jpeg' }));
    await screen.findByText('File aggiunto.');
    expect(writes()).toHaveLength(1);
    expect(writes()[0].path).toBe(`${BASE}/r-1/attachments`);
    expect((writes()[0].form!.get('file') as File).name).toBe('foto.jpg');
  });
});
