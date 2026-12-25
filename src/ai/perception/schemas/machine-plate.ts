import { ask, check, EVIDENCE_MAX, lineOf } from '../drafts/build.js';

import type {
  DocumentText,
  ExtractContext,
  Extraction,
  FieldResult,
  LabelCopy,
  SchemaDefinition,
} from './registry.js';
import type {
  CheckResult,
  Clarification,
  Conflict,
  Evidence,
  FIELD_SOURCES,
} from '../drafts/contracts.js';

/**
 * SPE F6c: the plate of a machine (`common.machine_plate.v1`), from one or more photos of it:
 * manufacturer, model, serial number and year, by the words printed next to them (Italian,
 * English, German, French).
 *
 * - The serial number is never corrected by guess. Where a 0 may be an O, or a 1 an I, it stays
 *   empty and the person is asked, unless a code on the plate says it exactly.
 * - The number of the engine, of the approval or of the inspection body is not the serial number.
 * - The photos are read together: the same value is confirmed, two values are a question.
 * - Nothing here knows the machines of a company: that is of the modules (ADR-002).
 */

type Field = 'manufacturer' | 'model' | 'serialNumber' | 'year';
type Read = {
  value: string;
  /** What it may be when a character is in doubt; the value alone when it is not. */
  options: string[];
  source: (typeof FIELD_SOURCES)[number];
  confidence: number;
  evidence: Evidence[];
};

/** What the model may copy when no rule finds it: often a logo or a line without a label. */
export const PLATE_COPY: LabelCopy = {
  fields: [
    { key: 'manufacturer', label: 'Costruttore della macchina', type: 'text' },
    { key: 'model', label: 'Modello della macchina', type: 'text' },
  ],
  what: 'il testo letto con OCR dalla targhetta di una macchina',
  rule: 'Il costruttore non è chi importa, vende o ripara. Il modello non è quello del motore.',
};
const MIN_CONFIDENCE = 0.7;

// --- the words of a plate ------------------------------------------------------------------------

