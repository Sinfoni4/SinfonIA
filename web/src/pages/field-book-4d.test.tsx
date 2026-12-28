/**
 * Fase 4D: the checks of the values of the field book in the web app: the date of an entry not
 * after today in the form, and the new checks «da verificare» in Italian.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { describeAnomaly, type LandAnomaly } from '../api/land';
import { maxDateOf, todayInRome, type SectorRecordKind } from '../api/sector';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const TILLAGE: SectorRecordKind = {
  kind: 'tillage',
  label: 'Lavorazione',
  titleFields: ['operation', 'plot'],
  dateField: 'date',
  review: true,
  pastOnly: true,
  fields: [
    { key: 'date', label: 'Data', type: 'date', required: true },
    { key: 'plot', label: 'Appezzamento', type: 'text', required: true, maxLength: 120 },
    { key: 'crop', label: 'Coltura', type: 'text', required: false, maxLength: 120 },
    {
      key: 'operation',
      label: 'Tipo di lavorazione',
      type: 'choice',
      required: true,
      options: [
        { value: 'ploughing', label: 'Aratura' },
        { value: 'harrowing', label: 'Erpicatura' },
      ],
    },
    { key: 'hours', label: 'Ore di lavoro', type: 'number', min: 0, max: 1000, decimals: 2 },
    { key: 'low', label: 'Minima (°C)', type: 'number', min: -60, max: 60, decimals: 1 },
  ],
};

const IRRIGATION: SectorRecordKind = {
  kind: 'irrigation',
  label: 'Irrigazione',
  titleFields: ['crop', 'plot'],
  dateField: 'date',
  review: true,
  fields: [
    { key: 'date', label: 'Data', type: 'date', required: true },
    { key: 'plot', label: 'Appezzamento', type: 'text', required: true, maxLength: 120 },
    { key: 'crop', label: 'Coltura', type: 'text', required: true, maxLength: 120 },
    { key: 'volume', label: 'Volume (m³)', type: 'number', min: 0, decimals: 3 },
    {
      key: 'volumeSource',
      label: 'Volume misurato o stimato',
      type: 'choice',
      options: [
        { value: 'measured', label: 'Misurato' },
        { value: 'estimated', label: 'Stimato' },
      ],
    },
  ],
};

let calls: Call[];
function api(routes: Record<string, (c: Call) => Answer> = {}) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'mario@azienda.it',
        organizations: [{ orgId: ORG, name: 'Azienda', role: 'ADMIN', type: 'COMPANY' }],
        current: {
          orgId: ORG,
          role: 'ADMIN',
          sectorFeatures: [
            {
              id: 'field_book',
              label: 'Quaderno di campagna',
              description: '',
              ready: true,
              dashboard: true,
              miniApp: true,
            },
          ],
        },
      }),
    'GET /sector/field_book/records': () =>
      ok({
        feature: { id: 'field_book', label: 'Quaderno di campagna', description: '' },
        kinds: [TILLAGE, IRRIGATION],
        canManage: true,
        canVoid: true,
        people: [],
        plots: [],
        review: null,
        items: [],
        page: 1,
        limit: 20,
        total: 0,
        totalPages: 1,
      }),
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

function openAt(path: string) {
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

describe('checks of the values of the field book (Fase 4D)', () => {
  it('limits the date of what has been done to today', () => {
    expect(maxDateOf(TILLAGE, 'date')).toBe(todayInRome());
    expect(maxDateOf(TILLAGE, 'hours')).toBeUndefined();
    expect(maxDateOf(IRRIGATION, 'date')).toBeUndefined();
  });

  it('says the new checks in Italian', () => {
    const text = (a: LandAnomaly) => describeAnomaly(a);
    const label = 'Rame · Vite del 02/05/2026';
    expect(
      text({
        kind: 'FIELD_BOOK_LATE_ENTRY',
        label,
        recordId: 'r1',
        date: '2026-05-02',
        recordedOn: '2026-06-16',
        days: 45,
      }),
    ).toBe(`Quaderno, ${label}: registrata il 16/06/2026, 45 giorni dopo`);
    expect(text({ kind: 'FIELD_BOOK_DUPLICATE', label, recordId: 'r1', recordIds: ['r2'] })).toBe(
      `Quaderno, ${label}: c'è un'altra voce uguale, forse un doppione`,
    );
    expect(
      text({ kind: 'FIELD_BOOK_DUPLICATE', label, recordId: 'r1', recordIds: ['r2', 'r3'] }),
    ).toContain('altre 2 voci uguali');
    expect(
      text({
        kind: 'FIELD_BOOK_HARVEST_BEFORE_SOWING',
        label,
        recordId: 'r1',
        sowingDate: '2026-06-01',
      }),
    ).toBe(`Quaderno, ${label}: raccolta prima della semina del 01/06/2026`);
    expect(text({ kind: 'FIELD_BOOK_UNIT_UNUSUAL', label, recordId: 'r1', unit: 'quintali' })).toBe(
      `Quaderno, ${label}: trattamento in quintali, unità insolita per una dose`,
    );
  });

  it('does not offer days after today in the form', async () => {
    api();
    openAt('/settore/field_book');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Nuova voce' }));
    const form = screen.getByRole('form', { name: 'Nuova voce' });
    expect(within(form).getByLabelText('Data *').getAttribute('max')).toBe(todayInRome());
  });

  it('puts below zero only the numbers that may be, for the keyboard of an iPhone (M11)', async () => {
    api();
    openAt('/settore/field_book');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Nuova voce' }));
    const form = within(screen.getByRole('form', { name: 'Nuova voce' }));
    const low = form.getByLabelText<HTMLInputElement>('Minima (°C)');
    await user.type(low, '3,5');
    await user.click(form.getByRole('button', { name: 'Sotto zero: Minima (°C)' }));
    expect(low.value).toBe('-3,5');
    expect(form.queryByRole('button', { name: 'Sotto zero: Ore di lavoro' })).toBeNull();
  });
});
