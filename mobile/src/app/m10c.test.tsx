/** M10c: moduli aziendali e «Mostra a SinfonIA» nella Home (dati di prova). */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';

import { LAST_ORG, SessionProvider } from '@/session/session';

const ORGS = [
  { orgId: 'org-a', name: 'Azienda di prova', role: 'ADMIN' },
  { orgId: 'org-b', name: 'Altra azienda di prova', role: 'MEMBER' },
];
const MODULES: Record<string, unknown[]> = {
  'org-a': [
    { id: 'field_book', label: 'Quaderno', ready: true, dashboard: true, miniApp: true },
    { id: 'winery', label: 'Cantina', ready: true, dashboard: false, miniApp: true },
    { id: 'cap_file', label: 'Fascicolo', ready: false, dashboard: true, miniApp: false },
    { id: 'land', label: 'Terreni', ready: true, dashboard: true, miniApp: false },
  ],
  'org-b': [{ id: 'grants', label: 'Bandi', ready: true, dashboard: true, miniApp: false }],
};
const practice = (id: string, name: string, more = {}) => ({
  id,
  name,
  status: 'CREATED',
  userId: 'u-1',
  holderUserId: null,
  updatedAt: '2026-12-27T09:00:00Z',
  ...more,
});
type Call = { method: string; path: string; form: FormData | null };
let calls: Call[];
let revoked: ReturnType<typeof vi.fn<(url: string) => void>>;
let off: string[];
let permissions: string[];
let upload: () => Promise<Response>;

const answer = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));
const ok = (data: unknown) => answer({ success: true, data });
const failure = (status: number, code: string, message = 'x') =>
  answer({ success: false, error: { code, message } }, status);

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(LAST_ORG, 'org-a');
  calls = [];
  off = [];
  permissions = [
    'field_book.read',
    'winery.read',
    'cap_file.read',
    'grants.read',
    'organization.manage',
    'document.read',
    'document.create',
    'attachment.create',
  ];
  upload = () => ok({ id: 'd-1' });
  let current = 'org-a';
  vi.stubGlobal('scrollTo', vi.fn());
  URL.createObjectURL = vi.fn(() => 'blob:prova');
  revoked = vi.fn();
  URL.revokeObjectURL = revoked;
  vi.stubGlobal(
    'fetch',
    vi.fn((address: string, init: RequestInit = {}) => {
      const path = address.split('?')[0];
      const method = init.method ?? 'GET';
      calls.push({ method, path: address, form: init.body instanceof FormData ? init.body : null });
      if (method === 'POST' && (path === '/documents' || path.endsWith('/attachments'))) {
        return upload();
      }
      switch (path) {
        case '/auth/token':
          current = (JSON.parse(init.body as string) as { orgId: string }).orgId;
          return ok({ accessToken: 'h.e.s', expiresIn: 600 });
        case '/auth/me':
          return ok({
            userId: 'u-1',
            email: 'persona@prova.test',
            organizations: ORGS,
            current: {
              orgId: current,
              role: current === 'org-a' ? 'ADMIN' : 'MEMBER',
              permissions,
              disabledFeatures: off,
              sectorFeatures: MODULES[current],
            },
          });
        case '/organization/appearance':
          return ok({ background: null });
        case '/organization/logo':
          return ok(null);
        case '/organization/features':
          return ok({
            features: [
              { id: 'waste', label: 'Rifiuti', ready: true, available: true },
              { id: 'food', label: 'Autocontrollo', ready: true, available: false },
              { ...(MODULES['org-a'][0] as object), available: true },
            ],
          });
        case '/miniapp/summary':
          return ok({
            documents: { confirmed: 0, expected: 0, percent: null },
            practices: [],
            requests: [],
            toConfirm: [],
            deadlines: [],
            feed: [],
          });
        case '/practices':
          return ok({
            items: [
              practice('p-1', 'Pratica aperta'),
              practice('p-2', 'Pratica chiusa', { status: 'COMPLETED' }),
              practice('p-3', 'Pratica di altri', { userId: 'u-9' }),
            ],
            total: 3,
            page: 1,
            totalPages: 1,
          });
        case '/documents/overview':
          return ok({ items: [], total: 0, page: 1, totalPages: 1 });
        default:
          return failure(404, 'NOT_FOUND');
      }
    }),
  );
});