const N = '(?:n(?:um(?:ero|mer)?|umber|ro|r|o)?\\s?[.°º]?)';
/** The first that matches at a place wins: what is not of the machine comes first. */
const LABELS: Array<[Field | 'vin' | 'kind' | 'other', string]> = [
  ['other', `${N}\\s*(?:di\\s+)?(?:serie\\s+|matricola\\s+)?(?:del\\s+)?motore`],
  ['other', '(?:matricola|modello|tipo|anno)\\s+(?:del\\s+)?motore'],
  ['other', '(?:engine|motor)\\s*-?\\s*(?:serial|model|type|typ|number|no|nr)[.°]?'],
  ['other', 'matricola\\s+(?:inail|ispesl|enpi|asl)'],
  ['other', `(?:${N}\\s*(?:di\\s+)?)?(?:omologazione|homologation|approval)(?:\\s+${N})?`],
  ['other', '(?:importat|distribuit|vendut)[oa]\\s+da|importatore|distributore|rivenditore'],
  ['other', 'imported\\s+by|distributed\\s+by|importer|distributor|dealer|cliente|targa'],
  ['other', 'massa|peso|weight|gewicht|poids|potenza|power|leistung|puissance|motore|engine'],
  ['other', 'pressione|pressure|portata|capacit[àa]|volume|tensione|voltage|frequenza|carico'],
  ['other', 'codice|cod\\.|code|part\\s+n(?:o|umber)|norma|direttiva'],
  ['vin', `(?:${N}\\s*(?:di\\s+)?)?(?:telaio|chassis|fahrgestell)(?:\\s*-?\\s*${N})?`],
  ['vin', `(?:v\\.?i\\.?n\\.?|p\\.?i\\.?n\\.?|product\\s+identification\\s+number)(?:\\s+${N})?`],
  ['serialNumber', `(?:${N}\\s*(?:di\\s+)?)?matr(?:icola|\\.)(?:\\s+${N})?`],
  ['serialNumber', `${N}\\s*(?:di\\s+|de\\s+)?s[ée]rie|serie\\s+${N}`],
  ['serialNumber', `serial(?:\\s*${N})?|s\\s?/\\s?n[.°]?|sn`],
  ['serialNumber', `(?:serien|fabrik|maschinen|masch\\.)\\s?-?\\s?${N}`],
  ['year', 'anno(?:\\s+(?:di\\s+)?(?:costruzione|fabbricazione|produzione|fabbr\\.|costr\\.))?'],
  ['year', 'year(?:\\s+of\\s+(?:construction|manufacture|production))?|baujahr'],
  ['year', 'ann[ée]e(?:\\s+de\\s+(?:construction|fabrication))?'],
  ['manufacturer', '(?:ditta\\s+|casa\\s+)?costruttrice|costruttore|fabbricante|produttore'],
  ['manufacturer', 'manufacturer|manufactured\\s+by|hersteller|constructeur|fabricant|marca'],
  ['model', 'modello|modell|model|mod[èe]le|mod\\.'],
  ['kind', 'tipo|type|typ'],
];
const LABEL = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${LABELS.map(([, re], i) => `(?<l${i}>${re})`).join('|')})(?![\\p{L}\\p{N}])`,
  'giu',
);

type Part = { field: (typeof LABELS)[number][0]; text: string };
type Line = { evidence: Evidence; text: string; parts: Part[] };

const bare = (text: string) => text.replace(/^[\s.:°º=#/,;-]+/, '').replace(/[\s:=#/,;-]+$/, '');

/** The labels of a line, each with what follows it up to the next one. */
function partsOf(text: string): Part[] {
  const found = [...text.matchAll(LABEL)];
  const parts = found.map((m, i): Part => {
    const index = Object.entries(m.groups!)
      .find(([, v]) => v !== undefined)![0]
      .slice(1);
    const end = found[i + 1]?.index ?? text.length;
    return { field: LABELS[Number(index)][0], text: bare(text.slice(m.index + m[0].length, end)) };
  });
  // «Matricola / Serial no.»: the same label twice, the value after the second.
  return parts.filter((p, i) => p.text !== '' || parts[i + 1]?.field !== p.field);
}

function linesOf(doc: DocumentText): Line[] {
  return doc.pages.flatMap((page, p) =>
    page.split(/\r?\n/).flatMap((raw, l) => {
      // The cells of a table keep their distance; its ruler («|---|---|») is no line.
      const text = raw
        .replace(/\*\*|__|`/g, '')
        .replace(/^\s*#+\s*/, '')
        .replace(/\s*[|¦]\s*/g, '\t')
        .trim();
      if (!/[\p{L}\p{N}]/u.test(text)) return [];
      const evidence = {
        mediaId: doc.mediaId,
        page: p + 1,
        line: l + 1,
        text: raw.trim().slice(0, EVIDENCE_MAX),
      };
      return [{ evidence, text, parts: partsOf(text) }];
    }),
  );
}

/** Whether a line has labels and no value: a header, whose values are on the next line. */
const onlyLabels = (line: Line | undefined) =>
  line !== undefined &&
  line.parts.length > 0 &&
  line.parts.every((p) => p.text === '') &&
  bare(line.text.slice(0, line.text.search(LABEL))) === '';

/** Each label with its value, on the same line or, under a header, on the next. */
function labelled(lines: Line[]): Array<Part & { evidence: Evidence[] }> {
  return lines.flatMap((line, i) => {
    if (!onlyLabels(line)) {
      return line.parts
        .filter((p) => p.text !== '')
        .map((p) => ({ ...p, evidence: [line.evidence] }));
    }
    const next = lines[i + 1];
    // Labels one under the other and then the values: which is whose is not known.
    if (!next || next.parts.length > 0 || onlyLabels(lines[i - 1])) return [];
    if (next.evidence.page !== line.evidence.page) return [];
    const cells = [[next.text], next.text.split(/\t|\s{2,}/), next.text.split(/\s+/)].find(
      (c) => c.length === line.parts.length,
    );
    if (!cells) return [];
    return line.parts.map((p, c) => ({
      field: p.field,
      text: bare(cells[c]),
      evidence: [line.evidence, next.evidence],
    }));
  });
}

