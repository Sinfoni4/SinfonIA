import {
  spokenDay,
  spokenHectares,
  spokenNumber,
  spokenQuantity,
  spokenUnit,
} from '../../ai/perception/shared/normalize/index.js';

import type { FieldDefinition } from '../../core/modules/module.contract.js';
import type { SectorRecordKind } from '../../modules/sector-records.js';

/**
 * Fase 4E-1 and 4E-2: how the chat reads days, numbers and quantities of the field book. SPE F5a:
 * also as people say them («due litri e mezzo all'ettaro», «l'altro ieri»), by fixed rules; what
 * can be understood in two ways is asked.
 */

/** Italian numbers: «2,5», «1.234,5», «12». */
export function parseNumber(text: string): number | null {
  const t = text.trim().replace(/\s/g, '');
  if (!/^-?\d{1,3}(?:\.\d{3})*(?:,\d+)?$|^-?\d+(?:[.,]\d+)?$/.test(t)) return null;
  const normal = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  const n = Number(normal);
  return Number.isFinite(n) ? n : null;
}

/** The words people write for the units of the field book. */
export const UNIT_WORDS: Record<string, string> = {
  kg: 'kg',
  chili: 'kg',
  chilogrammi: 'kg',
  'kg/ha': 'kg_ha',
  'kg/ettaro': 'kg_ha',
  l: 'l',
  lt: 'l',
  litri: 'l',
  'l/ha': 'l_ha',
  'lt/ha': 'l_ha',
  'litri/ha': 'l_ha',
  'l/ettaro': 'l_ha',
  q: 'q',
  quintali: 'q',
  t: 't',
  tonnellate: 't',
  piantine: 'plants',
  'piantine/ha': 'plants_ha',
};

/** A number as the answer to a question: in figures or in letters. */
export function parseSpokenNumber(text: string): number | null {
  return parseNumber(text) ?? spokenNumber(text);
}

/** Hectares: «1,5», «1,5 ha», «un ettaro e mezzo», «5.000 metri quadri». */
export function parseArea(text: string): number | null {
  return parseNumber(text) ?? spokenHectares(text);
}

