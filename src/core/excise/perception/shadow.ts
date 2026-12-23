import { extractFuelInvoice } from '../../../ai/perception/layouts/index.js';
import { findSchema, suppliersOf, type Extraction } from '../../../ai/perception/schemas/index.js';
import { log } from '../../../shared/log.js';
import { checkInvoice, type CheckLine } from '../excise-invoice-checks.js';

import { FUEL_INVOICE_SCHEMA_ID, fuelInvoiceChecks, registerExcisePerception } from './register.js';

import type { ReadEngine } from '../../../ai/perception/documents/router.js';
import type { InvoiceReader, ParsedInvoice } from '../excise-invoice-parser.js';
import type { InvoiceText } from '../excise-invoice-reader.js';
import type { ExciseShadowOutcome, Prisma, PrismaClient } from '@prisma/client';

/**
 * SPE F3a: the shadow comparison (docs/perception/phases/F3.md). An invoice uploaded to the excise
 * module is read as today, and SPE reads the same text of its pages (no second reading, no second
 * OCR). What differs is kept as the name of the field and the kind of the difference only:
 * - `spe_better`: SPE found a value today's reader left empty, or a check of today is gone;
 * - `spe_worse`: today's reader found a value SPE did not, the values differ, or SPE adds a check;
 * - `spe_check` (F3c): several invoices in the file, that today's reader reads as one. There is
 *   nothing to compare: only the blocking checks of each invoice of SPE are kept.
 * Never a value, a plate, a VAT number or a piece of text. The comparison never changes the upload.
 */

export type ShadowKind = 'spe_better' | 'spe_worse' | 'spe_check';
export type ShadowDifference = { field: string; kind: ShadowKind };
export type ShadowResult = {
  layoutId: string | null;
  documents: number;
  outcome: ExciseShadowOutcome;
  differences: ShadowDifference[];
  errorCode?: string;
};

/** What today's reader read of the invoice, with what decided its rules. */
export type TodayReading = {
  pages: readonly string[];
  readBy: InvoiceText['readBy'];
  reader: InvoiceReader;
  supplierKnown: boolean;
  parsed: ParsedInvoice;
};

const ENGINE_OF: Readonly<Record<InvoiceText['readBy'], ReadEngine>> = {
  TEXT: 'text',
  MISTRAL: 'mistral_ocr',
  TESSERACT: 'tesseract',
  XML: 'xml',
};
const LINE_FIELDS = [
  'product',
  'block',
  'plate',
  'refuelDate',
  'refuelTime',
  'liters',
  'price',
  'amount',
] as const;
type LineField = (typeof LINE_FIELDS)[number];
type PlainLine = Record<LineField, string | null>;
const NUMERIC = new Set<string>(['liters', 'price', 'amount', 'taxable', 'vat', 'total']);
/** The checks that say an invoice does not add up. */
const MATH_CHECKS = new Set([
  'LINE_MATH',
  'TOTALS',
  'TOTALS_VAT',
  'TOTALS_MISSING',
  'FUEL_CONTRIBUTION',
  'UREA_CONTRIBUTION',
]);
const MAX_DIFFERENCES = 200;

const norm = (field: string, v: string | null | undefined): string | null => {
  if (v === null || v === undefined || v.trim() === '') return null;
  if (!NUMERIC.has(field.split('.').pop()!)) return v.trim();
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : v.trim();
};

/**
 * `sumsDecide`: SPE's invoices add up and today's does not, so for the numbers the sums say who is
 * right; plates, dates and products are never decided by them.
 */
function compareValue(
  field: string,
  today: string | null,
  spe: string | null,
  out: ShadowDifference[],
  sumsDecide = false,
): void {
  const t = norm(field, today);
  const s = norm(field, spe);
  if (t === s) return;
  const numeric = NUMERIC.has(field.split('.').pop()!);
  out.push({ field, kind: t === null || (sumsDecide && numeric) ? 'spe_better' : 'spe_worse' });
}

/** The checks of today's reading, as the excise module runs them before it knows the company. */
function todayCheckCodes(today: TodayReading): string[] {
  const lines: CheckLine[] = today.parsed.lines.map((l) => ({
    ...l,
    id: `line:${l.position}`,
    excludedReason: null,
  }));
  return checkInvoice(
    {
      kind: today.parsed.kind,
      number: today.parsed.number,
      issueDate: today.parsed.issueDate,
      taxable: today.parsed.taxable,
      vat: today.parsed.vat,
      total: today.parsed.total,
      creditOfId: null,
      customerVatFound: null,
      supplierKnown: today.supplierKnown,
      reader: today.reader,
      duplicateOf: null,
    },
    lines,
    { knownPlates: new Set(), accepted: [] },
  )
    .filter((i) => i.code !== 'NEW_PLATE' && i.code !== 'CREDIT_NOTE_LINK')
    .map((i) => i.code);
}