// --- the serial number ---------------------------------------------------------------------------

const TWIN: Record<string, string> = { '0': 'O', O: '0', '1': 'I', I: '1' };
const compact = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '').toUpperCase();
/** The same for two readings that differ only where a character may be another. */
const shape = (text: string) => compact(text).replace(/O/g, '0').replace(/[IL]/g, '1');

/**
 * What a serial number may be, first as it was read. A run of 0, 1, O and I is in doubt when it
 * mixes digits and letters, touches the other kind («AB001», «12O») or is a group of letters
 * alone («TX-IO»); a 0 among digits is not. The options are the likely ones, not all.
 */
export function serialOptions(serial: string): string[] {
  const kind = (c: string | undefined) =>
    c === undefined ? null : /\d/.test(c) ? 'digit' : /\p{L}/u.test(c) ? 'letter' : null;
  const doubts = [...serial.matchAll(/[01OI]+/g)].flatMap(({ 0: run, index }) => {
    const near = [kind(serial[index - 1]), kind(serial[index + run.length])].filter(Boolean);
    const kinds = new Set([...[...run].map(kind), ...near]);
    const alone = near.length === 0 && /^[OI]+$/.test(run);
    return kinds.size > 1 || alone ? [...run].map((_, i) => index + i) : [];
  });
  const swap = (places: number[]) =>
    [...serial].map((c, i) => (places.includes(i) ? TWIN[c] : c)).join('');
  return [...new Set([serial, ...doubts.map((i) => swap([i])), swap(doubts)])].slice(0, 5);
}

/** The serial number after its label, and what else it may be; null when there is none. */
function serialIn(text: string, vin: boolean): Pick<Read, 'value' | 'options'> | null {
  const tokens: string[] = [];
  for (const token of text.split('\t')[0].split(/\s+/)) {
    if (!/^[A-Z0-9][A-Z0-9./-]*$/i.test(token)) break;
    // A small «l» is how a 1 or an I is often read.
    tokens.push(token.replace(/[.,/-]+$/, '').replace(/l/g, /[a-km-z]/.test(token) ? 'l' : 'I'));
  }
  while (tokens.length && !/\d/.test(tokens.at(-1)!)) tokens.pop();
  const first = tokens.findIndex((t) => /\d/.test(t));
  // «AB 12345» is one number; «vedi telaio 12» is not a number at all.
  if (first < 0 || first > 1 || (first === 1 && tokens[0].length > 4)) return null;
  const value = tokens.join(' ').toUpperCase();
  const length = compact(value).length;
  if (length < 3 || length > 30) return null;
  if (vin && length === 17) {
    // The standards of these numbers (ISO 3779 and 10261) exclude the letters I and O.
    const sure = compact(value).replace(/O/g, '0').replace(/I/g, '1');
    return { value: sure, options: [sure] };
  }
  if (tokens.length - first > 1) {
    // Two groups of digits: one number with a space, or a number and something else.
    return {
      value,
      options: [
        value,
        tokens
          .slice(0, first + 1)
          .join(' ')
          .toUpperCase(),
      ],
    };
  }
  return { value, options: serialOptions(value) };
}