/** A dose for the water of the sprayer: not a quantity per hectare, nor what was used. */
export const PER_HECTOLITRE = /(?:\/|\b(?:per|a|ad|ogni)\s+|all['’]\s?)(?:hl|ettolitr[oi])\b/i;

/** Quintals and tonnes per hectare, which the field book keeps as kg/ha. */
const KG_PER_HECTARE: Record<string, number> = { q: 100, t: 1000 };

function unitsSaid(
  said: { unit: string; factor: number; perHectare: boolean },
  units: readonly string[],
): { unit: string; factor: number } | null {
  if (!said.perHectare) {
    return units.includes(said.unit) ? { unit: said.unit, factor: said.factor } : null;
  }
  const same = `${said.unit}_ha`;
  if (units.includes(same)) return { unit: same, factor: said.factor };
  const kilos = KG_PER_HECTARE[said.unit];
  return kilos && units.includes('kg_ha') ? { unit: 'kg_ha', factor: kilos } : null;
}

/** The answer to «In che unità?»: only a unit that leaves the number as it was written. */
export function parseUnit(text: string, units: readonly string[]): string | null {
  const said = spokenUnit(text);
  const found = said && unitsSaid(said, units);
  return found && found.factor === 1 ? found.unit : null;
}

/** A number in the words after the quantity: «2 chili e 200 grammi» is not 2. */
const moreNumbers = (rest: string) =>
  rest.split(/[\s/]+/).some((w) => /^\d/.test(w) || spokenNumber(w) !== null);

/**
 * «2,5 l/ha», «due litri e mezzo all'ettaro» → 2.5 and l_ha; «250 grammi» → 0.25 and kg. The unit
 * only when it is one of the kind's; no value when the text says more than one number.
 */
export function parseAmount(
  text: string,
  units: readonly string[],
): { value: number | null; unit: string | null } {
  const said = spokenQuantity(text);
  const known = said && unitsSaid(said, units);
  if (said && known) {
    return { value: Math.round(said.value * known.factor * 1e6) / 1e6, unit: known.unit };
  }
  if (PER_HECTOLITRE.test(text)) return { value: null, unit: null };
  const alone = spokenNumber(text);
  if (alone !== null) return { value: alone, unit: null };
  const m = /^\s*(-?[\d.,]+)\s*(.*?)\s*$/.exec(text);
  if (!m || moreNumbers(m[2])) return { value: null, unit: null };
  const value = parseNumber(m[1]);
  const word = m[2].toLowerCase().replace(/\s+/g, '').replace('perettaro', '/ha');
  const unit = word ? (UNIT_WORDS[word] ?? null) : null;
  return { value, unit: unit && units.includes(unit) ? unit : null };
}

/**
 * «oggi», «ieri», «12/03», «12/03/2026», «2026-03-12», and as said: «stamattina», «l'altro ieri»,
 * «tre giorni fa», «12 marzo» → YYYY-MM-DD; null when not a day, or not one for sure.
 */
export function parseDay(text: string, today: string): string | null {
  const said = spokenDay(text, today);
  if (said) return said;
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/, '');
  const base = new Date(`${today}T12:00:00Z`);
  let y: number, mo: number, d: number;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  const it = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/.exec(t);
  if (iso) [y, mo, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (it) {
    d = Number(it[1]);
    mo = Number(it[2]);
    y = it[3] ? Number(it[3].length === 2 ? `20${it[3]}` : it[3]) : base.getUTCFullYear();
  } else return null;
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

export const italianDay = (iso: string) => iso.split('-').reverse().join('/');
export const hectares = (m2: number) =>
  (m2 / 10_000).toLocaleString('it-IT', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
export const number = (n: number) => n.toLocaleString('it-IT', { maximumFractionDigits: 4 });

export function normal(text: string): string {
  return text
    .trim()
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/[.!]+$/, '')
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase('it-IT');
}

/** «sulla Vigna casa.» → «vigna casa»: the name without what comes before it in a sentence. */
function nameSaid(text: string): string {
  return normal(text).replace(
    /^(?:(?:su|in|a|da|di|per)\s+)?(?:(?:(?:su|ne|a|da|de)l(?:l[aeo])?|sui|sugli|nei|negli|il|lo|la|i|gli|le)\s+|(?:(?:su|ne|a|da|de)ll|l)['’]\s?)?/,
    '',
  );
}

/** The one with this name: written the same, or the same but for what comes before it. */
export function named<T extends { name: string }>(list: readonly T[], text: string): T | null {
  const same = list.filter((x) => normal(x.name) === normal(text));
  if (same.length > 0) return same.length === 1 ? same[0] : null;
  const said = nameSaid(text);
  const close = said ? list.filter((x) => nameSaid(x.name) === said) : [];
  return close.length === 1 ? close[0] : null;
}

/** How many letters to change to go from one to the other. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

const words = (text: string): string[] => nameSaid(text).match(/[\p{L}\p{N}]+/gu) ?? [];

/** Names that look like the one said («vigna cassa»), closest first: to ask, never to choose. */
export function similarNames<T extends { name: string }>(list: readonly T[], text: string): T[] {
  const said = nameSaid(text);
  if (said.length < 3) return [];
  return list
    .map((x) => {
      const name = nameSaid(x.name);
      const [short, long] = [words(text), words(x.name)].sort((a, b) => a.length - b.length);
      const within = short.length > 0 && short.every((w) => long.includes(w));
      const letters = distance(name, said);
      const close = letters <= Math.max(1, Math.floor(Math.min(name.length, said.length) / 4));
      return { x, letters, near: within || close };
    })
    .filter((c) => c.near)
    .sort((a, b) => a.letters - b.letters)
    .slice(0, 5)
    .map((c) => c.x);
}

/** «ho trattato», «abbiamo già dato», «è stata irrigata»; not «2 ha prato». */
const DID =
  /(?<![\p{L}\p{N}])(?:ho|abbiamo|hanno|(?<!\p{N}\s*)ha|è stat[oa]|sono stat[ei])\s+(?:(?:già|appena|anche|poi|solo)\s+)?\p{L}*(?:[aiu]t|tt|rs|ss|st|lt|rt)[oaie](?!\p{L})/iu;
/** The same without the verb «ho»: «ieri trattato vigna alta con Rame 20». */
const DONE =
  /(?<!\p{L})(?:trattato|dato|concimato|fertilizzato|raccolto|seminato|trapiantato|lavorato|arato|irrigato|sparso|distribuito|irrorato)(?!\p{L})/iu;
const DAY_SAID =
  /(?<!\p{L})(?:oggi|ieri|stamattina|stamani|stamane|stasera|(?:lune|marte|mercole|giove|vener)d[iì]|sabato|domenica|giorni fa)(?!\p{L})/iu;
const AMOUNT_SAID =
  /(?<!\p{L})(?:kg|chil[io]|gramm[io]|ett[io]|l|lt|litr[io]|ml|quintal[ei]|q|tonnellat[ae])(?![\p{L}'’])/iu;

/**
 * Whether a text tells what was done rather than answering one question: «ieri ho trattato la vigna
 * alta con rame, due chili per ettaro» is not the name of a plot. By fixed rules: a verb of doing,
 * or a day together with a quantity.
 */
export function looksLikeSentence(text: string): boolean {
  const count = text.match(/[\p{L}\p{N}]+(?:[.,]\p{N}+)?/gu)?.length ?? 0;
  if (count < 4) return false;
  if (DID.test(text)) return true;
  const day = DAY_SAID.test(text);
  const amount = AMOUNT_SAID.test(text);
  return (DONE.test(text) && (day || amount)) || (count >= 5 && day && amount);
}

/** «per ettaro» or «per ettolitro», as said right after a quantity or elsewhere in a sentence. */
const PER_SAID =
  /(?:\s*\/\s*|(?<!\p{L})(?:per|a|ad|ogni)\s+|(?<!\p{L})all['’]\s?)(?:ha|ettaro|hl|ettolitr[oi])(?!\p{L})/iu;
/** What goes on with a quantity: «e mezzo», «e 200 grammi», «e duecento grammi». */
const GOES_ON =
  /^\s+e\s+(?:mezz[oa]|un quarto|tre quarti|[\p{L}\d.,]+\s*(?:g|gr|gramm[io]|ett[io]|ml|kg|chil[io]|litr[io]))(?!\p{L})/iu;
const ABOUT_BEFORE =
  /(?<!\p{L})(?:circa|quasi|più o meno|suppergiù|all['’]incirca|sui|sulle)\s+$/iu;
const ABOUT_AFTER = /^\s*,?\s*(?:circa|più o meno|all['’]incirca)(?!\p{L})/iu;

/**
 * A quantity copied from a sentence without a part of it: «tre etti» of «tre etti per ettaro» would
 * be a total. What the sentence says is put back; null when it is not clear which quantity it is.
 */
export function wholeAmount(piece: string, sentence: string): string | null {
  const text = sentence.replace(/\s+/g, ' ');
  const at = text.toLocaleLowerCase('it-IT').indexOf(piece.toLocaleLowerCase('it-IT'));
  if (at < 0) return piece;
  const before = text.slice(0, at);
  let rest = text.slice(at + piece.length);
  let whole = piece;
  const more = GOES_ON.exec(rest);
  if (more) {
    whole += more[0];
    rest = rest.slice(more[0].length);
  }
  if (ABOUT_BEFORE.test(before) || ABOUT_AFTER.test(rest)) return `circa ${whole}`;
  if (PER_SAID.test(whole)) return whole;
  const next = PER_SAID.exec(rest);
  if (next?.index === 0 || (next && /^\s+$/.test(rest.slice(0, next.index)))) {
    return `${whole} ${next[0].trim()}`;
  }
  const per = next ?? PER_SAID.exec(before);
  if (!per) return whole;
  // «tre etti di rame per ettaro»: of this quantity, when it is the only one.
  const others = new RegExp(AMOUNT_SAID.source, 'iu');
  return others.test(before) || others.test(rest) ? null : `${whole} ${per[0].trim()}`;
}

const NEAR_DAY =
  /(?<!\p{L})(?:l['’]\s?altro\s?ieri|ieri\s+l['’]altro|avant['’]?ieri|altro\s?ieri|stamattina|stamani|stamane|oggi|ieri)(?!\p{L})/giu;
const OTHER_DAY =
  /(?<!\p{L})(?:(?:lune|marte|mercole|giove|vener)d[iì]|sabato|domenica|domani|giorn[oi] fa|settiman[ae]|gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)(?!\p{L})|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}\/\d{1,2}/iu;

/** «oggi», «ieri», «l'altro ieri» in a sentence, when it is the only day it says. */
export function daySaid(sentence: string): string | null {
  const days = sentence.match(NEAR_DAY) ?? [];
  return days.length === 1 && !OTHER_DAY.test(sentence) ? days[0] : null;
}

/** Two product names that share a word may be the same one, written in part. */
export function shareWord(a: string, b: string): boolean {
  const of = (t: string) => words(t).filter((w) => w.length >= 3);
  const second = of(b);
  return of(a).some((w) => second.includes(w));
}

/** Asked first, in this order: where, what grows there, when. */
const FIRST = ['plot', 'crop'];

/**
 * The fields the chat asks, in order: plot, crop, the day, then the others as declared; the unit
 * goes with its quantity, the notes are written in the app.
 */
export function askedFields(kind: SectorRecordKind): FieldDefinition[] {
  const units = new Set(Object.values(kind.units ?? {}));
  const asked = kind.fields.filter((f) => f.key !== 'notes' && !units.has(f.key));
  const rank = (f: FieldDefinition) => {
    const first = FIRST.indexOf(f.key);
    if (first >= 0) return first;
    return f.key === kind.dateField ? FIRST.length : FIRST.length + 1;
  };
  // A stable sort: the other fields keep their order.
  return asked
    .map((f, i) => ({ f, i }))
    .sort((a, b) => rank(a.f) - rank(b.f) || a.i - b.i)
    .map(({ f }) => f);
}

/** A field that only qualifies others (volume measured or estimated), when none of them is set. */
export function idleQualifier(kind: SectorRecordKind, key: string, data: Record<string, unknown>) {
  const qualified = Object.entries(kind.qualifiedBy ?? {})
    .filter(([, q]) => q.field === key)
    .map(([value]) => value);
  return qualified.length > 0 && qualified.every((v) => data[v] === undefined);
}

/** What is wrong with a number for its field, in Italian; null when it is fine. */
export function numberProblem(field: FieldDefinition, value: number): string | null {
  if (field.min !== undefined && value < field.min) return `Il minimo è ${number(field.min)}.`;
  if (field.max !== undefined && value > field.max) return `Il massimo è ${number(field.max)}.`;
  const decimals = field.decimals;
  if (decimals === undefined) return null;
  const scaled = value * 10 ** decimals;
  if (Math.abs(Math.round(scaled) - scaled) > 1e-6) {
    return decimals === 0 ? 'Scrivi un numero intero.' : `Al massimo ${decimals} decimali.`;
  }
  return null;
}
