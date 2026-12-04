import { parseIsoDate } from '../compliance/compliance.dates.js';

import { PacRuleError } from './pac-rule-engine.js';

/**
 * Fase 5C (PAC-06): the deadline of a CAP rule. Never a fixed date: a day of the year, in the year
 * of the campaign or the one before or after, so one version serves every campaign it covers. A
 * postponement is a new version of the rule, reviewed and published like any other.
 */

export type RuleDeadline = {
  label: string;
  day: number;
  month: number;
  /** -1: the year before the campaign; 0: its year; 1: the year after. */
  yearShift: number;
};

const MONTH_NAMES = [
  'gennaio',
  'febbraio',
  'marzo',
  'aprile',
  'maggio',
  'giugno',
  'luglio',
  'agosto',
  'settembre',
  'ottobre',
  'novembre',
  'dicembre',
];

/** The last day of a month in every year: 29 February does not exist every year. */
function lastDay(month: number): number {
  if (month === 2) return 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** The deadline sent by a person, checked; null when there is none. */
export function cleanDeadline(
  input:
    | { label?: string | null; day?: number | null; month?: number | null; yearShift?: number }
    | null
    | undefined,
): RuleDeadline | null {
  if (!input) return null;
  const fail = (message: string) => new PacRuleError(message, 400, 'PAC_RULE_INVALID');
  const label = (input.label ?? '').trim().replace(/\s+/g, ' ');
  if (!label)
    throw fail('La scadenza ha bisogno di un nome, per esempio «Presentazione della domanda»');
  if (label.length > 200) throw fail('Nome della scadenza: al massimo 200 caratteri');
  const month = input.month ?? 0;
  const day = input.day ?? 0;
  if (!Number.isInteger(month) || month < 1 || month > 12)
    throw fail('Mese della scadenza non valido');
  if (!Number.isInteger(day) || day < 1 || day > lastDay(month)) {
    throw fail(
      month === 2 && day === 29
        ? 'Il 29 febbraio non c’è tutti gli anni: scegli il 28 febbraio o il 1° marzo'
        : 'Giorno della scadenza non valido',
    );
  }
  const yearShift = input.yearShift ?? 0;
  if (![-1, 0, 1].includes(yearShift)) throw fail('Anno della scadenza non valido');
  return { label, day, month, yearShift };
}

/** The deadline of a version, from its columns. */
export function deadlineOf(v: {
  deadlineLabel: string | null;
  deadlineDay: number | null;
  deadlineMonth: number | null;
  deadlineYearShift: number;
}): RuleDeadline | null {
  if (!v.deadlineLabel || !v.deadlineDay || !v.deadlineMonth) return null;
  return {
    label: v.deadlineLabel,
    day: v.deadlineDay,
    month: v.deadlineMonth,
    yearShift: v.deadlineYearShift,
  };
}

/** The date of the deadline for a campaign year (YYYY-MM-DD). */
export function deadlineIso(d: RuleDeadline, campaignYear: number): string {
  const y = campaignYear + d.yearShift;
  return `${y}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
}

export function deadlineDate(d: RuleDeadline, campaignYear: number): Date {
  return parseIsoDate(deadlineIso(d, campaignYear))!;
}

/** «15 maggio dell’anno della campagna». */
export function describeDeadline(d: RuleDeadline): string {
  const when =
    d.yearShift === 0
      ? 'dell’anno della campagna'
      : d.yearShift < 0
        ? 'dell’anno prima della campagna'
        : 'dell’anno dopo la campagna';
  return `${d.label}: ${d.day === 1 ? '1°' : d.day} ${MONTH_NAMES[d.month - 1]} ${when}`;
}
