/** M9: Attività, Documenti e pagina di una pratica, con un server simulato (dati di prova). */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';

import { isoDay } from '@/features/attivita/week';
import { LAST_ORG, SessionProvider } from '@/session/session';

type Answer = { status?: number; data?: unknown; code?: string; message?: string; blob?: Blob };
type Call = { method: string; path: string; form?: FormData };

const TODAY = isoDay(new Date());
const practice = {
  id: 'p1',
  name: 'Domanda di prova',
  status: 'CREATED',
  typeLabel: 'x',
  updatedAt: '2026-12-20T10:00:00.000Z',
  userId: 'u-1',
  holderUserId: null,
  waitingOnCompany: true,
};
const attachment = {
  id: 'a1',
  fileName: 'visura prova.png',
  mimeType: 'image/png',
  fileSize: 2048,
  validatedAt: null,
  rejectedAt: null,
  rejectionReason: null,
  createdAt: '2026-12-20T10:00:00.000Z',
};
const item = (key: string, label: string, state: string) => ({
  key,
  label,
  required: true,
  state,
  rejectionReason: state === 'rejected' ? 'Pagina tagliata' : null,
});

let calls: Call[];
let permissions: string[] | undefined;
let answers: Record<string, () => Answer>;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(LAST_ORG, 'org-a');
  calls = [];
  permissions = undefined;
  answers = {
    'POST /auth/token': () => ({ data: { accessToken: 'h.e.s', expiresIn: 600 } }),
    'GET /auth/me': () => ({
      data: {
        userId: 'u-1',
        email: null,
        organizations: [{ orgId: 'org-a', name: 'Azienda di prova', role: 'MEMBER' }],
        current: { orgId: 'org-a', role: 'MEMBER', permissions },
      },
    }),
    'GET /miniapp/summary': () => ({
      data: {
        documents: { confirmed: 1, expected: 3, percent: 33 },
        practices: [
          {
            id: 'p1',
            name: practice.name,
            status: 'CREATED',
            documents: { confirmed: 1, expected: 3 },
            openRequests: 1,
          },
        ],
        requests: [
          {
            id: 'r1',
            practiceId: 'p1',
            practiceName: practice.name,
            label: 'Visura',
            message: 'Serve la visura',
            dueDate: null,
          },
        ],
        toConfirm: [],
        deadlines: [
          { id: 'd1', title: 'DURC di prova', category: 'DURC', dueDate: TODAY, daysLeft: 0 },
        ],
        feed: [],
      },
    }),
    'GET /practices/p1': () => ({ data: practice }),
    'GET /practices/p1/checklist': () => ({
      data: {
        items: [
          item('visura', 'Visura', 'missing'),
          item('contratto', 'Contratto', 'valid'),
          item('carta', 'Carta', 'rejected'),
        ],
        counts: { missing: 1, to_verify: 0, valid: 1, rejected: 1 },
      },
    }),
    'GET /practices/p1/document-requests': () => ({
      data: [
        {
          id: 'r1',
          expectedKey: 'visura',
          expectedLabel: 'Visura',
          message: 'Serve la visura',
          dueDate: '2027-01-10',
          status: 'OPEN',
        },
        { id: 'r0', expectedKey: null, expectedLabel: null, message: 'x', status: 'CANCELLED' },
      ],
    }),
    'GET /practices/p1/attachments': () => ({ data: [attachment] }),
    'POST /practices/p1/attachments': () => ({ status: 201, data: { fulfilledRequest: {} } }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((address: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      calls.push({
        method,
        path: address,
        form: init.body instanceof FormData ? init.body : undefined,
      });
      const answer = (
        answers[`${method} ${address}`] ?? answers[`${method} ${address.split('?')[0]}`]
      )?.();
      if (!answer) return Promise.resolve(new Response('{}', { status: 404 }));
      if (answer.status === 0) return Promise.reject(new TypeError('Failed to fetch'));
      const status = answer.status ?? 200;
      if (answer.blob) {
        return Promise.resolve({
          ok: true,
          status,
          blob: () => Promise.resolve(answer.blob),
        } as Response);
      }
      return Promise.resolve(
        new Response(
          JSON.stringify(
            status < 400
              ? { success: true, data: answer.data }
              : {
                  success: false,
                  error: { code: answer.code ?? 'X', message: answer.message ?? 'x' },
                },
          ),
          { status },
        ),
      );
    }),
  );
  vi.stubGlobal('scrollTo', vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function open(path: string) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <App />
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
const pdf = () => new File(['%PDF-1.4 prova'], 'prova.pdf', { type: 'application/pdf' });
const uploads = () => calls.filter((c) => c.form);

describe('Attività (M9)', () => {
  it('mostra che cosa c’è da fare e filtra per giorno', async () => {
    const user = open('/attivita');
    expect(await screen.findByText('DURC di prova')).toBeInTheDocument();
    expect(screen.getByText('Manda: Visura')).toBeInTheDocument();
    expect(screen.getByText('1 scadenza')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /, oggi, con impegni/ }));
    expect(screen.getByText('DURC di prova')).toBeInTheDocument();
    expect(screen.queryByText('Manda: Visura')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Mostra tutto' }));
    await user.click(screen.getByRole('link', { name: /Manda: Visura/ }));
    expect(await screen.findByRole('heading', { name: practice.name })).toBeInTheDocument();
  });

  it('se il server rifiuta lo dice e lascia riprovare', async () => {
    answers['GET /miniapp/summary'] = () => ({ status: 403 });
    open('/attivita');
    expect(await screen.findByRole('alert')).toHaveTextContent('Non hai il permesso');
    expect(screen.getByRole('button', { name: 'Riprova' })).toBeInTheDocument();
  });
});

describe('una pratica (M9)', () => {
  it('dice che cosa è presente, manca o è da rifare', async () => {
    open('/pratiche/p1');
    const expected = await screen.findByRole('region', { name: 'Documenti previsti' });
    const rows = within(expected).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([
      'VisuraMancante',
      'ContrattoPresente',
      'CartaMotivo: Pagina tagliataDa rifareManda',
    ]);
    expect(screen.getAllByRole('region', { name: 'Documento richiesto' })).toHaveLength(1);
    expect(screen.getByText('Da mandare entro il 10/01/2027')).toBeInTheDocument();
  });

  it('manda il documento chiesto, collegato alla richiesta', async () => {
    const user = open('/pratiche/p1');
    await user.click(await screen.findByRole('button', { name: 'Manda il documento' }));
    const send = screen.getByRole('region', { name: 'Manda un documento' });
    expect(within(send).getByRole('button', { name: 'Manda' })).toBeDisabled();
    expect(within(send).getByLabelText('Scatta una foto')).toHaveAttribute(
      'capture',
      'environment',
    );
    await user.upload(within(send).getByLabelText('Scegli un file'), pdf());
    await user.click(within(send).getByRole('button', { name: 'Manda' }));
    expect(await screen.findByText(/la richiesta è soddisfatta/)).toBeInTheDocument();
    const [sent] = uploads();
    expect(sent.path).toBe('/practices/p1/attachments');
    expect(sent.form?.get('requestId')).toBe('r1');
    expect(sent.form?.get('expectedKey')).toBe('visura');
    expect((sent.form?.get('file') as File).name).toBe('prova.pdf');
    // L'elenco si rilegge.
    expect(calls.filter((c) => c.path === '/practices/p1/checklist').length).toBeGreaterThan(1);
  });

  it('un file già mandato parte di nuovo solo se la persona conferma', async () => {
    answers['POST /practices/p1/attachments'] = () => ({
      status: 409,
      code: 'DUPLICATE_ATTACHMENT',
      message: 'Hai già caricato questo file.',
    });
    answers['POST /practices/p1/attachments?allowDuplicate=true'] = () => ({ data: {} });
    const user = open('/pratiche/p1');
    await user.click(await screen.findByRole('button', { name: 'Manda un altro documento' }));
    await user.upload(screen.getByLabelText('Scegli un file'), pdf());
    await user.click(screen.getByRole('button', { name: 'Manda' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Hai già caricato questo file.');
    await user.click(screen.getByRole('button', { name: 'Manda comunque' }));
    expect(await screen.findByText('Documento inviato.')).toBeInTheDocument();
  });

  it('se la rete cade durante l’invio non dice né sì né no', async () => {
    answers['POST /practices/p1/attachments'] = () => ({ status: 0 });
    const user = open('/pratiche/p1');
    await user.click(await screen.findByRole('button', { name: 'Manda: Carta' }));
    await user.upload(screen.getByLabelText('Scegli un file'), pdf());
    await user.click(screen.getByRole('button', { name: 'Manda' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Non so se il documento è arrivato');
    expect(uploads()).toHaveLength(1);
  });

  it.each([
    [413, 'Il file è troppo grande.'],
    [415, 'Tipo di file non accettato'],
  ])('spiega un rifiuto del server (%i)', async (status, text) => {
    answers['POST /practices/p1/attachments'] = () => ({ status });
    const user = open('/pratiche/p1');
    await user.click(await screen.findByRole('button', { name: 'Manda un altro documento' }));
    await user.upload(screen.getByLabelText('Scegli un file'), pdf());
    await user.click(screen.getByRole('button', { name: 'Manda' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
  });

  it.each([
    ['di un’altra persona', { userId: 'u-2' }, undefined, 'I documenti li manda chi'],
    ['chiusa', { status: 'COMPLETED' }, undefined, 'La pratica è chiusa'],
    ['senza permesso', {}, ['practice.read', 'attachment.read'], 'I documenti li manda chi'],
  ])('non offre l’invio in una pratica %s', async (_, change, allowed, text) => {
    permissions = allowed;
    answers['GET /practices/p1'] = () => ({ data: { ...practice, ...change } });
    open('/pratiche/p1');
    expect(await screen.findByText(new RegExp(text))).toBeInTheDocument();
    await screen.findByRole('region', { name: 'Documenti previsti' });
    expect(screen.queryByRole('button', { name: /^Manda/ })).not.toBeInTheDocument();
  });

  it('una pratica che non si può vedere non mostra nulla', async () => {
    answers['GET /practices/p1'] = () => ({ status: 404 });
    open('/pratiche/p1');
    expect(await screen.findByRole('alert')).toHaveTextContent('Non trovato');
    expect(calls.some((c) => c.path.includes('/practices/p1/'))).toBe(false);
  });

  it('apre una foto in memoria e la lascia andare alla chiusura', async () => {
    const create = vi.fn(() => 'blob:prova');
    const revoke = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
    answers['GET /practices/p1/attachments/a1/download'] = () => ({
      blob: new Blob(['x'], { type: 'image/png' }),
    });
    const user = open('/pratiche/p1');
    await user.click(await screen.findByRole('button', { name: /visura prova.png/ }));
    expect(await screen.findByAltText('Anteprima di visura prova.png')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Salva' })).toHaveAttribute(
      'download',
      'visura prova.png',
    );
    await user.click(screen.getByRole('button', { name: /visura prova.png/ }));
    expect(revoke).toHaveBeenCalledWith('blob:prova');
    expect(Object.keys(localStorage)).toEqual([LAST_ORG]);
  });
});

describe('Documenti (M9)', () => {
  beforeEach(() => {
    answers['GET /practices'] = () => ({
      data: { items: [practice], page: 1, total: 1, totalPages: 1 },
    });
    answers['GET /documents/overview'] = () => ({
      data: {
        items: [
          {
            source: 'archive',
            id: 'doc1',
            title: 'Statuto',
            fileName: 'statuto.pdf',
            mimeType: 'application/pdf',
            place: 'Societari',
            createdAt: '2026-12-20T10:00:00.000Z',
            link: { documentId: 'doc1' },
          },
        ],
        page: 1,
        total: 1,
        totalPages: 1,
      },
    });
  });

  it('cerca le pratiche sul server e ritrova la ricerca tornando indietro', async () => {
    const user = open('/documenti');
    await user.type(await screen.findByLabelText('Cerca una pratica'), 'prova');
    await user.click(screen.getByRole('button', { name: 'Completate' }));
    await vi.waitFor(() =>
      expect(
        calls.some((c) => /search=prova/.test(c.path) && /status=COMPLETED/.test(c.path)),
      ).toBe(true),
    );
    await user.click(await screen.findByRole('link', { name: /Domanda di prova/ }));
    await user.click(await screen.findByRole('button', { name: 'Indietro' }));
    expect(await screen.findByLabelText('Cerca una pratica')).toHaveValue('prova');
    expect(screen.getByRole('button', { name: 'Completate' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('mostra le altre pagine su richiesta, senza ripetere le voci', async () => {
    answers['GET /practices'] = () => {
      const page = Number(new URLSearchParams(calls.at(-1)!.path.split('?')[1]).get('page'));
      const items = page === 1 ? [practice] : [practice, { ...practice, id: 'p2', name: 'Altra' }];
      return { data: { items, page, total: 2, totalPages: 2 } };
    };
    const user = open('/documenti');
    await user.click(await screen.findByRole('button', { name: 'Mostra altri' }));
    expect(await screen.findByText('Altra')).toBeInTheDocument();
    expect(
      within(screen.getByRole('list', { name: 'Pratiche' })).getAllByRole('link'),
    ).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Mostra altri' })).not.toBeInTheDocument();
  });

  it('un file dell’archivio si apre nella sua versione attuale', async () => {
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: vi.fn() }),
    );
    answers['GET /documents/doc1'] = () => ({ data: { file: { version: 3 } } });
    answers['GET /documents/doc1/versions/3/download'] = () => ({
      blob: new Blob(['x'], { type: 'application/pdf' }),
    });
    const user = open('/documenti');
    await user.click(await screen.findByRole('button', { name: 'File' }));
    await user.click(await screen.findByRole('button', { name: /statuto.pdf/ }));
    expect(await screen.findByRole('link', { name: 'Salva' })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /Anteprima/ })).not.toBeInTheDocument();
  });

  it('chi non può leggere l’archivio vede solo le pratiche', async () => {
    permissions = ['practice.read'];
    open('/documenti');
    expect(await screen.findByRole('link', { name: /Domanda di prova/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'File' })).not.toBeInTheDocument();
  });
});
