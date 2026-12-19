/**
 * SPE F1a (ADR-003): the normalizers shared by the perception module, moved unchanged from the
 * excise module. The excise files still export the very same functions, so nothing that imports
 * them from there changes. Dato di prova.
 */
import { describe, expect, it } from 'vitest';

import {
  cleanLine,
  isoDay,
  normalizePlate,
  normalizeVat,
  parseAmount,
} from '../src/ai/perception/shared/normalize/index.js';
import * as engine from '../src/core/excise/excise-engine.js';
import * as parser from '../src/core/excise/excise-invoice-parser.js';
import * as suppliers from '../src/core/excise/excise-suppliers.service.js';

describe('the excise module uses the shared normalizers', () => {
  it('exports the same functions, not copies', () => {
    expect(parser.parseAmount).toBe(parseAmount);
    expect(parser.cleanLine).toBe(cleanLine);
    expect(engine.normalizePlate).toBe(normalizePlate);
    expect(suppliers.normalizeVat).toBe(normalizeVat);
  });
});

describe('parseAmount', () => {
  it('reads Italian and OCR forms as decimal strings', () => {
    expect(parseAmount('2.283,35')).toBe('2283.35');
    expect(parseAmount('1,4360')).toBe('1.4360');
    expect(parseAmount('344.14')).toBe('344.14');
    expect(parseAmount('1.4360')).toBe('1.4360');
    expect(parseAmount('6.022')).toBe('6022');
    expect(parseAmount('1.234.567,8')).toBe('1234567.8');
    expect(parseAmount('€ 38,82')).toBe('38.82');
  });

  it('keeps the sign, before or after, and drops it on zero', () => {
    expect(parseAmount('-12,50')).toBe('-12.50');
    expect(parseAmount('12,50-')).toBe('-12.50');
    expect(parseAmount('-0,00')).toBe('0.00');
  });

  it('refuses what is not an amount', () => {
    for (const token of [null, undefined, '', 'LT', '1,2,3', '12.34.5', '1.23,4.5', '-']) {
      expect(parseAmount(token)).toBeNull();
    }
  });
});

describe('isoDay', () => {
  it('turns a printed day into YYYY-MM-DD', () => {
    expect(isoDay('31', '7', '2026')).toBe('2026-07-31');
    expect(isoDay('1', '2', '26')).toBe('2026-02-01');
  });

  it('refuses days that do not exist', () => {
    expect(isoDay('31', '2', '2026')).toBeNull();
    expect(isoDay('29', '2', '2025')).toBeNull();
    expect(isoDay('29', '2', '2028')).toBe('2028-02-29');
    expect(isoDay('1', '13', '2026')).toBeNull();
    expect(isoDay('0', '1', '2026')).toBeNull();
    expect(isoDay('1', '1', '226')).toBeNull();
  });
});

describe('normalizePlate', () => {
  it('upper case, without spaces, dots, dashes or underscores', () => {
    expect(normalizePlate(' aa 000.aa ')).toBe('AA000AA');
    expect(normalizePlate('AB-123_CD')).toBe('AB123CD');
    expect(normalizePlate(null)).toBe('');
    expect(normalizePlate(undefined)).toBe('');
  });
});

describe('normalizeVat', () => {
  it('drops the IT in front of an Italian number and the separators', () => {
    expect(normalizeVat(' it 02261650275 ')).toBe('02261650275');
    expect(normalizeVat('IT-012.345.678/90')).toBe('01234567890');
    expect(normalizeVat('de-123.456.789')).toBe('DE123456789');
  });
});

describe('cleanLine', () => {
  it('drops Markdown marks and table pipes, and collapses spaces', () => {
    expect(cleanLine('## **Totale imponibile** | 6.022,06 |')).toBe('Totale imponibile 6.022,06');
    expect(cleanLine('  `GASOLIO`   del 01.07.2026 ¦ 10,00  ')).toBe(
      'GASOLIO del 01.07.2026 10,00',
    );
    expect(cleanLine('__x__')).toBe('x');
  });
});
