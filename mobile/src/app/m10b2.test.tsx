/** M10b-2: ciò che l'organizzazione ha spento non si vede (dati di prova). */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';

import { LAST_ORG, SessionProvider } from '@/session/session';

const PRACTICE = {
  id: 'p-1',
  name: 'Pratica di prova',
  status: 'CREATED',
  userId: 'u-1',
  holderUserId: null,
  waitingOnCompany: true,
  updatedAt: '2026-12-27T09:00:00Z',
};
const SUMMARY = {
  documents: { confirmed: 0, expected: 0, percent: null },
  practices: [],
  requests: [],
  toConfirm: [],
  deadlines: [],
  feed: [],
};
let off: string[];
let modules: unknown[];
let refuseSummary: boolean;
let expired: boolean;
let paths: string[];

const answer = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));
const ok = (data: unknown) => answer({ success: true, data });
const failure = (status: number, code: string) =>
  answer({ success: false, error: { code, message: 'x' } }, status);

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(LAST_ORG, 'org-a');
  off = [];
  modules = [];
  refuseSummary = false;
  expired = false;
  paths = [];
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal(
    'fetch',
    vi.fn((address: string) => {
      const path = address.split('?')[0];
      paths.push(address);
      switch (path) {
        case '/auth/token':
          return ok({ accessToken: 'h.e.s', expiresIn: 600 });
        case '/auth/me':
          if (expired) {
            expired = false;
            return failure(401, 'UNAUTHORIZED');
          }
          return ok({
            userId: 'u-1',
            email: 'persona@prova.test',
            organizations: [{ orgId: 'org-a', name: 'Azienda di prova', role: 'MEMBER' }],
            current: {
              orgId: 'org-a',
              role: 'MEMBER',
              voiceInput: !off.includes('ai_chat'),
              disabledFeatures: off,
              sectorFeatures: modules,
            },
          });
        case '/organization/appearance':
          return ok({ background: null });
        case '/organization/logo':
          return ok(null);
        case '/miniapp/summary':
          return refuseSummary ? failure(403, 'FEATURE_DISABLED') : ok(SUMMARY);
        case '/practices':
          return ok({ items: [PRACTICE], total: 1, page: 1, totalPages: 1 });
        case '/practices/p-1':
          return ok(PRACTICE);
        default:
          return failure(404, 'NOT_FOUND');
      }
    }),
  );
});
afterEach(() => vi.useRealTimers());

function openAt(path: string) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <App />
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const sections = async () =>
  within(await screen.findByRole('navigation', { name: 'Sezioni' }))
    .getAllByRole('link')
    .map((link) => link.textContent);

describe('le parti spente dall’amministratore', () => {
  it('con tutto acceso mostra le cinque sezioni', async () => {
    openAt('/');
    expect(await sections()).toEqual(['Home', 'Attività', 'Parla', 'Assistente', 'Documenti']);
    expect(screen.getByRole('button', { name: 'Parla con SinfonIA' })).toBeTruthy();
  });

  it('senza assistente toglie Parla e Assistente, anche da un indirizzo salvato', async () => {
    off = ['ai_chat'];
    openAt('/assistente');
    expect(await sections()).toEqual(['Home', 'Attività', 'Documenti']);
    expect(screen.queryByRole('heading', { name: 'Assistente' })).toBeNull();
    expect(await screen.findByRole('heading', { name: 'Azienda di prova' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Parla con SinfonIA' })).toBeNull();
  });

  it('senza documenti restano le pratiche, e non chiede file né liste al server', async () => {
    off = ['documents'];
    openAt('/documenti');
    expect(await screen.findByRole('heading', { name: 'Pratiche' })).toBeTruthy();
    expect(await sections()).toContain('Pratiche');
    expect(screen.queryByRole('button', { name: 'File' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'In attesa di documenti' })).toBeNull();
    const practice = await screen.findByRole('link', { name: /Pratica di prova/ });
    expect(practice.textContent).not.toContain('in attesa di documenti');
    await userEvent.click(practice);
    expect(await screen.findByText(/L’invio dei documenti è spento/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Manda/ })).toBeNull();
    expect(paths.some((p) => /checklist|document-requests|attachments|overview/.test(p))).toBe(
      false,
    );
  });

  it('senza scadenze non le conta e non le propone', async () => {
    off = ['deadlines'];
    openAt('/attivita');
    expect(await screen.findByText('Documenti e pratiche')).toBeTruthy();
    await screen.findByText('0 pratiche aperte');
    expect(screen.queryByText(/scadenz/i)).toBeNull();
    await userEvent.click(screen.getByRole('link', { name: 'Assistente' }));
    expect(screen.queryByRole('button', { name: 'Le mie scadenze' })).toBeNull();
    expect(screen.getByText(/crea una pratica per il nuovo trattore/)).toBeTruthy();
  });

  it('elenca nell’Account i moduli attivi e dove si usano', async () => {
    modules = [
      { id: 'land', label: 'Terreni', dashboard: true, miniApp: true },
      { id: 'winery', label: 'Cantina', dashboard: true, miniApp: false },
    ];
    openAt('/account');
    expect(await screen.findByRole('heading', { name: 'Moduli attivi' })).toBeTruthy();
    expect(screen.getByText('dashboard e Mini App di Telegram')).toBeTruthy();
    expect(screen.getByText('dashboard')).toBeTruthy();
  });

  it('si adegua se una funzione viene spenta mentre è aperta', async () => {
    openAt('/');
    expect(await sections()).toHaveLength(5);
    // Il server rifiuta: l'app rilegge che cosa è acceso.
    off = ['ai_chat'];
    refuseSummary = true;
    await userEvent.click(screen.getByRole('link', { name: 'Attività' }));
    await userEvent.click(screen.getByRole('link', { name: 'Home' }));
    await waitFor(async () => expect(await sections()).toHaveLength(3));
  });

  it('rilegge che cosa è acceso tornando nell’app dopo dieci minuti, non prima', async () => {
    openAt('/');
    expect(await sections()).toHaveLength(5);
    off = ['ai_chat'];
    const reads = () => paths.filter((p) => p === '/auth/me').length;
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(reads()).toBe(1);
    const later = Date.now() + 11 * 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    // Dopo la pausa il token è scaduto: si rinnova e si rilegge.
    expired = true;
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(async () => expect(await sections()).toHaveLength(3));
    expect(reads()).toBe(3);
    vi.restoreAllMocks();
  });
});
