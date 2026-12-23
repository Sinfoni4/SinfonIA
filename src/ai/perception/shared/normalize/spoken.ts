/**
 * SPE F5a (ADR-003): Italian as people say it, turned into numbers, quantities, areas and days by
 * fixed rules, without a model. What can be understood in two ways, or only roughly («circa due»,
 * «lunedì», «otto giorni fa»), gives null: the caller asks, nothing is guessed.
 */

import { isoDay } from './date.js';

const UNITS = [
  'zero',
  'uno',
  'due',
  'tre',
  'quattro',
  'cinque',
  'sei',
  'sette',
  'otto',
  'nove',
  'dieci',
  'undici',
  'dodici',
  'tredici',
  'quattordici',
  'quindici',
  'sedici',
  'diciassette',
  'diciotto',
  'diciannove',
];
const TENS = [
  'venti',
  'trenta',
  'quaranta',
  'cinquanta',
  'sessanta',
  'settanta',
  'ottanta',
  'novanta',
];

/** Every number word from 0 to 999: «ventuno», «centottanta» and «centoottanta»… */
const WORDS = (() => {
  const words = new Map<string, number>(UNITS.map((w, i) => [w, i]));
  words.set('un', 1).set('una', 1);
  TENS.forEach((ten, i) => {
    const base = (i + 2) * 10;
    words.set(ten, base);
    for (let u = 1; u <= 9; u++) {
      const stem = u === 1 || u === 8 ? ten.slice(0, -1) : ten;
      words.set(stem + UNITS[u], base + u);
      if (u === 1) words.set(`${stem}un`, base + 1);
    }
  });
  const below = [...words].filter(([w, n]) => n > 0 && w !== 'una');
  for (let h = 1; h <= 9; h++) {
    const hundred = `${h === 1 ? '' : UNITS[h]}cento`;
    words.set(hundred, h * 100);
    for (const [w, n] of below) {
      words.set(hundred + w, h * 100 + n);
      if (/^[ou]/.test(w)) words.set(hundred.slice(0, -1) + w, h * 100 + n);
    }
  }
  return words;
})();

