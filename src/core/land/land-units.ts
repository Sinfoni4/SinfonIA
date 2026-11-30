/**
 * Fase 3A: areas of land. Stored as whole square metres, so nothing is lost to rounding; people
 * write them in hectares or square metres and always see the unit.
 */

export type AreaUnit = 'ha' | 'm2';

export const AREA_UNITS: readonly AreaUnit[] = ['ha', 'm2'];

/** 100,000 hectares: more than any single parcel or plot. */
export const MAX_AREA_M2 = 1_000_000_000;

export class AreaError extends Error {
  readonly statusCode = 400;
  readonly code = 'AREA_INVALID';
  constructor(message: string) {
    super(message);
    this.name = 'AreaError';
  }
}

/**
 * A number written by a person: digits with at most one decimal separator, comma or dot («1,2345»,
 * «1.2345»). Thousands separators are refused («12.500,5»): a file must not be read wrong.
 */
export function parseDecimal(text: string): number {
  const value = text.trim().replace(/\s/g, '');
  if (!/^\d+([.,]\d+)?$/.test(value)) {
    throw new AreaError(`«${text}» non è un numero`);
  }
  return Number(value.replace(',', '.'));
}

/** Square metres from an amount in a unit; whole, positive and not absurd. */
export function toSquareMetres(amount: number, unit: AreaUnit): number {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AreaError('La superficie deve essere maggiore di zero');
  }
  const m2 = unit === 'ha' ? amount * 10_000 : amount;
  const whole = Math.round(m2);
  if (Math.abs(m2 - whole) > 1e-6 && unit === 'm2') {
    throw new AreaError('In metri quadrati la superficie è un numero intero');
  }
  if (unit === 'ha' && Math.abs(amount * 10_000 - whole) > 1e-6) {
    throw new AreaError('In ettari al massimo 4 decimali (1 m²)');
  }
  if (whole < 1 || whole > MAX_AREA_M2) {
    throw new AreaError('La superficie va da 1 m² a 100.000 ettari');
  }
  return whole;
}

/** «1,2345 ha» from square metres. */
export function formatHectares(m2: number): string {
  return `${(m2 / 10_000).toLocaleString('it-IT', {
    minimumFractionDigits: 4,
    maximumFractionDigits: 4,
  })} ha`;
}
