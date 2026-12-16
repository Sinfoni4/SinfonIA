import { Prisma } from '@prisma/client';

/**
 * Fase ART-A1 (ART-32, rimborso accise sul gasolio commerciale, art. 24-ter D.Lgs. 504/95): the
 * table of the rates of one quarter. It is data, never code: every «informativa» of ADM is a new
 * version, loaded by a person and checked here before it can be used.
 *
 * - The refund per 1,000 litres is always the normal excise rate in force minus the reduced rate of
 *   point 4-bis of Tabella A (403,22 € since 2012): a row that says otherwise is refused.
 * - Each class of product has its own rows; together the rows that touch the quarter cover it day
 *   by day, with no gap and no overlap.
 * - Rows before the quarter are allowed: for private pumps the rate is the one in force when the
 *   fuel reached the pump (date of the e-DAS), even in the previous quarter (quadro A-9 of the 2nd
 *   quarter of 2026). Rows after the quarter are not.
 * - A quadro (A-1, A-2…) has one refund per 1,000 litres in the whole table.
 *
 * Amounts are exact decimals written as strings, never floats.
 */

export type Dec = Prisma.Decimal;
export const Dec = Prisma.Decimal;

/**
 * The classes of product of the «informativa»: diesel (and HVO that does not meet the conditions of
 * art. 3 c. 4 D.Lgs. 43/2025), HVO that meets them, HVO the supplier says nothing about.
 */
export const EXCISE_PRODUCT_CLASSES = ['DIESEL', 'HVO_COMPLIANT', 'HVO_UNKNOWN'] as const;
export type ExciseProductClass = (typeof EXCISE_PRODUCT_CLASSES)[number];

export const PRODUCT_CLASS_LABELS: Record<ExciseProductClass, string> = {
  DIESEL: 'Gasolio o HVO non conforme',
  HVO_COMPLIANT: 'HVO conforme',
  HVO_UNKNOWN: 'HVO senza informazioni dal fornitore',
};

export type ExciseRateRow = {
  productClass: ExciseProductClass;
  /** «A-1», «A-2»… */
  quadro: string;
  /** First and last day, both included (YYYY-MM-DD). */
  from: string;
  to: string;
  normalRatePer1000L: string;
  refundPer1000L: string;
};

export type ExciseRateTable = {
  /** «2026-Q2». */
  quarter: string;
  version: number;
  reducedRatePer1000L: string;
  /** Read on the official «informativa» (true) or known only from other sources (false). */
  verified: boolean;
  source: string;
  rows: ExciseRateRow[];
};

export class ExciseError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly statusCode: number = 400,
  ) {
    super(message);
    this.name = 'ExciseError';
  }
}

// --- dates (ISO strings: they compare as text) ----------------------------------------------------

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === value;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const QUARTER = /^(\d{4})-Q([1-4])$/;

export function isQuarter(value: unknown): value is string {
  return typeof value === 'string' && QUARTER.test(value);
}

/** First and last day of a quarter such as «2026-Q3». */
export function quarterBounds(quarter: string): { start: string; end: string } {
  const m = QUARTER.exec(quarter);
  if (!m) throw new ExciseError(`Trimestre non valido: ${quarter}`, 'QUARTER_INVALID');
  const year = Number(m[1]);
  const q = Number(m[2]);
  const startMonth = (q - 1) * 3 + 1;
  const start = `${year}-${String(startMonth).padStart(2, '0')}-01`;
  const end = addDays(
    q === 4 ? `${year + 1}-01-01` : `${year}-${String(startMonth + 3).padStart(2, '0')}-01`,
    -1,
  );
  return { start, end };
}

/** The quarter a day belongs to. */
export function quarterOf(date: string): string {
  return `${date.slice(0, 4)}-Q${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`;
}

// --- amounts --------------------------------------------------------------------------------------

const AMOUNT = /^\d+(\.\d{1,2})?$/;

/** An amount in euro per 1,000 litres: a string with at most two decimals, never a float. */
export function isRateAmount(value: unknown): value is string {
  return typeof value === 'string' && AMOUNT.test(value);
}

const QUADRO = /^A-(\d+)$/;

