/** M10d-2: HACCP, rifiuti, accise e cantina nella web app (dati di prova). */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';

import { LAST_ORG, SessionProvider } from '@/session/session';

type Call = { method: string; path: string; body: Record<string, unknown>; form: FormData | null };
/** Un dato, o una funzione che risponde. */
type Answer = object | null | (() => Promise<Response>);
let calls: Call[];
let role: string;
let on: boolean;
/** Le risposte del server, per «METODO percorso» senza parametri. */
let server: Record<string, Answer>;

const answer = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));
const ok = (data: unknown) => answer({ success: true, data });
const failure = (status: number, code: string, message = 'x') =>
  answer({ success: false, error: { code, message } }, status);
const offline = () => Promise.reject(new TypeError('rete'));

const IDS = ['food_safety', 'waste_records', 'winery', 'excise_refund'];

const point = (more: object = {}) => ({
  id: 'p-1',
  code: 'T1',
  name: 'Cella frigo',
  kind: 'TEMPERATURE',
  minValue: '-20',
  maxValue: '4',
  unit: '°C',
  frequency: 'DAILY',
  correctiveAction: 'Chiama il tecnico',
  archivedAt: null,
  lastReading: { measuredAt: '2026-12-20T09:00:00Z', conform: true, late: false },
  due: true,
  canRecord: true,
  ...more,
});
const haccp = (points: object[], seesAll = true) => ({
  establishments: [{ id: 'e-1', name: 'Laboratorio di prova', archivedAt: null, points }],
  catalog: { ncStates: { OPEN: 'Aperta' } },
  access: { canManage: seesAll, seesAll },
});
const fir = (more: object = {}) => ({
  id: 'f-1',
  number: 'PROVA1',
  typeDescription: 'Olio esausto',
  quantity: '120',
  unitLabel: 'kg',
  plant: { id: 'i-1', name: 'Impianto di prova' },
  transportOn: '2026-12-01',
  returnDueOn: '2027-03-01',
  returnedOn: null,
  overdue: false,
  quantityDiffers: false,
  state: 'OPEN',
  stateLabel: 'Aperto',
  ...more,
});
const invoice = (more: object = {}) => ({
  id: 'inv-1',
  number: '10',
  issueDate: '2026-12-10',
  kind: 'INVOICE',
  supplier: 'Fornitore di prova',
  dieselLiters: '1000',
  state: 'TO_REVIEW',
  stateLabel: 'Da rivedere',
  blocking: 0,
  issues: [],
  format: 'PDF',
  documentId: 'd-1',
  createdAt: '2026-12-10T09:00:00Z',
  ...more,
});
const vehicle = (more: object = {}) => ({
  id: 'v-1',
  plate: 'ZZ000ZZ',
  kind: 'TRUCK',
  kindLabel: 'Motrice',
  euroClass: null,
  maxMassKg: null,
  special: false,
  unit: 'KM',
  status: 'CONFIRMED',
  notes: null,
  archived: false,
  ...more,
});

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(LAST_ORG, 'org-a');
  calls = [];
  role = 'ADMIN';
  on = true;
  server = {
    'GET /food-safety': haccp([point(), point({ id: 'p-2', name: 'Pulizie', due: false })]),
    'GET /food-safety/non-conformities': [],
    'GET /food-safety/recalls/to-notify': [],
    'POST /food-safety/readings': { id: 'r-1', conform: true, late: false, nonConformity: null },
    'POST /documents': { id: 'd-9' },
    'POST /food-safety/readings/r-1/photos': {},
    'GET /waste/stock': [],
    'GET /waste/forms': [fir()],
    'GET /compliance/deadlines': [],
    'GET /waste': { sites: [{ id: 's-1', name: 'Officina', archivedAt: null }] },
    'GET /waste/types': [
      { id: 't-1', description: 'Olio', eerCode: '130205', confirmedAt: 'x', archivedAt: null },
      { id: 't-2', description: 'Da confermare', eerCode: '130205', confirmedAt: null },
    ],
    'POST /waste/register': { id: 'w-1', year: 2026, number: 7 },
    'GET /excise/refund': {
      quarter: '2026-Q4',
      rateTable: { version: 1 },
      totals: { liters: '1000', refund: '269.68' },
      anomalies: [],
      blocking: 0,
      current: null,
    },
    'GET /excise': { vehicles: [vehicle()], missingReadings: ['ZZ000ZZ'], canManage: true },
    'GET /excise/invoices': { invoices: [invoice()], canManage: true, xml: false },
    'GET /excise/invoices/inv-1': invoice(),
    'POST /excise/km': {},
    'GET /winery': {
      wineries: [{ id: 'w-1', name: 'Cantina di prova', archivedAt: null }],
      deadlines: [],
    },
    'GET /winery/wineries/w-1/ledger': {
      balances: {
        vessels: [
          {
            vesselId: 'a',
            code: 'V1',
            retired: false,
            productName: 'Rosso di prova',
            liters: '1250.50',
            capacityLiters: '2000.00',
          },
        ],
        grapes: [],
        packaged: [],
      },
      operations: [
        {
          id: 'o-1',
          number: 3,
          year: 2026,
          kind: 'TRANSFER',
          occurredOn: '2026-12-02',
          voidedAt: null,
          acceptedWarnings: ['Oltre la capienza'],
        },
      ],
    },
    'GET /organization/appearance': { background: null },
    'GET /organization/logo': null,
    'GET /miniapp/summary': {
      documents: { confirmed: 0, expected: 0, percent: null },
      practices: [],
      requests: [],
      toConfirm: [],
      deadlines: [],
      feed: [],
    },
  };
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal(
    'fetch',
    vi.fn((address: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      const path = address.split('?')[0];
      calls.push({
        method,
        path: address,
        body: (typeof init.body === 'string' ? JSON.parse(init.body) : {}) as Call['body'],
        form: init.body instanceof FormData ? init.body : null,
      });
      if (path === '/auth/token') return ok({ accessToken: 'h.e.s', expiresIn: 600 });
      if (path === '/auth/me') {
        return ok({
          userId: 'u-1',
          email: 'persona@prova.test',
          organizations: [{ orgId: 'org-a', name: 'Azienda di prova', role }],
          current: {
            orgId: 'org-a',
            role,
            permissions: [
              ...IDS.flatMap((id) => [`${id}.read`, `${id}.manage`]),
              'document.create',
              'compliance.read',
            ],
            disabledFeatures: [],
            sectorFeatures: IDS.map((id) => ({
              id,
              label: `Modulo ${id}`,
              ready: true,
              dashboard: on,
              miniApp: !on,
            })),
          },
        });
      }
      const found = server[`${method} ${path}`];
      if (typeof found === 'function') return (found as () => Promise<Response>)();
      return found === undefined ? failure(404, 'NOT_FOUND') : ok(found);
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
const writes = () => calls.filter((c) => c.method !== 'GET' && !c.path.startsWith('/auth/'));
const click = async (name: string | RegExp) =>
  userEvent.click(await screen.findByRole('button', { name }));
const pick = (label: string | RegExp, ...files: File[]) =>
  fireEvent.change(screen.getByLabelText(label), { target: { files } });
const photo = (name = 'foto.jpg') => new File(['x'], name, { type: 'image/jpeg' });

describe('i moduli con schermate proprie', () => {
  it.each(IDS)('%s si apre qui, e solo se acceso nella dashboard', async (id) => {
    const router = open(`/moduli/${id}`);
    expect(await screen.findByRole('heading', { name: `Modulo ${id}` })).toBeTruthy();
    expect(router.state.location.pathname).toBe(`/moduli/${id}`);
    expect(calls.some((c) => c.path.startsWith('/mobile/sector'))).toBe(false);
  });

  it('acceso solo nella Mini App: il server lo rifiuterebbe, e non si apre', async () => {
    on = false;
    const router = open('/moduli/winery');
    await screen.findByRole('button', { name: 'Moduli aziendali' });
    expect(router.state.location.pathname).toBe('/');
  });

  it('la cantina è in sola lettura, anche dall’indirizzo', async () => {
    const router = open('/moduli/winery/nuova');
    expect(await screen.findByText('1.250,50 L / 2.000 L')).toBeTruthy();
    expect(await screen.findByText('Oltre la capienza')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/moduli/winery');
    expect(writes()).toHaveLength(0);
  });
});

describe('HACCP', () => {
  it('una temperatura sotto zero, poi la foto collegata alla rilevazione', async () => {
    const router = open('/moduli/food_safety');
    await userEvent.click(await screen.findByRole('link', { name: /Cella frigo/ }));
    await click('Registra');
    expect(screen.getByRole('alert').textContent).toMatch(/valore misurato/);
    await userEvent.type(screen.getByLabelText('Valore (°C) *'), '18,5');
    await click('Sotto zero');
    await click('Registra');
    await screen.findByText('Rilevazione registrata, conforme.');
    expect(writes()[0]).toMatchObject({
      path: '/food-safety/readings',
      body: { pointId: 'p-1', value: '-18.5', notes: null },
    });
    pick('Scegli una foto o un PDF', photo());
    await screen.findByText('Foto allegata alla rilevazione.');
    expect(writes().map((c) => c.path)).toEqual([
      '/food-safety/readings',
      '/documents',
      '/food-safety/readings/r-1/photos',
    ]);
    expect(writes()[2].body).toEqual({ documentIds: ['d-9'] });
    await click('Torna ai punti');
    await waitFor(() => expect(router.state.location.pathname).toBe('/moduli/food_safety'));
  });

  it('se il collegamento della foto cade, riprovando il file non si carica due volte', async () => {
    server['GET /food-safety'] = haccp([point({ minValue: null, maxValue: null })]);
    server['POST /food-safety/readings/r-1/photos'] = offline;
    open('/moduli/food_safety/p-1');
    await click('Conforme');
    await screen.findByText(/^Rilevazione registrata/);
    pick('Scatta una foto', photo());
    await screen.findByText('La foto forse non è arrivata: riprova.');
    server['POST /food-safety/readings/r-1/photos'] = {};
    await click('Riprova');
    await screen.findByText('Foto allegata alla rilevazione.');
    expect(writes().filter((c) => c.path === '/documents')).toHaveLength(1);
  });

  it('fuori limite: dice la non conformità e che cosa fare', async () => {
    server['POST /food-safety/readings'] = {
      id: 'r-1',
      conform: false,
      late: false,
      nonConformity: { id: 'n', year: 2026, number: 4 },
    };
    open('/moduli/food_safety/p-1');
    await userEvent.type(await screen.findByLabelText('Valore (°C) *'), '9');
    await click('Registra');
    expect((await screen.findByRole('alert')).textContent).toContain('non conformità 4/2026');
    expect(screen.getByText('Che cosa fare: Chiama il tecnico')).toBeTruthy();
  });

  it('esito incerto: rilegge l’ultima rilevazione e non rimanda da sola', async () => {
    server['POST /food-safety/readings'] = offline;
    open('/moduli/food_safety/p-1');
    await userEvent.type(await screen.findByLabelText('Valore (°C) *'), '3');
    await click('Registra');
    expect(await screen.findByText(/^L’ultima di questo punto è del 20\/12\/26/)).toBeTruthy();
    expect(writes()).toHaveLength(1);
  });

  it('un collaboratore vede solo i suoi punti, senza lotti né richiami', async () => {
    role = 'MEMBER';
    server['GET /food-safety'] = haccp([point({ canRecord: false })], false);
    open('/moduli/food_safety');
    await screen.findByText('Nessun punto di controllo affidato a te.');
    expect(screen.queryByText('Cerca un lotto')).toBeNull();
    expect(calls.some((c) => c.path.includes('recalls'))).toBe(false);
    expect(screen.queryByRole('link', { name: 'Completa nella dashboard' })).toBeNull();
  });
});

describe('rifiuti', () => {
  it('scrive un carico, solo per i codici confermati', async () => {
    open('/moduli/waste_records/nuova');
    const type = await screen.findByLabelText<HTMLSelectElement>(/Rifiuto \*/);
    expect([...type.options].map((o) => o.text)).toEqual(['—', 'Olio · 130205']);
    await userEvent.selectOptions(type, 't-1');
    // «1.200» può essere milleduecento o uno e due decimi.
    const quantity = screen.getByLabelText('Quantità *');
    await userEvent.type(quantity, '1.200');
    await click('Scrivi il carico');
    expect(screen.getByRole('alert').textContent).toMatch(/migliaia senza punto/);
    await userEvent.clear(quantity);
    await userEvent.type(quantity, '1200,5');
    await click('Scrivi il carico');
    await screen.findByText('Carico scritto nel registro, numero 7/2026.');
    expect(writes()).toHaveLength(1);
    expect(writes()[0].body).toMatchObject({
      siteId: 's-1',
      typeId: 't-1',
      movement: 'LOAD',
      quantity: '1200,5',
      unit: 'KG',
    });
  });

  it('la quarta copia con la foto; un file già in archivio si conferma', async () => {
    let first = true;
    server['POST /documents'] = () => {
      if (!first) return ok({ id: 'd-9' });
      first = false;
      return failure(409, 'DUPLICATE_DOCUMENT', 'Il file è già in archivio');
    };
    server['POST /waste/forms/f-1/return'] = () => {
      server['GET /waste/forms'] = [fir({ state: 'RETURNED', returnedOn: '2026-12-27' })];
      return ok({});
    };
    open('/moduli/waste_records');
    await userEvent.click(await screen.findByRole('link', { name: /FIR n. PROVA1/ }));
    await screen.findByLabelText('Tornata il *');
    pick('Scegli una foto o un PDF', photo('quarta.jpg'));
    await click('Registra la quarta copia');
    expect((await screen.findByRole('alert')).textContent).toBe('Il file è già in archivio');
    await click('Registra comunque con questo file');
    await screen.findByText('Quarta copia registrata, tornata il 27/12/2026.');
    expect(writes().map((c) => c.path)).toEqual([
      '/documents',
      '/documents?allowDuplicate=true',
      '/waste/forms/f-1/return',
    ]);
    expect(writes()[2].body).toMatchObject({ documentId: 'd-9' });
  });

  it('un collaboratore legge soltanto', async () => {
    role = 'MEMBER';
    const router = open('/moduli/waste_records/nuova');
    await screen.findByText('FIR n. PROVA1');
    expect(router.state.location.pathname).toBe('/moduli/waste_records');
    expect(screen.queryByRole('link', { name: 'Nuovo carico' })).toBeNull();
    expect(screen.queryByRole('link', { name: /FIR/ })).toBeNull();
  });
});

describe('accise', () => {
  it('manda i km come sono scritti, con la provenienza', async () => {
    open('/moduli/excise_refund');
    expect(await screen.findByText('269,68 €')).toBeTruthy();
    await userEvent.type(await screen.findByLabelText('Km a inizio trimestre'), '120.500');
    await userEvent.type(screen.getByLabelText('Km a fine trimestre'), '138300.5');
    await click('Salva i km');
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0].body).toEqual({
      vehicleId: 'v-1',
      quarter: '2026-Q4',
      start: '120.500',
      end: '138300.5',
      source: 'App per il telefono',
    });
  });

  it('conferma un mezzo, prima i dati e poi la conferma', async () => {
    server['GET /excise'] = { vehicles: [vehicle({ status: 'TO_CONFIRM' })], missingReadings: [] };
    server['PUT /excise/vehicles/v-1'] = {};
    server['POST /excise/vehicles/v-1/confirm'] = {};
    open('/moduli/excise_refund');
    await userEvent.selectOptions(await screen.findByLabelText('Classe Euro'), '6');
    await userEvent.type(screen.getByLabelText('Massa complessiva (kg)'), '18.000');
    await click('Conferma ZZ000ZZ');
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes().map((c) => c.method)).toEqual(['PUT', 'POST']);
    expect(writes()[0].body).toMatchObject({ euroClass: 6, maxMassKg: '18000' });
  });

  it('il trimestre cambia e resta nell’indirizzo', async () => {
    const router = open('/moduli/excise_refund');
    await screen.findByText('269,68 €');
    await click('Precedente');
    await waitFor(() => expect(router.state.location.search).toBe('?trimestre=2026-Q3'));
    expect(calls.some((c) => c.path === '/excise/refund?quarter=2026-Q3')).toBe(true);
  });

  it('più foto sono le pagine di una fattura, e un PDF va da solo', async () => {
    server['POST /excise/invoices/photos'] = invoice();
    const router = open('/moduli/excise_refund/nuova');
    await screen.findByText(/Il PDF della fattura/);
    pick('Fotografa una pagina', photo('uno.jpg'));
    await screen.findByText('Pagina 1: uno.jpg');
    pick(
      'Scegli foto o PDF',
      photo('due.jpg'),
      new File(['x'], 'altro.pdf', { type: 'application/pdf' }),
    );
    expect((await screen.findByRole('alert')).textContent).toMatch(/Un PDF si carica da solo/);
    expect(screen.getByText('Pagina 2: due.jpg')).toBeTruthy();
    await click('Carica');
    await screen.findByText('Fattura caricata: è da rivedere.');
    expect(router.state.location.pathname).toBe('/moduli/excise_refund/inv-1');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes()).toHaveLength(1);
    expect(writes()[0].form!.getAll('file')).toHaveLength(2);
  });

  it('valida una fattura senza blocchi; chi legge soltanto non può', async () => {
    server['POST /excise/invoices/inv-1/validate'] = invoice({ state: 'VALIDATED' });
    open('/moduli/excise_refund/inv-1');
    await click('Valida la fattura');
    await screen.findByText('Fattura validata: ora conta nel rimborso.');
    expect(writes()).toHaveLength(1);
  });

  it('chi legge soltanto non carica e non valida', async () => {
    role = 'MEMBER';
    server['GET /excise/invoices'] = { invoices: [invoice()], canManage: false };
    const router = open('/moduli/excise_refund/nuova');
    await userEvent.click(await screen.findByRole('link', { name: /Fattura n. 10/ }));
    await screen.findByText('Tutti i controlli sono passati.');
    expect(router.state.location.pathname).toBe('/moduli/excise_refund/inv-1');
    expect(screen.queryByRole('button', { name: 'Valida la fattura' })).toBeNull();
  });
});