function openHome() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <SessionProvider>
          <App />
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const sent = () => calls.filter((c) => c.form);
const photo = (name = 'foto.jpg', type = 'image/jpeg') => new File(['prova'], name, { type });
async function openShow() {
  openHome();
  await userEvent.click(await screen.findByRole('button', { name: 'Mostra a SinfonIA' }));
  return screen.findByRole('dialog', { name: 'Mostra a SinfonIA' });
}
/** Senza il filtro del browser, come da un gestore di file che lo ignora. */
const pick = (label: string | RegExp, file: File) =>
  fireEvent.change(screen.getByLabelText(label), { target: { files: [file] } });

describe('moduli aziendali', () => {
  it('mostra i moduli dell’organizzazione e dove si usano, e si chiude', async () => {
    openHome();
    await userEvent.click(await screen.findByRole('button', { name: 'Moduli aziendali' }));
    const panel = await screen.findByRole('dialog', { name: 'Moduli aziendali' });
    expect(within(panel).getByText('Azienda di prova')).toBeTruthy();
    const on = within(panel).getByRole('list', { name: 'Moduli accesi' });
    expect(
      within(on)
        .getByRole('link', { name: /Quaderno/ })
        .getAttribute('href'),
    ).toBe('/app/settore/field_book#org=org-a');
    expect(within(on).getAllByRole('link')).toHaveLength(1);
    expect(within(on).getByText('Acceso solo per la Mini App di Telegram')).toBeTruthy();
    expect(within(on).getByText('In preparazione')).toBeTruthy();
    // Senza il permesso di leggerlo, un modulo acceso non si propone.
    expect(within(panel).queryByText('Terreni')).toBeNull();
    // L'amministratore vede a parte ciò che può accendere, non ciò che non è disponibile.
    const more = await within(panel).findByRole('list', { name: 'Moduli che puoi accendere' });
    expect(within(more).getAllByRole('listitem')).toHaveLength(1);
    expect(within(more).getByText('Rifiuti')).toBeTruthy();
    await userEvent.click(within(panel).getByRole('button', { name: 'Chiudi' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('heading', { name: 'Azienda di prova' })).toBeTruthy();
  });

  it('cambia con l’organizzazione e non chiede al server ciò che spetta all’amministratore', async () => {
    localStorage.setItem(LAST_ORG, 'org-b');
    openHome();
    await userEvent.click(await screen.findByRole('button', { name: 'Moduli aziendali' }));
    const panel = await screen.findByRole('dialog');
    expect(within(panel).getByRole('link', { name: /Bandi/ }).getAttribute('href')).toBe(
      '/app/settore/grants#org=org-b',
    );
    expect(within(panel).queryByText('Quaderno')).toBeNull();
    expect(calls.some((c) => c.path === '/organization/features')).toBe(false);
  });

  it('si chiude con Esc', async () => {
    openHome();
    await userEvent.click(await screen.findByRole('button', { name: 'Moduli aziendali' }));
    const panel = await screen.findByRole('dialog');
    fireEvent(panel, new Event('cancel', { cancelable: true }));
    fireEvent(panel, new Event('cancel', { cancelable: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: 'Moduli aziendali' })).toBeTruthy();
  });
});

describe('Mostra a SinfonIA', () => {
  it('offre tre scelte e non manda nulla finché non si sceglie dove', async () => {
    const sheet = await openShow();
    for (const name of ['Scatta una foto', 'Scegli una foto', /Carica un file/]) {
      expect(within(sheet).getByLabelText(name)).toBeTruthy();
    }
    pick('Scegli una foto', photo());
    expect(await screen.findByRole('img', { name: 'La foto scelta' })).toBeTruthy();
    expect(screen.getByText(/Per ora è solo su questo telefono/)).toBeTruthy();
    // Dichiarate, non finte.
    expect(screen.getAllByText('Non ancora disponibile')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /Analizza/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Annulla' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent()).toHaveLength(0);
    expect(revoked).toHaveBeenCalledWith('blob:prova');
  });

  it('archivia nei Documenti solo su richiesta, e porta ai file', async () => {
    await openShow();
    pick('Scatta una foto', photo());
    await userEvent.click(await screen.findByRole('button', { name: /Archivia nei Documenti/ }));
    expect(await screen.findByRole('heading', { name: 'Documento inviato' })).toBeTruthy();
    expect(sent().map((c) => c.path)).toEqual(['/documents']);
    expect((sent()[0].form!.get('file') as File).name).toBe('foto.jpg');
    await userEvent.click(screen.getByRole('link', { name: 'Vedi i file' }));
    expect(await screen.findByRole('list', { name: 'File' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('manda in una pratica aperta della persona', async () => {
    await openShow();
    pick(/Carica un file/, photo('documento.pdf', 'application/pdf'));
    await userEvent.click(await screen.findByRole('button', { name: /Manda in una pratica/ }));
    const list = await screen.findByRole('list', { name: 'Pratiche aperte' });
    await within(list).findByText('Pratica aperta');
    expect(within(list).getAllByRole('button')).toHaveLength(1);
    await userEvent.click(within(list).getByRole('button'));
    expect(await screen.findByText('È nella pratica «Pratica aperta».')).toBeTruthy();
    expect(sent().map((c) => c.path)).toEqual(['/practices/p-1/attachments']);
  });

  it.each([
    [photo('nota.docx', 'application/msword'), /Tipo di file non accettato/],
    [photo('foto.heic', 'image/heic'), /Tipo di file non accettato/],
    [new File([], 'vuoto.pdf', { type: 'application/pdf' }), /Il file è vuoto/],
    [
      Object.defineProperty(photo('grande.jpg'), 'size', { value: 11 * 1024 * 1024 }),
      /troppo grande/,
    ],
  ])('rifiuta un file non ammesso e lascia scegliere ancora', async (file, text) => {
    await openShow();
    pick(/Carica un file/, file);
    expect((await screen.findByRole('alert')).textContent).toMatch(text);
    expect(screen.getByLabelText('Scatta una foto')).toBeTruthy();
    expect(sent()).toHaveLength(0);
  });

  it('chi rinuncia a scegliere il file resta nel pannello', async () => {
    const sheet = await openShow();
    fireEvent(
      within(sheet).getByLabelText('Scegli una foto'),
      new Event('cancel', { bubbles: true }),
    );
    fireEvent.change(within(sheet).getByLabelText('Scegli una foto'), { target: { files: [] } });
    expect(screen.getByRole('dialog', { name: 'Mostra a SinfonIA' })).toBeTruthy();
  });

  it('un doppione si manda solo confermando, un esito incerto non si dà per riuscito', async () => {
    upload = () => failure(409, 'DUPLICATE_DOCUMENT', 'Questo file è già nell’archivio.');
    await openShow();
    pick('Scegli una foto', photo());
    await userEvent.click(await screen.findByRole('button', { name: /Archivia nei Documenti/ }));
    expect((await screen.findByRole('alert')).textContent).toBe('Questo file è già nell’archivio.');
    upload = () => failure(504, 'TIMEOUT');
    await userEvent.click(screen.getByRole('button', { name: 'Manda comunque' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toMatch(/Non so se il documento è arrivato/),
    );
    expect(sent()[1].path).toBe('/documents?allowDuplicate=true');
    expect(screen.queryByRole('heading', { name: 'Documento inviato' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Vedi i file' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Archivia/ })).toBeNull();
  });

  it('offre solo ciò che la persona può fare', async () => {
    permissions = ['attachment.create'];
    await openShow();
    pick('Scegli una foto', photo());
    expect(await screen.findByRole('button', { name: /Manda in una pratica/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Archivia/ })).toBeNull();
  });

  it('con i documenti spenti resta solo Parla, senza assistente solo Mostra', async () => {
    off = ['documents'];
    const first = openHome();
    expect(await screen.findByRole('button', { name: 'Parla con SinfonIA' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mostra a SinfonIA' })).toBeNull();
    first.unmount();
    off = ['ai_chat'];
    await openShow();
    expect(screen.queryByRole('button', { name: 'Parla con SinfonIA' })).toBeNull();
    pick('Scegli una foto', photo());
    await screen.findByRole('button', { name: /Archivia/ });
    expect(screen.getAllByText('Non ancora disponibile')).toHaveLength(1);
  });
});