export function quadroNumber(quadro: string): number {
  const m = QUADRO.exec(quadro);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

export const compareQuadri = (a: string, b: string): number =>
  quadroNumber(a) - quadroNumber(b) || a.localeCompare(b);

// --- the check -------------------------------------------------------------------------------------

/** What is wrong with a table, in words for the person who loads it; empty when it can be used. */
export function checkRateTable(table: ExciseRateTable): string[] {
  const problems: string[] = [];
  if (!isQuarter(table.quarter)) return [`Trimestre non valido: «${String(table.quarter)}».`];
  if (!isRateAmount(table.reducedRatePer1000L)) {
    return [`Aliquota agevolata non valida: «${String(table.reducedRatePer1000L)}».`];
  }
  if (!Array.isArray(table.rows) || table.rows.length === 0) return ['La tabella non ha righe.'];
  const { start, end } = quarterBounds(table.quarter);
  const reduced = new Dec(table.reducedRatePer1000L);

  const valid: ExciseRateRow[] = [];
  table.rows.forEach((row, i) => {
    const where = `Riga ${i + 1} (${String(row.quadro)})`;
    const before = problems.length;
    if (!EXCISE_PRODUCT_CLASSES.includes(row.productClass)) {
      problems.push(`${where}: classe di prodotto sconosciuta «${String(row.productClass)}».`);
    }
    if (typeof row.quadro !== 'string' || !QUADRO.test(row.quadro)) {
      problems.push(`${where}: il quadro deve essere come «A-1».`);
    }
    if (!isIsoDate(row.from) || !isIsoDate(row.to)) {
      problems.push(`${where}: date non valide.`);
    } else if (row.from > row.to) {
      problems.push(`${where}: la data di inizio è dopo quella di fine.`);
    } else if (row.to > end) {
      problems.push(`${where}: va oltre la fine del trimestre (${end}).`);
    }
    if (!isRateAmount(row.normalRatePer1000L) || !isRateAmount(row.refundPer1000L)) {
      problems.push(`${where}: importi non validi (al massimo due decimali, mai negativi).`);
    } else if (
      !new Dec(row.normalRatePer1000L).minus(reduced).equals(new Dec(row.refundPer1000L))
    ) {
      problems.push(
        `${where}: il rimborso ${row.refundPer1000L} non è l’accisa ${row.normalRatePer1000L} meno l’aliquota agevolata ${table.reducedRatePer1000L}.`,
      );
    }
    if (problems.length === before) valid.push(row);
  });
  if (problems.length > 0) return problems;

  const refundOfQuadro = new Map<string, string>();
  for (const row of valid) {
    const seen = refundOfQuadro.get(row.quadro);
    if (seen === undefined) refundOfQuadro.set(row.quadro, row.refundPer1000L);
    else if (!new Dec(seen).equals(new Dec(row.refundPer1000L))) {
      problems.push(
        `Il quadro ${row.quadro} ha due rimborsi diversi (${seen} e ${row.refundPer1000L}).`,
      );
    }
  }

  if (!valid.some((r) => r.productClass === 'DIESEL')) {
    problems.push('Mancano le righe del gasolio.');
  }
  for (const productClass of EXCISE_PRODUCT_CLASSES) {
    const rows = valid
      .filter((r) => r.productClass === productClass)
      .sort((a, b) => a.from.localeCompare(b.from));
    if (rows.length === 0) continue;
    const label = PRODUCT_CLASS_LABELS[productClass];
    for (let i = 1; i < rows.length; i++) {
      if (rows[i].from <= rows[i - 1].to) {
        problems.push(
          `${label}: i periodi ${rows[i - 1].quadro} e ${rows[i].quadro} si sovrappongono (${rows[i].from}).`,
        );
      }
    }
    // The rows that touch the quarter cover it day by day.
    let day = start;
    for (const row of rows.filter((r) => r.to >= start)) {
      if (row.from > day) {
        problems.push(`${label}: nessuna aliquota dal ${day} al ${addDays(row.from, -1)}.`);
      }
      if (row.to >= day) day = addDays(row.to, 1);
    }
    if (day <= end) problems.push(`${label}: nessuna aliquota dal ${day} al ${end}.`);
  }
  return problems;
}

/** The row of a class in force on a day, or why there is none. */
export function findRate(
  table: ExciseRateTable,
  productClass: ExciseProductClass,
  date: string,
): { row: ExciseRateRow } | { missing: 'NONE' | 'MANY' } {
  const rows = table.rows.filter(
    (r) => r.productClass === productClass && r.from <= date && date <= r.to,
  );
  if (rows.length === 1) return { row: rows[0] };
  return { missing: rows.length === 0 ? 'NONE' : 'MANY' };
}
