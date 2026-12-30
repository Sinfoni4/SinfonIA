/**
 * Fase 5E-1: the delivery package of a CAP campaign, against a simulated API: the company prepares
 * it for a delegation and an administrator approves it; the delegate downloads it as the receipt;
 * the receipt is a proof for «consegnata».
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown; zip?: string };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const CAMPAIGN = {
  id: 'c1',
  year: 2028,
  state: 'READY',
  stateLabel: 'Pronta',
  payingAgency: 'AGEA',
  interventions: 1,
  area: 0,
  deliveredAt: null,
  notes: null,
  editable: false,
  next: [
    { state: 'DELIVERED', label: 'Consegnata', reason: false, document: true },
    { state: 'CHECKING', label: 'Verifica', reason: true, document: false },
  ],
  delivery: null,
  deliveryPackage: null,
  lines: [],
  checks: [],
  events: [],
  practices: [],
};

function pack(state: string, extra: object = {}) {
  return {
    id: 'p1',
    state,
    stateLabel: {
      PREPARED: 'Da approvare',
      APPROVED: 'Approvato, da scaricare',
      RECEIVED: 'Ricevuto',
      WITHDRAWN: 'Ritirato',
    }[state],
    recipient: 'CAA Friuli (dato dimostrativo)',
    grantId: 'g-1',
    fileName: 'pacchetto-pac-2028.zip',
    sha256: 'd4'.repeat(32),
    fileSize: 52_000,
    files: 2,
    reserved: 1,
    createdAt: '2026-12-05T10:00:00.000Z',
    preparedBy: 'mario@azienda.it',
    byDelegation: false,
    approvedAt: null,
    approvedBy: null,
    receivedAt: null,
    receivedBy: null,
    withdrawnAt: null,
    withdrawReason: null,
    ...extra,
  };
}

let calls: Call[];

function feature(id: string, label: string) {
  return { id, label, description: '', ready: true, dashboard: true, miniApp: true };
}

function stub(
  role: 'ADMIN' | 'OPERATOR' | 'MEMBER',
  type: string,
  routes: Record<string, (c: Call) => Answer>,
) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'mario@azienda.it',
        organizations: [{ orgId: ORG, name: 'Organizzazione', role, type }],
        current: {
          orgId: ORG,
          role,
          sectorFeatures: [feature('land', 'Terreni'), feature('pac_campaign', 'Campagne PAC')],
        },
      }),
    'GET /pac/interventions': () => ok([]),
    'GET /documents': () => ok({ items: [], page: 1, total: 0 }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://localhost');
      const call: Call = {
        method: init.method ?? 'GET',
        path: url.pathname,
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : init.body,
      };
      calls.push(call);
      const key = `${call.method} ${call.path}`;
      const answer = (routes[key] ?? base[key])?.(call) ?? {
        status: 404,
        body: { success: false, error: { code: 'NOT_FOUND', message: 'x' } },
      };
      if (answer.zip) {
        return Promise.resolve(
          new Response(answer.zip, {
            status: 200,
            headers: {
              'content-type': 'application/zip',
              'content-disposition': 'attachment; filename="pacchetto-pac-2028.zip"',
            },
          }),
        );
      }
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

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:zip'), revokeObjectURL: vi.fn() }),
  );
});

describe('delivery packages (Fase 5E-1)', () => {
  it('lets the company prepare a package for a delegation and an administrator approve it', async () => {
    let state: string | null = null;
    stub('ADMIN', 'COMPANY', {
      'GET /pac/campaigns': () => ok([CAMPAIGN]),
      'GET /pac/campaigns/c1': () => ok(CAMPAIGN),
      'GET /pac/campaigns/c1/dossiers': () => ok([]),
      'GET /pac/campaigns/c1/package-recipients': () =>
        ok([{ grantId: 'g-1', name: 'CAA Friuli (dato dimostrativo)', validUntil: '2027-03-01' }]),
      'GET /pac/campaigns/c1/packages': () => ok(state ? [pack(state)] : []),
      'POST /pac/campaigns/c1/packages': () => {
        state = 'PREPARED';
        return { status: 201, body: { success: true, data: { id: 'p1', files: 2, reserved: 1 } } };
      },
      'POST /pac/campaigns/c1/packages/p1/approve': () => {
        state = 'APPROVED';
        return ok({ state: 'APPROVED' });
      },
    });
    openAt('/campagne-pac');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Apri la campagna 2028' }));
    const section = await screen.findByRole('region', { name: 'Pacchetto per la consegna' });
    expect(within(section).getByText(/Non è un invio all’organismo pagatore/)).toBeTruthy();
    await within(section).findByText('Nessun pacchetto preparato ancora.');
    await user.selectOptions(
      await within(section).findByLabelText('Per'),
      'CAA Friuli (dato dimostrativo)',
    );
    await user.click(within(section).getByRole('button', { name: 'Prepara il pacchetto' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === '/pac/campaigns/c1/packages')?.body,
      ).toEqual({ grantId: 'g-1' }),
    );
    expect((await within(section).findByRole('status')).textContent).toContain(
      '1 documento riservato resta fuori',
    );
    expect(await within(section).findByText('Da approvare')).toBeTruthy();
    await user.click(within(section).getByRole('button', { name: 'Approva la consegna' }));
    expect(await within(section).findByText('Approvato, da scaricare')).toBeTruthy();
    expect(within(section).queryByRole('button', { name: 'Approva la consegna' })).toBeNull();
  });

  it('offers a collaborator neither the preparation nor the file (A1)', async () => {
    stub('MEMBER', 'COMPANY', {
      'GET /pac/campaigns': () => ok([CAMPAIGN]),
      'GET /pac/campaigns/c1': () => ok(CAMPAIGN),
      'GET /pac/campaigns/c1/dossiers': () => ok([]),
      'GET /pac/campaigns/c1/packages': () => ok([pack('APPROVED')]),
    });
    openAt('/campagne-pac');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Apri la campagna 2028' }));
    const section = await screen.findByRole('region', { name: 'Pacchetto per la consegna' });
    expect(await within(section).findByText('Approvato, da scaricare')).toBeTruthy();
    expect(within(section).queryByRole('button', { name: 'Scarica' })).toBeNull();
    expect(within(section).queryByRole('button', { name: 'Prepara il pacchetto' })).toBeNull();
  });

  it('lets the delegate download an approved package as the receipt', async () => {
    let received = false;
    stub('OPERATOR', 'CAA', {
      'GET /grants/received': () =>
        ok([
          {
            id: 'g-1',
            grantor: { orgId: 'o-1', name: 'Azienda Carso (dato dimostrativo)' },
            granteeType: 'ORGANIZATION',
            operations: ['READ', 'UPDATE', 'EXPORT'],
            pac: true,
            documents: true,
            validUntil: '2027-03-01T22:59:59.000Z',
            state: 'ACTIVE',
            usable: true,
            beneficiaries: [],
          },
        ]),
      'GET /grants/g-1/pac/campaigns': () => ok([CAMPAIGN]),
      'GET /grants/g-1/pac/campaigns/c1': () => ok(CAMPAIGN),
      'GET /grants/g-1/pac/campaigns/c1/dossiers': () => ok([]),
      'GET /grants/g-1/pac/campaigns/c1/packages': () =>
        ok([
          received
            ? pack('RECEIVED', { preparedBy: null, receivedAt: '2026-12-05T11:00:00.000Z' })
            : pack('APPROVED', { preparedBy: null }),
        ]),
      'GET /grants/g-1/pac/campaigns/c1/packages/p1/download': () => {
        received = true;
        return { status: 200, zip: 'PK prova' };
      },
    });
    openAt('/deleghe/g-1/campagne-pac?campagna=c1');
    const section = await screen.findByRole('region', { name: 'Pacchetto per la consegna' });
    expect(within(section).getByText(/vale come ricevuta per l’azienda/)).toBeTruthy();
    // The delegate prepares only for itself: no choice of the delegation, no approval.
    expect(within(section).queryByLabelText('Per')).toBeNull();
    const user = userEvent.setup();
    await user.click(
      await within(section).findByRole('button', { name: 'Scarica (vale come ricevuta)' }),
    );
    expect(await within(section).findByText('Ricevuto')).toBeTruthy();
    expect(within(section).queryByRole('button', { name: 'Approva la consegna' })).toBeNull();
  });

  it('takes a received package as the proof of the delivery', async () => {
    stub('ADMIN', 'COMPANY', {
      'GET /pac/campaigns': () => ok([CAMPAIGN]),
      'GET /pac/campaigns/c1': () => ok(CAMPAIGN),
      'GET /pac/campaigns/c1/dossiers': () => ok([]),
      'GET /pac/campaigns/c1/package-recipients': () => ok([]),
      'GET /pac/campaigns/c1/packages': () =>
        ok([pack('RECEIVED', { receivedAt: '2026-12-05T11:00:00.000Z' })]),
      'POST /pac/campaigns/c1/state': () => ok({ id: 'c1', state: 'DELIVERED' }),
    });
    openAt('/campagne-pac');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Apri la campagna 2028' }));
    await user.click(await screen.findByRole('button', { name: 'Consegnata' }));
    const proof = await screen.findByLabelText('Ricevuta della consegna');
    await waitFor(() =>
      expect(
        within(proof).getByRole('option', {
          name: 'Ricevuto da CAA Friuli (dato dimostrativo) il 05/12/2026',
        }),
      ).toBeTruthy(),
    );
    await user.selectOptions(proof, 'Ricevuto da CAA Friuli (dato dimostrativo) il 05/12/2026');
    await user.click(screen.getByRole('button', { name: 'Passa a «Consegnata»' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'POST' && c.path === '/pac/campaigns/c1/state')?.body,
      ).toEqual({ to: 'DELIVERED', reason: null, packageId: 'p1' }),
    );
  });
});
