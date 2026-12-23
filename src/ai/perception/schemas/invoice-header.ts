import { cleanLine, isoDay, isValidItalianVat, parseAmount } from '../shared/normalize/index.js';

import type { DocumentText, Extraction, FieldResult, SchemaDefinition } from './registry.js';
import type { CheckResult, Evidence } from '../drafts/contracts.js';

/**
 * SPE F2a: the header of an invoice (`common.invoice_header.v1`), with the rules of the excise
 * invoice header of today (src/core/excise/excise-invoice-parser.ts, which stays as it is until F3)
 * plus what the real invoices of 19/12/2026 showed: the «Etichetta: valore» lines of the SdI print
 * (ISO dates, «Totale imposta») and the supplier's VAT number told apart from the customer's and
 * the transmitter's. Every value keeps the file, page and line it was read from; what is not found
 * stays empty and a check sends the draft to a person. Nothing is guessed.
 */

type Line = { mediaId: string; page: number; line: number; text: string; ocr: boolean };

const EVIDENCE_MAX = 300;

function linesOf(docs: readonly DocumentText[]): Line[] {
  const out: Line[] = [];
  for (const doc of docs) {
    const ocr = doc.readBy !== 'text' && doc.readBy !== 'xml';
    doc.pages.forEach((page, p) => {
      page.split(/\r?\n/).forEach((raw, l) => {
        const text = cleanLine(raw);
        if (text) out.push({ mediaId: doc.mediaId, page: p + 1, line: l + 1, text, ocr });
      });
    });
  }
  return out;
}

const evidenceOf = (line: Line): Evidence => ({
  mediaId: line.mediaId,
  page: line.page,
  line: line.line,
  text: line.text.slice(0, EVIDENCE_MAX),
});

const found = (value: string, lines: Line[]): FieldResult => ({
  value,
  confidence: null,
  source: lines.some((l) => l.ocr) ? 'ocr_rule' : 'layout_rule',
  evidence: lines.map(evidenceOf),
});

const missing = (): FieldResult => ({
  value: null,
  confidence: null,
  source: 'layout_rule',
  evidence: [],
});

// --- labels ----------------------------------------------------------------------------------------

const DOC_NUMBER = '([A-Z]{0,3}[0-9][0-9/\\-A-Z]{0,15})';
const NUMBER_LABELS = [
  new RegExp(
    `\\b(?:Fattura|Nota\\s+di\\s+credito|Documento)\\s+(?:n(?:r|um(?:ero)?)?\\.?|°|º)\\s*:?\\s*${DOC_NUMBER}`,
    'i',
  ),
  new RegExp(`\\bNumero\\s*(?:documento|fattura)?\\s*:?\\s*${DOC_NUMBER}`, 'i'),
  new RegExp(`\\bN(?:r|um)?\\.?\\s*(?:documento|fattura|doc\\.?)\\s*:?\\s*${DOC_NUMBER}`, 'i'),
];
const DATE_LABELS: Array<{ re: RegExp; iso: boolean }> = [
  {
    re: /\bData\s*(?:documento|fattura|del\s+documento|doc\.?|emissione)?\s*:?\s*(\d{1,2})[./-](\d{1,2})[./-](\d{4})/i,
    iso: false,
  },
  {
    re: /\bData\s*(?:documento|fattura|del\s+documento|doc\.?|emissione)?\s*:?\s*(\d{4})-(\d{2})-(\d{2})\b/i,
    iso: true,
  },
  {
    re: /\b(?:Fattura|Nota\s+di\s+credito|Documento)\b.{0,40}?\bdel\s+(\d{1,2})[./-](\d{1,2})[./-](\d{4})/i,
    iso: false,
  },
];
const TAXABLE_LABEL = /\bTotale\s+imponibile\b|\bImponibile\s+totale\b/i;
const VAT_LABEL =
  /\bTotale\s+I\.?\s?V\.?\s?A\.?(?!\s*compresa)\b|\b(?:Imposta\s+totale|Totale\s+imposta)\b/i;
const TOTAL_LABEL =
  /\bTotale\s+(?:documento|fattura|da\s+pagare|a\s+pagare|generale)\b|\bNetto\s+a\s+pagare\b/i;
const CREDIT_NOTE = /\bNota\s+di\s+credito\b|\bTD04\b/i;
const INVOICE_WORD = /\bFattura\b|\bTD0[16]\b|\bTD2[4-6]\b/i;

const SUPPLIER_LABEL = /\b(?:cedente|prestatore|fornitore)\b/i;
const OTHER_PARTY_LABEL = /\b(?:cessionario|committente|cliente|trasmittente|destinatario)\b/i;
const VAT_TOKEN = /\b(?:IT)?\s?(\d{11})\b/gi;
// The supplier's number is close to its label.
const SUPPLIER_WINDOW = 8;

const NUMBER_TOKEN = /-?\d[\d.,]*\d-?|-?\d/g;
const amountsIn = (text: string) =>
  (text.match(NUMBER_TOKEN) ?? []).map((t) => parseAmount(t)).filter((v) => v !== null);
const ONLY_AMOUNT = /^-?[€\s]*\d[\d.,]*\d?\s*€?$/;

function firstMatch(lines: Line[], labels: RegExp[]): { m: RegExpExecArray; line: Line } | null {
  for (const re of labels) {
    for (const line of lines) {
      const m = re.exec(line.text);
      if (m) return { m, line };
    }
  }
  return null;
}

