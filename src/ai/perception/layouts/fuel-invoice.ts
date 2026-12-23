import { findLayout, GENERIC_LAYOUT_ID, layoutsOf } from './catalog.js';
import {
  anchorsFound,
  readDocument,
  recognizes,
  splitDocuments,
  textLines,
  vatNumbersOf,
  type FuelDocument,
  type ReadValue,
  type TextLine,
} from './engine.js';
import { readXmlInvoice, XML_LAYOUT_ID } from './fuel-invoice-xml.js';

import type { LayoutDefinition } from './layout.js';
import type { CheckResult, Evidence } from '../drafts/contracts.js';
import type {
  ExtractContext,
  Extraction,
  Extractor,
  FieldResult,
  SupplierMatch,
} from '../schemas/registry.js';

/**
 * SPE F2b: a fuel invoice (`artigianato.fuel_invoice.v1`, registered by the excise module) read
 * with the layouts. How the layout is chosen, with no silent choice:
 * 1. a print recognized by its text (SdI, AssoSoftware) is read as such, whoever the supplier, and
 *    split into its invoices (several in one PDF: one draft each);
 * 2. otherwise the suppliers of the catalog among the VAT numbers of the invoice: one with its own
 *    layout → that layout; several with different layouts → the one whose anchors are in the text,
 *    else the generic reader and a check for a person; none, or one with no layout → the generic
 *    reader (decision 3 of F2).
 * The checks of the excise invoices are not here: the excise module registers them (ADR-002).
 */

const EVIDENCE_MAX = 300;

const evidenceOf = (line: TextLine): Evidence => ({
  mediaId: line.mediaId,
  page: line.page,
  line: line.line,
  text: line.text.slice(0, EVIDENCE_MAX),
});

