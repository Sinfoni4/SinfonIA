/**
 * Telegram Mini App against a simulated API: opened from Telegram (signed data in the address),
 * the «Oggi» summary, the «Agenda» and an action of the «+» sheet.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { describeFeed, weekOf } from '../api/miniapp';
import { fieldBookPage, TREATMENT } from '../api/sector.fixture';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const PRACTICE = 'p0000000-0000-4000-8000-000000000002';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });
const today = new Date();
const inDays = (n: number) => {
  const d = new Date(today);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const SUMMARY = {
  documents: { confirmed: 3, expected: 4, percent: 75 },
  practices: [
    {
      id: PRACTICE,
      name: 'Bando PSR',
      status: 'CREATED',
      documents: { confirmed: 3, expected: 4 },
      openRequests: 1,
    },
  ],
  requests: [
    {
      id: 'r1',
      practiceId: PRACTICE,
      practiceName: 'Bando PSR',
      label: 'Certificato biologico',
      message: 'Serve il certificato BIO',
      dueDate: '2026-11-15',
    },
  ],
  toConfirm: [],
  deadlines: [
    { id: 'd1', title: 'DURC', category: 'DURC', dueDate: inDays(3), daysLeft: 3 },
    {
      id: 'd2',
      title: 'Visita medica',
      category: 'VISITA_MEDICA',
      dueDate: inDays(20),
      daysLeft: 20,
    },
  ],
  feed: [
    {
      type: 'DOCUMENT_REQUESTED',
      practiceId: PRACTICE,
      practiceName: 'Bando PSR',
      at: new Date().toISOString(),
      expectedLabel: 'Certificato biologico',
    },
  ],
};

let calls: Call[];

function api(routes: Record<string, (c: Call) => Answer> = {}) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/telegram-webapp': () =>
      ok({
        userId: 'u-1',
        organizations: [
          { orgId: ORG, name: 'Azienda Agricola Collio', role: 'MEMBER', type: 'COMPANY' },
        ],
      }),
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'anna@collio.it',
        organizations: [
          { orgId: ORG, name: 'Azienda Agricola Collio', role: 'MEMBER', type: 'COMPANY' },
        ],
        platform: false,
        current: { orgId: ORG, role: 'MEMBER' },
      }),
    'GET /miniapp/summary': () => ok(SUMMARY),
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

function openFromTelegram(path = '/tg') {
  localStorage.clear();
  window.history.pushState(
    {},
    '',
    `/app${path}#tgWebAppData=${encodeURIComponent('user=%7B%22id%22%3A42%7D&hash=abc')}`,
  );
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

describe('Mini App helpers', () => {
  it('builds the week from Monday, marking today and the days with a deadline', () => {
    const week = weekOf(new Date(2026, 10, 7), [
      { id: 'd', title: 'DURC', category: 'DURC', dueDate: '2026-11-04', daysLeft: -3 },
    ]);
    expect(week.map((d) => d.day)).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(week.find((d) => d.today)?.day).toBe(7);
    expect(week.filter((d) => d.hasDeadline).map((d) => d.day)).toEqual([4]);
  });

  it('describes events without names or data', () => {
    expect(
      describeFeed({
        type: 'DOCUMENT_REQUESTED',
        practiceId: 'p',
        practiceName: 'Bando PSR',
        at: '',
        expectedLabel: 'Certificato biologico',
      }),
    ).toEqual({ title: 'Richiesto «Certificato biologico»', text: 'per Bando PSR' });
  });
});

describe('Telegram Mini App', () => {
  it('logs in from Telegram and shows the day', async () => {
    api();
    openFromTelegram();
    expect(await screen.findByText('Azienda Agricola Collio')).toBeTruthy();
    // The signed data was sent once and removed from the address.
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/auth/telegram-webapp')?.body).toEqual({
        initData: 'user=%7B%22id%22%3A42%7D&hash=abc',
      }),
    );
    expect(window.location.hash).toBe('');
    const text = (await screen.findByText(/in corso\./)).textContent ?? '';
    expect(text).toContain('1 scadenza');
    expect(text).toContain('1 documento');
    expect(text).toContain('1 pratica');
    expect(screen.getByText('Richiesto «Certificato biologico»')).toBeTruthy();
    // Six commands; a member sends the documents asked for instead of adding deadlines.
    const commands = within(screen.getByRole('navigation', { name: 'Comandi' }));
    expect(
      [...commands.getAllByRole('link'), ...commands.getAllByRole('button')].map(
        (c) => c.querySelector('.ma-cmd-label')?.textContent,
      ),
    ).toEqual([
      'Le mie pratiche',
      'Agenda',
      'Documenti richiesti',
      'Manda documento',
      'Nuova pratica',
      'Parla con un operatore',
    ]);
    expect(screen.getByText('SinfonIA')).toBeTruthy();
  });

  it('shows the logo of the organization when it has one, the initials otherwise', async () => {
    api({
      'GET /organization/logo': () =>
        ok({ contentType: 'image/png', data: 'iVBORw0KGgo=', updatedAt: '2026-11-19T18:00:00Z' }),
    });
    const { container } = openFromTelegram();
    await waitFor(() =>
      expect(container.querySelector('.ma-org-logo')?.getAttribute('src')).toBe(
        'data:image/png;base64,iVBORw0KGgo=',
      ),
    );
    expect(container.querySelector('.ma-org-mark')).toBeNull();
  });

  it('takes the background chosen by the organization, with cards made from it', async () => {
    api({ 'GET /organization/appearance': () => ok({ background: '#5a3e2b' }) });
    const { container } = openFromTelegram();
    const main = () => container.querySelector<HTMLElement>('main.ma');
    await waitFor(() => expect(main()?.style.getPropertyValue('--ma-bg')).toBe('#5a3e2b'));
    expect(main()?.style.getPropertyValue('--ma-card')).toBe('#624735');
    expect(document.body.style.background).toBe('rgb(90, 62, 43)');
  });

  it('keeps the grey when the organization has no background, or a bad one', async () => {
    api({ 'GET /organization/appearance': () => ok({ background: '#ffffff' }) });
    const { container } = openFromTelegram();
    await screen.findByText('SinfonIA');
    const main = () => container.querySelector<HTMLElement>('main.ma');
    await waitFor(() => expect(main()?.style.getPropertyValue('--ma-bg')).toBe('#1f1f1f'));
    expect(main()?.style.getPropertyValue('--ma-card')).toBe('#2a2a2a');
  });

  it('offers in the menu the functions of the sector on for the Mini App', async () => {
    const sectorFeatures = [
      {
        id: 'field_book',
        label: 'Quaderno di campagna',
        description: 'Registro dei trattamenti e delle lavorazioni.',
        ready: false,
        dashboard: true,
        miniApp: true,
      },
      {
        id: 'cap_file',
        label: 'Fascicolo e scadenze PAC',
        description: 'Fascicolo aziendale.',
        ready: false,
        dashboard: true,
        miniApp: false,
      },
    ];
    api({
      'GET /auth/me': () =>
        ok({
          userId: 'u-1',
          email: 'anna@collio.it',
          organizations: [
            { orgId: ORG, name: 'Azienda Agricola Collio', role: 'MEMBER', type: 'COMPANY' },
          ],
          platform: false,
          current: { orgId: ORG, role: 'MEMBER', sectorFeatures },
        }),
    });
    openFromTelegram();
    await userEvent.click(await screen.findByRole('button', { name: 'Altre azioni' }));
    const sheet = await screen.findByRole('dialog');
    // Only in the dashboard: not offered in the Mini App.
    expect(within(sheet).queryByRole('button', { name: /Fascicolo e scadenze PAC/ })).toBeNull();
    await userEvent.click(within(sheet).getByRole('button', { name: /Quaderno di campagna/ }));
    expect(await screen.findByRole('heading', { name: 'Quaderno di campagna' })).toBeTruthy();
    expect(screen.getByText('Registro dei trattamenti e delle lavorazioni.')).toBeTruthy();
    expect(screen.getByText(/In preparazione/)).toBeTruthy();
  });

  it('fills in the register of a built function from the phone, with today already set', async () => {
    const sectorFeatures = [
      {
        id: 'field_book',
        label: 'Quaderno di campagna',
        description: 'Registro dei trattamenti e delle lavorazioni.',
        ready: true,
        dashboard: false,
        miniApp: true,
      },
    ];
    api({
      'GET /auth/me': () =>
        ok({
          userId: 'u-1',
          email: 'anna@collio.it',
          organizations: [
            { orgId: ORG, name: 'Azienda Agricola Collio', role: 'MEMBER', type: 'COMPANY' },
          ],
          platform: false,
          current: { orgId: ORG, role: 'MEMBER', sectorFeatures },
        }),
      'GET /miniapp/sector/field_book/records': () => ok(fieldBookPage()),
      'POST /miniapp/sector/field_book/records': () => ({
        status: 201,
        body: { success: true, data: TREATMENT },
      }),
    });
    openFromTelegram('/tg/settore/field_book');
    expect(await screen.findByRole('button', { name: /Rame · Vite/ })).toBeTruthy();
    expect(screen.getByText('20/11')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Nuova voce' }));
    expect(await screen.findByRole('heading', { name: 'Nuova voce' })).toBeTruthy();
    const todayIso = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
    expect(screen.getByLabelText<HTMLInputElement>('Data *').value).toBe(todayIso);
    await userEvent.type(screen.getByLabelText('Appezzamento *'), 'Vigna sud');
    await userEvent.type(screen.getByLabelText('Coltura *'), 'Vite');
    await userEvent.type(screen.getByLabelText('Prodotto commerciale *'), 'Zolfo');
    await userEvent.click(screen.getByRole('button', { name: 'Salva' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === '/miniapp/sector/field_book/records')
          ?.body,
      ).toEqual({
        kind: 'treatment',
        data: { date: todayIso, plot: 'Vigna sud', crop: 'Vite', product: 'Zolfo' },
      }),
    );
    // Back to the list after saving; never the dashboard's path.
    expect(await screen.findByRole('button', { name: /Rame · Vite/ })).toBeTruthy();
    expect(calls.some((c) => c.path.startsWith('/sector/'))).toBe(false);
  });

  it('adds a photo to an entry from the phone', async () => {
    const sectorFeatures = [
      {
        id: 'trade_licenses',
        label: 'Abilitazioni e patentini',
        description: 'Patentini e abilitazioni.',
        ready: true,
        dashboard: false,
        miniApp: true,
      },
    ];
    const licence = {
      ...TREATMENT,
      feature: 'trade_licenses',
      kind: 'license',
      kindLabel: 'Abilitazione o patentino',
      title: 'Patentino prodotti fitosanitari · Anna',
      data: { holder: 'Anna', licenseType: 'plant_protection' },
    };
    const page = {
      ...fieldBookPage([licence]),
      feature: { id: 'trade_licenses', label: 'Abilitazioni e patentini', description: '' },
      kinds: [
        {
          kind: 'license',
          label: 'Abilitazione o patentino',
          titleFields: ['licenseType', 'holder'],
          fields: [{ key: 'holder', label: 'Titolare', type: 'text', required: true }],
        },
      ],
    };
    api({
      'GET /auth/me': () =>
        ok({
          userId: 'u-1',
          email: 'anna@collio.it',
          organizations: [
            { orgId: ORG, name: 'Azienda Agricola Collio', role: 'MEMBER', type: 'COMPANY' },
          ],
          platform: false,
          current: { orgId: ORG, role: 'MEMBER', sectorFeatures },
        }),
      'GET /miniapp/sector/trade_licenses/records': () => ok(page),
      [`POST /miniapp/sector/trade_licenses/records/${licence.id}/attachments`]: () => ({
        status: 201,
        body: {
          success: true,
          data: {
            ...licence,
            attachments: [
              {
                id: 'f1',
                fileName: 'patentino.jpg',
                mimeType: 'image/jpeg',
                fileSize: 2_500_000,
                createdAt: '2026-11-23T10:00:00.000Z',
              },
            ],
          },
        },
      }),
    });
    openFromTelegram('/tg/settore/trade_licenses');
    await userEvent.click(await screen.findByRole('button', { name: /Patentino prodotti/ }));
    expect(await screen.findByText('Nessun file.')).toBeTruthy();
    await userEvent.upload(
      screen.getByLabelText('Aggiungi una foto o un PDF'),
      new File(['jpg'], 'patentino.jpg', { type: 'image/jpeg' }),
    );
    expect(await screen.findByText(/patentino\.jpg · 2,4 MB/)).toBeTruthy();
    expect(
      calls.filter((c) => c.path.endsWith('/attachments')).map((c) => `${c.method} ${c.path}`),
    ).toEqual([`POST /miniapp/sector/trade_licenses/records/${licence.id}/attachments`]);
  });

  it('corrects and voids an entry from the phone, always with a reason', async () => {
    const sectorFeatures = [
      {
        id: 'field_book',
        label: 'Quaderno di campagna',
        description: 'Registro dei trattamenti.',
        ready: true,
        dashboard: false,
        miniApp: true,
      },
    ];
    const base = `/miniapp/sector/field_book/records/${TREATMENT.id}`;
    api({
      'GET /auth/me': () =>
        ok({
          userId: 'u-1',
          email: 'anna@collio.it',
          organizations: [
            { orgId: ORG, name: 'Azienda Agricola Collio', role: 'MEMBER', type: 'COMPANY' },
          ],
          platform: false,
          current: { orgId: ORG, role: 'MEMBER', sectorFeatures },
        }),
      'GET /miniapp/sector/field_book/records': () => ok(fieldBookPage()),
      [`PATCH ${base}`]: () => ok({ ...TREATMENT, version: 2 }),
      [`POST ${base}/void`]: () => ok({ ...TREATMENT, version: 2 }),
    });
    openFromTelegram('/tg/settore/field_book');
    await userEvent.click(await screen.findByRole('button', { name: /Rame · Vite/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Salva la rettifica' }));
    expect((await screen.findByRole('alert')).textContent).toContain('motivo della rettifica');
    await userEvent.type(screen.getByLabelText('Motivo della rettifica *'), 'Dose sbagliata');
    await userEvent.click(screen.getByRole('button', { name: 'Salva la rettifica' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH' && c.path === base)?.body).toMatchObject({
        reason: 'Dose sbagliata',
        expectedVersion: 1,
      }),
    );

    await userEvent.click(await screen.findByRole('button', { name: /Rame · Vite/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Annulla questa voce' }));
    await userEvent.type(screen.getByLabelText('Motivo dell’annullamento *'), 'Inserita due volte');
    await userEvent.click(screen.getByRole('button', { name: 'Annulla la voce' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === `${base}/void`)?.body).toEqual({
        reason: 'Inserita due volte',
        expectedVersion: 1,
      }),
    );
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });

  it('keeps the home without the functions of the sector', async () => {
    api();
    openFromTelegram();
    await userEvent.click(await screen.findByRole('button', { name: 'Altre azioni' }));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).queryByRole('button', { name: /Quaderno di campagna/ })).toBeNull();
  });

  it('lists the practices from «Le mie pratiche»', async () => {
    api();
    openFromTelegram();
    await userEvent.click(await screen.findByRole('link', { name: /Le mie pratiche/ }));
    expect(await screen.findByRole('link', { name: /Bando PSR/ })).toBeTruthy();
    expect(screen.getByText('3/4 doc.')).toBeTruthy();
  });

  it('sends the question of the line under the commands to the assistant', async () => {
    api({ 'POST /miniapp/chat': () => ok({ replies: [{ text: 'Hai 1 pratica.', buttons: [] }] }) });
    openFromTelegram();
    await userEvent.type(
      await screen.findByLabelText('Domanda per l’assistente'),
      'le mie pratiche',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Invia all’assistente' }));
    expect(await screen.findByText('Hai 1 pratica.')).toBeTruthy();
    expect(calls.filter((c) => c.path === '/miniapp/chat').map((c) => c.body)).toEqual([
      { text: 'le mie pratiche' },
    ]);
  });

  it('shows the agenda and asks an operator from the + sheet', async () => {
    api({
      'POST /assistance/requests': () => ({
        status: 201,
        body: { success: true, data: { created: true } },
      }),
    });
    openFromTelegram();
    await userEvent.click(await screen.findByRole('link', { name: /^\d*Agenda$/ }));
    expect(await screen.findByText('Questa settimana')).toBeTruthy();
    expect(screen.getByText('Manda: Certificato biologico')).toBeTruthy();
    expect(screen.getByText('Visita medica')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Nuova azione' }));
    await userEvent.click(screen.getByRole('button', { name: /Parla con un operatore/ }));
    await userEvent.click(screen.getByRole('button', { name: /Chiedi di essere ricontattato/ }));
    expect(await screen.findByText(/un operatore ti ricontatterà/)).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST' && c.path === '/assistance/requests')).toBe(true);
  });

  it('talks with the assistant from the + sheet, with the buttons of its answers', async () => {
    api({
      'POST /miniapp/chat': (c) => {
        const text = (c.body as { text: string }).text;
        return text === 'documenti'
          ? ok({
              replies: [{ text: '📁 Bando PSR\n⬜ Certificato biologico — manca', buttons: [] }],
            })
          : ok({
              replies: [
                {
                  text: 'Vuoi davvero eliminare la pratica Bando PSR?',
                  buttons: [
                    { label: 'Sì', answer: 'sì' },
                    { label: 'No', answer: 'no' },
                  ],
                },
              ],
            });
      },
    });
    openFromTelegram();
    await userEvent.click(await screen.findByRole('button', { name: 'Altre azioni' }));
    await userEvent.click(screen.getByRole('button', { name: /Chiedi all’assistente/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'I miei documenti' }));
    expect(await screen.findByText(/Certificato biologico — manca/)).toBeTruthy();
    expect(calls.find((c) => c.path === '/miniapp/chat')?.body).toEqual({ text: 'documenti' });

    await userEvent.type(
      screen.getByLabelText('Messaggio per l’assistente'),
      'elimina pratica Bando PSR',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Invia' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Sì' }));
    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/miniapp/chat').at(-1)?.body).toEqual({ text: 'sì' }),
    );
  });

  it('explains how to link when the Telegram account is not linked', async () => {
    api({
      'POST /auth/telegram-webapp': () => ({
        status: 401,
        body: { success: false, error: { code: 'LOGIN_FAILED', message: 'x' } },
      }),
    });
    openFromTelegram();
    expect(await screen.findByText(/scrivi \/accedi al bot/)).toBeTruthy();
  });
});

describe('communications in the Mini App (Fase 2E)', () => {
  const ID = 'c0000000-0000-4000-8000-000000000001';
  const ITEM = {
    id: ID,
    shortId: 'c0000000',
    network: 'TerreFVG',
    kind: 'SERVICE',
    title: 'Riunione dei soci',
    confidential: true,
    createdAt: new Date().toISOString(),
    readAt: null,
    withdrawn: false,
  };

  it('says how many wait on «Oggi» and opens one, read without a reply for a member', async () => {
    api({
      'GET /communications/unread': () => ok({ count: 2 }),
      'GET /communications': () => ok([ITEM]),
      [`GET /communications/${ID}`]: () =>
        ok({
          ...ITEM,
          body: 'Il 15 dicembre alle 18.',
          readAt: new Date().toISOString(),
          canReply: true,
          answers: [],
        }),
    });
    openFromTelegram();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('link', { name: /2 comunicazioni/ }));
    const list = await screen.findByRole('region', { name: 'Comunicazioni ricevute' });
    expect(within(list).getByText('da leggere')).toBeTruthy();
    await user.click(within(list).getByRole('link', { name: /Riunione dei soci/ }));
    // A confidential one is read here, with its text.
    expect(await screen.findByText('Il 15 dicembre alle 18.')).toBeTruthy();
    expect(screen.getByText(/riservata/)).toBeTruthy();
    // A member reads; staff answer.
    expect(screen.queryByRole('button', { name: 'Invia la risposta' })).toBeNull();
  });

  it('shows nothing on «Oggi» when nothing waits or the server does not know', async () => {
    api();
    openFromTelegram();
    await screen.findByText('Azienda Agricola Collio');
    await waitFor(() => expect(calls.some((c) => c.path === '/communications/unread')).toBe(true));
    expect(screen.queryByRole('link', { name: /comunicazion/ })).toBeNull();
  });
});

describe('Rifiuti in the Mini App (Fase 7B-3)', () => {
  const sectorFeatures = [
    {
      id: 'waste_records',
      label: 'Rifiuti e RENTRI',
      description: 'Rifiuti.',
      ready: true,
      dashboard: true,
      miniApp: true,
    },
  ];
  const me = (role: 'ADMIN' | 'MEMBER') => () =>
    ok({
      userId: 'u-1',
      email: 'anna@collio.it',
      organizations: [{ orgId: ORG, name: 'Azienda Agricola Collio', role, type: 'COMPANY' }],
      platform: false,
      current: { orgId: ORG, role, sectorFeatures },
    });
  const FORM = 'f0000000-0000-4000-8000-000000000001';
  const routes = {
    'GET /waste/stock': () =>
      ok([
        {
          siteId: 's',
          siteName: 'Centro aziendale',
          typeId: 't',
          typeDescription: 'Olio esausto',
          eerCode: '13 02 05*',
          hazardous: true,
          unit: 'L',
          unitLabel: 'litri',
          loaded: '240',
          unloaded: '170',
          balance: '70',
          oldestOn: '2026-09-15',
          leaveBy: '2026-12-15',
          warnings: [],
        },
      ]),
    'GET /waste/forms': () =>
      ok([
        {
          id: FORM,
          number: 'FIR-0001',
          typeDescription: 'Olio esausto',
          quantity: '150',
          unitLabel: 'litri',
          transportOn: '2026-12-02',
          plant: { id: 'p', name: 'Impianto di prova' },
          state: 'OPEN',
          returnDueOn: '2027-03-02',
          overdue: false,
        },
      ]),
    'GET /compliance/deadlines': () =>
      ok([
        {
          id: 'd-w',
          title: 'Deposito temporaneo: Centro aziendale',
          category: 'RIFIUTI',
          dueDate: inDays(5),
          daysLeft: 5,
          status: 'OPEN',
        },
      ]),
  };

  it('shows the stock, the deadlines and the FIRs awaited, read only for a member', async () => {
    api({ 'GET /auth/me': me('MEMBER'), ...routes });
    openFromTelegram('/tg/settore/waste_records');
    expect(await screen.findByText('Olio esausto', { selector: 'span' })).toBeTruthy();
    expect(screen.getByText('70 litri')).toBeTruthy();
    expect(screen.getByText('Deposito temporaneo: Centro aziendale')).toBeTruthy();
    expect(await screen.findByText('FIR n. FIR-0001')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Nuovo carico' })).toBeNull();
    // The register of the sector functions is not used for waste.
    expect(calls.some((c) => c.path.startsWith('/miniapp/sector/'))).toBe(false);
  });

  it('registers the fourth copy with a photo put in the archive', async () => {
    api({
      'GET /auth/me': me('ADMIN'),
      ...routes,
      'POST /documents': () => ({
        status: 201,
        body: { success: true, data: { id: 'doc-4' } },
      }),
      [`POST /waste/forms/${FORM}/return`]: () => ok({ quantityDiffers: false }),
    });
    openFromTelegram('/tg/settore/waste_records');
    await userEvent.click(await screen.findByRole('button', { name: /FIR n\. FIR-0001/ }));
    expect(await screen.findByRole('heading', { name: 'FIR n. FIR-0001' })).toBeTruthy();
    const photo = new File(['jpg'], 'quarta.jpg', { type: 'image/jpeg' });
    await userEvent.upload(screen.getByLabelText('Foto o PDF della quarta copia'), photo);
    await userEvent.click(screen.getByRole('button', { name: 'Registra la quarta copia' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === `/waste/forms/${FORM}/return`)?.body).toMatchObject({
        documentId: 'doc-4',
      }),
    );
    expect(calls.some((c) => c.method === 'POST' && c.path === '/documents')).toBe(true);
  });
});

describe('HACCP in the Mini App: a photo of the reading (Fase 7C-3b-2)', () => {
  const sectorFeatures = [
    {
      id: 'food_safety',
      label: 'HACCP e autocontrollo',
      description: 'HACCP.',
      ready: true,
      dashboard: true,
      miniApp: true,
    },
  ];
  const POINT = 'c0000000-0000-4000-8000-000000000001';
  const READING = 'r0000000-0000-4000-8000-000000000001';

  it('puts a photo from the camera in the archive and attaches it to the reading', async () => {
    api({
      'GET /auth/me': () =>
        ok({
          userId: 'u-1',
          email: 'anna@collio.it',
          organizations: [
            { orgId: ORG, name: 'Azienda Agricola Collio', role: 'MEMBER', type: 'COMPANY' },
          ],
          platform: false,
          current: { orgId: ORG, role: 'MEMBER', sectorFeatures },
        }),
      'GET /food-safety': () =>
        ok({
          establishments: [
            {
              id: 'e-1',
              name: 'Caseificio (dato di prova)',
              archivedAt: null,
              points: [
                {
                  id: POINT,
                  code: 'T1',
                  name: 'Cella frigo (dato di prova)',
                  kind: 'TEMPERATURE',
                  minValue: null,
                  maxValue: '4',
                  unit: '°C',
                  frequency: 'DAILY',
                  archivedAt: null,
                  lastReading: null,
                  due: true,
                  canRecord: true,
                },
              ],
            },
          ],
          catalog: { ncStates: {} },
          access: { canManage: false, seesAll: false },
        }),
      'GET /food-safety/non-conformities': () => ok([]),
      'POST /food-safety/readings': () => ({
        status: 201,
        body: {
          success: true,
          data: {
            id: READING,
            conform: true,
            late: false,
            nonConformity: null,
            lot: null,
            proposeBlock: false,
          },
        },
      }),
      'POST /documents': () => ({ status: 201, body: { success: true, data: { id: 'doc-7' } } }),
      [`POST /food-safety/readings/${READING}/photos`]: () => ({
        status: 201,
        body: { success: true, data: { added: 1 } },
      }),
    });
    openFromTelegram('/tg/settore/food_safety');
    await userEvent.click(await screen.findByRole('button', { name: /T1 · Cella frigo/ }));
    await userEvent.type(await screen.findByLabelText(/Valore/), '3');
    // M11: an iPhone has no minus sign on the keyboard of numbers.
    const below = screen.getByRole('button', { name: 'Sotto zero' });
    await userEvent.click(below);
    expect(screen.getByLabelText<HTMLInputElement>(/Valore/).value).toBe('-3');
    expect(below.getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(below);
    expect(screen.getByLabelText<HTMLInputElement>(/Valore/).value).toBe('3');
    await userEvent.click(screen.getByRole('button', { name: 'Registra' }));
    expect(await screen.findByText(/Registrata, conforme/)).toBeTruthy();
    const photo = new File(['jpg'], 'cella.jpg', { type: 'image/jpeg' });
    await userEvent.upload(screen.getByLabelText(/Aggiungi una foto alla rilevazione/), photo);
    await userEvent.click(screen.getByRole('button', { name: 'Allega la foto' }));
    expect(await screen.findByText(/Foto allegata alla rilevazione/)).toBeTruthy();
    expect(calls.find((c) => c.path === `/food-safety/readings/${READING}/photos`)?.body).toEqual({
      documentIds: ['doc-7'],
    });
    expect(calls.some((c) => c.method === 'POST' && c.path === '/documents')).toBe(true);
  });
});

describe('Cantina in the Mini App (Fase 7D-3b)', () => {
  const sectorFeatures = [
    {
      id: 'winery',
      label: 'Cantina e registri vitivinicoli',
      description: 'Cantina.',
      ready: true,
      dashboard: true,
      miniApp: true,
    },
  ];
  const WIN = 'w0000000-0000-4000-8000-000000000001';

  it('shows vessels, last operations and deadlines, read only', async () => {
    api({
      'GET /auth/me': () =>
        ok({
          userId: 'u-1',
          email: 'anna@collio.it',
          organizations: [
            { orgId: ORG, name: 'Azienda Agricola Collio', role: 'MEMBER', type: 'COMPANY' },
          ],
          platform: false,
          current: { orgId: ORG, role: 'MEMBER', sectorFeatures },
        }),
      'GET /winery': () =>
        ok({
          wineries: [{ id: WIN, name: 'Cantina di prova', archivedAt: null }],
          deadlines: [
            {
              id: 'd-1',
              title: 'Chiusura del registro (V-2)',
              dueDate: '2027-07-31',
              certainty: 'TO_VERIFY',
              notes: null,
            },
          ],
        }),
      [`GET /winery/wineries/${WIN}/ledger`]: () =>
        ok({
          winery: { id: WIN, name: 'Cantina di prova', registerStartOn: '2026-08-01' },
          balances: {
            vessels: [
              {
                vesselId: 'v-1',
                code: 'V1',
                capacityLiters: '5000.00',
                retired: false,
                productId: 'p-1',
                productName: 'Friulano (dato di prova)',
                liters: '4200.50',
              },
            ],
            packaged: [],
            grapes: [{ productId: 'p-2', productName: 'Uve Friulano', kg: '500.00' }],
          },
          options: { plots: null, establishments: null },
          operations: [
            {
              id: 'o-1',
              number: 3,
              year: 2026,
              kind: 'RACKING',
              occurredOn: '2026-11-20',
              acceptedWarnings: ['Il vaso supera la capienza (dato di prova)'],
              voidedAt: null,
            },
          ],
          truncated: false,
        }),
    });
    openFromTelegram('/tg/settore/winery');
    expect(await screen.findByText('Friulano (dato di prova)')).toBeTruthy();
    expect(screen.getByText('Chiusura del registro (V-2)')).toBeTruthy();
    expect(screen.getByText('31/07/2027')).toBeTruthy();
    expect(screen.getByText('Il vaso supera la capienza (dato di prova)')).toBeTruthy();
    expect(screen.getByText(/Sola lettura/)).toBeTruthy();
    expect(calls.every((c) => c.method === 'GET' || c.path.startsWith('/auth'))).toBe(true);
  });
});
