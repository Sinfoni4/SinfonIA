import { FIELD_BOOK_RECORDS } from '../../../modules/sector-records.js';
import { todayInRome } from '../../compliance/compliance.dates.js';
import { sameText, type PlotChoice } from '../../land/field-book-link.js';
import {
  MIN_CONFIDENCE,
  named,
  numberProblem,
  parseAmount,
  parseArea,
  parseDay,
  PER_HECTOLITRE,
  shareWord,
  similarNames,
} from '../field-values.js';

import type {
  CheckResult,
  Clarification,
  Conflict,
  Evidence,
} from '../../../ai/perception/drafts/contracts.js';
import type { CopiedValue } from '../../../ai/perception/extract/copied-fields.js';
import type {
  DocumentText,
  ExtractContext,
  Extraction,
  FieldResult,
  SchemaDefinition,
} from '../../../ai/perception/schemas/index.js';
import type { RegistryChoice } from '../equipment-operators.js';

/**
 * SPE F5b: the draft of a treatment (`agriculture.plant_protection.v1`) from a voice message, with
 * or without the photo of the label. By fixed rules, on the pieces copied from the two:
 * - the product and its registration number from the label, matched with the catalog; the day, the
 *   plot, the crop and the quantity from the voice. The doses of a label are limits, not what was
 *   used: they are never read;
 * - a product said and another one on the label leave the field empty, with a question;
 * - what can be understood in two ways («circa due chili», «lunedì», a plot with a similar name)
 *   leaves the field empty, with a question and the words said as evidence;
 * - nothing is filled in from the moment of the message: a day not said is missing.
 */

export type ProductFound = { id: string; name: string; registrationNumber: string | null };

export type TreatmentDomain = {
  plots: readonly PlotChoice[];
  operators: readonly RegistryChoice[];
  equipment: readonly RegistryChoice[];
  /** The products of the catalog that may be the ones named, by name or number. */
  products: readonly ProductFound[];
};

export const NO_DOMAIN: TreatmentDomain = { plots: [], operators: [], equipment: [], products: [] };

export const TREATMENT = FIELD_BOOK_RECORDS.find((k) => k.kind === 'treatment')!;
const UNITS = (TREATMENT.fields.find((f) => f.key === 'unit')?.options ?? []).map((o) => o.value);
const WHOLE_PLOT = /^tutt[oa](?:\s|$)/i;
const EVIDENCE_MAX = 300;

type Piece = CopiedValue & { evidence: Evidence; from: 'voice' | 'label'; ocr: boolean };

/** Registration numbers are written with and without the zeros in front. */
export const digits = (number: string) => number.replace(/\D/g, '').replace(/^0+/, '');

/** The line of the label where a piece is written. */
function onLabel(doc: DocumentText, piece: string): Evidence {
  const plain = (t: string) => t.replace(/\s+/g, ' ').trim().toLocaleLowerCase('it-IT');
  for (const [p, page] of doc.pages.entries()) {
    for (const [l, line] of page.split(/\r?\n/).entries()) {
      if (plain(line).includes(plain(piece))) {
        return {
          mediaId: doc.mediaId,
          page: p + 1,
          line: l + 1,
          text: line.trim().slice(0, EVIDENCE_MAX),
        };
      }
    }
  }
  return { mediaId: doc.mediaId, page: 1, text: piece.slice(0, EVIDENCE_MAX) };
}

function piecesOf(docs: readonly DocumentText[], from: 'voice' | 'label'): Piece[] {
  return docs.flatMap((doc) =>
    doc.copied?.from !== from
      ? []
      : doc.copied.values
          .filter((v) => v.confidence >= MIN_CONFIDENCE)
          .map((v) => ({
            ...v,
            from,
            ocr: from === 'label' && doc.readBy !== 'text',
            evidence:
              from === 'voice'
                ? { mediaId: doc.mediaId, text: v.text.slice(0, EVIDENCE_MAX) }
                : onLabel(doc, v.text),
          })),
  );
}

const missing = (): FieldResult => ({
  value: null,
  confidence: null,
  source: 'audio',
  evidence: [],
});

const said = (piece: Piece, value: string | null): FieldResult => ({
  value,
  confidence: piece.confidence,
  source: 'audio',
  evidence: [piece.evidence],
});

function check(
  code: string,
  severity: CheckResult['severity'],
  message: string,
  ref: string,
): CheckResult {
  return { code, severity, message, ref, acceptable: severity === 'WARNING', accepted: null };
}

const ask = (field: string, question: string, options: string[] = []): Clarification => ({
  id: field,
  field,
  question,
  options: options.slice(0, 5),
  answeredAt: null,
});

type Named = {
  /** What was said or read, for the evidence. */
  pieces: Piece[];
  /** The product of the catalog, when exactly one matches. */
  found: ProductFound | null;
  name: string | null;
  registration: string | null;
};

