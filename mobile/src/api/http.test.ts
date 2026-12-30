import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError, describeError, request } from './http';
import { uncertain } from './send-file';

describe('che cosa dice la web app di un rifiuto', () => {
  it('distingue una funzione spenta da un permesso che manca', () => {
    for (const code of ['EXCISE', 'FOOD_SAFETY', 'SECTOR', 'WASTE', 'WINERY']) {
      const err = new ApiError(403, `${code}_FEATURE_OFF`, 'La funzione «Prova» non è attiva');
      expect(describeError(err)).toBe('La funzione «Prova» non è attiva');
    }
    expect(describeError(new ApiError(403, 'FEATURE_DISABLED', 'x'))).toBe(
      'Questa funzione è spenta per la tua organizzazione.',
    );
    expect(describeError(new ApiError(403, 'FORBIDDEN', 'Insufficient role'))).toBe(
      'Non hai il permesso per questa operazione.',
    );
  });
});

describe('senza rete', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('non manda nulla e lo dice con certezza', async () => {
    const send = vi.fn();
    vi.stubGlobal('fetch', send);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const err: unknown = await request('/prova', { method: 'POST', body: {} }).catch(
      (e: unknown) => e,
    );
    expect(send).not.toHaveBeenCalled();
    expect(describeError(err)).toBe('Sei senza rete: riprova quando torna la connessione.');
    expect(uncertain(err)).toBe(false);
  });

  it('resta incerto quando la richiesta è partita e la risposta si è persa', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('rete')));
    const err: unknown = await request('/prova').catch((e: unknown) => e);
    expect(uncertain(err)).toBe(true);
  });
});