const plainOf = (line: NonNullable<Extraction['lines']>[number]): PlainLine =>
  Object.fromEntries(LINE_FIELDS.map((f) => [f, line[f]?.value ?? null])) as PlainLine;

/**
 * The lines are paired by what identifies a refuelling (amount, litres, date), then the rest in
 * order by amount or date. A line of today with no pair is missing in SPE, a line of SPE with no
 * pair is one more: better only if SPE's invoice adds up. When SPE's invoices add up and today's
 * does not (`sumsDecide`), the lines are paired only by what identifies them, and a line of today
 * with no pair is one SPE rightly left out (today's reader splits rows it cannot read into pieces).
 */
function compareLines(
  today: readonly PlainLine[],
  spe: readonly PlainLine[],
  speAddsUp: boolean,
  sumsDecide: boolean,
  out: ShadowDifference[],
): void {
  const key = (l: PlainLine) =>
    [norm('amount', l.amount), norm('liters', l.liters), l.refuelDate].join('|');
  const pairOf = new Map<number, number>();
  const used = new Set<number>();
  today.forEach((t, i) => {
    const j = spe.findIndex((s, k) => !used.has(k) && key(s) === key(t));
    if (j >= 0) {
      pairOf.set(i, j);
      used.add(j);
    }
  });
  today.forEach((t, i) => {
    if (pairOf.has(i) || sumsDecide) return;
    const j = spe.findIndex(
      (s, k) =>
        !used.has(k) &&
        ((norm('amount', t.amount) !== null &&
          norm('amount', t.amount) === norm('amount', s.amount)) ||
          (t.refuelDate !== null && t.refuelDate === s.refuelDate)),
    );
    if (j >= 0) {
      pairOf.set(i, j);
      used.add(j);
    }
  });
  today.forEach((t, i) => {
    const j = pairOf.get(i);
    if (j === undefined) {
      out.push({ field: `lines.${i + 1}`, kind: sumsDecide ? 'spe_better' : 'spe_worse' });
      return;
    }
    for (const f of LINE_FIELDS) {
      compareValue(`lines.${i + 1}.${f}`, t[f], spe[j][f], out, sumsDecide);
    }
  });
  spe.forEach((_, k) => {
    if (!used.has(k)) {
      out.push({ field: `spe_lines.${k + 1}`, kind: speAddsUp ? 'spe_better' : 'spe_worse' });
    }
  });
}

/** Pure: today's reading against the documents SPE read from the same pages. */
export function diffReadings(today: TodayReading, drafts: readonly Extraction[]): ShadowResult {
  if (drafts.length > 1) {
    const blocking = drafts.flatMap((d, i) => [
      ...new Set(
        fuelInvoiceChecks(d)
          .filter((c) => c.severity === 'BLOCKING')
          .map((c) => `documents.${i + 1}.${c.code}`),
      ),
    ]);
    return {
      layoutId: drafts[0].meta?.layoutId ?? null,
      documents: drafts.length,
      outcome: 'DOCUMENTS',
      differences: blocking
        .map((field) => ({ field, kind: 'spe_check' as const }))
        .slice(0, MAX_DIFFERENCES),
    };
  }
  const differences: ShadowDifference[] = [];
  const speChecks = drafts.map((d) => fuelInvoiceChecks(d).map((c) => c.code));
  const speAddsUp = speChecks.every((codes) => !codes.some((c) => MATH_CHECKS.has(c)));
  const todayCodes = new Set(todayCheckCodes(today));
  const todayAddsUp = ![...todayCodes].some((c) => MATH_CHECKS.has(c));
  const sumsDecide = speAddsUp && !todayAddsUp;
  const todayLines: PlainLine[] = today.parsed.lines.map(
    (l) => Object.fromEntries(LINE_FIELDS.map((f) => [f, l[f]])) as PlainLine,
  );
  compareLines(
    todayLines,
    drafts.flatMap((d) => (d.lines ?? []).map(plainOf)),
    speAddsUp,
    sumsDecide,
    differences,
  );

  if (drafts.length === 1) {
    const d = drafts[0].data;
    const p = today.parsed;
    const speKind = d.documentKind?.value;
    compareValue(
      'header.kind',
      p.kind === 'CREDIT_NOTE' ? 'credit_note' : 'invoice',
      speKind ?? null,
      differences,
    );
    compareValue('header.number', p.number, d.documentNumber?.value ?? null, differences);
    compareValue('header.issueDate', p.issueDate, d.documentDate?.value ?? null, differences);
    compareValue('header.taxable', p.taxable, d.taxable?.value ?? null, differences, sumsDecide);
    compareValue('header.vat', p.vat, d.vat?.value ?? null, differences, sumsDecide);
    compareValue('header.total', p.total, d.total?.value ?? null, differences, sumsDecide);
  }

  const speCodes = new Set(speChecks.flat());
  for (const code of todayCodes) {
    if (!speCodes.has(code)) differences.push({ field: `checks.${code}`, kind: 'spe_better' });
  }
  for (const code of speCodes) {
    if (!todayCodes.has(code)) differences.push({ field: `checks.${code}`, kind: 'spe_worse' });
  }

  const unique = [...new Map(differences.map((x) => [`${x.field}:${x.kind}`, x])).values()];
  const outcome: ExciseShadowOutcome = unique.some((x) => x.kind === 'spe_worse')
    ? 'SPE_WORSE'
    : unique.length > 0
      ? 'SPE_BETTER'
      : 'SAME';
  return {
    layoutId: drafts[0]?.meta?.layoutId ?? null,
    documents: drafts.length,
    outcome,
    differences: unique.slice(0, MAX_DIFFERENCES),
  };
}

