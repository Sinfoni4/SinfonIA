/**
 * MF9: members and statistics of a network, memberships of a company, against a simulated API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { showProtected } from '../api/network';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; query: URLSearchParams; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const COMPANY = 'c0000000-0000-4000-8000-000000000002';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const STATS = {
  period: { kind: 'month', previous: false, from: '2026-11-01', to: '2026-11-30' },
  members: { inPeriod: 6, activeNow: 6, threshold: 5, sufficient: true },
  practicesByStatus: [{ status: 'CREATED', value: 8 }],
  practicesByKind: [
    { kind: 'agri', value: null },
    { kind: 'generic', value: 6 },
  ],
  completionDays: [],
  deadlines: [{ category: 'DURC', overdue: 'lt3', dueSoon: 0 }],
  organic: { valid: 5, total: 6 },
  documents: { uploaded: 12, readWithoutCheckPercent: 75 },
  channels: { chatRequests: 40, dashboardLogins: 9 },
  usage: [
    { kind: 'DOCUMENT_RECEIVED', value: 31 },
    { kind: 'OCR_PAGES', value: null },
  ],
  delegatedWork: [{ kind: 'DOCUMENT_REQUESTED', quantity: 4 }],
  pacCampaigns: {
    year: 2026,
    states: [
      { state: 'DRAFT', value: 0 },
      { state: 'COLLECTING', value: 3 },
      { state: 'READY', value: 'lt3' },
    ],
    none: 'lt3',
  },
};

let calls: Call[];

function api(
  role: 'ADMIN' | 'OPERATOR' | 'MEMBER',
  type: string,
  routes: Record<string, (c: Call) => Answer> = {},
) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'anna@terre.it',
        organizations: [{ orgId: ORG, name: 'TerreFVG', role, type }],
        platform: false,
        current: { orgId: ORG, role },
      }),
    'GET /network/members': () =>
      ok([
        {
          relationId: 'r-1',
          orgId: COMPANY,
          name: 'Azienda Agricola Collio',
          type: 'COMPANY',
          municipality: 'Cormons',
          sector: 'Viticoltura',
          status: 'ACTIVE',
          invitedAt: '2026-11-01T10:00:00Z',
          startedAt: '2026-11-02T10:00:00Z',
        },
      ]),
    'GET /network/stats': () => ok(STATS),
    'GET /memberships': () =>
      ok([
        {
          relationId: 'r-9',
          networkId: 'n-1',
          name: 'TerreFVG',
          type: 'NETWORK',
          status: 'PENDING',
          invitedAt: '2026-11-04T10:00:00Z',
          startedAt: null,
        },
      ]),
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
      const answer = (routes[key] ?? base[key])?.(call) ?? {
        status: 404,
        body: { success: false, error: { code: 'NOT_FOUND', message: 'x' } },
      };
      return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
    }),
  );
}

function openAt(path: string) {
  localStorage.clear();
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

describe('networks (MF9)', () => {
  it('writes protected values as the D4 rules say', () => {
    expect(showProtected(null)).toBe('non disponibile');
    expect(showProtected('lt3')).toBe('meno di 3');
    expect(showProtected(12500)).toBe('12.500');
    expect(showProtected(75, '%')).toBe('75%');
  });

  it('shows a network its members with the minimal profile, and invites by code', async () => {
    api('ADMIN', 'NETWORK', { 'POST /network/members': () => ok({ relationId: 'r-2' }) });
    openAt('/rete');
    expect(await screen.findByText(/Azienda Agricola Collio/)).toBeTruthy();
    expect(screen.getByText('Cormons')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Aderenti' })).toBeTruthy();
    await userEvent.type(screen.getByLabelText(/Codice di adesione/), COMPANY);
    await userEvent.click(screen.getByRole('button', { name: 'Invita' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST' && c.path === '/network/members')?.body).toEqual(
        { orgId: COMPANY },
      ),
    );
  });

  it('previews an import of member companies without telling which ones use SinfonIA', async () => {
    api('ADMIN', 'TRADE_ASSOCIATION', {
      'POST /network/members/import/preview': () =>
        ok({
          network: 'Associazione di prova',
          kind: 'network',
          counts: { INVITE: 1, MEMBER: 1, PENDING: 0, REPEATED: 0, CHECK: 1, ERROR: 1 },
          rows: [
            {
              line: 2,
              name: 'Trasporti di prova srl',
              vatNumber: '01234567897',
              status: 'INVITE',
              errors: [],
            },
            { line: 3, name: 'Aderente', vatNumber: '12345678903', status: 'MEMBER', errors: [] },
            {
              line: 4,
              name: 'Altra',
              vatNumber: '09876543217',
              status: 'CHECK',
              errors: ['Da verificare con la piattaforma'],
            },
            {
              line: 5,
              name: null,
              vatNumber: '123',
              status: 'ERROR',
              errors: [
                'Partita IVA non valida: servono 11 cifre corrette.',
                'Email del referente non valida',
              ],
            },
          ],
        }),
    });
    openAt('/import-aziende');
    expect(await screen.findByText('Importa le imprese aderenti da file')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Import aziende' })).toBeTruthy();
    const csv =
      'Ragione sociale;Partita IVA;Email referente\r\nTrasporti di prova srl;01234567897;a@prova.test';
    await userEvent.upload(
      screen.getByLabelText('File (.csv o .xlsx)'),
      new File([csv], 'aderenti.csv', { type: 'text/csv' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Controlla il file' }));
    expect(await screen.findByText(/Da invitare: 1 · già aderenti: 1/)).toBeTruthy();
    const sent = calls.find((c) => c.path === '/network/members/import/preview')?.body as {
      fileName: string;
      contentBase64: string;
    };
    expect(sent.fileName).toBe('aderenti.csv');
    expect(atob(sent.contentBase64)).toBe(csv);
    expect(screen.getByText('invito di adesione')).toBeTruthy();
    expect(screen.getByText('da verificare: Da verificare con la piattaforma')).toBeTruthy();
    expect(
      screen.getByText(
        'da correggere: Partita IVA non valida: servono 11 cifre corrette; Email del referente non valida',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/già sulla piattaforma|nuova impresa|da creare/)).toBeNull();
  });

  it('imports after the preview, with the sector of the new companies and a confirmation', async () => {
    api('ADMIN', 'TRADE_ASSOCIATION', {
      'POST /network/members/import/preview': () =>
        ok({
          network: 'Associazione di prova',
          kind: 'network',
          counts: { INVITE: 2, MEMBER: 0, PENDING: 0, REPEATED: 0, CHECK: 0, ERROR: 1 },
          rows: [
            {
              line: 2,
              name: 'Prima di prova',
              vatNumber: '01234567897',
              status: 'INVITE',
              errors: [],
            },
            {
              line: 3,
              name: 'Seconda di prova',
              vatNumber: '12345678903',
              status: 'INVITE',
              errors: [],
            },
            {
              line: 4,
              name: null,
              vatNumber: '1',
              status: 'ERROR',
              errors: ['Partita IVA mancante'],
            },
          ],
        }),
      'POST /network/members/import': () => ok({ importId: 'i-1', invited: 2, skipped: 0 }),
    });
    openAt('/import-aziende');
    await userEvent.upload(
      await screen.findByLabelText('File (.csv o .xlsx)'),
      new File(['x'], 'aderenti.csv', { type: 'text/csv' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Controlla il file' }));
    const sector = await screen.findByLabelText('Settore delle aziende nuove');
    // A network without a sector proposes «Generico».
    expect((sector as HTMLSelectElement).value).toBe('generic');
    await userEvent.selectOptions(sector, 'agri');
    await userEvent.click(screen.getByRole('button', { name: 'Importa 2 aziende' }));
    // Nothing leaves before the confirmation.
    expect(calls.some((c) => c.path === '/network/members/import')).toBe(false);
    expect(screen.getByRole('alertdialog').textContent).toContain(
      "Confermi l'import di 2 imprese e l'invito di adesione?",
    );
    await userEvent.click(screen.getByRole('button', { name: 'Sì, importa' }));
    expect(await screen.findByText(/Import fatto: 2 aziende invitate ad aderire/)).toBeTruthy();
    // Never which companies were already on SinfonIA.
    expect(screen.queryByText(/già su SinfonIA|nuov[ae]/)).toBeNull();
    const sent = calls.find((c) => c.path === '/network/members/import')?.body as {
      fileName: string;
      module: string;
    };
    expect(sent).toMatchObject({ fileName: 'aderenti.csv', module: 'agri' });
    // The preview gives way to the result.
    expect(screen.queryByRole('button', { name: /Importa \d/ })).toBeNull();
  });

  it('gives a CAA the import too, in the words of a delegation', async () => {
    api('ADMIN', 'CAA', {
      'POST /network/members/import/preview': () =>
        ok({
          network: 'CAA di prova',
          kind: 'caa',
          counts: { INVITE: 1, MEMBER: 1, PENDING: 0, REPEATED: 0, CHECK: 0, ERROR: 0 },
          rows: [
            {
              line: 2,
              name: 'Nuova di prova',
              vatNumber: '01234567897',
              status: 'INVITE',
              errors: [],
            },
            { line: 3, name: 'Delegante', vatNumber: '12345678903', status: 'MEMBER', errors: [] },
          ],
        }),
    });
    openAt('/import-aziende');
    expect(await screen.findByText('Importa le aziende assistite da file')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Import aziende' })).toBeTruthy();
    // A CAA has no members.
    expect(screen.queryByRole('link', { name: 'Aderenti' })).toBeNull();
    await userEvent.upload(
      screen.getByLabelText('File (.csv o .xlsx)'),
      new File(['x'], 'aziende.csv', { type: 'text/csv' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Controlla il file' }));
    expect(
      await screen.findByText(/Da invitare: 1 · con delega già attiva: 1 · ripetute/),
    ).toBeTruthy();
    expect(screen.getByText('invito alla delega')).toBeTruthy();
    expect(screen.getByText('delega già attiva')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Importa 1 azienda' }));
    expect(screen.getByRole('alertdialog').textContent).toContain(
      "Confermi l'import di 1 azienda e l'invito alla delega?",
    );
  });

  it('lists the imported companies, sends an invitation again and withdraws one', async () => {
    let companies = [
      {
        orgId: 'o-1',
        name: 'Scaduta di prova',
        vatNumber: '01234567897',
        status: 'EXPIRED',
        importedAt: '2026-12-01T10:00:00Z',
        fileName: 'aderenti.csv',
        canResend: true,
        canWithdraw: true,
      },
      {
        orgId: 'o-2',
        name: 'In attesa di prova',
        vatNumber: '12345678903',
        status: 'PENDING',
        importedAt: '2026-12-01T10:00:00Z',
        fileName: 'aderenti.csv',
        canResend: false,
        canWithdraw: true,
      },
      {
        orgId: 'o-3',
        name: 'Confermata di prova',
        vatNumber: null,
        status: 'CONFIRMED',
        importedAt: '2026-12-01T10:00:00Z',
        fileName: 'aderenti.csv',
        canResend: false,
        canWithdraw: false,
      },
    ];
    api('ADMIN', 'TRADE_ASSOCIATION', {
      'GET /network/members/imported': () => ok({ kind: 'network', companies }),
      'POST /network/members/imported/o-1/resend': () => {
        companies = companies.map((c) =>
          c.orgId === 'o-1' ? { ...c, status: 'QUEUED', canResend: false } : c,
        );
        return ok(companies[0]);
      },
      'POST /network/members/imported/o-2/withdraw': () => {
        companies = companies.map((c) =>
          c.orgId === 'o-2' ? { ...c, status: 'WITHDRAWN', canWithdraw: false } : c,
        );
        return ok(companies[1]);
      },
    });
    openAt('/import-aziende');
    expect(await screen.findByText('Imprese importate')).toBeTruthy();
    expect(
      await screen.findByText(/Confermate: 1 · in attesa: 1 · inviti scaduti: 1/),
    ).toBeTruthy();
    expect(screen.getByText('invito scaduto')).toBeTruthy();
    expect(screen.getByText('adesione confermata')).toBeTruthy();
    // No action on a company that answered.
    expect(
      screen.queryByRole('button', { name: "Ritira l'invito a Confermata di prova" }),
    ).toBeNull();

    await userEvent.click(
      screen.getByRole('button', { name: "Rinvia l'invito a Scaduta di prova" }),
    );
    expect(await screen.findByText('invito in partenza')).toBeTruthy();

    await userEvent.click(
      screen.getByRole('button', { name: "Ritira l'invito a In attesa di prova" }),
    );
    expect(calls.some((c) => c.path.endsWith('/withdraw'))).toBe(false);
    expect(screen.getByRole('alertdialog').textContent).toContain(
      "Ritiri l'invito a In attesa di prova?",
    );
    await userEvent.click(screen.getByRole('button', { name: 'Sì, ritira' }));
    expect(await screen.findByText('invito ritirato')).toBeTruthy();
    expect(screen.queryByText(/già su SinfonIA|nuova impresa/)).toBeNull();
  });

  it('keeps the import away from operators and companies', async () => {
    api('OPERATOR', 'NETWORK');
    const { unmount } = openAt('/import-aziende');
    expect(await screen.findByText(/per gli amministratori di reti/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Import aziende' })).toBeNull();
    unmount();
    api('ADMIN', 'COMPANY');
    openAt('/import-aziende');
    expect(await screen.findByText(/per gli amministratori di reti/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Import aziende' })).toBeNull();
  });

  it('shows the statistics with «meno di 3» and «non disponibile»', async () => {
    api('OPERATOR', 'NETWORK');
    openAt('/rete/statistiche');
    expect(await screen.findByText('Statistiche della rete')).toBeTruthy();
    expect(await screen.findByText('meno di 3 scadute · 0 entro 30 giorni')).toBeTruthy();
    // The agricultural practices, and the OCR pages of the usage (AGX-07).
    expect(screen.getAllByText('non disponibile')).toHaveLength(2);
    expect(screen.getByText('5 su 6')).toBeTruthy();
    // AGX-07: usage of the companies under the same threshold, and the network's own work.
    expect(screen.getByText('Consumi delle aziende nel periodo')).toBeTruthy();
    expect(screen.getByText('Documenti ricevuti').nextSibling?.textContent).toBe('31');
    expect(screen.getByText('Pagine lette con OCR').nextSibling?.textContent).toBe(
      'non disponibile',
    );
    expect(screen.getByText('Documenti richiesti').nextSibling?.textContent).toBe('4');
    // I8 (Fase 6C-2): the CAP campaigns of the year by state, under the same rules.
    expect(screen.getByText('Campagne PAC 2026, per stato (oggi)')).toBeTruthy();
    expect(screen.getByText('Raccolta dati').nextSibling?.textContent).toBe('3');
    expect(screen.getByText('Senza campagna').nextSibling?.textContent).toBe('meno di 3');
  });

  it('shows an administrator the usage of the organization and what a network did for it', async () => {
    api('ADMIN', 'COMPANY', {
      'GET /usage': () =>
        ok({
          period: { kind: 'month', previous: false, from: '2026-11-01', to: '2026-11-30' },
          totals: [
            { kind: 'DOCUMENT_RECEIVED', unit: 'document', quantity: 7 },
            { kind: 'OCR_PAGES', unit: 'page', quantity: 0 },
            { kind: 'PRACTICE_OPENED', unit: 'practice', quantity: 2 },
          ],
          byOthers: [
            {
              orgId: ORG,
              orgName: 'TerreFVG',
              items: [{ kind: 'DOCUMENT_REQUESTED', quantity: 3 }],
            },
          ],
        }),
    });
    openAt('/attivita/consumi');
    expect(await screen.findByText('Consumi del periodo')).toBeTruthy();
    expect(screen.getByText('Documenti ricevuti').nextSibling?.textContent).toBe('7');
    // A kind with nothing in the period is not listed.
    expect(screen.queryByText('Pagine lette con OCR')).toBeNull();
    expect(screen.getByText('Svolti da TerreFVG con una delega')).toBeTruthy();
    expect(screen.getByText('Documenti richiesti').nextSibling?.textContent).toBe('3');
    await userEvent.selectOptions(screen.getByLabelText('Periodo'), 'Mese scorso');
    await waitFor(() =>
      expect(calls.some((c) => c.path === '/usage' && c.query.get('previous') === 'true')).toBe(
        true,
      ),
    );
  });

  it('downloads the events of the period as a CSV file', async () => {
    const created = vi.fn(() => 'blob:csv');
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() }),
    );
    api('ADMIN', 'COMPANY', {
      'GET /usage': () =>
        ok({
          period: { kind: 'month', previous: false, from: '2026-11-01', to: '2026-11-30' },
          totals: [],
          byOthers: [],
        }),
      'GET /usage/export': () =>
        ok({
          title: 'Consumi dal 01/11/2026 al 30/11/2026',
          fileName: 'consumi_2026-11-01_2026-11-30.csv',
          csv: '﻿"Data"\r\n',
          rows: 1,
          truncated: true,
        }),
    });
    openAt('/attivita/consumi');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Scarica il dettaglio (CSV)' }),
    );
    expect(
      await screen.findByText(
        'Il file contiene solo i primi 1 eventi: scegli un periodo più breve.',
      ),
    ).toBeTruthy();
    expect(created).toHaveBeenCalledTimes(1);
    expect(calls.find((c) => c.path === '/usage/export')?.query.get('period')).toBe('month');
  });

  it('hides the network sections from a company, which confirms an invitation instead', async () => {
    api('ADMIN', 'COMPANY', { 'POST /memberships/r-9/confirm': () => ok({ status: 'ACTIVE' }) });
    openAt('/adesioni');
    const confirm = await screen.findByRole('button', { name: "Conferma l'adesione" });
    expect(screen.queryByRole('link', { name: 'Aderenti' })).toBeNull();
    expect(screen.getByText(ORG)).toBeTruthy();
    await userEvent.click(confirm);
    await waitFor(() =>
      expect(calls.some((c) => c.path === '/memberships/r-9/confirm')).toBe(true),
    );
  });
});
