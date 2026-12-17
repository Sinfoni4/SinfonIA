import { quarterBounds } from './excise-rates.js';

/**
 * Fase ART-A5 (ART-32): the dates of the excise refund, pure.
 *
 * - The ADM window of a quarter: the month after it; its last day, when it falls on a Saturday,
 *   Sunday or national holiday, moves to the next working day (3rd quarter 2026: 01/10–02/11/2026,
 *   as in the specification). Kept «da verificare»: ADM confirms every window in its notice.
 * - The terms of the credit used in F24 (code 6740): from the day after the 30 days of the
 *   silence-assent of an E.D.I. sending, until 31 December of the year after the sending. Both
 *   «da verificare» until the office confirms them.
 */

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** A day plus some days, as ISO dates (UTC midnight, no time zone surprises). */
export function shiftDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return iso(d);
}

/** Easter Sunday of a year (anonymous Gregorian algorithm). */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const FIXED_HOLIDAYS = [
  '01-01',
  '01-06',
  '04-25',
  '05-01',
  '06-02',
  '08-15',
  '11-01',
  '12-08',
  '12-25',
  '12-26',
];

/** Saturday, Sunday or a national holiday in Italy (Easter Monday included). */
export function isNonWorkingDay(day: string): boolean {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  if (weekday === 0 || weekday === 6) return true;
  if (FIXED_HOLIDAYS.includes(day.slice(5))) return true;
  return day === shiftDays(easterSunday(Number(day.slice(0, 4))), 1);
}

/** The day itself, or the first working day after it. */
export function workingDayFrom(day: string): string {
  let d = day;
  while (isNonWorkingDay(d)) d = shiftDays(d, 1);
  return d;
}

/** The ADM window of a quarter: from the first day of the month after it to its last (working). */
export function admWindow(quarter: string): { opens: string; closes: string } {
  const opens = shiftDays(quarterBounds(quarter).end, 1);
  const nextMonth = new Date(`${opens}T00:00:00Z`);
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  return { opens, closes: workingDayFrom(shiftDays(iso(nextMonth), -1)) };
}

/** From when the deadline of the window shows in «Scadenze»: the first day of the last month. */
export function windowNoticeFrom(quarter: string): string {
  return `${quarterBounds(quarter).end.slice(0, 7)}-01`;
}

/** The quarter before. */
export function previousQuarter(quarter: string): string {
  const year = Number(quarter.slice(0, 4));
  const q = Number(quarter.slice(6));
  return q === 1 ? `${year - 1}-Q4` : `${year}-Q${q - 1}`;
}

/** The terms of a credit used in F24, from the day of the E.D.I. sending. */
export function creditTerms(sentOn: string): { usableFrom: string; usableUntil: string } {
  return {
    usableFrom: shiftDays(sentOn, 31),
    usableUntil: `${Number(sentOn.slice(0, 4)) + 1}-12-31`,
  };
}

/** From 01/10/2026 the compensation in F24 is asked only through the E.D.I. service. */
export const EDI_ONLY_FROM = '2026-10-01';
