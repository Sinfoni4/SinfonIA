/**
 * Fase 5F-1: the data of a photo in the archive (flags in the list, the detail without the
 * coordinates) and, in the land, the reference point of a plot and the distance of the company.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { distanceLabel, takenLabel } from '../api/documents';
import { parseCoordinate, splitCoordinates } from '../api/land';
import { App } from '../App';
import { SessionProvider } from '../session/session';

type Call = { method: string; path: string; body: unknown };
type Answer = { status: number; body?: unknown };

const ORG = 'a0000000-0000-4000-8000-000000000001';
const DOC = 'd0000000-0000-4000-8000-000000000001';
const ok = (data: unknown): Answer => ({ status: 200, body: { success: true, data } });

const PHOTO = {
  flags: ['FAR_FROM_PLOT', 'EDITED'],
  takenAt: '2026-12-03T09:15:30.000Z',
  hasPosition: true,
  accuracy: 4.5,
  device: 'Samsung SM-A546B',
  software: 'Snapseed 2.0',
  nearestPlot: { name: 'Vigna alta', distance: 1200 },
};
const FILE = {
  version: 1,
  fileName: 'vigna.jpg',
  mimeType: 'image/jpeg',
  fileSize: 120_000,
  ocrStatus: 'COMPLETED',
  confidence: null,
  createdAt: '2026-12-03T10:00:00Z',
  photo: PHOTO,
};
const DOCUMENT = {
  id: DOC,
  title: 'Foto vigna',
  category: 'other',
  categoryLabel: 'Altro',
  documentDate: null,
  expiresOn: null,
  daysLeft: null,
  source: 'telegram',
  uploadedBy: null,
  mine: true,
  verification: 'TO_REVIEW',
  verifiedAt: null,
  rejectionReason: null,
  visibility: 'ORGANIZATION',
  retainUntil: null,
  practice: null,
  notes: null,
  archived: null,
  file: FILE,
  createdAt: '2026-12-03T10:00:00Z',
  updatedAt: '2026-12-03T10:00:00Z',
};
const PLOT = {
  id: 'v1',
  name: 'Vigna alta',
  notes: null,
  reference: null as { lat: number; lon: number } | null,
  area: 0,
  links: [],
  archivedAt: null,
};

let calls: Call[];

function api(role: 'ADMIN' | 'MEMBER', routes: Record<string, (c: Call) => Answer> = {}) {
  calls = [];
  const base: Record<string, (c: Call) => Answer> = {
    'POST /auth/token': () => ok({ accessToken: 'tok', expiresIn: 600 }),
    'GET /auth/me': () =>
      ok({
        userId: 'u-1',
        email: 'mario@azienda.it',
        organizations: [{ orgId: ORG, name: 'Azienda', role, type: 'COMPANY', module: 'agri' }],
        current: {
          orgId: ORG,
          role,
          sectorFeatures: [
            {
              id: 'land',
              label: 'Terreni',
              description: '',
              ready: true,
              dashboard: true,
              miniApp: true,
            },
          ],
        },
      }),
    'GET /documents': () =>
      ok({
        items: [DOCUMENT],
        page: 1,
        limit: 25,
        total: 1,
        totalPages: 1,
        categories: [{ id: 'other', label: 'Altro' }],
        can: { upload: true, manage: true, validate: true, confidential: false },
      }),
    [`GET /documents/${DOC}`]: () =>
      ok({ ...DOCUMENT, versions: [FILE], read: null, validated: null }),
    'GET /land/parcels': () => ok([]),
    'GET /land/plots': () => ok([PLOT]),
    'GET /land/photo-distance': () => ok({ metres: 300 }),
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

describe('helpers of photos and plots (Fase 5F-1)', () => {
  it('writes distances and dates, and reads coordinates as people write them', () => {
    expect(distanceLabel(70)).toBe('70 m');
    expect(distanceLabel(1200)).toBe('1,2 km');
    expect(takenLabel('2026-12-03T09:15:30.000Z')).toMatch(/03\/12\/2026.*10:15/);
    expect(parseCoordinate('45,9505', 90)).toBe(45.9505);
    expect(parseCoordinate('-70.25', 180)).toBe(-70.25);
    expect(typeof parseCoordinate('95', 90)).toBe('string');
    expect(typeof parseCoordinate('nord', 90)).toBe('string');
    expect(splitCoordinates('45.9505, 13.4705')).toEqual({ lat: '45.9505', lon: '13.4705' });
    expect(splitCoordinates('45.9505')).toBeNull();
  });
});

describe('photo data in the archive and reference points (Fase 5F-1)', () => {
  it('flags a photo in the list and tells its data without the coordinates', async () => {
    api('ADMIN');
    openAt('/archivio');
    expect(await screen.findAllByText('lontana dall’appezzamento')).not.toHaveLength(0);
    expect(screen.getAllByText('modificata con un programma')).not.toHaveLength(0);

    openAt(`/archivio/${DOC}`);
    const section = await screen.findByRole('region', { name: 'Dati della foto' });
    expect(within(section).getByText('presente (precisione circa 5 m)')).toBeTruthy();
    expect(within(section).getByText('Vigna alta, a circa 1,2 km')).toBeTruthy();
    expect(within(section).getByText('Samsung SM-A546B')).toBeTruthy();
    expect(within(section).getByText('Snapseed 2.0')).toBeTruthy();
    expect(within(section).getByText(/Le coordinate si vedono solo/)).toBeTruthy();
  });

  it('sets the reference point of a plot from pasted coordinates, and the distance', async () => {
    api('ADMIN', {
      'PATCH /land/plots/v1': () => ok({ id: 'v1' }),
      'PUT /land/photo-distance': (c) => ok(c.body),
    });
    openAt('/terreni');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Appezzamenti' }));
    expect(await screen.findByText(/più di/)).toBeTruthy();
    expect(screen.getByText('300 m')).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Aggiungi' }));
    await user.click(screen.getByLabelText('Latitudine'));
    await user.paste('45.9505, 13.4705');
    expect(screen.getByLabelText<HTMLInputElement>('Longitudine').value).toBe('13.4705');
    await user.click(screen.getByRole('button', { name: 'Salva il punto' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({
        name: 'Vigna alta',
        notes: null,
        reference: { lat: 45.9505, lon: 13.4705 },
      }),
    );

    await user.type(screen.getByLabelText(/Nuova distanza in metri/), '500');
    await user.click(screen.getByRole('button', { name: 'Salva la distanza' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ metres: 500 }),
    );
  });

  it('lets a member only read the point and the distance', async () => {
    PLOT.reference = { lat: 45.9505, lon: 13.4705 };
    api('MEMBER');
    openAt('/terreni');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Appezzamenti' }));
    expect(await screen.findByText(/45,9505; 13,4705/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cambia' })).toBeNull();
    expect(screen.queryByLabelText(/Nuova distanza in metri/)).toBeNull();
    PLOT.reference = null;
  });
});
