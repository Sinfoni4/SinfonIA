import { describe, expect, it } from 'vitest';

import { countDocuments, filterPractices, practiceCompleteness } from './documentiQuery';

import { DOCUMENTI_FIXTURES } from '@/api/mock/documenti-fixtures';

describe('documentiQuery M5', () => {
  it('calcola i conteggi dal dataset mock', () => {
    expect(countDocuments(DOCUMENTI_FIXTURES)).toEqual({
      present: 4,
      missing: 2,
      review: 3,
      total: 9,
    });
  });

  it('classifica la completezza delle pratiche', () => {
    expect(practiceCompleteness(DOCUMENTI_FIXTURES[0])).toBe('incomplete');
    expect(practiceCompleteness(DOCUMENTI_FIXTURES[1])).toBe('incomplete');
    expect(practiceCompleteness(DOCUMENTI_FIXTURES[2])).toBe('review');
  });

  it('combina ricerca e filtro senza alterare i riferimenti dimostrativi', () => {
    const missing = filterPractices(DOCUMENTI_FIXTURES, '  demo-doc-001  ', 'missing');
    expect(missing).toHaveLength(1);
    expect(missing[0]?.documents).toHaveLength(1);
    expect(missing[0]?.documents[0]?.title).toBe('Allegato integrativo');
  });
});
