import { describe, expect, it } from 'vitest';

import { ApiError, describeError } from './http';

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