/** What a code says exactly settles what was read by eye. */
function withCodes(reads: Read[], docs: readonly DocumentText[]): Read[] {
  const coded = docs.flatMap((doc) =>
    (doc.codes ?? []).flatMap((code) => {
      const value = code.gs1 ? code.gs1.serial : code.kind === 'text' ? code.text.trim() : null;
      if (!value) return [];
      const evidence = [{ mediaId: doc.mediaId, box: code.box, text: code.text }];
      const read: Read = {
        value: value.toUpperCase(),
        options: [value.toUpperCase()],
        source: 'barcode',
        confidence: 1,
        evidence,
      };
      return [{ read, sure: code.gs1 !== null }];
    }),
  );
  const settled = reads.map((read) => {
    const same = coded.find((c) => shape(c.read.value) === shape(read.value));
    return same ? { ...same.read, evidence: [...same.read.evidence, ...read.evidence] } : read;
  });
  // A code that does not say what it is may be the one of a part: alone it is not enough.
  const own = coded.filter(
    (c) => c.sure && !settled.some((r) => shape(r.value) === shape(c.read.value)),
  );
  return [...own.map((c) => c.read), ...settled];
}

// --- the other fields ----------------------------------------------------------------------------

const COMPANY =
  /^(.*?\p{L}.*?[\s,]+(?:s\.?\s?p\.?\s?a|s\.?\s?r\.?\s?l|s\.?\s?n\.?\s?c|s\.?\s?a\.?\s?s|gmbh|ltd|inc|b\.v|a\/s)(?![\p{L}\p{N}])\.?)/iu;
const YEAR = /^(?:(?:0?[1-9]|1[0-2])\s?[/.-]\s?)?((?:19|20)\d{2})(?![\d/.-]*\d)/;
const FIRST_YEAR = 1950;

const clean = (text: string, max: number) => text.replace(/\s+/g, ' ').trim().slice(0, max).trim();

function valueOf(
  part: Part,
  lastYear: number,
): (Pick<Read, 'value' | 'options'> & { field: Field }) | null {
  const one = (field: Field, value: string | null | undefined) =>
    value && /[\p{L}\p{N}]/u.test(value) ? { field, value, options: [value] } : null;
  const cell = part.text.split('\t')[0];
  switch (part.field) {
    case 'serialNumber':
    case 'vin': {
      const serial = serialIn(part.text, part.field === 'vin');
      return serial && { field: 'serialNumber', ...serial };
    }
    case 'year': {
      const year = YEAR.exec(cell)?.[1];
      return year && Number(year) >= FIRST_YEAR && Number(year) <= lastYear
        ? one('year', year)
        : null;
    }
    case 'manufacturer':
      return one(
        'manufacturer',
        clean(COMPANY.exec(cell)?.[1] ?? cell.split(/,|\s[-–]\s/)[0], 120),
      );
    case 'model':
      return one('model', clean(cell, 60));
    default:
      return null;
  }
}

const empty = (evidence: Evidence[] = []): FieldResult => ({
  value: null,
  confidence: null,
  source: 'ocr_rule',
  evidence,
});

const QUESTIONS: Record<Field, string> = {
  manufacturer: 'Leggo costruttori diversi: qual è quello della macchina?',
  model: 'Leggo modelli diversi: qual è quello della macchina?',
  serialNumber: 'Leggo matricole diverse: qual è quella della macchina?',
  year: 'Leggo anni di costruzione diversi: qual è quello giusto?',
};
const DOUBT =
  'La matricola non è certa (0 oppure O, 1 oppure I, o uno spazio): com’è scritta sulla targhetta? Se non è tra queste, scrivila';

