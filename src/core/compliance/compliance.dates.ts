/**
 * Calendar helpers for compliance deadlines. Due dates are calendar days (no time), and "today"
 * is the date in Italy, so a reminder never shifts by one day around midnight UTC.
 */

export const COMPLIANCE_TIME_ZONE = 'Europe/Rome';

/** Reminder thresholds in days before the due date; 0 = due today or already overdue. */
export const REMINDER_THRESHOLDS = [30, 15, 7, 1, 0] as const;

/** Fase 2C-2: the days before a deadline an organization may choose (the day itself always). */
export const REMINDER_DAY_CHOICES = [60, 30, 15, 7, 3, 1] as const;
/** Fase 2C-2: the days after a deadline still open on which a «sollecito» may go out. */
export const OVERDUE_DAY_CHOICES = [1, 3, 7, 15, 30] as const;
/** What an organization gets until it chooses: today's reminders, one «sollecito» after a week. */
export const DEFAULT_REMINDER_DAYS: readonly number[] = [30, 15, 7, 1];
export const DEFAULT_OVERDUE_DAYS: readonly number[] = [7];

/** The chosen days, in the allowed set, each once, from the farthest; unknown values dropped. */
export function cleanDays(days: readonly number[], allowed: readonly number[]): number[] {
  return [...new Set(days)].filter((d) => allowed.includes(d)).sort((a, b) => b - a);
}

const DAY_MS = 86_400_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ITALIAN_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;

const romeDateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: COMPLIANCE_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Today's date in Italy as YYYY-MM-DD. */
export function todayInRome(now = new Date()): string {
  return romeDateFormat.format(now);
}

/** Parses YYYY-MM-DD into a UTC-midnight Date, rejecting impossible dates (e.g. 2026-02-30). */
export function parseIsoDate(value: string): Date | null {
  const match = ISO_DATE.exec(value.trim());
  if (!match) return null;
  return buildDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

/** Parses an Italian date (gg/mm/aaaa, also with "." or "-") into a UTC-midnight Date. */
export function parseItalianDate(value: string): Date | null {
  const match = ITALIAN_DATE.exec(value.trim());
  if (!match) return null;
  return buildDate(Number(match[3]), Number(match[2]), Number(match[1]));
}

function buildDate(year: number, month: number, day: number): Date | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date
    : null;
}

export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function formatItalianDate(date: Date): string {
  const [year, month, day] = toIsoDate(date).split('-');
  return `${day}/${month}/${year}`;
}

/** Whole days from `today` (YYYY-MM-DD) to `dueDate`; negative when overdue. */
export function daysUntil(dueDate: Date, today: string): number {
  return Math.round((dueDate.getTime() - parseIsoDate(today)!.getTime()) / DAY_MS);
}

/**
 * The reminder due for a deadline `daysLeft` away: the tightest threshold not yet passed.
 * A deadline created 5 days before its due date gets only the 7-day reminder, not the 30 and
 * 15 ones as a burst. Returns null when the deadline is still farther than the first chosen day.
 */
export function reminderThresholdFor(
  daysLeft: number,
  days: readonly number[] = DEFAULT_REMINDER_DAYS,
): number | null {
  if (daysLeft <= 0) return 0;
  const candidates = days.filter((t) => t > 0 && daysLeft <= t);
  return candidates.length > 0 ? Math.min(...candidates) : null;
}

/**
 * Fase 2C-2: the «sollecito» due for a deadline `daysLate` days past its date (a negative
 * threshold, -7 = a week late): the latest chosen day reached, so a deadline found late sends one
 * «sollecito», not all the earlier ones. Null before the first chosen day.
 */
export function overdueThresholdFor(daysLate: number, days: readonly number[]): number | null {
  const reached = days.filter((d) => d > 0 && daysLate >= d);
  return reached.length > 0 ? -Math.max(...reached) : null;
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}