/** SPE reads the pages already read, with the excise catalog of the suppliers, and compares. */
export async function compareWithSpe(db: PrismaClient, today: TodayReading): Promise<ShadowResult> {
  registerExcisePerception();
  const schema = findSchema(FUEL_INVOICE_SCHEMA_ID)!.schema;
  const pages = [...today.pages];
  const vatNumbers = [
    ...new Set([...pages.join('\n').matchAll(/\b(?:IT)?(\d{11})\b/gi)].map((m) => m[1])),
  ];
  const suppliers = await suppliersOf(db, vatNumbers);
  const drafts = extractFuelInvoice(
    [{ mediaId: 'shadow', readBy: ENGINE_OF[today.readBy], pages }],
    schema,
    { suppliers },
  );
  return diffReadings(today, drafts);
}

/** A code that says what went wrong, never the message (it could hold text of the document). */
const errorCodeOf = (err: unknown) =>
  (err instanceof Error ? err.name : 'unknown').replace(/[^\w]/g, '').slice(0, 40) || 'unknown';

/**
 * Compares and keeps the result (once per invoice: a new comparison replaces the old one). Never
 * throws: a failure is kept as FAILED with a code, and the upload goes on as today.
 */
export async function recordShadow(
  db: PrismaClient,
  invoice: { id: string; orgId: string },
  origin: 'UPLOAD' | 'BACKFILL',
  today: TodayReading,
): Promise<ShadowResult> {
  let result: ShadowResult;
  try {
    result = await compareWithSpe(db, today);
  } catch (err: unknown) {
    result = {
      layoutId: null,
      documents: 0,
      outcome: 'FAILED',
      differences: [],
      errorCode: errorCodeOf(err),
    };
  }
  const row = {
    origin,
    todayReader: today.reader,
    layoutId: result.layoutId,
    documents: result.documents,
    outcome: result.outcome,
    differences: result.differences as unknown as Prisma.InputJsonValue,
    errorCode: result.errorCode ?? null,
  };
  try {
    await db.exciseInvoiceShadow.upsert({
      where: { invoiceId: invoice.id },
      create: { orgId: invoice.orgId, invoiceId: invoice.id, ...row },
      update: { ...row, createdAt: new Date() },
    });
  } catch (err: unknown) {
    log.warn({ invoiceId: invoice.id, code: errorCodeOf(err) }, 'excise shadow not recorded');
  }
  return result;
}

// --- the invoices uploaded before, and the report -------------------------------------------------

type TextLayer = {
  extract(
    content: Buffer,
    options: { maxPages: number; minTextChars: number },
  ): Promise<{ text: string | null; pageTexts?: string[] | null }>;
};
type FileStore = { read(orgId: string, storagePath: string): Promise<Buffer> };

export type BackfillCounts = {
  invoices: number;
  compared: number;
  alreadyCompared: number;
  noFile: number;
  scanned: number;
  failed: number;
};

/**
 * Decision 2a: the invoices uploaded before the comparison, read again once from the PDF kept in the
 * company's archive (the same file, by its fingerprint), only when the PDF has its text: no OCR, no
 * external service. `again`: also the invoices already compared; `orgId`: one organization only.
 */
