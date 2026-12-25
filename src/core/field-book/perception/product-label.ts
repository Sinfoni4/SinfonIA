import { ask, check, EVIDENCE_MAX, lineOf } from '../../../ai/perception/drafts/build.js';
import { isoDay } from '../../../ai/perception/shared/normalize/index.js';
import { todayInRome } from '../../compliance/compliance.dates.js';
import { MIN_CONFIDENCE } from '../field-values.js';

import {
  authorizationCheck,
  digits,
  productNamed,
  productQuestion,
  registrationNumbers,
  type Piece,
  type ProductFound,
} from './product-match.js';

import type {
  CheckResult,
  Clarification,
  Conflict,
  Evidence,
  FIELD_SOURCES,
} from '../../../ai/perception/drafts/contracts.js';
import type {
  DocumentText,
  ExtractContext,
  Extraction,
  FieldResult,
  SchemaDefinition,
} from '../../../ai/perception/schemas/index.js';

/**
 * SPE F6b: the label of a plant protection product (`agriculture.product_label.v1`), from one or
 * more photos of the same container.
 *
 * - The registration number and the name lead to the catalog, which gives the name, the holder and
 *   the active substances. From the photos only what belongs to that container: lot and expiry.
 * - Never the doses, the crops or the safety intervals.
 * - The photos are read together: the same value twice is confirmed, two values are a question.
 * - A commercial barcode (EAN) is kept as evidence and does not choose the product (decision 5a).
 */

export type ProductLabelDomain = { products: readonly ProductFound[] };

type Read = { value: string; source: (typeof FIELD_SOURCES)[number]; evidence: Evidence };

const LOT =
  /\b(?:lotto|lot|partita)\b(?:\s*(?:di\s+produzione|numero|nr|n)\b)?[\s.:°º-]*([A-Z0-9][A-Z0-9/.-]{1,18}[A-Z0-9])(?![A-Z0-9])/giu;
const EXPIRY =
  /\b(?:scad(?:enza|e)?|exp(?:iry)?|(?:da\s+)?(?:utilizzare|usare|usarsi)\s+(?:preferibilmente\s+)?entro|valido\s+fino)(?!\p{L})[^\d\n]{0,25}(?:(\d{1,2})\s?[/.-]\s?)?(\d{1,2})\s?[/.-]\s?(\d{4}|\d{2})(?![\d/])/giu;
/** The expiry of the authorization is not the one of the container. */
const OF_THE_DECREE = /autorizz|registraz|decreto/i;

