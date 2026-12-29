/**
 * SPE F8b: the photos of a label fill in a treatment and a product, against a simulated API, in the
 * dashboard and in the Mini App. Every value is a «dato di prova».
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readablePhoto, type ReadingDraft } from '../api/perception';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown; form: FormData | null; key?: string };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const DRAFT = 'd0000000-0000-4000-8000-000000000001';
const JOB = 'b0000000-0000-4000-8000-000000000001';
const PRODUCT = 'c0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });
const no = (status: number, code: string, message = 'x'): Answer => ({
  status,
  body: { success: false, error: { code, message } },
});

const seen = [{ mediaId: 'm-2', text: 'Registrazione n. 98765 del 01/02/2010' }];
const matched = {
  value: 'RAMETTO DI PROVA',
  source: 'catalog',
  evidence: seen,
  resolution: { status: 'matched' as const, ref: PRODUCT },
};
const draft = (over: Partial<ReadingDraft> = {}): ReadingDraft => ({
  id: DRAFT,
  status: 'ready_for_review',
  version: 0,
  data: {
    product: matched,
    registrationNumber: { ...matched, value: '098765' },
    expiresOn: { value: '2027-10-31', source: 'ocr_rule', evidence: seen },
    lot: { value: null, source: 'ocr_rule', evidence: [] },
  },
  checks: [
    { code: 'READ_BY_OCR', severity: 'WARNING', message: 'Etichetta letta da una foto' },
    { code: 'FIELD_MISSING', severity: 'BLOCKING', message: 'Non si mostra' },
  ],
  clarifications: [],
  photos: [
    { id: 'm-1', available: true },
    { id: 'm-2', available: true },
  ],
  ...over,
});
const doubt = draft({
  status: 'needs_clarification',
  data: { product: { value: null, source: 'ocr_rule', evidence: seen } },
  checks: [],
  clarifications: [
    {
      id: 'q',
      field: 'product',
      question: 'È il prodotto giusto?',
      options: ['RAMETTO DI PROVA (reg. 098765)'],
      answeredAt: null,
    },
  ],
});

const kinds = [
  {
    kind: 'treatment',
    label: 'Trattamento fitosanitario',
    titleFields: ['product'],
    productLink: ['FITOSANITARIO'],
    fields: [{ key: 'product', label: 'Prodotto commerciale', type: 'text', required: true }],
  },
  {
    kind: 'harvest',
    label: 'Raccolta',
    titleFields: ['crop'],
    fields: [{ key: 'crop', label: 'Coltura', type: 'text', required: true }],
  },
];

let calls: Call[];
function api(routes: Record<string, (c: Call) => Answer> = {}, perception: boolean | null = true) {
  calls = [];
  const register = () =>
    ok({
      feature: { id: 'field_book', label: 'Quaderno di campagna', description: '' },
      kinds,
      canManage: true,
      canVoid: true,
      people: [],
      items: [],
      page: 1,
      total: 0,
      totalPages: 1,
    });
  const organizations = [{ orgId: ORG, name: 'Azienda', role: 'ADMIN', type: 'COMPANY' }];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'POST /auth/telegram-webapp': () => ok({ userId: 'u-1', organizations }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'mario@azienda.test',
        organizations,
        current: {
          orgId: ORG,
          role: 'ADMIN',
          ...(perception === null ? {} : { perception }),
          sectorFeatures: [
            { id: 'field_book', label: 'Quaderno di campagna', description: '', ready: true },
          ],
        },
      }),
    'GET /sector/field_book/records': register,
    'GET /miniapp/sector/field_book/records': register,
    'GET /products/choices': () => ok([]),
    'GET /products': () => ok({ items: [], total: 0, page: 1, totalPages: 1 }),
    'POST /v1/perception/media/quality-check': () =>
      ok({ width: 2000, height: 1500, ok: true, issues: [] }),
    'POST /v1/perception/jobs': () => ok({ id: JOB, status: 'queued', draftId: null }),
    [`GET /v1/perception/jobs/${JOB}`]: () => ok({ id: JOB, status: 'read', draftId: DRAFT }),
    [`GET /v1/perception/drafts/${DRAFT}`]: () => ok(draft()),
    [`POST /v1/perception/drafts/${DRAFT}/reject`]: () => ok(draft({ status: 'rejected' })),
    'POST /sector/field_book/records': () => ok({ id: 'r-1' }),
    'POST /miniapp/sector/field_book/records': () => ok({ id: 'r-1' }),
    'POST /products': () => ok({ id: 'p-1' }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const call: Call = {
        method: init.method ?? 'GET',
        path: url.pathname,
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
        form: init.body instanceof FormData ? init.body : null,
        key: (init.headers as Record<string, string> | undefined)?.['idempotency-key'],
      };
      calls.push(call);
      const key = `${call.method} ${call.path}`;
      const answer = (routes[key] ?? base[key])?.(call) ?? no(404, 'NOT_FOUND');
      return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
    }),
  );
}
const sent = (method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path);

function openAt(path: string) {
  localStorage.setItem('sinfonia.lastOrganization', ORG);
  window.history.pushState({}, '', `/app${path}`);
  render(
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

const photo = (name = 'fronte.jpg') => new File(['foto di prova'], name, { type: 'image/jpeg' });
const user = userEvent.setup();

async function newEntry() {
  openAt('/settore/field_book');
  await user.click(await screen.findByRole('button', { name: 'Nuova voce' }));
}
/** Opens the reader, adds photos and asks to read them. */
async function readPhotos(button = 'Fotografa l’etichetta', photos = [photo()]) {
  await user.click(await screen.findByRole('button', { name: button }));
  await user.upload(screen.getByLabelText('Scegli dalle foto'), photos);
  await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(photos.length));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Leggi l’etichetta' }).hasAttribute('disabled')).toBe(
      false,
    ),
  );
  await user.click(screen.getByRole('button', { name: 'Leggi l’etichetta' }));
}

