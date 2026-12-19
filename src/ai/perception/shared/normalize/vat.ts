/**
 * SPE (ADR-003): VAT numbers as written by people and suppliers. Moved unchanged from the catalog of
 * the fuel suppliers (ART-A1-2a). The check digit of an Italian number moved here from
 * company-identifiers (SPE F2a), which imports it.
 */

/** Upper case, without spaces, dots or dashes; an Italian number may come with «IT» in front. */
export function normalizeVat(raw: string): string {
  const clean = raw.toUpperCase().replace(/[\s.\-_/]/g, '');
  return /^IT\d{11}$/.test(clean) ? clean.slice(2) : clean;
}

/** The check digit of an 11-digit number (partita IVA, or a company's codice fiscale). */
export function elevenDigitCheck(first10: string): number {
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const digit = first10.charCodeAt(i) - 48;
    if (i % 2 === 0) sum += digit;
    else sum += digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
  }
  return (10 - (sum % 10)) % 10;
}

/** 11 digits, not all zero, with the right check digit. */
export function isValidItalianVat(value: string): boolean {
  return (
    /^\d{11}$/.test(value) &&
    !/^0+$/.test(value) &&
    elevenDigitCheck(value.slice(0, 10)) === Number(value[10])
  );
}
