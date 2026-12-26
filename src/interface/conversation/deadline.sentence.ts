import { parseComplianceCommand } from '../../core/compliance/compliance.commands.js';
import {
  daysUntil,
  formatItalianDate,
  parseIsoDate,
  parseItalianDate,
  todayInRome,
} from '../../core/compliance/compliance.dates.js';

/**
 * A deadline said in plain words («crea una scadenza per il DURC il 31 dicembre»), as people speak
 * it: turned by local rules, never by the AI, into the exact command of the chat, which is shown
 * and confirmed before it is written. Used by the app for the phone (SinfonIA Mobile, M10).
 */
export type SpokenDeadline =
  | { command: string; title: string; day: string; past: boolean }
  /** A deadline is asked for, but its day is missing or not a real one. */
  | { missing: 'day' };

const START =
  /^(?:(?:mi\s+)?(?:nuova|crea(?:mi)?|aggiungi(?:mi)?|registra(?:mi)?|segna(?:mi)?|metti(?:mi)?|inserisci(?:mi)?)\s+(?:(?:una|la)\s+)?(?:nuova\s+)?scadenza|nuova\s+scadenza|ricordami(?:\s+(?:di|che))?)(?!\p{L})[\s,:]*/iu;

const MONTHS = [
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

/** The words before a date that belong to it: «entro il», «scade il», «per il giorno». */
const LEAD =
  "(?:(?:(?:che\\s+)?scade|entro|per|del|in\\s+data)\\s+)?(?:(?:il|l[’'])\\s*)?(?:giorno\\s+)?";
const IN_WORDS = new RegExp(
  `(?<!\\p{L})${LEAD}(\\d{1,2}|primo|1°)\\s+(${MONTHS.join('|')})(?:\\s+(?:del\\s+)?(\\d{4}))?(?![\\p{L}\\d])`,
  'iu',
);
const IN_DIGITS = new RegExp(
  `(?<![\\p{L}\\d/.-])${LEAD}(\\d{1,2})[/.-](\\d{1,2})(?:[/.-](\\d{4}))?(?![\\d/-])`,
  'iu',
);
const RELATIVE = /(?<!\p{L})(?:(?:entro|per)\s+)?(oggi|domani|dopodomani)(?!\p{L})/iu;
const RELATIVE_DAYS: Record<string, number> = { oggi: 0, domani: 1, dopodomani: 2 };

/** The word of the chat command for each kind, by what is said; the first found wins. */
const CATEGORIES: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?<!\p{L})durc(?!\p{L})/iu, 'durc'],
  [/(?<!\p{L})visit[ae]\s+medic(?:a|he)(?!\p{L})/iu, 'visita'],
  [/(?<!\p{L})patentin[oi](?!\p{L})/iu, 'patentino'],
  [/(?<!\p{L})(?:sicurezza|formazione)(?!\p{L})/iu, 'sicurezza'],
  [/(?<!\p{L})(?:bio|biologic[oa])(?!\p{L})/iu, 'bio'],
];

const MAX_TITLE = 200;

function dayOf(
  text: string,
  today: string,
): { day: Date | null; found: string; at: number } | null {
  const relative = RELATIVE.exec(text);
  const words = IN_WORDS.exec(text);
  const digits = words ? null : IN_DIGITS.exec(text);
  const date = words ?? digits;
  if (!date) {
    if (!relative) return null;
    const day = new Date(`${today}T00:00:00.000Z`);
    day.setUTCDate(day.getUTCDate() + RELATIVE_DAYS[relative[1].toLowerCase()]);
    return { day, found: relative[0], at: relative.index };
  }
  const number = /^\d+$/.test(date[1]) ? Number(date[1]) : 1;
  const month = words ? MONTHS.indexOf(date[2].toLowerCase()) + 1 : Number(date[2]);
  const thisYear = Number(today.slice(0, 4));
  const on = (year: number) => parseItalianDate(`${number}/${month}/${year}`);
  let day = on(date[3] ? Number(date[3]) : thisYear);
  // Without a year it is the next time that day comes.
  if (!date[3] && (!day || daysUntil(day, today) < 0)) day = on(thisYear + 1);
  return { day, found: date[0], at: date.index };
}

/** The deadline a sentence asks for, or null when it does not ask for one. */
export function parseSpokenDeadline(input: string, now = new Date()): SpokenDeadline | null {
  const trimmed = input.trim().replace(/[.!]+$/, '');
  const start = START.exec(trimmed);
  if (!start) return null;
  const today = todayInRome(now);
  // Already the exact command: nothing to interpret.
  const exact = parseComplianceCommand(input);
  if (exact?.type === 'CREATE_DEADLINE') {
    const due = parseIsoDate(exact.payload.dueDate)!;
    return {
      command: input.trim(),
      title: exact.payload.title,
      day: formatItalianDate(due),
      past: daysUntil(due, today) < 0,
    };
  }
  const said = trimmed.slice(start[0].length);
  const when = dayOf(said, today);
  // «Ricordami…» without a day may ask for anything else.
  if (!when && /^ricordami/i.test(trimmed)) return null;
  if (!when?.day) return { missing: 'day' };

  const categoryWord = CATEGORIES.find(([pattern]) => pattern.test(said))?.[1] ?? 'altro';
  const rest = `${said.slice(0, when.at)} ${said.slice(when.at + when.found.length)}`
    .replace(/\s+/g, ' ')
    .trim()
    .replace(
      /^(?:(?:per|di|del|della|dello|dei|delle)\s+)?(?:(?:il|lo|la|i|gli|le)\s+|l['’])?/iu,
      '',
    )
    // The command writes the kind before the day: «altro 31/12/2026 …».
    .replace(/^altro\s+(?=\S)/i, '')
    .replace(/^[\s,;:.-]+|[\s,;:.-]+$/g, '')
    // «DURC il 31 dicembre, DURC annuale»: the kind is not said twice.
    .replace(/^(\p{L}+)[\s,]+(?=\1(?!\p{L}))/iu, '');
  const title = (rest ? rest[0].toUpperCase() + rest.slice(1) : 'Scadenza').slice(0, MAX_TITLE);
  const day = formatItalianDate(when.day);
  return {
    command: `nuova scadenza ${categoryWord} ${day} ${title}`,
    title,
    day,
    past: daysUntil(when.day, today) < 0,
  };
}
