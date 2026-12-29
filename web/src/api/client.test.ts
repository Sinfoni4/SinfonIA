import { describe, expect, it } from 'vitest';

import { ApiError, describeError } from './client';

describe('what the dashboard says of a refusal', () => {
  it('tells a function turned off from a missing permission', () => {
    for (const code of ['EXCISE', 'FOOD_SAFETY', 'SECTOR', 'WASTE', 'WINERY']) {
      const err = new ApiError(403, `${code}_FEATURE_OFF`, 'La funzione «Prova» non è attiva');
      expect(describeError(err)).toBe('La funzione «Prova» non è attiva');
    }
    expect(describeError(new ApiError(403, 'FEATURE_DISABLED', 'x'))).toBe(
      'Questa funzione è spenta per l’organizzazione.',
    );
    expect(describeError(new ApiError(403, 'FORBIDDEN', 'Insufficient role'))).toBe(
      'Non hai il permesso per questa operazione.',
    );
  });
});
