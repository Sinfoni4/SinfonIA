import { afterEach, describe, expect, it, vi } from 'vitest';

import { COOKIE_LOCK, withCookieLock } from './cookie-lock';

const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

afterEach(() => {
  Reflect.deleteProperty(navigator, 'locks');
});

describe('una richiesta alla volta sul cookie di accesso', () => {
  it('usa il blocco del browser, comune a tutte le finestre', async () => {
    const request = vi.fn((_name: string, run: () => Promise<unknown>) => run());
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });
    await expect(withCookieLock(() => Promise.resolve('fatto'))).resolves.toBe('fatto');
    expect(request).toHaveBeenCalledWith(COOKIE_LOCK, expect.any(Function));
  });

  it('senza il blocco del browser mette in fila quelle della finestra, anche dopo un errore', async () => {
    const steps: string[] = [];
    const job = (name: string, fails = false) =>
      withCookieLock(async () => {
        steps.push(`${name}:inizio`);
        await pause();
        steps.push(`${name}:fine`);
        if (fails) throw new Error(name);
      });
    const results = await Promise.allSettled([job('a', true), job('b')]);
    expect(steps).toEqual(['a:inizio', 'a:fine', 'b:inizio', 'b:fine']);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled']);
  });
});
