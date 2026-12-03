/**
 * Fase 4C: the new kinds of the field book in the form, against a simulated API: a field operation
 * without a crop, an irrigation with the volume measured or estimated.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { formToData, type SectorRecordKind } from '../api/sector';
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

describe('new registers of the field book (Fase 4C)', () => {
  it('reads decimals of hours and volumes', () => {
    expect(
      formToData(TILLAGE, {
        date: '2026-04-01',
        plot: 'Campo',
        operation: 'ploughing',
        hours: '3,5',
      }),
    ).toEqual({
      date: '2026-04-01',
      plot: 'Campo',
      operation: 'ploughing',
      hours: 3.5,
    });
  });

  it('writes a field operation without a crop and an irrigation with its volume', async () => {
    api({
      'POST /sector/field_book/records': () => ({
        status: 201,
        body: { success: true, data: { id: 'n1' } },
      }),
    });
    openAt('/settore/field_book');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Nuova voce' }));
    let form = screen.getByRole('form', { name: 'Nuova voce' });
    await user.type(within(form).getByLabelText('Data *'), '2026-04-01');
    await user.type(within(form).getByLabelText('Appezzamento *'), 'Campo');
    await user.selectOptions(within(form).getByLabelText('Tipo di lavorazione *'), 'ploughing');
    await user.click(within(form).getByRole('button', { name: 'Salva e invia in revisione' }));
    await waitFor(() =>
      expect(
        calls
          .filter((c) => c.path === '/sector/field_book/records' && c.method === 'POST')
          .map((c) => c.body),
      ).toEqual([
        {
          kind: 'tillage',
          draft: false,
          data: { date: '2026-04-01', plot: 'Campo', operation: 'ploughing' },
        },
      ]),
    );

    await user.click(await screen.findByRole('button', { name: 'Nuova voce' }));
    form = screen.getByRole('form', { name: 'Nuova voce' });
    await user.selectOptions(within(form).getByLabelText('Tipo di voce'), 'irrigation');
    await user.type(within(form).getByLabelText('Data *'), '2026-04-02');
    await user.type(within(form).getByLabelText('Appezzamento *'), 'Campo');
    await user.type(within(form).getByLabelText('Coltura *'), 'Mais');
    await user.type(within(form).getByLabelText('Volume (m³)'), '140');
    await user.selectOptions(within(form).getByLabelText('Volume misurato o stimato'), 'estimated');
    await user.click(within(form).getByRole('button', { name: 'Salva e invia in revisione' }));
    await waitFor(() =>
      expect(
        calls.filter((c) => c.path === '/sector/field_book/records' && c.method === 'POST').at(-1)
          ?.body,
      ).toEqual({
        kind: 'irrigation',
        draft: false,
        data: {
          date: '2026-04-02',
          plot: 'Campo',
          crop: 'Mais',
          volume: 140,
          volumeSource: 'estimated',
        },
      }),
    );
  });
});