export function extractMachinePlate(
  docs: readonly DocumentText[],
  schema: SchemaDefinition,
  context: ExtractContext,
): Extraction[] {
  const lastYear = (context.capturedAt ?? new Date()).getUTCFullYear() + 1;
  const reads: Record<Field, Read[]> = { manufacturer: [], model: [], serialNumber: [], year: [] };
  const kinds: Read[] = [];
  const companies: Read[] = [];
  const copied: Record<'manufacturer' | 'model', Read[]> = { manufacturer: [], model: [] };

  for (const doc of docs) {
    const source = doc.readBy === 'text' ? ('layout_rule' as const) : ('ocr_rule' as const);
    const lines = linesOf(doc);
    for (const part of labelled(lines)) {
      const found = valueOf(part, lastYear);
      if (found) {
        const { field, value } = found;
        // In a text that is no photo every character is certain.
        const options = source === 'layout_rule' ? [value] : found.options;
        reads[field].push({ value, options, source, confidence: 1, evidence: part.evidence });
      } else if (part.field === 'kind' && /\d/.test(part.text)) {
        // «Tipo: TX 200» is a model; «Tipo: irroratrice» is not.
        const value = clean(part.text.split('\t')[0], 60);
        kinds.push({ value, options: [value], source, confidence: 1, evidence: part.evidence });
      }
    }
    for (const line of lines) {
      const name = line.parts.length === 0 ? COMPANY.exec(line.text.split('\t')[0])?.[1] : null;
      if (!name) continue;
      const value = clean(name, 120);
      companies.push({
        value,
        options: [value],
        source,
        confidence: 1,
        evidence: [line.evidence],
      });
    }
    for (const v of doc.copied?.from === 'label' ? doc.copied.values : []) {
      if (v.confidence < MIN_CONFIDENCE) continue;
      if (v.field !== 'manufacturer' && v.field !== 'model') continue;
      copied[v.field].push({
        value: v.text,
        options: [v.text],
        source: 'llm_copy',
        confidence: v.confidence,
        evidence: [lineOf(doc, v.text)],
      });
    }
  }
  // The surest way first; the next one only when it found nothing on any photo.
  const firstOf = (...ways: Read[][]) => ways.find((w) => w.length > 0) ?? [];
  reads.manufacturer = firstOf(reads.manufacturer, companies, copied.manufacturer);
  reads.model = firstOf(reads.model, kinds, copied.model);
  reads.serialNumber = withCodes(reads.serialNumber, docs);

  const checks: CheckResult[] = [];
  const clarifications: Clarification[] = [];
  const conflicts: Conflict[] = [];
  const data: Record<string, FieldResult> = {};
  for (const [field, found] of Object.entries(reads) as Array<[Field, Read[]]>) {
    const key = field === 'serialNumber' ? shape : compact;
    const evidence = found.flatMap((r) => r.evidence);
    const distinct = [...new Map(found.map((r) => [compact(r.value), r])).values()];
    const different = new Set(found.map((r) => key(r.value))).size > 1;
    const options = [...new Set(found.flatMap((r) => (different ? [r.value] : r.options)))];
    data[field] = empty(evidence);
    if (distinct.length > 1) {
      conflicts.push({
        field,
        values: distinct.map(({ value, source }) => ({ value, source })),
      });
    }
    if (distinct.length > 1 || options.some((o) => compact(o) !== compact(options[0]))) {
      data[field].resolution = { status: 'ambiguous', candidates: options.slice(0, 5) };
      clarifications.push(ask(field, different ? QUESTIONS[field] : DOUBT, options));
    } else if (found.length > 0) {
      const { value, source } = found[0];
      const confidence = Math.min(...found.map((r) => r.confidence));
      data[field] = { value, confidence, source, evidence };
    }
  }

  if (docs.some((d) => d.readBy !== 'text')) {
    checks.push(
      check(
        'READ_BY_OCR',
        'WARNING',
        'Targhetta letta da una foto: controlla i dati',
        'serialNumber',
      ),
    );
  }
  const asked = new Set(clarifications.map((c) => c.field));
  for (const field of schema.fields) {
    if (!field.required || data[field.name].value !== null || asked.has(field.name)) continue;
    checks.push(check('FIELD_MISSING', 'BLOCKING', `${field.label}: non letto`, field.name));
  }
  return [{ data, checks, conflicts, clarifications }];
}
