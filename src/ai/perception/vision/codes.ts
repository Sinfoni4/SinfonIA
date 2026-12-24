/**
 * SPE F6a: what a barcode, a QR or a DataMatrix says, by fixed rules. An address is a text like any
 * other: SPE never opens it (a label could point the server anywhere).
 */
export type CodeBox = { x: number; y: number; width: number; height: number };

/** A code as the reader found it on the photo. */
export type RawCode = {
  /** EAN13, UPCA, Code128, QRCode, DataMatrix… */
  format: string;
  text: string;
  /** The standard prefix that says how the text is made: `]d2` is a GS1 DataMatrix. */
  symbology: string;
  /** Where it is, as fractions of the photo upright. */
  box: CodeBox;
};

export type Gs1 = {
  gtin: string | null;
  lot: string | null;
  serial: string | null;
  /** ISO dates. */
  expiry: string | null;
  produced: string | null;
};

export type PhotoCode = {
  format: string;
  kind: 'product' | 'gs1' | 'url' | 'text';
  text: string;
  box: CodeBox;
  gs1: Gs1 | null;
};

export const MAX_CODES = 10;
const MAX_TEXT = 300;
const GS = '\u001d';

/** The last digit of a GTIN (EAN-8, UPC, EAN-13, GTIN-14) checks the others. */
export function validGtin(text: string): boolean {
  if (!/^(\d{8}|\d{12,14})$/.test(text)) return false;
  const digits = [...text].map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((s, d, i) => s + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

/** Length of the values that need no separator after them, by the first two digits (GS1). */
const FIXED: Record<string, number> = {
  '00': 18,
  '01': 14,
  '02': 14,
  '11': 6,
  '12': 6,
  '13': 6,
  '15': 6,
  '16': 6,
  '17': 6,
  '20': 2,
};

/** The identifiers with a value of free length, up to a separator, and how long they are written. */
function identifierLength(text: string): number | null {
  const two = text.slice(0, 2);
  if (['10', '21', '22', '30', '37'].includes(two) || /^9\d/.test(two)) return 2;
  if (/^(23|24|25|40|42|43)/.test(two)) return two === '43' ? 4 : 3;
  if (/^[78]\d/.test(two)) return 4;
  return null;
}

/** YYMMDD; day 00 is the end of the month. The century as GS1 says: within 50 years from now. */
function gs1Date(value: string, now: Date): string | null {
  const [yy, month, day] = [0, 2, 4].map((i) => Number(value.slice(i, i + 2)));
  const thisYear = now.getUTCFullYear();
  let year = Math.floor(thisYear / 100) * 100 + yy;
  if (year - thisYear >= 51) year -= 100;
  else if (year - thisYear <= -50) year += 100;
  if (month < 1 || month > 12) return null;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > last) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day || last).padStart(2, '0')}`;
}

/** The fields of a GS1 code; null when any part is not understood: never half a reading. */
export function parseGs1(text: string, now = new Date()): Gs1 | null {
  const found = new Map<string, string>();
  let rest = text.startsWith(GS) ? text.slice(1) : text;
  while (rest) {
    const two = rest.slice(0, 2);
    let key: string;
    let value: string;
    const fixed = FIXED[two] ?? null;
    if (fixed !== null || /^(31|32|33|34|35|36|41)/.test(two)) {
      // Measures (31nn–36nn: six digits) and places (41n: thirteen) are fixed too.
      const keyLength = fixed !== null ? 2 : two === '41' ? 3 : 4;
      const length = fixed ?? (two === '41' ? 13 : 6);
      key = rest.slice(0, keyLength);
      value = rest.slice(keyLength, keyLength + length);
      if (value.length !== length || !/^\d+$/.test(value)) return null;
      rest = rest.slice(keyLength + length);
      if (rest.startsWith(GS)) rest = rest.slice(1);
    } else {
      const keyLength = identifierLength(rest);
      if (keyLength === null) return null;
      key = rest.slice(0, keyLength);
      const end = rest.indexOf(GS);
      value = end < 0 ? rest.slice(keyLength) : rest.slice(keyLength, end);
      rest = end < 0 ? '' : rest.slice(end + 1);
      if (!value || !/^\d+$/.test(key)) return null;
    }
    if (found.has(key) && found.get(key) !== value) return null;
    found.set(key, value);
  }
  if (found.size === 0) return null;
  // Lots and serial numbers have at most twenty characters: more means a separator was lost.
  if ([found.get('10'), found.get('21')].some((v) => v !== undefined && v.length > 20)) return null;
  const gtin = found.get('01') ?? null;
  if (gtin !== null && !validGtin(gtin)) return null;
  const date = (key: string) => {
    const value = found.get(key);
    return value === undefined ? null : gs1Date(value, now);
  };
  return {
    gtin,
    lot: found.get('10') ?? null,
    serial: found.get('21') ?? null,
    expiry: date('17'),
    produced: date('11'),
  };
}

const GS1_SYMBOLOGIES = new Set([']C1', ']e0', ']d2', ']Q3', ']J1']);
const PRODUCT_FORMATS = /^(EAN|UPC)/i;

export function photoCode(raw: RawCode, now = new Date()): PhotoCode {
  const gs1 = GS1_SYMBOLOGIES.has(raw.symbology) ? parseGs1(raw.text, now) : null;
  const text = raw.text.slice(0, MAX_TEXT);
  const kind = gs1
    ? 'gs1'
    : PRODUCT_FORMATS.test(raw.format) && validGtin(text)
      ? 'product'
      : /^(https?:\/\/|www\.)/i.test(text)
        ? 'url'
        : 'text';
  return { format: raw.format, kind, text, box: raw.box, gs1 };
}