/** Day, month and year as printed; without the day, the last of the month (as GS1 codes do). */
function expiryDay(day: string | undefined, month: string, year: string): string | null {
  if (day) return isoDay(day, month, year);
  const first = isoDay('1', month, year);
  if (!first) return null;
  const [y, m] = first.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** Lot and expiry printed on a photo, line by line. */
function printed(doc: DocumentText): { lot: Read[]; expiresOn: Read[] } {
  const lot: Read[] = [];
  const expiresOn: Read[] = [];
  const source = doc.readBy === 'text' ? 'layout_rule' : 'ocr_rule';
  for (const [p, page] of doc.pages.entries()) {
    for (const [l, line] of page.split(/\r?\n/).entries()) {
      const evidence: Evidence = {
        mediaId: doc.mediaId,
        page: p + 1,
        line: l + 1,
        text: line.trim().slice(0, EVIDENCE_MAX),
      };
      for (const m of line.matchAll(LOT)) {
        // «Lotto: vedi confezione» has no number: it is not a lot.
        if (/\d/.test(m[1])) lot.push({ value: m[1].toUpperCase(), source, evidence });
      }
      if (OF_THE_DECREE.test(line)) continue;
      for (const m of line.matchAll(EXPIRY)) {
        const value = expiryDay(m[1], m[2], m[3]);
        if (value) expiresOn.push({ value, source, evidence });
      }
    }
  }
  return { lot, expiresOn };
}

/** Lot and expiry in the GS1 codes of a photo, and the commercial codes as evidence. */
function coded(doc: DocumentText): { lot: Read[]; expiresOn: Read[]; product: Evidence[] } {
  const out = { lot: [] as Read[], expiresOn: [] as Read[], product: [] as Evidence[] };
  for (const code of doc.codes ?? []) {
    const evidence: Evidence = { mediaId: doc.mediaId, box: code.box, text: code.text };
    if (code.gs1?.lot) {
      out.lot.push({ value: code.gs1.lot.toUpperCase(), source: 'barcode', evidence });
    }
    if (code.gs1?.expiry) {
      out.expiresOn.push({ value: code.gs1.expiry, source: 'barcode', evidence });
    }
    if (code.kind === 'product' || code.gs1?.gtin) out.product.push(evidence);
  }
  return out;
}

/** The number and the name read on the photos: by rule and, where it may be used, by the model. */
export function labelPieces(docs: readonly DocumentText[]): Piece[] {
  return docs.flatMap((doc) => {
    const ocr = doc.readBy !== 'text';
    const numbers = registrationNumbers(doc.pages.join('\n'));
    const copied = doc.copied?.from === 'label' ? doc.copied.values : [];
    return [
      ...numbers.map((text) => ({ field: 'registrationNumber', text, confidence: 1 })),
      ...copied.filter(
        (v) =>
          v.confidence >= MIN_CONFIDENCE &&
          (v.field === 'product' || (v.field === 'registrationNumber' && numbers.length === 0)),
      ),
    ].map((v) => ({ ...v, from: 'label' as const, ocr, evidence: lineOf(doc, v.text) }));
  });
}

const empty = (evidence: Evidence[] = []): FieldResult => ({
  value: null,
  confidence: null,
  source: 'ocr_rule',
  evidence,
});

export function extractProductLabel(
  docs: readonly DocumentText[],
  schema: SchemaDefinition,
  context: ExtractContext,
): Extraction[] {
  const products = (context.domain as ProductLabelDomain | undefined)?.products ?? [];
  const day = todayInRome(context.capturedAt ?? new Date());
  const checks: CheckResult[] = [];
  const clarifications: Clarification[] = [];
  const conflicts: Conflict[] = [];
  const data: Record<string, FieldResult> = Object.fromEntries(
    schema.fields.map((f) => [f.name, empty()]),
  );

  // --- lot and expiry: of this container, from its photos and codes ---
  const texts = docs.map(printed);
  const codes = docs.map(coded);
  for (const [field, question] of [
    ['lot', 'Sulle foto leggo lotti diversi: qual è quello giusto?'],
    ['expiresOn', 'Sulle foto leggo scadenze diverse: qual è quella giusta?'],
  ] as const) {
    // A code says it exactly: first in the list, it is the source when they agree.
    const reads = [...codes.flatMap((c) => c[field]), ...texts.flatMap((t) => t[field])];
    const values = [...new Map(reads.map((r) => [r.value, r])).values()];
    const evidence = reads.map((r) => r.evidence);
    if (values.length === 1) {
      data[field] = { value: values[0].value, confidence: 1, source: reads[0].source, evidence };
    } else if (values.length > 1) {
      data[field] = empty(evidence);
      conflicts.push({ field, values: values.map(({ value, source }) => ({ value, source })) });
      clarifications.push(
        ask(
          field,
          question,
          values.map((v) => (field === 'lot' ? v.value : v.value.split('-').reverse().join('/'))),
        ),
      );
    }
  }

  // --- which product: number and name together, then the catalog ---
  const pieces = labelPieces(docs);
  const numbers = [
    ...new Map(
      pieces
        .filter((p) => p.field === 'registrationNumber' && digits(p.text))
        .map((p) => [digits(p.text), p]),
    ).values(),
  ];
  const commercial = codes.flatMap((c) => c.product);
  const evidence = [...pieces.map((p) => p.evidence), ...commercial];
  if (numbers.length > 1) {
    data.registrationNumber = empty(numbers.map((p) => p.evidence));
    data.product = empty(evidence);
    conflicts.push({
      field: 'registrationNumber',
      values: numbers.map((p) => ({ value: p.text, source: 'ocr_rule' as const })),
    });
    clarifications.push(
      ask(
        'registrationNumber',
        'Leggo numeri di registrazione diversi: qual è quello di questo prodotto?',
        numbers.map((p) => p.text),
      ),
    );
  } else {
    const named = productNamed(pieces, products, docs.flatMap((d) => d.pages).join('\n'));
    const question = named && productQuestion(named, day);
    if (named?.found) {
      const p = named.found;
      const resolution = { status: 'matched' as const, ref: p.id };
      const confidence = Math.min(...named.pieces.map((x) => x.confidence));
      const known = (value: string | null | undefined): FieldResult =>
        value ? { value, confidence, source: 'catalog', evidence, resolution } : empty(evidence);
      data.product = known(p.name);
      data.registrationNumber = known(p.registrationNumber);
      if (p.holder) data.holder = known(p.holder);
      if (p.activeSubstances) data.activeSubstances = known(p.activeSubstances);
      checks.push(...authorizationCheck(p, day));
    } else if (question) {
      const candidates = (named.doubt ? [named.doubt] : named.homonyms).map((p) => p.name);
      data.product = {
        ...empty(evidence),
        resolution: { status: 'ambiguous', candidates: [...new Set(candidates)] },
      };
      data.registrationNumber = empty(numbers.map((p) => p.evidence));
      clarifications.push(question);
    } else {
      data.product = empty(evidence);
      if (named?.name) {
        const piece = named.pieces.find((p) => p.field === 'product')!;
        data.product = {
          value: named.name,
          confidence: piece.confidence,
          source: 'llm_copy',
          evidence,
          resolution: { status: 'not_found' },
        };
      }
      if (named?.registration) {
        const piece = numbers[0];
        data.registrationNumber = {
          value: piece.text.replace(/\D/g, ''),
          confidence: piece.confidence,
          source: 'ocr_rule',
          evidence: [piece.evidence],
          resolution: { status: 'not_found' },
        };
      }
      if (named) {
        checks.push(
          check(
            'PRODUCT_NOT_IN_CATALOG',
            'WARNING',
            'Il prodotto non è nel catalogo: controlla nome e numero di registrazione',
            'product',
          ),
        );
      }
    }
  }

  if (docs.some((d) => d.readBy !== 'text')) {
    checks.push(
      check('READ_BY_OCR', 'WARNING', 'Etichetta letta da una foto: controlla i dati', 'product'),
    );
  }
  const asked = new Set(clarifications.map((c) => c.field));
  // One question about the product covers its name and its number.
  const productAsked = asked.has('product') || asked.has('registrationNumber');
  for (const field of schema.fields) {
    if (!field.required || data[field.name].value !== null || productAsked) continue;
    checks.push(check('FIELD_MISSING', 'BLOCKING', `${field.label}: non letto`, field.name));
  }
  return [{ data, checks, conflicts, clarifications }];
}
