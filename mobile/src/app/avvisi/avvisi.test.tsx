/** M11: nuova versione, assenza di rete all'accesso, pagina di errore. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CrashPage } from './CrashPage';
import { filesOf } from './version';
import { VersionNotice } from './VersionNotice';

import { LoginPage } from '@/features/accesso/LoginPage';
import { SessionProvider } from '@/session/session';

const page = (name: string) =>
  `<script type="module" crossorigin src="/m/assets/index-${name}.js"></script>
   <link rel="stylesheet" crossorigin href="/m/assets/index-stile.css">`;

/** Passa il tempo e la persona torna nell'app. */
const comeBack = (minutes: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(minutes * 60_000);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(10);
  });

describe('avviso di nuova versione', () => {
  let served: () => Promise<Response>;
  const ask = vi.fn(() => served());
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    document.head.innerHTML = page('uno');
    served = () => Promise.resolve(new Response(page('uno')));
    ask.mockClear();
    vi.stubGlobal('fetch', ask);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.head.innerHTML = '';
  });

  it('compare tornando nell’app, e ricarica solo se lo decide la persona', async () => {
    const reload = vi.fn();
    render(<VersionNotice reload={reload} />);
    await comeBack(6);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button')).toBeNull();
    served = () => Promise.resolve(new Response(page('due')));
    await comeBack(6);
    expect(screen.getByRole('status').textContent).toContain("C'è una nuova versione");
    expect(reload).not.toHaveBeenCalled();
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(screen.getByRole('button', { name: 'Aggiorna' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('si può rimandare', async () => {
    served = () => Promise.resolve(new Response(page('due')));
    render(<VersionNotice reload={vi.fn()} />);
    await comeBack(6);
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(screen.getByRole('button', { name: 'Più tardi' }));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('non si fida di un errore, di una pagina di manutenzione o della rete assente', async () => {
    render(<VersionNotice reload={vi.fn()} />);
    for (const answer of [
      () => Promise.resolve(new Response(page('due'), { status: 502 })),
      () => Promise.resolve(new Response('<h1>Manutenzione</h1>')),
      () => Promise.reject(new TypeError('Failed to fetch')),
    ]) {
      served = answer;
      await comeBack(6);
    }
    expect(ask).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('non chiede a ogni ritorno nell’app', async () => {
    render(<VersionNotice reload={vi.fn()} />);
    await comeBack(1);
    await comeBack(1);
    expect(ask).not.toHaveBeenCalled();
  });

  it('riconosce i file in qualunque ordine', () => {
    expect(filesOf('b assets/b-1.css assets/a-1.js assets/a-1.js')).toBe(
      'assets/a-1.js assets/b-1.css',
    );
  });
});

describe('senza rete all’accesso', () => {
  afterEach(() => vi.restoreAllMocks());

  it('lo dice subito e smette quando la rete torna', () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <SessionProvider>
            <LoginPage />
          </SessionProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('alert').textContent).toContain('Manca la connessione');
    online.mockReturnValue(true);
    act(() => void window.dispatchEvent(new Event('online')));
    expect(screen.queryByText(/Manca la connessione/)).toBeNull();
  });
});

it('la pagina di errore dice che cosa fare', () => {
  render(<CrashPage />);
  expect(screen.getByRole('alert').textContent).toContain('Ricarica la pagina');
  expect(screen.getByRole('button', { name: 'Ricarica' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Torna alla Home' })).toBeTruthy();
});