/** The amount after a label: on the same line, or alone on the next line of the same page. */
function amountAfter(lines: Line[], label: RegExp): FieldResult {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = label.exec(line.text);
    if (!m) continue;
    const same = amountsIn(line.text.slice(m.index + m[0].length))[0];
    if (same) return found(same, [line]);
    const next = lines[i + 1];
    if (next && next.mediaId === line.mediaId && next.page === line.page) {
      const value = ONLY_AMOUNT.test(next.text) ? amountsIn(next.text)[0] : undefined;
      if (value) return found(value, [line, next]);
    }
  }
  return missing();
}

function documentKind(lines: Line[]): FieldResult {
  const credit = lines.find((l) => CREDIT_NOTE.test(l.text));
  if (credit) return found('credit_note', [credit]);
  const invoice = lines.find((l) => INVOICE_WORD.test(l.text));
  return invoice ? found('invoice', [invoice]) : missing();
}

type VatFound = { value: string; line: Line; index: number };

function supplierVat(lines: Line[]): { field: FieldResult; checks: CheckResult[] } {
  const all: VatFound[] = [];
  lines.forEach((line, index) => {
    for (const m of line.text.matchAll(VAT_TOKEN)) all.push({ value: m[1], line, index });
  });
  const valid = all.filter((v) => isValidItalianVat(v.value));
  if (valid.length === 0) {
    return {
      field: missing(),
      checks: all.length
        ? [check('VAT_NUMBER_INVALID', 'WARNING', 'Partita IVA letta ma non valida', 'supplierVat')]
        : [],
    };
  }
  // Near a supplier label, and not on the line of another party (customer, transmitter).
  for (let i = 0; i < lines.length; i++) {
    if (!SUPPLIER_LABEL.test(lines[i].text) || OTHER_PARTY_LABEL.test(lines[i].text)) continue;
    for (const v of valid) {
      if (v.index < i || v.index > i + SUPPLIER_WINDOW) continue;
      const between = lines.slice(i + 1, v.index + 1);
      if (between.some((l) => OTHER_PARTY_LABEL.test(l.text))) continue;
      return {
        field: { ...found(v.value, [lines[i], v.line]), resolution: { status: 'matched' } },
        checks: [],
      };
    }
  }
  const usable = valid.filter((v) => !OTHER_PARTY_LABEL.test(v.line.text));
  const first = usable[0] ?? valid[0];
  const candidates = [...new Set(valid.map((v) => v.value))].slice(0, 10);
  if (candidates.length === 1) {
    return {
      field: { ...found(first.value, [first.line]), resolution: { status: 'matched' } },
      checks: [],
    };
  }
  return {
    field: {
      ...found(first.value, [first.line]),
      resolution: { status: 'ambiguous', candidates },
    },
    checks: [
      check(
        'SUPPLIER_UNCERTAIN',
        'WARNING',
        'Più partite IVA nel documento: controlla quella del fornitore',
        'supplierVat',
      ),
    ],
  };
}

function check(
  code: string,
  severity: CheckResult['severity'],
  message: string,
  ref: string | null,
  acceptable = true,
): CheckResult {
  return { code, severity, message, ref, acceptable, accepted: null };
}

const cents = (v: string) => Math.round(Number(v) * 100);

/** One header for all the files of the job (registered as an Extractor giving one document). */
export function extractInvoiceHeader(
  docs: readonly DocumentText[],
  schema: SchemaDefinition,
): Extraction {
  const lines = linesOf(docs);
  const checks: CheckResult[] = [];

  const numberHit = firstMatch(lines, NUMBER_LABELS);
  let dateField = missing();
  for (const { re, iso } of DATE_LABELS) {
    const hit = firstMatch(lines, [re]);
    if (!hit) continue;
    const [, a, b, c] = hit.m;
    const day = iso ? isoDay(c, b, a) : isoDay(a, b, c);
    if (day) {
      dateField = found(day, [hit.line]);
      break;
    }
  }
  const supplier = supplierVat(lines);
  checks.push(...supplier.checks);

  const data: Record<string, FieldResult> = {
    documentKind: documentKind(lines),
    supplierVat: supplier.field,
    documentNumber: numberHit
      ? found(numberHit.m[1].replace(/[-/]+$/, ''), [numberHit.line])
      : missing(),
    documentDate: dateField,
    taxable: amountAfter(lines, TAXABLE_LABEL),
    vat: amountAfter(lines, VAT_LABEL),
    total: amountAfter(lines, TOTAL_LABEL),
  };

  for (const field of schema.fields) {
    if (field.required && data[field.name]?.value == null) {
      checks.push(check('FIELD_MISSING', 'BLOCKING', `${field.label}: non trovato`, field.name));
    }
  }
  const { taxable, vat, total } = data;
  if (taxable.value && vat.value && total.value) {
    if (Math.abs(cents(taxable.value) + cents(vat.value) - cents(total.value)) > 2) {
      checks.push(
        check(
          'TOTALS_MISMATCH',
          'WARNING',
          'Imponibile più IVA non dà il totale: controlla i riepiloghi',
          'total',
        ),
      );
    }
  }
  if (lines.some((l) => l.ocr)) {
    checks.push(
      check('READ_BY_OCR', 'WARNING', 'Letto da una scansione: controlla i valori', null),
    );
  }
  return { data, checks };
}
