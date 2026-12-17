/**
 * MF8: delegations given and received, and the work on delegated practices, against a simulated
 * API.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { endDateIn, maxMonths } from '../api/delegations';
import { FALLBACK_MODULE } from '../api/modules';
import { fieldBookPage, TREATMENT } from '../api/sector.fixture';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; query: URLSearchParams; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const COMPANY = 'c0000000-0000-4000-8000-000000000002';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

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
    'GET /grants/issued': () =>
      ok([
        {
          id: 'g-1',
          granteeType: 'ORGANIZATION',
          grantee: { orgId: 'n-1', name: 'TerreFVG', type: 'NETWORK' },
          operations: ['READ', 'UPDATE'],
          validFrom: '2026-11-01T10:00:00Z',
          validUntil: '2027-05-01T10:00:00Z',
          state: 'ACTIVE',
          revokedAt: null,
          beneficiaries: [{ userId: 'u-7', email: 'segreteria@terre.it', status: 'PROPOSED' }],
        },
      ]),
    'GET /grants/received': () =>
      ok([
        {
          id: 'g-2',
          grantor: { orgId: COMPANY, name: 'Azienda Agricola Collio' },
          granteeType: 'ORGANIZATION',
          operations: ['READ', 'UPDATE'],
          validUntil: '2027-05-01T10:00:00Z',
          state: 'ACTIVE',
          usable: true,
          beneficiaries: [],
        },
      ]),
    'GET /members': () => ok([]),
    'GET /grants/g-2/practices': () =>
      ok({
        items: [
          {
            id: 'p-1',
            userId: 'u-9',
            status: 'CREATED',
            name: 'Fascicolo aziendale',
            kind: 'generic',
            typeLabel: 'pratica',
            summary: '',
            createdAt: '2026-11-01T10:00:00Z',
            updatedAt: '2026-11-02T10:00:00Z',
            assignedTo: null,
          },
        ],
        total: 1,
        page: 1,
        limit: 20,
        totalPages: 1,
        delegation: {
          grantorName: 'Azienda Agricola Collio',
          operations: ['READ', 'UPDATE'],
          validUntil: '2027-05-01T10:00:00Z',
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

describe('delegations (MF8)', () => {
  it('limits the duration as D3 says', () => {
    expect(maxMonths(['READ', 'UPDATE'])).toBe(12);
    expect(maxMonths(['READ', 'EXPORT'])).toBe(3);
    expect(endDateIn(3, new Date(2026, 10, 5))).toBe('2027-02-05');
  });

  it('gives a delegation to an organization and approves the person it names', async () => {
    api('ADMIN', 'COMPANY', {
      'POST /grants': () => ({ status: 201, body: { success: true, data: { id: 'g-9' } } }),
      'POST /grants/g-1/beneficiaries/approve': () => ok({ done: true }),
    });
    openAt('/deleghe');
    expect(await screen.findByText('segreteria@terre.it · da approvare')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Approva' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/grants/g-1/beneficiaries/approve')?.body).toEqual({
        userId: 'u-7',
      }),
    );
    await userEvent.type(screen.getByLabelText("Codice dell'organizzazione"), COMPANY);
    await userEvent.click(screen.getByLabelText('esportare le pratiche'));
    await userEvent.click(screen.getByRole('button', { name: 'Concedi la delega' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST' && c.path === '/grants')?.body).toEqual({
        grantee: { orgId: COMPANY },
        operations: ['READ', 'EXPORT'],
        // With export, at most 3 months.
        validUntil: endDateIn(3),
      }),
    );
  });

  it('offers approving only with the excise refund, and drops it with the refund', async () => {
    api('ADMIN', 'COMPANY', {
      'GET /auth/me': () =>
        ok({
          userId: 'u-1',
          email: 'anna@esempio.local',
          organizations: [
            {
              orgId: ORG,
              name: 'Autotrasporti',
              role: 'ADMIN',
              type: 'COMPANY',
              module: 'artisan',
            },
          ],
          platform: false,
          current: {
            orgId: ORG,
            role: 'ADMIN',
            sectorFeatures: [
              {
                id: 'excise_refund',
                label: 'Rimborso accise gasolio',
                description: '',
                ready: true,
                dashboard: true,
                miniApp: false,
              },
            ],
          },
        }),
      'POST /grants': () => ({ status: 201, body: { success: true, data: { id: 'g-9' } } }),
    });
    openAt('/deleghe');
    const approve = /approvare la dichiarazione del rimborso accise/;
    const refund = /Comprende il rimborso accise/;
    await userEvent.type(await screen.findByLabelText("Codice dell'organizzazione"), COMPANY);
    expect(screen.queryByLabelText(approve)).toBeNull();
    await userEvent.click(screen.getByLabelText(refund));
    await userEvent.click(screen.getByLabelText(approve));
    // Taking the refund away takes the approval away too.
    await userEvent.click(screen.getByLabelText(refund));
    expect(screen.queryByLabelText(approve)).toBeNull();
    await userEvent.click(screen.getByLabelText(refund));
    await userEvent.click(screen.getByLabelText(approve));
    await userEvent.click(screen.getByRole('button', { name: 'Concedi la delega' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST' && c.path === '/grants')?.body).toMatchObject({
        grantee: { orgId: COMPANY },
        operations: ['READ', 'APPROVE'],
        excise: true,
      }),
    );
  });

  it('names the registers a delegation covers, among those of the sector', async () => {
    api('ADMIN', 'COMPANY', {
      'GET /auth/me': () =>
        ok({
          userId: 'u-1',
          email: 'anna@terre.it',
          organizations: [{ orgId: ORG, name: 'Collio', role: 'ADMIN', type: 'COMPANY' }],
          platform: false,
          current: {
            orgId: ORG,
            role: 'ADMIN',
            sectorFeatures: [
              {
                id: 'field_book',
                label: 'Quaderno di campagna',
                description: 'Registro.',
                ready: true,
                dashboard: true,
                miniApp: false,
              },
              {
                id: 'farm_fuel',
                label: 'Carburante agricolo',
                description: 'UMA.',
                ready: true,
                dashboard: false,
                miniApp: true,
              },
            ],
          },
        }),
      'POST /grants': () => ({ status: 201, body: { success: true, data: { id: 'g-9' } } }),
    });
    openAt('/deleghe');
    await userEvent.type(await screen.findByLabelText("Codice dell'organizzazione"), COMPANY);
    // Only the registers on in the dashboard.
    expect(screen.queryByLabelText('Carburante agricolo')).toBeNull();
    await userEvent.click(screen.getByLabelText('Quaderno di campagna'));
    await userEvent.click(screen.getByRole('button', { name: 'Concedi la delega' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST' && c.path === '/grants')?.body).toMatchObject({
        operations: ['READ'],
        registers: ['field_book'],
      }),
    );
  });

  it('opens a register of the grantor, offering only what the delegation allows', async () => {
    const delegation = {
      grantorName: 'Azienda Agricola Collio',
      operations: ['READ', 'UPDATE'],
      validUntil: '2027-05-01T10:00:00Z',
    };
    api('OPERATOR', 'NETWORK', {
      'GET /grants/received': () =>
        ok([
          {
            id: 'g-2',
            grantor: { orgId: COMPANY, name: 'Azienda Agricola Collio' },
            granteeType: 'ORGANIZATION',
            operations: ['READ', 'UPDATE'],
            registers: [{ id: 'field_book', label: 'Quaderno di campagna' }],
            validUntil: '2027-05-01T10:00:00Z',
            state: 'ACTIVE',
            usable: true,
            beneficiaries: [],
          },
        ]),
      'GET /grants/g-2/sector/field_book/records': () =>
        ok({ ...fieldBookPage([TREATMENT], true), canVoid: false, delegation }),
      [`PATCH /grants/g-2/sector/field_book/records/${TREATMENT.id}`]: () => ok(TREATMENT),
    });
    openAt('/deleghe');
    await userEvent.click(await screen.findByRole('link', { name: 'Quaderno di campagna' }));
    expect(await screen.findByText(/Stai lavorando sul registro di/)).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: 'Quaderno di campagna di Azienda Agricola Collio' }),
    ).toBeTruthy();
    // UPDATE without CREATE, EXPORT or DELETE: no voiding.
    expect(screen.queryByRole('button', { name: 'Nuova voce' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Esporta il registro' })).toBeNull();
    expect(screen.queryByRole('button', { name: `Annulla ${TREATMENT.title}` })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: `Rettifica ${TREATMENT.title}` }));
    await userEvent.type(screen.getByLabelText('Motivo della rettifica *'), 'Dose corretta');
    await userEvent.click(screen.getByRole('button', { name: 'Salva' }));
    await waitFor(() =>
      expect(
        calls.find(
          (c) =>
            c.method === 'PATCH' &&
            c.path === `/grants/g-2/sector/field_book/records/${TREATMENT.id}`,
        ),
      ).toBeTruthy(),
    );
    // Nothing went to the registers of the person's own organization.
    expect(calls.some((c) => c.path.startsWith('/sector/'))).toBe(false);
  });

  it('checks the company profile of the grantor through a delegation that covers it', async () => {
    const profile = {
      definition: {
        edition: 'prova',
        common: [{ key: 'units', label: 'Unità produttive e sedi', type: 'text' }],
        activities: [
          { id: 'crops', label: 'Coltivazioni e seminativi', description: '', fields: [] },
        ],
      },
      current: {
        version: 2,
        activities: ['crops'],
        data: { common: { units: 'Cormons' }, activities: {} },
        source: 'ORGANIZATION',
        author: 'anna@collio.it',
        createdAt: '2026-11-28T09:00:00Z',
      },
      missing: [],
      complete: true,
      review: null,
      delegation: {
        grantorName: 'Azienda Agricola Collio',
        operations: ['READ', 'UPDATE'],
        validUntil: '2027-05-01T10:00:00Z',
      },
    };
    api('OPERATOR', 'NETWORK', {
      'GET /grants/received': () =>
        ok([
          {
            id: 'g-3',
            grantor: { orgId: COMPANY, name: 'Azienda Agricola Collio' },
            granteeType: 'ORGANIZATION',
            operations: ['READ', 'UPDATE'],
            registers: [],
            profile: true,
            validUntil: '2027-05-01T10:00:00Z',
            state: 'ACTIVE',
            usable: true,
            beneficiaries: [],
          },
        ]),
      'GET /grants/g-3/profile': () => ok(profile),
      'POST /grants/g-3/profile/review': () => ok(profile),
    });
    openAt('/deleghe');
    expect(
      (await screen.findByRole('link', { name: 'Moduli agricoli' })).getAttribute('href'),
    ).toBe('/app/deleghe/g-3/moduli');
    await userEvent.click(await screen.findByRole('link', { name: 'Profilo aziendale' }));
    expect(
      await screen.findByRole('heading', { name: 'Profilo aziendale di Azienda Agricola Collio' }),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Servono informazioni' }));
    expect(screen.getByRole('alert').textContent).toContain('quali informazioni servono');
    await userEvent.type(
      screen.getByLabelText('Nota (obbligatoria se servono informazioni)'),
      'Manca la superficie',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Servono informazioni' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/grants/g-3/profile/review')?.body).toEqual({
        outcome: 'NEEDS_INFO',
        note: 'Manca la superficie',
        expectedVersion: 2,
      }),
    );
  });

  it('opens the practices of the grantor with its name always in view', async () => {
    api('OPERATOR', 'NETWORK', {
      'POST /grants/g-2/practices/p-1/transition': () => ok({ id: 'p-1', status: 'VALIDATED' }),
    });
    openAt('/deleghe');
    await userEvent.click(
      await screen.findByRole('link', { name: 'Apri le pratiche di Azienda Agricola Collio' }),
    );
    expect(await screen.findByText(/Stai lavorando sui dati di/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Esporta CSV' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Valida' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/grants/g-2/practices/p-1/transition')?.body).toEqual({
        nextState: 'VALIDATED',
      }),
    );
  });

  it('opens a new practice for the grantor through a delegation with CREATE (AGX-04)', async () => {
    api('OPERATOR', 'NETWORK', {
      'GET /grants/g-2/practices': () =>
        ok({
          items: [],
          total: 0,
          page: 1,
          limit: 20,
          totalPages: 0,
          delegation: {
            grantorName: 'Azienda Agricola Collio',
            operations: ['READ', 'CREATE'],
            validUntil: '2027-05-01T10:00:00Z',
          },
          module: FALLBACK_MODULE,
        }),
      'POST /grants/g-2/practices': () => ({ status: 201, body: { success: true, data: {} } }),
    });
    openAt('/deleghe/g-2');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Nuova pratica' }));
    await user.type(screen.getByLabelText('Nome'), 'Domanda PAC 2026');
    await user.click(screen.getByRole('button', { name: 'Crea pratica' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === '/grants/g-2/practices')?.body,
      ).toEqual({
        name: 'Domanda PAC 2026',
        kind: FALLBACK_MODULE.defaultKind,
      }),
    );
  });

  it('shows a delegated practice with its documents, and what UPDATE allows (AGX-04)', async () => {
    const detail = (operations: string[]) => () =>
      ok({
        id: 'p-1',
        userId: 'u-9',
        status: 'CREATED',
        name: 'Fascicolo aziendale',
        kind: 'generic',
        typeLabel: 'pratica',
        summary: '',
        createdAt: '2026-11-01T10:00:00Z',
        updatedAt: '2026-11-02T10:00:00Z',
        assignedTo: null,
        fields: {},
        attachments: [
          {
            id: 'a-1',
            practiceId: 'p-1',
            fileName: 'visura.pdf',
            mimeType: 'application/pdf',
            fileSize: 2048,
            ocrStatus: 'COMPLETED',
            ocrResult: { documentType: 'receipt' },
            validatedData: null,
            validatedAt: null,
            createdAt: '2026-11-02T10:00:00Z',
          },
        ],
        delegation: {
          grantorName: 'Azienda Agricola Collio',
          operations,
          validUntil: '2027-05-01T10:00:00Z',
        },
        module: FALLBACK_MODULE,
      });
    api('OPERATOR', 'NETWORK', { 'GET /grants/g-2/practices/p-1': detail(['READ', 'UPDATE']) });
    const first = openAt('/deleghe/g-2/pratiche/p-1');
    expect(await screen.findByRole('heading', { name: 'Fascicolo aziendale' })).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain('Azienda Agricola Collio');
    expect(screen.getByText('visura.pdf')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Scarica' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Verifica i dati' })).toBeTruthy();
    expect(screen.getByLabelText('File (PDF o immagine)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Valida' })).toBeTruthy();
    first.unmount();

    // Reading only: download, nothing that changes the practice.
    api('OPERATOR', 'NETWORK', { 'GET /grants/g-2/practices/p-1': detail(['READ']) });
    openAt('/deleghe/g-2/pratiche/p-1');
    expect(await screen.findByRole('button', { name: 'Scarica' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Verifica i dati' })).toBeNull();
    expect(screen.queryByLabelText('File (PDF o immagine)')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Valida' })).toBeNull();
  });
});

describe('the queue of requested documents', () => {
  const request = (id: string, extra: object) => ({
    id,
    practiceId: `p-${id}`,
    expectedKey: null,
    expectedLabel: null,
    message: 'Documento',
    dueDate: null,
    status: 'OPEN',
    createdAt: '2026-11-10T10:00:00Z',
    fulfilledAt: null,
    fulfilledAttachmentId: null,
    cancelledAt: null,
    practiceName: `Pratica ${id}`,
    ...extra,
  });

  it('shows the requests of the companies and of the own organization, with links', async () => {
    api('OPERATOR', 'NETWORK', {
      'GET /grants/document-requests': () =>
        ok({
          requests: [
            request('r1', {
              expectedLabel: 'Certificato biologico',
              dueDate: '2020-01-05',
              grantId: 'g-2',
              orgName: 'Azienda Agricola Collio',
              askedByUs: true,
            }),
            request('r2', {
              message: 'La mappa dei campi',
              grantId: 'g-2',
              orgName: 'Azienda Agricola Collio',
              askedByUs: false,
            }),
          ],
          organizations: 1,
        }),
      'GET /document-requests': () => ok([request('r3', { message: 'Il contratto' })]),
    });
    openAt('/richieste');
    expect(
      await screen.findByText('2 richieste aperte in 1 aziende, la scadenza più vicina per prima.'),
    ).toBeTruthy();
    expect(screen.getByText('scaduta il 05/01/2020')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Pratica r1' }).getAttribute('href')).toBe(
      '/app/deleghe/g-2/pratiche/p-r1',
    );
    expect(screen.getByText('Certificato biologico')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Pratica r3' }).getAttribute('href')).toBe(
      '/app/pratiche/p-r3',
    );
    await userEvent.click(screen.getByLabelText('Solo quelle chieste da noi'));
    expect(screen.queryByText('La mappa dei campi')).toBeNull();
    expect(screen.getByText('Certificato biologico')).toBeTruthy();
  });

  it('hides the companies when the delegations are not for this person', async () => {
    api('ADMIN', 'COMPANY', {
      'GET /grants/document-requests': () => ({
        status: 403,
        body: { success: false, error: { code: 'FORBIDDEN', message: 'x' } },
      }),
      'GET /document-requests': () => ok([]),
    });
    openAt('/richieste');
    expect(await screen.findByText('Nessuna richiesta aperta.')).toBeTruthy();
    expect(screen.queryByText('Aziende che ti hanno dato una delega')).toBeNull();
  });
});