function productNamed(pieces: Piece[], products: readonly ProductFound[]): Named | null {
  const name = pieces.find((p) => p.field === 'product');
  const number = pieces.find((p) => p.field === 'registrationNumber');
  const registration = number ? digits(number.text) || null : null;
  if (!name && !registration) return null;
  const only = (match: (p: ProductFound) => boolean) => {
    const all = products.filter(match);
    return all.length === 1 ? all[0] : null;
  };
  const byNumber = registration
    ? only((p) => p.registrationNumber !== null && digits(p.registrationNumber) === registration)
    : null;
  const byName = name ? only((p) => sameText(p.name, name.text)) : null;
  // A number that is not the one of the product with that name: the name alone is not enough.
  const contradicted =
    byName?.registrationNumber &&
    registration &&
    digits(byName.registrationNumber) !== registration;
  return {
    pieces: [name, registration ? number : undefined].filter((p) => p !== undefined),
    found: byNumber ?? (contradicted ? null : byName),
    name: name?.text ?? null,
    registration,
  };
}

/** Whether the voice and the label name two different products. */
function differ(voice: Named, label: Named): boolean {
  if (voice.found && label.found) return voice.found.id !== label.found.id;
  const known = voice.found?.registrationNumber;
  if (known && label.registration) return digits(known) !== label.registration;
  const a = voice.found?.name ?? voice.name;
  const b = label.found?.name ?? label.name;
  return a !== null && b !== null && !shareWord(a, b);
}

const shownName = (p: Named) => p.found?.name ?? p.name ?? `registrazione n. ${p.registration}`;

