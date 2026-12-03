import type { FieldDefinition } from '../../core/modules/module.contract.js';
import type { SectorRecordKind } from '../../modules/sector-records.js';

/** Fase 4E-1 and 4E-2: how the chat reads days, numbers and quantities of the field book. */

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

/** «2,5 l/ha» → 2.5 and l_ha; the unit only when it is one of the kind's. */
export function parseAmount(
  text: string,
  units: readonly string[],
): { value: number | null; unit: string | null } {
  const m = /^\s*(-?[\d.,]+)\s*(.*?)\s*$/.exec(text);
  if (!m) return { value: null, unit: null };
  const value = parseNumber(m[1]);
  const word = m[2].toLowerCase().replace(/\s+/g, '').replace('perettaro', '/ha');
  const unit = word ? (UNIT_WORDS[word] ?? null) : null;
  return { value, unit: unit && units.includes(unit) ? unit : null };
}

/** «oggi», «ieri», «12/03», «12/03/2026», «2026-03-12» → YYYY-MM-DD; null when not a day. */
export function parseDay(text: string, today: string): string | null {
  const t = text.trim().toLowerCase();
  const base = new Date(`${today}T12:00:00Z`);
  if (/^oggi$/.test(t)) return today;
  if (/^ieri$/.test(t)) return new Date(base.getTime() - 86_400_000).toISOString().slice(0, 10);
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
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase('it-IT');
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
