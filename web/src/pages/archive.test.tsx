/**
 * Fase 2A: the archive of documents in the dashboard, against a simulated API: the list with its
 * filters, the detail with its versions, the check of the data read, and the archive of a
 * delegation.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { archiveQuery, confirmedFields, expiryText } from '../api/documents';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; query: URLSearchParams; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const DOC = 'd0000000-0000-4000-8000-000000000001';
const GRANT = 'g0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const FILE = {
  version: 1,
  fileName: 'certificato-bio.pdf',
  mimeType: 'application/pdf',
  fileSize: 120_000,
  ocrStatus: 'COMPLETED',
  confidence: 91,
  createdAt: '2026-11-20T09:00:00Z',
};
const DOCUMENT = {
  id: DOC,
  title: 'Certificato BIO',
  category: 'certifications',
  categoryLabel: 'Certificazioni e attestati',
  documentDate: '2026-01-10',
  expiresOn: '2027-01-10',
  daysLeft: 42,
  source: 'telegram',
  uploadedBy: { id: 'u-2', label: 'socio@azienda.it' },
  mine: false,
  verification: 'TO_REVIEW',
  verifiedAt: null,
  rejectionReason: null,
  visibility: 'ORGANIZATION',
  retainUntil: null,
  practice: null,
  notes: null,
  archived: null,
  file: FILE,
  createdAt: '2026-11-20T09:00:00Z',
  updatedAt: '2026-11-20T09:00:00Z',
};
const DETAIL = {
  ...DOCUMENT,
  versions: [FILE],
  read: {
    documentType: 'certificate',
    fields: { category: 'BIO', title: 'Certificato BIO', holderName: null },
    reviewRequired: true,
    warnings: [],
  },
  validated: null,
};
const CATEGORIES = [
  { id: 'certifications', label: 'Certificazioni e attestati' },
  { id: 'cap', label: 'PAC e fascicolo aziendale' },
];

let calls: Call[];

function api(routes: Record<string, (c: Call) => Answer>, role = 'OPERATOR') {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'op@azienda.it',
        organizations: [{ orgId: ORG, name: 'Azienda', role, type: 'COMPANY', module: 'agri' }],
        platform: false,
        current: { orgId: ORG, role },
      }),
    'GET /documents': () =>
      ok({
        items: [DOCUMENT],
        page: 1,
        limit: 25,
        total: 1,
        totalPages: 1,
        categories: CATEGORIES,
        can: { upload: true, manage: true, validate: true, confidential: false },
      }),
    [`GET /documents/${DOC}`]: () => ok(DETAIL),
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

describe('helpers of the archive', () => {
  it('builds the query of the filters', () => {
    expect(
      archiveQuery({
        state: 'active',
        category: '',
        verification: '',
        search: '',
        expiring: false,
      }),
    ).toBe('');
    expect(
      archiveQuery(
        {
          state: 'archived',
          category: 'cap',
          verification: 'TO_REVIEW',
          search: ' bio ',
          expiring: true,
        },
        2,
      ),
    ).toBe(
      '?state=archived&category=cap&verification=TO_REVIEW&search=bio&expiringWithinDays=60&page=2',
    );
  });

  it('keeps numbers as numbers and empties as no value', () => {
    expect(
      confirmedFields(
        { totalAmount: 10, supplierName: 'Rossi', vatRate: null },
        {
          totalAmount: '12,5',
          vatRate: '',
        },
      ),
    ).toEqual({ totalAmount: 12.5, supplierName: 'Rossi', vatRate: null });
  });

  it('says how far the expiry is', () => {
    expect(expiryText(null)).toBeNull();
    expect(expiryText(0)).toBe('scade oggi');
    expect(expiryText(1)).toBe('scade tra 1 giorno');
    expect(expiryText(-3)).toBe('scaduto da 3 giorni');
  });
});

describe('archive page', () => {
  it('lists the documents with their state and filters them', async () => {
    api({});
    openAt('/archivio');
    expect(await screen.findByRole('link', { name: 'Certificato BIO' })).toBeTruthy();
    expect(screen.getByText('da verificare')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Archivio' })).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText('Categoria'), 'cap');
    await waitFor(() =>
      expect(calls.some((c) => c.path === '/documents' && c.query.get('category') === 'cap')).toBe(
        true,
      ),
    );
  });

  it('confirms the data read, as typed by the person', async () => {
    api({
      [`POST /documents/${DOC}/verification`]: () => ok({ ...DETAIL, verification: 'VERIFIED' }),
    });
    openAt(`/archivio/${DOC}`);
    const holder = await screen.findByLabelText('Intestatario');
    await userEvent.type(holder, 'Azienda Rossi');
    await userEvent.click(screen.getByRole('button', { name: 'Segna come verificato' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === `/documents/${DOC}/verification`)?.body).toEqual({
        outcome: 'VERIFIED',
        data: {
          documentType: 'certificate',
          fields: { category: 'BIO', title: 'Certificato BIO', holderName: 'Azienda Rossi' },
        },
      }),
    );
  });

  it('asks for a reason to reject and to archive', async () => {
    api({});
    openAt(`/archivio/${DOC}`);
    const reject = await screen.findByRole('button', { name: 'Rifiuta' });
    expect(reject).toHaveProperty('disabled', true);
    expect(screen.getAllByRole('button', { name: 'Archivia' })[0]).toHaveProperty('disabled', true);
    expect(screen.getByText(/Versione 1 \(attuale\): certificato-bio.pdf/)).toBeTruthy();
  });

  it('shows a member only the upload and the list, without checks', async () => {
    api(
      {
        'GET /documents': () =>
          ok({
            items: [],
            page: 1,
            limit: 25,
            total: 0,
            totalPages: 1,
            categories: CATEGORIES,
            can: { upload: true, manage: false, validate: false, confidential: false },
          }),
      },
      'MEMBER',
    );
    openAt('/archivio');
    expect(await screen.findByText('Nessun documento da mostrare.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Carica' })).toBeTruthy();
  });

  it('works on the archive of a delegation with its operations only', async () => {
    api({
      [`GET /grants/${GRANT}/documents`]: () =>
        ok({
          items: [DOCUMENT],
          page: 1,
          limit: 25,
          total: 1,
          totalPages: 1,
          categories: CATEGORIES,
          can: { upload: false, manage: false, validate: false, confidential: false },
          delegation: {
            grantorName: 'Azienda Agricola',
            operations: ['READ'],
            validUntil: '2027-01-31T22:59:59Z',
          },
        }),
    });
    openAt(`/deleghe/${GRANT}/archivio`);
    expect(await screen.findByText(/per delega/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Certificato BIO' }).getAttribute('href')).toBe(
      `/app/deleghe/${GRANT}/archivio/${DOC}`,
    );
    expect(screen.queryByRole('button', { name: 'Carica' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Esporta elenco (CSV)' })).toBeNull();
  });
});

describe('Da smistare: the files sent by email', () => {
  const PRACTICE = 'p0000000-0000-4000-8000-000000000001';
  const emailed = { ...DOCUMENT, source: 'email', toSort: true, title: 'Fattura di dicembre' };
  const page = (items: unknown[]) =>
    ok({
      items,
      page: 1,
      limit: 50,
      total: items.length,
      totalPages: 1,
      categories: CATEGORIES,
      can: { upload: true, manage: true, validate: true, confidential: false },
    });

  it('shows the address, takes a waiting email here and puts a file in a practice', async () => {
    let sorted = false;
    let claimed = false;
    api({
      'GET /documents': (c) =>
        c.query.get('toSort') === 'true' ? page(sorted ? [] : [emailed]) : page([DOCUMENT]),
      'GET /email-intake': () =>
        ok({
          enabled: true,
          address: 'documenti@synfonia.it',
          // Taken: the box of the waiting emails closes, the message must stay.
          pending: claimed
            ? []
            : [
                {
                  id: 'e-1',
                  subject: 'Visura camerale',
                  receivedAt: '2026-12-12T09:00:00Z',
                  files: [{ name: 'visura.pdf', size: 2048 }],
                  expiresOn: '2026-12-19T09:00:00Z',
                },
              ],
        }),
      'POST /email-intake/e-1/claim': () => {
        claimed = true;
        return ok({ imported: 1, refused: [] });
      },
      'GET /practices': () =>
        ok({
          items: [{ id: PRACTICE, name: 'Rimborso spese', typeLabel: 'Rimborso' }],
          total: 1,
          page: 1,
          limit: 50,
          totalPages: 1,
        }),
      [`POST /documents/${DOC}/sort`]: () => {
        sorted = true;
        return ok({ ...emailed, toSort: false });
      },
    });
    openAt('/archivio');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Da smistare' }));
    expect(await screen.findByText('documenti@synfonia.it')).toBeTruthy();
    expect(screen.getByText('Visura camerale')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Metti qui' }));
    expect(await screen.findByText('Messi qui 1 file.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Le tue email in attesa')).toBeNull());
    expect(screen.getByRole('status').textContent).toBe('Messi qui 1 file.');

    expect(await screen.findByRole('link', { name: 'Fattura di dicembre' })).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Dove va'), 'practice');
    await user.selectOptions(await screen.findByLabelText('Pratica'), PRACTICE);
    await waitFor(() =>
      expect(
        screen.getByRole('option', { name: 'Rimborso spese · Rimborso' }).getAttribute('value'),
      ).toBe(PRACTICE),
    );
    await user.click(screen.getByRole('button', { name: 'Conferma' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === `/documents/${DOC}/sort`)?.body).toEqual({
        kind: 'practice',
        practiceId: PRACTICE,
      }),
    );
    expect(await screen.findByText('Nessun file da smistare.')).toBeTruthy();
  });
});