export function extractTreatment(
  docs: readonly DocumentText[],
  schema: SchemaDefinition,
  context: ExtractContext,
): Extraction[] {
  const domain = (context.domain as TreatmentDomain | undefined) ?? NO_DOMAIN;
  const today = todayInRome(context.capturedAt ?? new Date());
  const voice = piecesOf(docs, 'voice');
  const label = piecesOf(docs, 'label');
  const of = (field: string) => voice.find((p) => p.field === field);
  const checks: CheckResult[] = [];
  const clarifications: Clarification[] = [];
  const conflicts: Conflict[] = [];
  const data: Record<string, FieldResult> = Object.fromEntries(
    schema.fields.map((f) => [f.name, missing()]),
  );

  // --- when ---
  const date = of('date');
  if (date) {
    const day = parseDay(date.text, today);
    data.date = said(date, day && day <= today ? day : null);
    if (day && day > today) {
      clarifications.push(ask('date', 'Il giorno detto è dopo oggi: in che giorno è stato fatto?'));
    } else if (!day) {
      clarifications.push(ask('date', `In che giorno, di preciso? Ho sentito «${date.text}».`));
    }
  }

  // --- where, and what grows there ---
  const plotSaid = of('plot');
  let plot: PlotChoice | null = null;
  if (plotSaid) {
    plot = named(domain.plots, plotSaid.text);
    if (plot) {
      data.plot = { ...said(plotSaid, plot.name), resolution: { status: 'matched', ref: plot.id } };
    } else if (domain.plots.length === 0) {
      data.plot = { ...said(plotSaid, plotSaid.text), resolution: { status: 'not_found' } };
    } else {
      const near = similarNames(domain.plots, plotSaid.text).map((p) => p.name);
      data.plot = {
        ...said(plotSaid, null),
        resolution: near.length
          ? { status: 'ambiguous', candidates: near }
          : { status: 'not_found' },
      };
      clarifications.push(ask('plot', `Quale appezzamento? Ho sentito «${plotSaid.text}».`, near));
    }
  }
  const crop = of('crop');
  if (crop) {
    const planned = plot?.crops[(data.date.value ?? today).slice(0, 4)] ?? [];
    data.crop = said(crop, planned.find((c) => sameText(c, crop.text)) ?? crop.text);
  }

  // --- how much: a quantity only with its unit ---
  const quantity = of('quantity');
  if (quantity) {
    const field = TREATMENT.fields.find((f) => f.key === 'quantity')!;
    const { value, unit } = parseAmount(quantity.text, UNITS);
    const sure = value !== null && unit !== null && value > 0 && !numberProblem(field, value);
    data.quantity = said(quantity, sure ? String(value) : null);
    data.unit = said(quantity, sure ? unit : null);
    if (!sure) {
      const perHectolitre = PER_HECTOLITRE.test(quantity.text);
      if (perHectolitre) {
        checks.push(
          check(
            'DOSE_PER_HECTOLITRE',
            'WARNING',
            'La dose detta è per ettolitro d’acqua: serve la quantità usata, totale o per ettaro',
            'quantity',
          ),
        );
      }
      clarifications.push(
        ask(
          'quantity',
          perHectolitre
            ? `Quanto prodotto in tutto, o per ettaro? Ho sentito «${quantity.text}».`
            : `Quanto prodotto, di preciso e con l’unità? Ho sentito «${quantity.text}».`,
        ),
      );
    }
  }
  const area = of('area');
  if (area) {
    const field = TREATMENT.fields.find((f) => f.key === 'area')!;
    const value = WHOLE_PLOT.test(area.text)
      ? plot && plot.area > 0
        ? Math.round(plot.area) / 10_000
        : null
      : parseArea(area.text);
    const sure = value !== null && value > 0 && !numberProblem(field, value);
    data.area = said(area, sure ? String(value) : null);
    if (!sure) {
      clarifications.push(ask('area', `Quanti ettari trattati? Ho sentito «${area.text}».`));
    }
  }

  // --- against what, who, with which machine ---
  const target = of('target');
  if (target) data.target = said(target, target.text);
  for (const [key, list, question] of [
    ['operator', domain.operators, 'Chi ha fatto il trattamento?'],
    ['equipment', domain.equipment, 'Con quale attrezzatura?'],
  ] as const) {
    const piece = of(key);
    if (!piece) continue;
    if (list.length === 0) {
      data[key] = said(piece, piece.text);
      continue;
    }
    const found = named(list, piece.text);
    data[key] = found
      ? { ...said(piece, found.name), resolution: { status: 'matched', ref: found.id } }
      : { ...said(piece, null), resolution: { status: 'not_found' } };
    if (!found) {
      const near = similarNames(list, piece.text).map((x) => x.name);
      clarifications.push(ask(key, `${question} Ho sentito «${piece.text}».`, near));
    }
  }

  // --- with what: the label and the voice together ---
  const spoken = productNamed(
    voice.filter((p) => p.field === 'product'),
    domain.products,
  );
  const read = productNamed(label, domain.products);
  const both = [spoken, read].filter((p) => p !== null);
  if (spoken && read && differ(spoken, read)) {
    const evidence = both.flatMap((p) => p.pieces.map((x) => x.evidence));
    data.product = { value: null, confidence: null, source: 'audio', evidence };
    conflicts.push({
      field: 'product',
      values: [
        { value: shownName(spoken), source: 'audio' },
        {
          value: shownName(read),
          source: read.pieces.some((p) => p.ocr) ? 'ocr_rule' : 'llm_copy',
        },
      ],
    });
    checks.push(
      check(
        'PRODUCT_CONFLICT',
        'BLOCKING',
        'Il prodotto detto e quello dell’etichetta sono diversi: scegli quello usato',
        'product',
      ),
    );
    clarifications.push(
      ask('product', 'Quale prodotto è stato usato?', [shownName(spoken), shownName(read)]),
    );
  } else if (both.length > 0) {
    const known = [read, spoken].find((p) => p?.found);
    const best = known ?? [read, spoken].find((p) => p?.name) ?? both[0];
    const evidence = both.flatMap((p) => p.pieces.map((x) => x.evidence));
    const confidence = Math.min(...best.pieces.map((p) => p.confidence));
    if (known?.found) {
      const { id, name, registrationNumber } = known.found;
      const resolution = { status: 'matched' as const, ref: id };
      data.product = { value: name, confidence, source: 'catalog', evidence, resolution };
      if (registrationNumber) {
        data.registrationNumber = {
          value: registrationNumber,
          confidence,
          source: 'catalog',
          evidence,
          resolution,
        };
      }
    } else {
      const source = best === spoken ? 'audio' : 'llm_copy';
      data.product = {
        value: best.name,
        confidence,
        source,
        evidence,
        resolution: { status: 'not_found' },
      };
      const number = read?.pieces.find((p) => p.field === 'registrationNumber');
      if (number && read?.registration) {
        data.registrationNumber = {
          value: number.text.replace(/\D/g, ''),
          confidence: number.confidence,
          source: 'ocr_rule',
          evidence: [number.evidence],
          resolution: { status: 'not_found' },
        };
      }
      checks.push(
        check(
          'PRODUCT_NOT_IN_CATALOG',
          'WARNING',
          'Il prodotto non è nel catalogo: controllalo e sceglilo dall’elenco',
          'product',
        ),
      );
    }
  }
  if (label.some((p) => p.ocr)) {
    checks.push(
      check(
        'READ_BY_OCR',
        'WARNING',
        'Etichetta letta da una foto: controlla il prodotto',
        'product',
      ),
    );
  }

  // A field with a question open is asked, not only missing.
  const asked = new Set(clarifications.map((c) => c.field));
  for (const field of schema.fields) {
    if (!field.required || data[field.name].value !== null) continue;
    if (asked.has(field.name) || (field.name === 'unit' && data.quantity.value === null)) continue;
    checks.push(check('FIELD_MISSING', 'BLOCKING', `${field.label}: non detto`, field.name));
  }
  return [{ data, checks, conflicts, clarifications }];
}
