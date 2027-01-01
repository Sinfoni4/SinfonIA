/**
 * FE7: the platform console in the dashboard (entry, organizations, new organization and
 * suspension with a confirmation code, platform log), against a simulated API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { describePlatformAction, type PlatformAuditRow } from '../api/platform';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; query: URLSearchParams; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });
const failure = (status: number, code: string, message = 'x'): Answer => ({
  status,
  body: { success: false, error: { code, message } },
});

const ROW = {
  id: ORG,
  name: 'Cooperativa Alfa',
  type: 'COOPERATIVE',
  status: 'ACTIVE',
  module: 'music',
  createdAt: '2026-10-01T10:00:00Z',
  members: 4,
  practices: 12,
  lastActivityAt: '2026-10-30T10:00:00Z',
};

const DETAIL = {
  ...ROW,
  scheduledExport: false,
  webhook: false,
  deactivatedAt: null,
  administrators: [{ email: 'admin@alfa.it', since: '2026-10-01T10:00:00Z' }],
  pendingInvitations: 0,
};

let calls: Call[];

function api(routes: Record<string, (c: Call) => Answer>) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/platform-token': () => ok({ accessToken: 'ptok', expiresIn: 600 }),
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'gestore@sinfonia.it',
        organizations: [{ orgId: ORG, name: 'Cooperativa Alfa', role: 'ADMIN' }],
        platform: true,
        current: { orgId: ORG, role: 'ADMIN' },
      }),
    'GET /platform/me': () =>
      ok({
        userId: 'u-1',
        email: 'gestore@sinfonia.it',
        staff: 'OWNER',
        organizations: [{ orgId: ORG, name: 'Cooperativa Alfa', role: 'ADMIN' }],
      }),
    'GET /platform/organizations': () => ok({ items: [ROW], total: 1, page: 1, totalPages: 1 }),
    [`GET /platform/organizations/${ORG}`]: () => ok(DETAIL),
    'GET /dashboard/summary': () =>
      ok({
        practices: {
          total: 0,
          byStatus: { CREATED: 0, VALIDATED: 0, SUBMITTED: 0, FAILED: 0, COMPLETED: 0 },
        },
        deadlines: { overdue: 0, dueSoon: 0, upcoming: [] },
        documents: { toReview: 0, unreadable: 0, items: [] },
        recentPractices: [],
      }),
    'GET /audit': () => ok({ items: [], total: 0, page: 1, limit: 10, totalPages: 0 }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const call: Call = {
        method: init.method ?? 'GET',
        path: url.pathname,
        query: url.searchParams,
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      };
      calls.push(call);
      const key = `${call.method} ${call.path}`;
      const answer = (routes[key] ?? base[key])?.(call) ?? failure(404, 'NOT_FOUND');
      return Promise.resolve(
        new Response(answer.status === 204 ? null : JSON.stringify(answer.body), {
          status: answer.status,
        }),
      );
    }),
  );
}

function openAt(path: string, last: string) {
  localStorage.clear();
  localStorage.setItem('sinfonia.lastOrganization', last);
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

const posted = (path: string) => calls.filter((c) => c.method === 'POST' && c.path === path);
const tokenOf = (path: string) => {
  const call = vi.mocked(fetch).mock.calls.find(([url]) => (url as string).startsWith(path));
  const headers = (call?.[1]?.headers ?? {}) as Record<string, string>;
  return headers.authorization;
};

beforeEach(() => vi.unstubAllGlobals());

describe('platform helpers', () => {
  it('describes platform actions in Italian', () => {
    const row = (over: Partial<PlatformAuditRow>): PlatformAuditRow => ({
      id: 'r',
      at: '2026-10-31T10:00:00Z',
      action: 'ORGANIZATION_CREATED',
      actorEmail: 'gestore@sinfonia.it',
      organization: { id: ORG, name: 'Cooperativa Alfa' },
      targetEmail: null,
      details: {},
      ...over,
    });
    expect(describePlatformAction(row({ details: { type: 'COOPERATIVE' } }))).toBe(
      "Creata l'organizzazione «Cooperativa Alfa» (cooperativa)",
    );
    expect(
      describePlatformAction(
        row({ action: 'ORGANIZATION_SUSPENDED', details: { reason: 'Contratto scaduto' } }),
      ),
    ).toBe('Sospesa «Cooperativa Alfa»: Contratto scaduto');
    expect(
      describePlatformAction(
        row({ action: 'PLATFORM_ADMIN_GRANTED', organization: null, targetEmail: 'b@s.it' }),
      ),
    ).toBe('b@s.it è ora gestore della piattaforma');
    expect(
      describePlatformAction(
        row({ action: 'EXCISE_READING_CHANGED', details: { reader: 'SPE', enabled: true } }),
      ),
    ).toBe('Lettura fatture accise di «Cooperativa Alfa»: SPE, validazione automatica OCR accesa');
  });
});

describe('platform console (FE7)', () => {
  it('opens from the header of an organization, with a token of its own', async () => {
    api({});
    openAt('/', ORG);
    await userEvent.click(await screen.findByRole('button', { name: 'Console' }));
    expect(await screen.findByText('Console del Titolare')).toBeTruthy();
    expect(posted('/auth/platform-token')).toHaveLength(1);
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('link', { name: 'Cooperativa Alfa' })).toBeTruthy();
    expect(within(table).getByText('Cooperativa')).toBeTruthy();
    expect(tokenOf('/platform/organizations')).toBe('Bearer ptok');
    expect(localStorage.getItem('sinfonia.lastOrganization')).toBe('platform');
  });

  it('shows the sector of each organization and filters the list by it', async () => {
    api({});
    openAt('/piattaforma', 'platform');
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Musica e spettacolo')).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText('Settore'), 'agri');
    await waitFor(() =>
      expect(
        calls.some((c) => c.path === '/platform/organizations' && c.query.get('module') === 'agri'),
      ).toBe(true),
    );
  });

  it('turns functions on and off from the table, those of a sector only for it', async () => {
    const farm = {
      ...ROW,
      module: 'agri',
      disabledFeatures: ['assistance'],
      enabledFeatures: ['field_book'],
      miniAppFeatures: [],
      availableFeatures: ['field_book'],
      lockedFeatures: ['assistance'],
    };
    api({
      'GET /platform/features': () =>
        ok({
          common: [
            { id: 'ai_chat', label: 'Assistente IA nella chat' },
            { id: 'assistance', label: 'Richieste di assistenza' },
          ],
          sector: [
            {
              id: 'field_book',
              label: 'Quaderno di campagna',
              description: 'Registro dei trattamenti.',
              modules: ['agri'],
              ready: false,
            },
            {
              id: 'grants',
              label: 'Bandi e contributi',
              description: 'Bandi.',
              modules: ['artisan'],
              ready: false,
            },
          ],
        }),
      'GET /platform/organizations': () => ok({ items: [farm], total: 1, page: 1, totalPages: 1 }),
      'PATCH /platform/features': () => ok({}),
    });
    openAt('/piattaforma/funzioni', 'platform');
    const book = await screen.findByRole('checkbox', {
      name: 'Quaderno di campagna nella dashboard per Cooperativa Alfa',
    });
    expect((book as HTMLInputElement).checked).toBe(true);
    // The Mini App is chosen apart.
    const bookInApp = screen.getByRole('checkbox', {
      name: 'Quaderno di campagna nella Mini App per Cooperativa Alfa',
    });
    expect((bookInApp as HTMLInputElement).checked).toBe(false);
    await userEvent.click(bookInApp);
    expect(screen.getByRole('heading', { name: 'Una modifica da salvare' })).toBeTruthy();
    expect(screen.getAllByText('in preparazione').length).toBeGreaterThan(0);
    // A function of another sector is not offered to this organization.
    expect(screen.queryByRole('checkbox', { name: /Bandi e contributi/ })).toBeNull();
    const assistance = screen.getByRole('checkbox', {
      name: 'Richieste di assistenza per Cooperativa Alfa',
    });
    expect((assistance as HTMLInputElement).checked).toBe(false);
    await userEvent.click(assistance);
    // M10b-2: whether the administrator may change it too, apart from on and off.
    const admin = (label: string) =>
      screen.getByRole<HTMLInputElement>('checkbox', {
        name: `${label}: la gestisce anche l’amministratore di Cooperativa Alfa`,
      });
    expect(admin('Quaderno di campagna').checked).toBe(true);
    expect(admin('Richieste di assistenza').checked).toBe(false);
    await userEvent.click(admin('Quaderno di campagna'));
    // Changed and put back: nothing to save.
    await userEvent.click(book);
    expect(screen.getByRole('heading', { name: '4 modifiche da salvare' })).toBeTruthy();
    await userEvent.click(book);
    // A3-2: nothing leaves until it is saved, all together with one code.
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Salva le modifiche' });
    expect(save.disabled).toBe(true);
    await userEvent.type(screen.getByLabelText('Codice di conferma'), '654321');
    await userEvent.click(save);
    expect((await screen.findByRole('status')).textContent).toBe('Modifiche salvate.');
    expect(calls.filter((c) => c.method === 'PATCH').map((c) => [c.path, c.body])).toEqual([
      [
        '/platform/features',
        {
          changes: [
            { orgId: ORG, feature: 'field_book', enabled: true, channel: 'miniapp' },
            { orgId: ORG, feature: 'assistance', enabled: true },
            { orgId: ORG, feature: 'field_book', allowed: false },
          ],
          verification: { code: '654321' },
        },
      ],
    ]);
  });

  it('resumes the console after a reload and goes back to the organization', async () => {
    api({});
    openAt('/piattaforma', 'platform');
    await userEvent.click(await screen.findByRole('button', { name: 'Le mie aziende' }));
    expect(await screen.findByRole('heading', { name: 'Cooperativa Alfa' })).toBeTruthy();
    expect(posted('/auth/token')).toHaveLength(1);
  });

  it('asks for a new login when the console needs a recent code', async () => {
    api({
      'POST /auth/platform-token': () =>
        failure(401, 'PLATFORM_REAUTH', 'Per la console serve un accesso recente'),
    });
    openAt('/piattaforma', 'platform');
    expect(await screen.findByRole('button', { name: 'Ricevi il codice di accesso' })).toBeTruthy();
  });

  it('creates an organization only with the confirmation code', async () => {
    api({
      'POST /platform/organizations': () =>
        ok({ orgId: ORG, invitationId: 'i-1', devToken: 'tok-invito' }),
    });
    openAt('/piattaforma/nuova', 'platform');
    await userEvent.type(await screen.findByLabelText('Nome'), 'Cooperativa Alfa');
    await userEvent.selectOptions(screen.getByLabelText('Tipo'), 'COOPERATIVE');
    await userEvent.type(screen.getByLabelText('Email del primo amministratore'), 'admin@alfa.it');
    const create = screen.getByRole('button', { name: "Crea e invia l'invito" });
    expect((create as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(screen.getByLabelText('Codice di conferma'), '654321');
    await userEvent.click(create);
    await waitFor(() =>
      expect(posted('/platform/organizations')[0]?.body).toEqual({
        name: 'Cooperativa Alfa',
        type: 'COOPERATIVE',
        module: 'generic',
        firstAdminEmail: 'admin@alfa.it',
        verification: { code: '654321' },
      }),
    );
    expect((await screen.findByRole('status')).textContent).toContain('admin@alfa.it');
    expect(screen.getByRole('note').textContent).toContain('/app/invito#tok-invito');
  });

  it('invites another administrator only with a code, and says to whom', async () => {
    let refuse = true;
    api({
      [`POST /platform/organizations/${ORG}/administrators`]: () =>
        refuse
          ? failure(409, 'PLATFORM_ACTION_NOT_ALLOWED', 'Questa persona è già amministratore')
          : ok({ invitationId: 'i-2', devToken: 'tok-secondo' }),
    });
    openAt(`/piattaforma/organizzazioni/${ORG}`, 'platform');
    const card = within(await screen.findByRole('region', { name: 'Amministratori' }));
    await userEvent.click(card.getByRole('button', { name: 'Invita un amministratore…' }));
    const send = card.getByRole('button', { name: 'Invia l’invito' });
    await userEvent.type(card.getByLabelText('Email del nuovo amministratore'), 'due@alfa.it');
    expect((send as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(card.getByLabelText('Codice di conferma'), '654321');
    await userEvent.click(send);
    expect((await card.findByRole('alert')).textContent).toContain('già amministratore');
    // A code works once: the next attempt asks for another, and the address stays.
    expect((send as HTMLButtonElement).disabled).toBe(true);
    refuse = false;
    await userEvent.type(card.getByLabelText('Codice di conferma'), '654322');
    await userEvent.click(send);
    expect((await card.findByRole('status')).textContent).toContain('due@alfa.it');
    expect(card.getByRole('note').textContent).toContain('/app/invito#tok-secondo');
    expect(posted(`/platform/organizations/${ORG}/administrators`)[1]?.body).toEqual({
      email: 'due@alfa.it',
      verification: { code: '654322' },
    });
  });

  it('suspends with a reason and a code, showing only counts and administrators', async () => {
    api({
      [`POST /platform/organizations/${ORG}/suspend`]: () => ok({ status: 'SUSPENDED' }),
    });
    openAt(`/piattaforma/organizzazioni/${ORG}`, 'platform');
    expect(await screen.findByText('admin@alfa.it')).toBeTruthy();
    expect(screen.getByText('12')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Sospendi…' }));
    await userEvent.type(screen.getByLabelText('Motivo'), 'Contratto scaduto');
    const confirm = screen.getByRole('button', { name: 'Conferma sospensione' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    // Every card that changes something has its own field: this one is of the suspension.
    const card = within(confirm.closest<HTMLElement>('.card')!);
    await userEvent.type(card.getByLabelText('Codice di conferma'), '654321');
    await userEvent.click(confirm);
    await waitFor(() =>
      expect(posted(`/platform/organizations/${ORG}/suspend`)[0]?.body).toEqual({
        reason: 'Contratto scaduto',
        verification: { code: '654321' },
      }),
    );
  });

  it('shows the modules the profile suggests, without switching anything on', async () => {
    api({
      [`GET /platform/organizations/${ORG}`]: () =>
        ok({
          ...DETAIL,
          profileActivities: [{ id: 'brewery', label: 'Birrificio' }],
          moduleSuggestions: [
            { code: 'AGR-06', title: 'Birrifici', becauseOf: ['Birrificio'], on: false },
            { code: 'AGR-09', title: 'Rifiuti', becauseOf: [], on: true },
          ],
        }),
    });
    openAt(`/piattaforma/organizzazioni/${ORG}`, 'platform');
    const card = await screen.findByRole('region', { name: 'Moduli suggeriti' });
    expect(within(card).getByText(/per: Birrificio/)).toBeTruthy();
    expect(
      within(card).getByText(/da valutare per ogni azienda \(funzioni già attive\)/),
    ).toBeTruthy();
    expect(within(card).getByText(/non attivano nulla/)).toBeTruthy();
  });

  it('moves the fuel invoices of a company to SPE only with the comparison beside it', async () => {
    let reading = {
      orgId: ORG,
      reader: 'LEGACY',
      autoValidateOcr: false,
      shadow: { total: 3, same: 2, better: 1, worse: 0, documents: 0, failed: 0, ready: false },
    };
    api({
      [`GET /platform/organizations/${ORG}`]: () =>
        ok({ ...DETAIL, module: 'artisan', enabledFeatures: ['excise_refund'] }),
      [`GET /platform/excise/organizations/${ORG}/reading`]: () => ok(reading),
      [`PUT /platform/excise/organizations/${ORG}/reading`]: (c) => {
        reading = { ...reading, ...(c.body as object) };
        return ok(reading);
      },
    });
    openAt(`/piattaforma/organizzazioni/${ORG}`, 'platform');
    const card = await screen.findByRole('region', { name: 'Lettura delle fatture accise' });
    expect(within(card).getByText(/3 fatture confrontate/)).toBeTruthy();
    expect(within(card).getByText(/servono almeno 20 fatture/)).toBeTruthy();
    const save = within(card).getByRole('button', { name: 'Salva' });
    await userEvent.click(within(card).getByLabelText(/^SPE/));
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(within(card).getByLabelText(/anche senza confronto superato/));
    await userEvent.click(save);
    await waitFor(() =>
      expect(
        calls.find(
          (c) => c.method === 'PUT' && c.path === `/platform/excise/organizations/${ORG}/reading`,
        )?.body,
      ).toEqual({ reader: 'SPE', autoValidateOcr: false }),
    );
    expect(await within(card).findByText('Salvato.')).toBeTruthy();
  });

  it('turns the reading of photos on for one organization (SPE F8b)', async () => {
    let enabled = false;
    api({
      [`GET /platform/organizations/${ORG}`]: () =>
        ok({ ...DETAIL, module: 'agri', enabledFeatures: ['field_book'] }),
      [`GET /platform/perception/organizations/${ORG}`]: () => ok({ orgId: ORG, enabled }),
      [`PUT /platform/perception/organizations/${ORG}`]: (c) => {
        enabled = (c.body as { enabled: boolean }).enabled;
        return ok({ orgId: ORG, enabled });
      },
    });
    openAt(`/piattaforma/organizzazioni/${ORG}`, 'platform');
    const card = await screen.findByRole('region', { name: 'Lettura delle foto' });
    await userEvent.click(within(card).getByRole('button', { name: 'Accendi la lettura' }));
    expect(await within(card).findByRole('button', { name: 'Spegni la lettura' })).toBeTruthy();
    expect(enabled).toBe(true);
  });

  it('uploads the logo of the Mini App and previews it on the dark grey', async () => {
    let logo: unknown = null;
    api({
      [`GET /platform/organizations/${ORG}/logo`]: () => ok(logo),
      [`POST /platform/organizations/${ORG}/logo`]: (c) => {
        const body = c.body as { contentType: string; data: string };
        logo = { ...body, updatedAt: '2026-11-19T18:00:00Z' };
        return ok({ logoUpdatedAt: '2026-11-19T18:00:00Z' });
      },
    });
    openAt(`/piattaforma/organizzazioni/${ORG}`, 'platform');
    expect(await screen.findByText(/Nessun logo/)).toBeTruthy();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1v1z"/></svg>';
    await userEvent.upload(
      screen.getByLabelText('Nuovo logo'),
      new File([svg], 'logo.svg', { type: 'image/svg+xml' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Carica il logo' }));
    await waitFor(() =>
      expect(posted(`/platform/organizations/${ORG}/logo`)[0]?.body).toEqual({
        contentType: 'image/svg+xml',
        data: btoa(svg),
      }),
    );
    const img = await screen.findByRole('img', { name: 'Logo attuale' });
    expect(img.getAttribute('src')).toBe(`data:image/svg+xml;base64,${btoa(svg)}`);
    expect(screen.getByRole('button', { name: 'Togli il logo' })).toBeTruthy();
  });

  it('sets the identifiers of a company, with the codes in other systems', async () => {
    api({
      [`GET /platform/organizations/${ORG}`]: () =>
        ok({
          ...DETAIL,
          identifiers: { taxCode: null, vatNumber: '12345678903', externalRefs: {} },
        }),
      [`PATCH /platform/organizations/${ORG}/identifiers`]: (c) => ok(c.body),
    });
    openAt(`/piattaforma/organizzazioni/${ORG}`, 'platform');
    const vat = await screen.findByLabelText<HTMLInputElement>('Partita IVA');
    expect(vat.value).toBe('12345678903');
    await userEvent.type(screen.getByLabelText('Codice fiscale / CUAA'), '12345678903');
    const refs = screen.getByLabelText('Riferimenti in altri sistemi');
    await userEvent.type(refs, 'odoo res.partner');
    expect((await screen.findByRole('alert')).textContent).toContain('sistema = riferimento');
    const save = screen.getByRole('button', { name: 'Salva dati identificativi' });
    const card = within(screen.getByRole('region', { name: 'Dati identificativi' }));
    await userEvent.type(card.getByLabelText('Codice di conferma'), '654321');
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await userEvent.clear(refs);
    await userEvent.type(refs, 'odoo = res.partner/42');
    await userEvent.click(save);
    await waitFor(() =>
      expect(
        calls.find(
          (c) => c.method === 'PATCH' && c.path === `/platform/organizations/${ORG}/identifiers`,
        )?.body,
      ).toEqual({
        taxCode: '12345678903',
        vatNumber: '12345678903',
        externalRefs: { odoo: 'res.partner/42' },
        verification: { code: '654321' },
      }),
    );
  });

  it('invites a company into a network from the console', async () => {
    const COMPANY = 'a0000000-0000-4000-8000-000000000009';
    api({
      [`GET /platform/organizations/${ORG}`]: () => ok({ ...DETAIL, type: 'NETWORK' }),
      [`GET /platform/organizations/${ORG}/links`]: () =>
        ok({ isNetwork: true, members: [], networks: [] }),
      'GET /platform/organizations': () =>
        ok({
          items: [ROW, { ...ROW, id: COMPANY, name: 'Azienda Agricola Beta', type: 'COMPANY' }],
          total: 2,
          page: 1,
          totalPages: 1,
        }),
      [`POST /platform/organizations/${ORG}/network-members`]: () => ({
        status: 201,
        body: { success: true, data: { relationId: 'r-1' } },
      }),
    });
    openAt(`/piattaforma/organizzazioni/${ORG}`, 'platform');
    expect(await screen.findByText('Nessuna azienda.')).toBeTruthy();
    const select = screen.getByLabelText('Azienda');
    // The network itself is not offered.
    await waitFor(() =>
      expect(
        within(select)
          .getAllByRole('option')
          .map((o) => o.textContent),
      ).toEqual(['Scegli…', 'Azienda Agricola Beta']),
    );
    await userEvent.selectOptions(select, COMPANY);
    await userEvent.click(screen.getByRole('button', { name: 'Invita nella rete' }));
    expect(await screen.findByText(/deve confermarlo/)).toBeTruthy();
    expect(posted(`/platform/organizations/${ORG}/network-members`)[0]?.body).toEqual({
      orgId: COMPANY,
    });
  });

  it('previews from the console an import of member companies, with the companies already there', async () => {
    api({
      [`GET /platform/organizations/${ORG}`]: () => ok({ ...DETAIL, type: 'TRADE_ASSOCIATION' }),
      [`GET /platform/organizations/${ORG}/links`]: () =>
        ok({ isNetwork: true, members: [], networks: [] }),
      'GET /platform/organizations': () => ok({ items: [], total: 0, page: 1, totalPages: 1 }),
      [`POST /platform/organizations/${ORG}/member-import/preview`]: () =>
        ok({
          network: 'Associazione di prova',
          counts: { INVITE: 2, MEMBER: 0, PENDING: 0, REPEATED: 0, CHECK: 0, ERROR: 0 },
          newCompanies: 1,
          rows: [
            {
              line: 2,
              name: 'Nuova srl',
              vatNumber: '01234567897',
              status: 'INVITE',
              errors: [],
              existing: false,
            },
            {
              line: 3,
              name: 'Già qui srl',
              vatNumber: '12345678903',
              status: 'INVITE',
              errors: [],
              existing: true,
            },
          ],
        }),
    });
    openAt(`/piattaforma/organizzazioni/${ORG}`, 'platform');
    expect(await screen.findByText('Importa le imprese aderenti da file')).toBeTruthy();
    await userEvent.upload(
      screen.getByLabelText('File (.csv o .xlsx)'),
      new File(['x'], 'aderenti.csv', { type: 'text/csv' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Controlla il file' }));
    expect(await screen.findByText(/Da invitare: 2 \(di cui 1 da creare\)/)).toBeTruthy();
    expect(screen.getByText('invito di adesione (nuova impresa)')).toBeTruthy();
    expect(screen.getByText('invito di adesione (già sulla piattaforma)')).toBeTruthy();
  });

  it('shows the usage with the internal cost, and reverses an event with a reason', async () => {
    const EVENT = 'e0000000-0000-4000-8000-000000000001';
    api({
      'GET /platform/usage': () =>
        ok({
          period: { kind: 'month', previous: false, from: '2026-11-01', to: '2026-11-30' },
          ratesConfigured: true,
          rates: { OCR_PAGES: 0.01 },
          organizations: [
            {
              orgId: ORG,
              orgName: 'Azienda Agricola Alfa',
              items: [{ kind: 'OCR_PAGES', quantity: 12, cost: 0.12 }],
              cost: 0.12,
            },
          ],
          totals: [{ kind: 'OCR_PAGES', unit: 'page', quantity: 12, cost: 0.12 }],
          cost: 0.12,
          recent: [
            {
              id: EVENT,
              orgId: ORG,
              orgName: 'Azienda Agricola Alfa',
              actorOrgName: 'TerreFVG',
              kind: 'OCR_PAGES',
              quantity: 12,
              unit: 'page',
              occurredAt: '2026-11-07T10:00:00Z',
              correctionOf: null,
              reversed: false,
              reason: null,
            },
          ],
        }),
      [`POST /platform/usage/${EVENT}/reverse`]: () => ({
        status: 201,
        body: { success: true, data: { id: 'r', correctionOf: EVENT, quantity: -12 } },
      }),
    });
    openAt('/piattaforma/consumi', 'platform');
    expect(await screen.findByText(/Costo interno stimato/)).toBeTruthy();
    expect(screen.getByText('Azienda Agricola Alfa (da TerreFVG)')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Storna' }));
    await userEvent.type(screen.getByLabelText('Motivo dello storno'), 'Documento di prova');
    await userEvent.click(screen.getByRole('button', { name: 'Storna' }));
    await waitFor(() =>
      expect(posted(`/platform/usage/${EVENT}/reverse`)[0]?.body).toEqual({
        reason: 'Documento di prova',
      }),
    );
  });

  it('is not offered to people who are not platform administrators', async () => {
    api({
      'GET /auth/me': () =>
        ok({
          userId: 'u-2',
          email: 'mario@coop.it',
          organizations: [{ orgId: ORG, name: 'Cooperativa Alfa', role: 'ADMIN' }],
          platform: false,
          current: { orgId: ORG, role: 'ADMIN' },
        }),
    });
    openAt('/', ORG);
    await screen.findByRole('heading', { name: 'Cooperativa Alfa' });
    expect(screen.queryByRole('button', { name: 'Console' })).toBeNull();
  });
});

describe('owner and technicians (A3-1)', () => {
  const TECH = 'b0000000-0000-4000-8000-000000000002';
  const meAs = (staff: 'OWNER' | 'TECHNICIAN') => ({
    'GET /platform/me': () =>
      ok({ userId: 'u-1', email: 'gestore@sinfonia.it', staff, organizations: [] }),
  });
  const people = [
    { userId: 'u-1', email: 'gestore@sinfonia.it', staff: 'OWNER', entered: true },
    { userId: TECH, email: 'tecnico@sinfonia.it', staff: 'TECHNICIAN', entered: false },
  ].map((p) => ({ ...p, factorActive: true, inOrganization: false }));
  const staff = (maxTechnicians: number) => ({
    'GET /platform/staff': () => ok({ people, maxTechnicians }),
  });
  const code = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.type(await screen.findByLabelText('Codice di conferma'), '654321');
  };

  it('shows a technician their part only, whatever the address', async () => {
    api(meAs('TECHNICIAN'));
    openAt('/piattaforma/tecnici', 'platform');
    expect(await screen.findByRole('heading', { level: 1, name: 'Organizzazioni' })).toBeTruthy();
    expect(screen.getByText('Console tecnica')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Tecnici' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Consumi' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Consumi IA' })).toBeTruthy();
    expect(calls.some((c) => c.path === '/platform/staff')).toBe(false);
  });

  it('lets the owner name a technician with a code', async () => {
    api({
      ...meAs('OWNER'),
      ...staff(3),
      'POST /platform/staff': () => ok({ email: 'nuovo@sinfonia.it', noticeSent: false }),
    });
    openAt('/piattaforma/tecnici', 'platform');
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Email del Tecnico'), 'nuovo@sinfonia.it');
    const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Nomina Tecnico' });
    expect(send.disabled).toBe(true);
    await code(user);
    await user.click(send);
    // The email did not leave: the owner is told.
    expect((await screen.findByRole('status')).textContent).toContain('avvisalo tu');
    expect(posted('/platform/staff')[0].body).toEqual({
      email: 'nuovo@sinfonia.it',
      verification: { code: '654321' },
    });
    expect(screen.getByText('Console del Titolare')).toBeTruthy();
  });

  it('removes one, and offers no fourth place', async () => {
    api({
      ...meAs('OWNER'),
      ...staff(1),
      [`POST /platform/staff/${TECH}/revoke`]: () => ok({ email: 'tecnico@sinfonia.it' }),
    });
    openAt('/piattaforma/tecnici', 'platform');
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: 'Togli il ruolo a tecnico@sinfonia.it' }),
    );
    expect(screen.queryByLabelText('Email del Tecnico')).toBeNull();
    await code(user);
    await user.click(screen.getByRole('button', { name: 'Togli il ruolo' }));
    expect((await screen.findByRole('status')).textContent).toContain('non è più un Tecnico');
    expect(posted(`/platform/staff/${TECH}/revoke`)).toHaveLength(1);
    expect(screen.queryByLabelText('Email del Tecnico')).toBeNull();
    expect(screen.getByText(/il massimo/)).toBeTruthy();
  });
});

describe('the second factor (A3-2)', () => {
  const URI = 'otpauth://totp/SinfonIA:gestore?secret=ABCDEFGH&issuer=SinfonIA';
  const CODES = Array.from({ length: 10 }, (_, i) => `AAAA-BBBB-CC${String.fromCharCode(65 + i)}2`);
  /** The console asks for `asked` until the step that satisfies it. */
  const waiting = (asked: 'PLATFORM_FACTOR_SETUP' | 'PLATFORM_FACTOR_REQUIRED') => {
    let passed = false;
    return {
      pass: () => {
        passed = true;
      },
      routes: {
        'POST /auth/platform-token': () =>
          passed ? ok({ accessToken: 'ptok', expiresIn: 600 }) : failure(401, asked),
      },
    };
  };

  it('sets the app up with a QR, and shows the recovery codes before the console', async () => {
    const server = waiting('PLATFORM_FACTOR_SETUP');
    api({
      ...server.routes,
      'POST /auth/platform-factor/setup': () => ok({ secret: 'ABCDEFGH', uri: URI }),
      'POST /auth/platform-factor/activate': (c) => {
        if ((c.body as { code: string }).code !== '654321') {
          return failure(403, 'PLATFORM_CODE_INVALID', 'Codice non valido o già usato');
        }
        server.pass();
        return ok({ recoveryCodes: CODES });
      },
    });
    openAt('/piattaforma', 'platform');
    const user = userEvent.setup();
    expect(await screen.findByRole('img', { name: 'QR per l’app di autenticazione' })).toBeTruthy();
    expect(screen.getByText('ABCD EFGH')).toBeTruthy();
    const field = screen.getByLabelText<HTMLInputElement>(/Scrivi le 6 cifre/);
    await user.type(field, '111111');
    await user.click(screen.getByRole('button', { name: 'Attiva' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Codice non valido');
    expect(field.value).toBe('');
    await user.type(field, '654321');
    await user.click(screen.getByRole('button', { name: 'Attiva' }));
    const list = await screen.findByRole('list', { name: 'Codici di recupero' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((i) => i.textContent),
    ).toEqual(CODES);
    await user.click(screen.getByRole('button', { name: /Li ho salvati/ }));
    expect(await screen.findByRole('heading', { name: 'Organizzazioni' })).toBeTruthy();
    // One QR only: another would cancel the one on the screen.
    expect(posted('/auth/platform-factor/setup')).toHaveLength(1);
    expect(JSON.stringify(localStorage)).not.toContain('ABCDEFGH');
  });

  it('opens with the code of the app, or with a recovery code', async () => {
    const server = waiting('PLATFORM_FACTOR_REQUIRED');
    api({
      ...server.routes,
      'POST /auth/platform-factor/verify': () => {
        server.pass();
        return { status: 204 };
      },
    });
    openAt('/piattaforma', 'platform');
    const user = userEvent.setup();
    expect(await screen.findByLabelText('Codice dell’app')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /uso un codice di recupero/ }));
    const enter = screen.getByRole<HTMLButtonElement>('button', { name: 'Entra' });
    await user.type(screen.getByLabelText('Codice di recupero'), 'aaaa-bbbb');
    expect(enter.disabled).toBe(true);
    await user.type(screen.getByLabelText('Codice di recupero'), '-ccca');
    await user.click(enter);
    expect(await screen.findByRole('heading', { name: 'Organizzazioni' })).toBeTruthy();
    expect(posted('/auth/platform-factor/verify')[0].body).toEqual({ code: 'aaaa-bbbb-ccca' });
  });

  it('asks for it again when the eight hours are over, without another login', async () => {
    let over = false;
    api({
      'POST /auth/platform-token': () =>
        over
          ? failure(401, 'PLATFORM_FACTOR_REQUIRED')
          : ok({ accessToken: 'ptok', expiresIn: 600 }),
      'GET /platform/factor': () =>
        over
          ? failure(401, 'PLATFORM_FACTOR_REQUIRED')
          : ok({ activeSince: null, recoveryCodesLeft: 10 }),
    });
    openAt('/piattaforma', 'platform');
    const link = await screen.findByRole('link', { name: 'Sicurezza' });
    over = true;
    await userEvent.click(link);
    expect(await screen.findByLabelText('Codice dell’app')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ricevi il codice di accesso' })).toBeNull();
  });

  it('goes back to the company it was asked from', async () => {
    api(waiting('PLATFORM_FACTOR_REQUIRED').routes);
    openAt('/', ORG);
    await userEvent.click(await screen.findByRole('button', { name: 'Console' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Torna indietro' }));
    expect(await screen.findByRole('heading', { name: 'Cooperativa Alfa' })).toBeTruthy();
  });

  it('gives new recovery codes, and closes the console for a new phone', async () => {
    let gone = false;
    api({
      'GET /platform/factor': () =>
        ok({ activeSince: '2027-01-10T10:00:00Z', recoveryCodesLeft: 7 }),
      'POST /platform/factor/recovery-codes': () => ok({ recoveryCodes: CODES }),
      'POST /platform/factor/reset': () => {
        gone = true;
        return { status: 204 };
      },
      'POST /auth/platform-token': () =>
        gone ? failure(401, 'PLATFORM_FACTOR_SETUP') : ok({ accessToken: 'ptok', expiresIn: 600 }),
      'POST /auth/platform-factor/setup': () => ok({ secret: 'ABCDEFGH', uri: URI }),
    });
    openAt('/piattaforma/sicurezza', 'platform');
    const user = userEvent.setup();
    expect(await screen.findByText('7')).toBeTruthy();
    const code = async () => user.type(screen.getByLabelText('Codice di conferma'), '654321');
    await code();
    await user.click(screen.getByRole('button', { name: 'Genera nuovi codici di recupero' }));
    expect(await screen.findByRole('list', { name: 'Codici di recupero' })).toBeTruthy();
    const change = screen.getByRole<HTMLButtonElement>('button', { name: 'Cambia telefono' });
    // The code of before is used: another is needed.
    expect(change.disabled).toBe(true);
    await code();
    await user.click(change);
    expect(await screen.findByRole('img', { name: 'QR per l’app di autenticazione' })).toBeTruthy();
  });

  it('lets the owner start a technician’s app again', async () => {
    const TECH = 'b0000000-0000-4000-8000-000000000002';
    const row = { userId: TECH, email: 'tecnico@sinfonia.it', staff: 'TECHNICIAN', entered: true };
    api({
      'GET /platform/staff': () =>
        ok({
          people: [
            { ...row, factorActive: true, inOrganization: false },
            {
              ...row,
              userId: `${TECH}b`,
              email: 'altro@sinfonia.it',
              factorActive: false,
              inOrganization: false,
            },
          ],
          maxTechnicians: 3,
        }),
      [`POST /platform/staff/${TECH}/factor-reset`]: () =>
        ok({ email: 'tecnico@sinfonia.it', noticeSent: true }),
    });
    openAt('/piattaforma/tecnici', 'platform');
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: 'Azzera l’app di tecnico@sinfonia.it' }),
    );
    expect(screen.queryByRole('button', { name: 'Azzera l’app di altro@sinfonia.it' })).toBeNull();
    expect(screen.getByText('App di autenticazione da attivare')).toBeTruthy();
    await user.type(screen.getByLabelText('Codice di conferma'), '654321');
    await user.click(screen.getByRole('button', { name: 'Azzera l’app' }));
    expect((await screen.findByRole('status')).textContent).toContain('attiva di nuovo l’app');
    expect(posted(`/platform/staff/${TECH}/factor-reset`)[0].body).toEqual({
      verification: { code: '654321' },
    });
  });
});
