import { AMOUNT_SAID } from '../../core/field-book/field-values.js';

import type { FieldDefinition } from '../../core/modules/module.contract.js';
import type { SectorRecordKind } from '../../modules/sector-records.js';

export {
  daySaid,
  hectares,
  italianDay,
  named,
  normal,
  number,
  numberProblem,
  parseAmount,
  parseArea,
  parseDay,
  parseNumber,
  parseSpokenNumber,
  parseUnit,
  PER_HECTOLITRE,
  shareWord,
  similarNames,
  UNIT_WORDS,
  wholeAmount,
} from '../../core/field-book/field-values.js';

/**
 * Fase 4E-1 and 4E-2: how the chat reads days, numbers and quantities of the field book. SPE F5a:
 * also as people say them («due litri e mezzo all'ettaro», «l'altro ieri»), by fixed rules; what
 * can be understood in two ways is asked.
 */

/** «ho trattato», «abbiamo già dato», «è stata irrigata»; not «2 ha prato». */
const DID =
  /(?<![\p{L}\p{N}])(?:ho|abbiamo|hanno|(?<!\p{N}\s*)ha|è stat[oa]|sono stat[ei])\s+(?:(?:già|appena|anche|poi|solo)\s+)?\p{L}*(?:[aiu]t|tt|rs|ss|st|lt|rt)[oaie](?!\p{L})/iu;
/** The same without the verb «ho»: «ieri trattato vigna alta con Rame 20». */
const DONE =
  /(?<!\p{L})(?:trattato|dato|concimato|fertilizzato|raccolto|seminato|trapiantato|lavorato|arato|irrigato|sparso|distribuito|irrorato)(?!\p{L})/iu;
const DAY_SAID =
  /(?<!\p{L})(?:oggi|ieri|stamattina|stamani|stamane|stasera|(?:lune|marte|mercole|giove|vener)d[iì]|sabato|domenica|giorni fa)(?!\p{L})/iu;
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