export async function backfillShadow(
  db: PrismaClient,
  files: FileStore,
  pdf: TextLayer,
  options: { again?: boolean; orgId?: string } = {},
): Promise<BackfillCounts> {
  const counts: BackfillCounts = {
    invoices: 0,
    compared: 0,
    alreadyCompared: 0,
    noFile: 0,
    scanned: 0,
    failed: 0,
  };
  const invoices = await db.exciseInvoice.findMany({
    // An XML is read by SPE only (F4): there is nothing to compare.
    where: { format: { not: 'XML' }, ...(options.orgId ? { orgId: options.orgId } : {}) },
    select: { id: true, orgId: true, contentHash: true, shadow: { select: { id: true } } },
    orderBy: { createdAt: 'asc' },
  });
  for (const invoice of invoices) {
    counts.invoices += 1;
    if (invoice.shadow && !options.again) {
      counts.alreadyCompared += 1;
      continue;
    }
    const version = await db.companyDocumentVersion.findFirst({
      where: { orgId: invoice.orgId, contentHash: invoice.contentHash },
      select: { storagePath: true },
    });
    if (!version) {
      counts.noFile += 1;
      continue;
    }
    try {
      const content = await files.read(invoice.orgId, version.storagePath);
      const layer = await pdf.extract(content, { maxPages: 0, minTextChars: 200 });
      if (layer.text === null) {
        counts.scanned += 1;
        continue;
      }
      const pages = layer.pageTexts ?? [layer.text];
      const today = await readWithTodayRules(db, pages);
      const result = await recordShadow(db, invoice, 'BACKFILL', {
        pages,
        readBy: 'TEXT',
        ...today,
      });
      if (result.outcome === 'FAILED') counts.failed += 1;
      else counts.compared += 1;
    } catch (err: unknown) {
      counts.failed += 1;
      log.warn({ invoiceId: invoice.id, code: errorCodeOf(err) }, 'excise shadow backfill failed');
    }
  }
  return counts;
}

/** Today's reader on the pages, as uploadInvoice runs it (readWithToday, without a cycle). */
async function readWithTodayRules(db: PrismaClient, pages: readonly string[]) {
  const { readWithToday } = await import('../excise-invoices.service.js');
  const { supplier, reader, parsed } = await readWithToday(db, pages);
  return { reader, parsed, supplierKnown: supplier !== null };
}

export type ShadowReport = {
  byOutcome: Array<{ outcome: ExciseShadowOutcome; layoutId: string | null; count: number }>;
  byOrganization: Array<{
    orgId: string;
    total: number;
    documents: number;
    worse: number;
    failed: number;
  }>;
  worseFields: Array<{ field: string; count: number }>;
};

/** Counts only: by outcome and layout, by organization, and the fields where SPE read worse. */
export async function shadowReport(db: PrismaClient): Promise<ShadowReport> {
  const rows = await db.exciseInvoiceShadow.findMany({
    select: { orgId: true, outcome: true, layoutId: true, differences: true },
  });
  const byOutcome = new Map<string, ShadowReport['byOutcome'][number]>();
  const byOrg = new Map<string, ShadowReport['byOrganization'][number]>();
  const worse = new Map<string, number>();
  for (const r of rows) {
    const k = `${r.outcome}|${r.layoutId ?? ''}`;
    const o = byOutcome.get(k) ?? { outcome: r.outcome, layoutId: r.layoutId, count: 0 };
    o.count += 1;
    byOutcome.set(k, o);
    const g = byOrg.get(r.orgId) ?? {
      orgId: r.orgId,
      total: 0,
      documents: 0,
      worse: 0,
      failed: 0,
    };
    g.total += 1;
    if (r.outcome === 'DOCUMENTS') g.documents += 1;
    if (r.outcome === 'SPE_WORSE') g.worse += 1;
    if (r.outcome === 'FAILED') g.failed += 1;
    byOrg.set(r.orgId, g);
    for (const d of (r.differences ?? []) as ShadowDifference[]) {
      if (d.kind !== 'spe_worse') continue;
      // lines.3.plate → lines.N.plate: the field, not the line.
      const field = d.field.replace(/\.\d+(?=\.|$)/g, '.N');
      worse.set(field, (worse.get(field) ?? 0) + 1);
    }
  }
  return {
    byOutcome: [...byOutcome.values()].sort((a, b) => b.count - a.count),
    byOrganization: [...byOrg.values()].sort((a, b) => b.total - a.total),
    worseFields: [...worse.entries()]
      .map(([field, count]) => ({ field, count }))
      .sort((a, b) => b.count - a.count),
  };
}
