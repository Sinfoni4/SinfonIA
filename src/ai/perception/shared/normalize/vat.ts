/**
 * SPE (ADR-003): VAT numbers as written by people and suppliers. Moved unchanged from the catalog of
 * the fuel suppliers (ART-A1-2a). No check digit here: see company-identifiers for Italian numbers.
 */

/** Upper case, without spaces, dots or dashes; an Italian number may come with «IT» in front. */
export function normalizeVat(raw: string): string {
  const clean = raw.toUpperCase().replace(/[\s.\-_/]/g, '');
  return /^IT\d{11}$/.test(clean) ? clean.slice(2) : clean;
}