function uniqueLines(lines: readonly TextLine[]): TextLine[] {
  const seen = new Set<string>();
  return lines.filter((l) => {
    const key = `${l.mediaId}:${l.page}:${l.line}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function field(
  value: string | null,
  lines: readonly TextLine[],
  source?: FieldResult['source'],
): FieldResult {
  if (value === null) return { value: null, confidence: null, source: 'layout_rule', evidence: [] };
  const from = uniqueLines(lines);
  return {
    value,
    confidence: null,
    source: source ?? (from.some((l) => l.ocr) ? 'ocr_rule' : 'layout_rule'),
    evidence: from.map(evidenceOf),
  };
}

const read = (v: ReadValue | null) => field(v?.value ?? null, v?.lines ?? []);

type Choice = { layout: Pick<LayoutDefinition, 'id' | 'kind'>; checks: CheckResult[] };

function genericLayout(): LayoutDefinition {
  const layout = findLayout(GENERIC_LAYOUT_ID);
  if (!layout) throw new Error('Layout generico non registrato');
  return layout;
}

/** The print of a file, if its text is one: the one with the most anchors found. */
function printOf(lines: readonly TextLine[]): LayoutDefinition | null {
  const prints = layoutsOf('print').filter((l) => recognizes(l, lines));
  if (prints.length === 0) return null;
  return prints.sort((a, b) => anchorsFound(b, lines) - anchorsFound(a, lines))[0];
}

/** The layout of the supplier, by the catalog (step 2 above). */
function supplierChoice(
  lines: readonly TextLine[],
  suppliers: readonly SupplierMatch[],
): Choice & { layout: LayoutDefinition } {
  const vats = new Set(vatNumbersOf(lines).map((v) => v.value));
  const ids = [
    ...new Set(
      suppliers
        .filter((s) => vats.has(s.vatNumber) && s.layoutId && findLayout(s.layoutId))
        .map((s) => s.layoutId!),
    ),
  ];
  const candidates = ids.map((id) => findLayout(id)!);
  if (candidates.length === 1) return { layout: candidates[0], checks: [] };
  if (candidates.length > 1) {
    const anchored = candidates.filter((l) => recognizes(l, lines));
    if (anchored.length === 1) return { layout: anchored[0], checks: [] };
    return {
      layout: genericLayout(),
      checks: [
        {
          code: 'SUPPLIER_AMBIGUOUS',
          severity: 'BLOCKING',
          message:
            'Sul documento ci sono più fornitori del catalogo con regole di lettura diverse: letto con il lettore generico, controlla fornitore e righe.',
          ref: 'supplierVat',
          acceptable: true,
          accepted: null,
        },
      ],
    };
  }
  return { layout: genericLayout(), checks: [] };
}

/** The supplier's VAT number: the one of the print's rule, else the only one in the catalog. */
function supplierOf(doc: FuelDocument, suppliers: readonly SupplierMatch[]): FieldResult {
  const known = new Set(suppliers.map((s) => s.vatNumber));
  if (doc.supplierVat) {
    return { ...read(doc.supplierVat), resolution: { status: 'matched' } };
  }
  const inCatalog = doc.vatNumbers.filter((v) => known.has(v.value));
  if (inCatalog.length === 1) {
    return {
      ...field(inCatalog[0].value, inCatalog[0].lines, 'catalog'),
      resolution: { status: 'matched' },
    };
  }
  const candidates = doc.vatNumbers.map((v) => v.value);
  if (candidates.length === 0) return { ...field(null, []), resolution: { status: 'not_found' } };
  // The first one printed, as the excise reader of today, said to be uncertain when not alone.
  const first = inCatalog[0] ?? doc.vatNumbers[0];
  return {
    ...field(first.value, first.lines),
    resolution:
      candidates.length === 1 ? { status: 'matched' } : { status: 'ambiguous', candidates },
  };
}

function extraction(doc: FuelDocument, choice: Choice, context: ExtractContext): Extraction {
  const supplierVat = supplierOf(doc, context.suppliers);
  const kindLine = doc.lines[0] ? [doc.lines[0]] : [];
  const data: Record<string, FieldResult> = {
    documentKind: field(
      kindLine.length ? (doc.kind === 'CREDIT_NOTE' ? 'credit_note' : 'invoice') : null,
      kindLine,
    ),
    supplierVat,
    documentNumber: read(doc.number),
    documentDate: read(doc.issueDate),
    taxable: read(doc.taxable),
    vat: read(doc.vat),
    total: read(doc.total),
  };
  const lines = doc.rows.map((row) => {
    const at = (v: string | null) => field(v, row.lines);
    return {
      product: at(row.product),
      block: at(row.block),
      plate: at(row.plate),
      refuelDate: at(row.refuelDate),
      refuelTime: at(row.refuelTime),
      liters: at(row.liters),
      price: at(row.price),
      amount: at(row.amount),
      litersDerived: at(row.litersDerived ? 'true' : 'false'),
    };
  });
  const checks = [...choice.checks];
  if (doc.lines.some((l) => l.ocr)) {
    checks.push({
      code: 'READ_BY_OCR',
      severity: 'WARNING',
      message: 'Letto da una scansione: controlla numeri e targhe con il documento.',
      ref: null,
      acceptable: false,
      accepted: null,
    });
  }
  return {
    data,
    lines,
    checks,
    meta: {
      layoutId: choice.layout.id,
      layoutKind: choice.layout.kind,
      supplierInCatalog:
        supplierVat.value !== null &&
        context.suppliers.some((s) => s.vatNumber === supplierVat.value),
    },
  };
}

/** An XML is read as a known print: whoever the supplier, its blocks are checked. */
const XML_LAYOUT = { id: XML_LAYOUT_ID, kind: 'print' as const };

function fromXml(read: Extraction): Extraction {
  const mark = (fields: Record<string, FieldResult>) =>
    Object.fromEntries(
      Object.entries(fields).map(([k, f]) => [k, { ...f, source: 'xml' as const }]),
    );
  return { ...read, data: mark(read.data), lines: read.lines?.map(mark) };
}

export const extractFuelInvoice: Extractor = (docs, _schema, context) => {
  const out: Extraction[] = [];
  for (const doc of docs) {
    if (doc.invoices) {
      doc.invoices.forEach((invoice, i) => {
        const { doc: fuel, checks } = readXmlInvoice(invoice, doc.mediaId, i + 1);
        const read = extraction(fuel, { layout: XML_LAYOUT, checks }, context);
        out.push(fromXml(read));
      });
      continue;
    }
    const lines = textLines(doc);
    if (lines.length === 0) continue;
    const print = printOf(lines);
    if (print) {
      for (const part of splitDocuments(print, lines)) {
        out.push(extraction(readDocument(print, part), { layout: print, checks: [] }, context));
      }
      continue;
    }
    const choice = supplierChoice(lines, context.suppliers);
    for (const part of splitDocuments(choice.layout, lines)) {
      out.push(extraction(readDocument(choice.layout, part), choice, context));
    }
  }
  if (out.length === 0) {
    // Nothing to read (a file not read, or with no text): one empty draft for a person.
    const empty = readDocument(genericLayout(), []);
    out.push(extraction(empty, { layout: genericLayout(), checks: [] }, context));
  }
  return out;
};