/** Lower case, no accents, plain apostrophes, single spaces, no punctuation at the end. */
function plain(text: string): string {
  return text
    .toLocaleLowerCase('it-IT')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’`´]/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/[\s.!?;,]+$/, '')
    .trim();
}

/** A whole number in letters, up to 999.999. */
function wordsToInteger(text: string): number | null {
  // «mille duecento», «cento venti»: the parts of one number, written apart.
  const t = text.replace(/(mille|mila|cento) (?=\p{L})/gu, '$1');
  const thousands = /^(?:mille|(\p{L}+?)mila)(\p{L}*)$/u.exec(t);
  if (!thousands) return WORDS.get(t) ?? null;
  const many = thousands[1] ? WORDS.get(thousands[1]) : 1;
  const rest = thousands[2] ? WORDS.get(thousands[2]) : 0;
  if (many === undefined || many === 0 || rest === undefined) return null;
  return many * 1000 + rest;
}

/** «2,5», «1.234,5», «12», or a whole number in letters. */
function simpleNumber(t: string): number | null {
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$|^\d+(?:,\d+)?$/.test(t)) {
    return Number(t.replace(/\./g, '').replace(',', '.'));
  }
  if (/^\d+\.\d+$/.test(t)) return Number(t);
  return wordsToInteger(t);
}

const FRACTIONS: Record<string, number> = {
  mezzo: 0.5,
  mezza: 0.5,
  'un quarto': 0.25,
  'tre quarti': 0.75,
};
const FRACTION = '(mezzo|mezza|un quarto|tre quarti)';

/** Without the noise of the binary fractions (0.1 + 0.2). */
const exact = (n: number) => Math.round(n * 1e6) / 1e6;

function numberOf(t: string): number | null {
  if (t in FRACTIONS) return FRACTIONS[t];
  const half = new RegExp(`^(.+) e ${FRACTION}$`).exec(t);
  if (half) {
    const whole = simpleNumber(half[1]);
    return whole === null || !Number.isInteger(whole) ? null : whole + FRACTIONS[half[2]];
  }
  const comma = /^(.+) virgola (.+)$/.exec(t);
  if (comma) {
    const whole = simpleNumber(comma[1]);
    if (whole === null || !Number.isInteger(whole)) return null;
    // «due virgola zero cinque» is 2,05: the digits one after the other.
    let decimals = '';
    for (const part of comma[2].split(' ')) {
      const n = /^\d+$/.test(part) ? part : wordsToInteger(part)?.toString();
      if (n === undefined) return null;
      decimals += n;
    }
    return Number(`${whole}.${decimals}`);
  }
  return simpleNumber(t);
}

/** «due e mezzo», «due virgola cinque», «milleduecento», «2,5»; null when it is not a number. */
export function spokenNumber(text: string): number | null {
  return numberOf(plain(text));
}

export type SpokenUnit = {
  /** kg, l, q (quintals), t (tonnes), plants. */
  unit: 'kg' | 'l' | 'q' | 't' | 'plants';
  /** What one of the unit said is worth in `unit`: a gram is 0.001 kg. */
  factor: number;
  perHectare: boolean;
};

const MEASURES: Array<[RegExp, SpokenUnit['unit'], number]> = [
  [/^(?:l|lt|litr[oi])$/, 'l', 1],
  [/^(?:ml|cc|millilitr[oi])$/, 'l', 0.001],
  [/^(?:kg|chil[oi]|chilogramm[oi])$/, 'kg', 1],
  [/^(?:g|gr|gramm[oi])$/, 'kg', 0.001],
  [/^(?:hg|ett[oi])$/, 'kg', 0.1],
  [/^(?:q|quintal[ei])$/, 'q', 1],
  [/^(?:t|tonnellat[ae])$/, 't', 1],
  [/^piantin[ae]$/, 'plants', 1],
];

const PER_HECTARE = /\s*(?:\/\s*|(?:per|ad?|ogni)\s+|all'|l')(?:ha|ettaro)$/;

function unitOf(t: string): SpokenUnit | null {
  const word = t.replace(PER_HECTARE, '').trim();
  const found = MEASURES.find(([re]) => re.test(word));
  return found ? { unit: found[1], factor: found[2], perHectare: PER_HECTARE.test(t) } : null;
}

/** «litri all'ettaro», «kg/ha», «grammi»; null for any other unit (per hectolitre, per plant…). */
export function spokenUnit(text: string): SpokenUnit | null {
  return unitOf(plain(text));
}

/** «due litri e mezzo all'ettaro», «mezzo chilo», «250 grammi per ettaro». */
export function spokenQuantity(text: string): (SpokenUnit & { value: number }) | null {
  const whole = plain(text);
  const per = PER_HECTARE.exec(whole)?.[0] ?? '';
  let t = per ? whole.slice(0, -per.length) : whole;
  // «due litri e mezzo»: the fraction said after the unit goes back to the number.
  const after = new RegExp(`^(.+) (\\p{L}+) e ${FRACTION}$`, 'u').exec(t);
  if (after && unitOf(after[2])) t = `${after[1]} e ${after[3]} ${after[2]}`;
  const m = /^(.*?[\d\p{L}])\s*(?<=\d|\s)(\p{L}+)$/u.exec(t);
  if (!m) return null;
  const unit = unitOf(m[2]);
  // «tre quarti di litro», «un quarto di litro».
  const value = numberOf(m[1].replace(/(quart[oi]) di$/, '$1'));
  if (!unit || value === null) return null;
  return { ...unit, perHectare: per !== '', value: exact(value) };
}

/** An area in hectares: «un ettaro e mezzo», «mezzo ettaro», «5.000 metri quadri», «1,5 ha». */
export function spokenHectares(text: string): number | null {
  const t = plain(text);
  const after = new RegExp(`^(.+) ettar[oi] e ${FRACTION}$`).exec(t);
  if (after) return numberOf(`${after[1]} e ${after[2]}`);
  const m = /^(.+?)\s*(ha|ettar[oi]|mq|m2|m²|metr[oi] quadr(?:[oi]|at[oi]))$/.exec(t);
  if (!m) return numberOf(t);
  const value = numberOf(m[1]);
  if (value === null) return null;
  return /^(?:ha|ettar)/.test(m[2]) ? value : exact(value / 10_000);
}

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
const WEEKDAYS = ['domenica', 'lunedi', 'martedi', 'mercoledi', 'giovedi', 'venerdi', 'sabato'];

const TODAY =
  /^(?:oggi(?: (?:pomeriggio|mattina|sera))?|stamattina|stamane|stamani|stasera|quest(?:a mattina|o pomeriggio|a sera))$/;
const YESTERDAY = /^ieri(?: (?:mattina|pomeriggio|sera))?$/;
const TWO_DAYS_AGO =
  /^(?:(?:l'\s?)?altro ?ieri|ieri l'altro|avant'?ieri)(?: (?:mattina|pomeriggio|sera))?$/;

function before(today: string, days: number): string {
  return new Date(Date.parse(`${today}T12:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * A day said in Italian, to YYYY-MM-DD, relative to `today` (the day of the message in Rome):
 * «stamattina», «l'altro ieri», «tre giorni fa», «12 marzo», «sabato primo marzo 2026». Without
 * the year it is the year of `today`. A day of the week alone is asked («lunedì»: which one?), and
 * so are «otto giorni fa» and «quindici giorni fa», which also mean one and two weeks.
 */
export function spokenDay(text: string, today: string): string | null {
  const t = plain(text);
  if (TODAY.test(t)) return today;
  if (YESTERDAY.test(t)) return before(today, 1);
  if (TWO_DAYS_AGO.test(t)) return before(today, 2);

  const ago = /^(.+) giorn[oi] fa$/.exec(t);
  if (ago) {
    const days = simpleNumber(ago[1]);
    if (days === null || !Number.isInteger(days) || days < 1 || days > 60) return null;
    return days === 8 || days === 15 ? null : before(today, days);
  }

  const m = new RegExp(
    `^(?:il )?(?:(${WEEKDAYS.join('|')}) )?(?:il |l')?(\\d{1,2}|1°|\\p{L}+) (?:di )?(${MONTHS.join('|')})(?: (?:del )?(.+))?$`,
    'u',
  ).exec(t);
  if (!m) return null;
  const day = m[2] === 'primo' || m[2] === '1°' ? 1 : simpleNumber(m[2]);
  const year = m[4] === undefined ? Number(today.slice(0, 4)) : simpleNumber(m[4]);
  if (day === null || year === null || year < 2000 || year > 2099) return null;
  const iso = isoDay(String(day), String(MONTHS.indexOf(m[3]) + 1), String(year));
  // «lunedì 12 marzo» when the 12th is a Thursday: one of the two is wrong.
  if (iso && m[1] && new Date(`${iso}T12:00:00Z`).getUTCDay() !== WEEKDAYS.indexOf(m[1])) {
    return null;
  }
  return iso;
}