beforeEach(() => {
  let n = 0;
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => `blob:foto-${n++}`, revokeObjectURL: vi.fn() }),
  );
});
afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('the label of a treatment (SPE F8b)', () => {
  it('is not offered where the reading is off, by an older server or for another entry', async () => {
    api({}, false);
    await newEntry();
    await screen.findByRole('heading', { name: 'Nuova voce' });
    expect(screen.queryByRole('button', { name: 'Fotografa l’etichetta' })).toBeNull();
  });

  it('is offered only for a treatment', async () => {
    api();
    await newEntry();
    await screen.findByRole('button', { name: 'Fotografa l’etichetta' });
    await user.selectOptions(screen.getByLabelText('Tipo di voce'), 'harvest');
    expect(screen.queryByRole('button', { name: 'Fotografa l’etichetta' })).toBeNull();
  });

  it('fills in the product, and the save of the entry closes the reading', async () => {
    api();
    await newEntry();
    await readPhotos(undefined, [photo(), photo('retro.jpg')]);

    expect(await screen.findByText('RAMETTO DI PROVA')).toBeTruthy();
    expect(screen.getByText('31/10/2027')).toBeTruthy();
    expect(screen.getAllByText(/Dal catalogo, trovato con: riga .*98765.*, foto 2/)).toHaveLength(
      2,
    );
    expect(screen.getByText('Etichetta letta da una foto')).toBeTruthy();
    expect(screen.queryByText('Non si mostra')).toBeNull();
    // Nothing is written until the person saves.
    expect(sent('POST', '/sector/field_book/records')).toHaveLength(0);
    const job = sent('POST', '/v1/perception/jobs')[0];
    expect(job.form?.getAll('file')).toHaveLength(2);
    expect(job.form?.get('schemaId')).toBe('agriculture.product_label.v1');
    expect(job.form?.get('channel')).toBe('web');
    expect(job.key).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Usa nel trattamento' }));
    expect((await screen.findByLabelText<HTMLInputElement>(/Prodotto commerciale/)).value).toBe(
      'RAMETTO DI PROVA',
    );
    expect(screen.getByText(/le foto si allegano/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Salva' }));
    await waitFor(() => expect(sent('POST', '/sector/field_book/records')).toHaveLength(1));
    expect(sent('POST', '/sector/field_book/records')[0].body).toEqual({
      kind: 'treatment',
      data: { product: 'RAMETTO DI PROVA', productId: PRODUCT },
      perceptionDraftId: DRAFT,
    });
  });

  it('can be taken away before the save', async () => {
    api();
    await newEntry();
    await readPhotos();
    await user.click(await screen.findByRole('button', { name: 'Usa nel trattamento' }));
    await user.click(screen.getByRole('button', { name: 'Togli la lettura' }));
    await user.click(screen.getByRole('button', { name: 'Salva' }));
    await waitFor(() => expect(sent('POST', '/sector/field_book/records')).toHaveLength(1));
    expect(sent('POST', '/sector/field_book/records')[0].body).not.toHaveProperty(
      'perceptionDraftId',
    );
  });

  it('asks before it is used: a doubt is never chosen by the system', async () => {
    api({
      [`GET /v1/perception/drafts/${DRAFT}`]: () => ok(doubt),
      [`POST /v1/perception/drafts/${DRAFT}/corrections`]: () => ok(draft({ version: 1 })),
    });
    await newEntry();
    await readPhotos();
    const question = await screen.findByRole('group', { name: 'È il prodotto giusto?' });
    const use = () => screen.getByRole('button', { name: 'Usa nel trattamento' });
    expect(use().hasAttribute('disabled')).toBe(true);
    // Enter in the answer must not save the entry around it.
    await user.type(within(question).getByLabelText('Oppure scrivila tu'), 'Altro{Enter}');
    expect(sent('POST', '/sector/field_book/records')).toHaveLength(0);
    await user.click(within(question).getByRole('button', { name: /RAMETTO DI PROVA/ }));
    await waitFor(() => expect(use().hasAttribute('disabled')).toBe(false));
    expect(sent('POST', `/v1/perception/drafts/${DRAFT}/corrections`)[0].body).toEqual({
      field: 'product',
      value: 'RAMETTO DI PROVA (reg. 098765)',
      version: 0,
    });
  });

  it('shows the reading again when someone changed it meanwhile', async () => {
    let reads = 0;
    api({
      [`GET /v1/perception/drafts/${DRAFT}`]: () =>
        ok(
          reads++ === 0
            ? draft()
            : draft({ version: 3, data: { product: { ...matched, value: 'ALTRO DI PROVA' } } }),
        ),
      [`POST /v1/perception/drafts/${DRAFT}/corrections`]: () =>
        no(409, 'PERCEPTION_STATE_CHANGED', 'Lo stato è cambiato nel frattempo: riprova'),
    });
    await newEntry();
    await readPhotos();
    await user.click(await screen.findByRole('button', { name: 'Correggi: Prodotto' }));
    await user.type(screen.getByLabelText('Prodotto: valore giusto'), ' X');
    await user.click(screen.getByRole('button', { name: 'Conferma' }));
    expect(await screen.findByText('ALTRO DI PROVA')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('cambiato nel frattempo');
  });

  it('gives advice on a poor photo and keeps out one that cannot be read', async () => {
    api({
      'POST /v1/perception/media/quality-check': (c) =>
        (c.form?.get('file') as File).name === 'piccola.jpg'
          ? no(422, 'PERCEPTION_PHOTO_TOO_SMALL', 'La foto è troppo piccola')
          : ok({
              width: 800,
              height: 600,
              ok: false,
              issues: [{ code: 'DARK', message: 'La foto è scura: cerca più luce' }],
            }),
    });
    await newEntry();
    await user.click(await screen.findByRole('button', { name: 'Fotografa l’etichetta' }));
    await user.upload(screen.getByLabelText('Scegli dalle foto'), [photo('piccola.jpg'), photo()]);
    expect(await screen.findByText('La foto è scura: cerca più luce')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('La foto è troppo piccola');
    expect(screen.getAllByRole('img')).toHaveLength(1);
    // An advice does not stop the reading; without photos there is nothing to read.
    const read = screen.getByRole('button', { name: 'Leggi l’etichetta' });
    await waitFor(() => expect(read.hasAttribute('disabled')).toBe(false));
    await user.click(screen.getByRole('button', { name: 'Togli la foto 1' }));
    expect(read.hasAttribute('disabled')).toBe(true);
  });

  it('leaves the form to fill in by hand when the reading fails', async () => {
    api({ [`GET /v1/perception/jobs/${JOB}`]: () => ok({ id: JOB, status: 'failed' }) });
    await newEntry();
    await readPhotos();
    expect(await screen.findByText(/La lettura non è riuscita/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Compila a mano' }));
    await user.type(screen.getByLabelText(/Prodotto commerciale/), 'Scritto a mano');
    await user.click(screen.getByRole('button', { name: 'Salva' }));
    await waitFor(() => expect(sent('POST', '/sector/field_book/records')).toHaveLength(1));
  });

  it('sends the same request again when the answer was lost', async () => {
    let tries = 0;
    api({
      'POST /v1/perception/jobs': () =>
        tries++ === 0 ? no(502, 'HTTP_ERROR') : ok({ id: JOB, status: 'queued', draftId: null }),
    });
    await newEntry();
    await readPhotos();
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Leggi l’etichetta' }));
    await screen.findByText('RAMETTO DI PROVA');
    const [first, second] = sent('POST', '/v1/perception/jobs');
    expect(second.key).toBe(first.key);
  });

  it('gives up a reading on the server too', async () => {
    api();
    await newEntry();
    await readPhotos();
    await user.click(await screen.findByRole('button', { name: 'Scarta la lettura' }));
    expect(sent('POST', `/v1/perception/drafts/${DRAFT}/reject`)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Fotografa l’etichetta' })).toBeTruthy();
  });

  it('works the same in the Mini App', async () => {
    api();
    openAt('/tg/settore/field_book#tgWebAppData=firma-di-prova');
    await user.click(await screen.findByRole('button', { name: 'Nuova voce' }));
    await readPhotos();
    expect(sent('POST', '/v1/perception/jobs')[0].form?.get('channel')).toBe('tma');
    await user.click(await screen.findByRole('button', { name: 'Usa nel trattamento' }));
    await user.click(screen.getByRole('button', { name: 'Salva' }));
    await waitFor(() => expect(sent('POST', '/miniapp/sector/field_book/records')).toHaveLength(1));
    expect(sent('POST', '/miniapp/sector/field_book/records')[0].body).toMatchObject({
      data: { productId: PRODUCT },
      perceptionDraftId: DRAFT,
    });
  });
});

describe('a product from its label (SPE F8b)', () => {
  it('opens the one already in the catalog instead of writing it twice', async () => {
    api();
    openAt('/prodotti');
    await readPhotos('Aggiungi da etichetta');
    await user.click(await screen.findByRole('button', { name: 'Continua' }));
    expect(await screen.findByText(/è già tra i prodotti/)).toBeTruthy();
    await waitFor(() => expect(sent('GET', `/products/${PRODUCT}`)).toHaveLength(1));
    expect(sent('POST', '/products')).toHaveLength(0);
    expect(sent('POST', `/v1/perception/drafts/${DRAFT}/reject`)).toHaveLength(1);
  });

  it('fills in the form with a new one, and its save closes the reading', async () => {
    const found = { status: 'not_found' as const };
    api({
      [`GET /v1/perception/drafts/${DRAFT}`]: () =>
        ok(
          draft({
            data: {
              product: { value: null, source: 'ocr_rule', evidence: [] },
              registrationNumber: {
                value: '99999',
                source: 'ocr_rule',
                evidence: seen,
                resolution: found,
              },
            },
          }),
        ),
    });
    openAt('/prodotti');
    await readPhotos('Aggiungi da etichetta');
    expect(await screen.findByText('Non letto')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Continua' }));
    await user.type(screen.getByLabelText('Nome commerciale'), 'Nuovo di prova');
    await user.click(screen.getByRole('button', { name: 'Aggiungi il prodotto' }));
    await waitFor(() => expect(sent('POST', '/products')).toHaveLength(1));
    expect(sent('POST', '/products')[0].body).toMatchObject({
      name: 'Nuovo di prova',
      registrationNumber: '99999',
      perceptionDraftId: DRAFT,
    });
  });
});

describe('a photo of the phone (SPE F8b, decision 4a)', () => {
  it('goes as it is when the server reads it, and is refused when it cannot be opened', async () => {
    const jpeg = photo();
    expect(await readablePhoto(jpeg)).toBe(jpeg);
    vi.stubGlobal('createImageBitmap', () => Promise.reject(new Error('HEIC')));
    expect(await readablePhoto(new File(['x'], 'a.heic', { type: 'image/heic' }))).toBeNull();
  });
});
