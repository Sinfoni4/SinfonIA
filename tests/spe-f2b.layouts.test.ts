/**
 * SPE F2b: the layouts of the fuel invoices (dato di prova).
 * - SAVO the same: `savo.v1` gives the lines, header and checks of the excise reader of today, from
 *   Markdown, text and PDF, and on the tampered copies of its tests.
 * - The two prints of the same three invoices (anonymized copies of the real ones): three drafts
 *   each, the same lines and headers, every invoice adding up.
 * - The generic reader: no worse than today's on SAVO, and the six invented layouts read.
 * - The supplier chosen with no silent choice; the checks registered by the excise module.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DocumentWorker } from '../src/ai/ocr/document-worker.js';
import { findLayout, layoutsOf, registerLayout } from '../src/ai/perception/layouts/catalog.js';
import { extractFuelInvoice, readDocument, textLines } from '../src/ai/perception/layouts/index.js';
import { LayoutDefinition } from '../src/ai/perception/layouts/layout.js';
import {
  checksOf,
  findSchema,
  type DocumentText,
  type Extraction,
  type SupplierMatch,
} from '../src/ai/perception/schemas/index.js';
import { checkInvoice, type CheckLine } from '../src/core/excise/excise-invoice-checks.js';
import { parseInvoice } from '../src/core/excise/excise-invoice-parser.js';
import {
  FUEL_INVOICE_SCHEMA_ID,
  fuelInvoiceChecks,
  registerExcisePerception,
} from '../src/core/excise/perception/register.js';

import {
  SUPPLIER_VAT,
  savoMarkdown,
  savoPdf,
  savoPlainText,
  type SavoOptions,
} from './fixtures/excise/savo-invoice.js';
import { asMarkdown, asText, LAYOUT_CASES } from './fixtures/perception/fuel-layouts.js';
import {
  assoSoftwarePages,
  expectedOf,
  PRINT_INVOICES,
  PRINT_SUPPLIER_VAT,
  printPdf,
  sdiPages,
} from './fixtures/perception/fuel-prints.js';

registerExcisePerception();
const schema = findSchema(FUEL_INVOICE_SCHEMA_ID)!.schema;

const doc = (pages: string[], readBy: DocumentText['readBy'] = 'text'): DocumentText => ({
  mediaId: 'm1',
  readBy,
  pages,
});
const extract = (
  pages: string[],
  suppliers: SupplierMatch[] = [],
  readBy?: DocumentText['readBy'],
) => extractFuelInvoice([doc(pages, readBy)], schema, { suppliers });
const SAVO_CATALOG: SupplierMatch[] = [{ vatNumber: SUPPLIER_VAT, layoutId: 'savo.v1' }];

/** The rows of a draft as plain values, in the shape of the excise reader. */
const rowsOf = (d: Extraction) =>
  (d.lines ?? []).map((l) => ({
    product: l.product.value,
    block: l.block.value,
    plate: l.plate.value,
    refuelDate: l.refuelDate.value,
    refuelTime: l.refuelTime.value,
    liters: l.liters.value,
    price: l.price.value,
    amount: l.amount.value,
    litersDerived: l.litersDerived.value === 'true',
  }));
const headerOf = (d: Extraction) => ({
  number: d.data.documentNumber.value,
  issueDate: d.data.documentDate.value,
  taxable: d.data.taxable.value,
  vat: d.data.vat.value,
  total: d.data.total.value,
});
const codes = (d: Extraction) => fuelInvoiceChecks(d).map((c) => c.code);

let worker: DocumentWorker;
beforeAll(() => {
  worker = new DocumentWorker();
});
afterAll(async () => {
  await worker.terminate();
});
const pdfPages = async (content: Buffer) =>
  (await worker.extract(content, { maxPages: 0, minTextChars: 200 })).pageTexts ?? [];

describe('the layouts (SPE F2b)', () => {
  it('registers the four layouts, checked when loaded', () => {
    expect(
      ['generic.v1', 'savo.v1', 'assosoftware.v1', 'fatturapa_sdi.v1'].map(
        (id) => findLayout(id)?.kind,
      ),
    ).toEqual(['generic', 'supplier', 'print', 'print']);
    expect(
      layoutsOf('print')
        .map((l) => l.id)
        .sort(),
    ).toEqual(['assosoftware.v1', 'fatturapa_sdi.v1']);
  });

  it('refuses a wrong layout when it is registered, never later', () => {
    const savo = findLayout('savo.v1')!;
    expect(() => LayoutDefinition.parse({ ...savo, id: 'prova.v1', block: '([A-Z' })).toThrow();
    expect(() => LayoutDefinition.parse({ ...savo, id: 'prova.v1', kind: 'print' })).toThrow(
      /riconoscerla/,
    );
    expect(() =>
      LayoutDefinition.parse({
        ...savo,
        id: 'prova.v1',
        products: [{ match: 'X', product: 'BENZINA' }],
      }),
    ).toThrow();
    expect(() => LayoutDefinition.parse({ ...savo, id: 'Prova' })).toThrow();
    expect(() => registerLayout(savo)).toThrow('già registrato');
  });
});

// --- SAVO the same as today ------------------------------------------------------------------------

const TAMPERED: Array<[string, SavoOptions]> = [
  ['as issued', {}],
  [
    'litres × price not the amount',
    { edit: (f) => void (f.blocchi[0].gasolio[0].importo = '520.00') },
  ],
  [
    'contribution not the litres',
    { edit: (f) => void (f.blocchi[0].contributo_carburante!.litri = '2000.00') },
  ],
  ['urea not the litres', { edit: (f) => void (f.blocchi[1].contributo_urea!.litri = '70.00') }],
  ['a line missing', { edit: (f) => void f.blocchi[0].gasolio.pop() }],
  ['a plate not Italian', { edit: (f) => void (f.blocchi[1].targa = 'X1234') }],
  [
    'a refuelling after the invoice',
    { edit: (f) => void (f.blocchi[0].gasolio[0].data = '2026-08-02') },
  ],
  ['a credit note', { creditNote: true }],
];

/** The checks of today on what today's reader read, as the excise module registers them. */
function todayChecks(pages: string[]) {
  const parsed = parseInvoice(pages, 'SAVO');
  const lines: CheckLine[] = parsed.lines.map((l) => ({
    ...l,
    id: `line:${l.position}`,
    excludedReason: null,
  }));
  return checkInvoice(
    {
      kind: parsed.kind,
      number: parsed.number,
      issueDate: parsed.issueDate,
      taxable: parsed.taxable,
      vat: parsed.vat,
      total: parsed.total,
      creditOfId: null,
      customerVatFound: null,
      supplierKnown: true,
      reader: 'SAVO',
      duplicateOf: null,
    },
    lines,
    { knownPlates: new Set(), accepted: [] },
  )
    .filter((i) => i.code !== 'NEW_PLATE' && i.code !== 'CREDIT_NOTE_LINK')
    .map((i) => ({ code: i.code, severity: i.severity, message: i.message, ref: i.ref }));
}

describe('SAVO read by savo.v1 as by the excise reader of today', () => {
  describe.each([
    ['Markdown of an OCR', savoMarkdown],
    ['text layer', savoPlainText],
  ])('from the %s', (_name, form) => {
    it.each(TAMPERED)('%s: the same lines, header and checks', (_case, options) => {
      const pages = form(options);
      const today = parseInvoice(pages, 'SAVO');
      const [d] = extract(pages, SAVO_CATALOG);
      expect(d.meta).toEqual({
        layoutId: 'savo.v1',
        layoutKind: 'supplier',
        supplierInCatalog: true,
      });
      expect(rowsOf(d)).toEqual(
        today.lines.map((l) => ({
          product: l.product,
          block: l.block,
          plate: l.plate,
          refuelDate: l.refuelDate,
          refuelTime: l.refuelTime,
          liters: l.liters,
          price: l.price,
          amount: l.amount,
          litersDerived: l.litersDerived,
        })),
      );
      expect(headerOf(d)).toEqual({
        number: today.number,
        issueDate: today.issueDate,
        taxable: today.taxable,
        vat: today.vat,
        total: today.total,
      });
      expect(d.data.documentKind.value).toBe(
        today.kind === 'CREDIT_NOTE' ? 'credit_note' : 'invoice',
      );
      expect(
        fuelInvoiceChecks(d).map((c) => ({
          code: c.code,
          severity: c.severity,
          message: c.message,
          ref: c.ref,
        })),
      ).toEqual(todayChecks(pages));
    });
  });

  it('from the PDF: the same as today on the same pages', async () => {
    const pages = await pdfPages(await savoPdf());
    const today = parseInvoice(pages, 'SAVO');
    const [d] = extract(pages, SAVO_CATALOG);
    expect(rowsOf(d).map((r) => [r.plate, r.liters, r.amount])).toEqual(
      today.lines.map((l) => [l.plate, l.liters, l.amount]),
    );
    expect(codes(d)).toEqual([]);
  });

  it('keeps for every value the page and line it was read from', () => {
    const [d] = extract(savoPlainText(), SAVO_CATALOG);
    const first = d.lines![0].liters;
    expect(first.source).toBe('layout_rule');
    expect(first.evidence).toEqual([
      expect.objectContaining({
        mediaId: 'm1',
        page: 1,
        text: expect.stringMatching(/^GASOLIO del 03\.07\.2026/) as string,
      }),
    ]);
    expect(d.data.total.evidence[0]).toMatchObject({
      page: 1,
      text: expect.stringMatching(/^Totale Fattura/) as string,
    });
  });
});

describe('the generic reader on SAVO: no worse than today', () => {
  it.each([
    ['Markdown', savoMarkdown],
    ['text', savoPlainText],
  ])('%s: the same values, and the plates of the cards found', (_name, form) => {
    const pages = form();
    const today = parseInvoice(pages, 'GENERIC');
    const [d] = extract(pages);
    expect(d.meta?.layoutId).toBe('generic.v1');
    const rows = rowsOf(d);
    expect(rows.map((r) => [r.product, r.refuelDate, r.liters, r.price, r.amount])).toEqual(
      today.lines.map((l) => [l.product, l.refuelDate, l.liters, l.price, l.amount]),
    );
    rows.forEach((r, i) => {
      if (today.lines[i].plate) expect(r.plate).toBe(today.lines[i].plate);
    });
    expect(rows.filter((r) => r.plate).length).toBeGreaterThan(
      today.lines.filter((l) => l.plate).length,
    );
    expect(headerOf(d)).toEqual({
      number: today.number,
      issueDate: today.issueDate,
      taxable: today.taxable,
      vat: today.vat,
      total: today.total,
    });
  });
});

// --- the two prints of the same three invoices -----------------------------------------------------

describe('the AssoSoftware and SdI prints of three invoices in one PDF', () => {
  const expected = PRINT_INVOICES.map(expectedOf);
  const plain = (d: Extraction) =>
    rowsOf(d).map((r) => {
      const { litersDerived, ...rest } = r;
      expect(litersDerived).toBe(false);
      return rest;
    });

  it.each([
    ['AssoSoftware', 'assosoftware.v1', assoSoftwarePages],
    ['SdI', 'fatturapa_sdi.v1', sdiPages],
  ] as const)('%s: one draft per invoice, every line and header read', (_name, layoutId, pages) => {
    const drafts = extract(pages());
    expect(drafts.map((d) => d.meta?.layoutId)).toEqual([layoutId, layoutId, layoutId]);
    drafts.forEach((d, i) => {
      expect(plain(d)).toEqual(expected[i].rows);
      expect({
        documentNumber: d.data.documentNumber.value,
        documentDate: d.data.documentDate.value,
        taxable: d.data.taxable.value,
        vat: d.data.vat.value,
        total: d.data.total.value,
        supplierVat: d.data.supplierVat.value,
      }).toEqual(expected[i].header);
      // Every invoice adds up; only the supplier, not in the catalog here, is said.
      expect(codes(d)).toEqual(['SUPPLIER_UNKNOWN']);
    });
  });

  it('the two prints give the same lines and headers, also from the PDFs', async () => {
    const asso = extract(await pdfPages(await printPdf(assoSoftwarePages())));
    const sdi = extract(await pdfPages(await printPdf(sdiPages())));
    expect(asso).toHaveLength(3);
    expect(sdi).toHaveLength(3);
    expect(asso.map(plain)).toEqual(sdi.map(plain));
    expect(asso.map((d) => headerOf(d))).toEqual(sdi.map((d) => headerOf(d)));
    expect(asso.map(plain)).toEqual(expected.map((e) => e.rows));
  });

  it('reads «1.815» of the SdI print as 1,815 euro, not 1815', () => {
    const [d] = extract(sdiPages());
    expect(d.lines![0].price.value).toBe('1.815');
    expect(d.lines![0].liters.value).toBe('440.01');
  });

  it('takes the supplier after «cedente/prestatore», not the transmitter or the customer', () => {
    for (const d of [...extract(sdiPages()), ...extract(assoSoftwarePages())]) {
      expect(d.data.supplierVat).toMatchObject({
        value: PRINT_SUPPLIER_VAT,
        resolution: { status: 'matched' },
      });
    }
  });

  it('a supplier in the catalog with no rules of its own: the print, and nothing to say', () => {
    const drafts = extract(sdiPages(), [{ vatNumber: PRINT_SUPPLIER_VAT, layoutId: null }]);
    expect(drafts.map((d) => d.meta?.supplierInCatalog)).toEqual([true, true, true]);
    expect(drafts.flatMap(codes)).toEqual([]);
  });

  it('a row with its numbers tampered is sent to a person', () => {
    const pages = assoSoftwarePages().map((p) =>
      p.replace('440,01 1,815 LT 22,00 798,62', '440,01 1,815 LT 22,00 789,62'),
    );
    const [d] = extract(pages);
    expect(codes(d)).toEqual(expect.arrayContaining(['LINE_MATH', 'TOTALS']));
  });
});

// --- six layouts of suppliers with no rules of their own -------------------------------------------

describe('the generic reader on six layouts', () => {
  describe.each(LAYOUT_CASES.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    it.each([
      ['text layer', asText, 'text'],
      ['OCR', asMarkdown, 'mistral_ocr'],
    ] as const)('as %s', (_form, form, readBy) => {
      const [d] = extract(form(c), [], readBy);
      const { rows, ...header } = c.expected;
      expect(d.meta?.layoutId).toBe('generic.v1');
      expect(
        rowsOf(d).map((r) => ({
          product: r.product,
          plate: r.plate,
          refuelDate: r.refuelDate,
          liters: r.liters,
          price: r.price,
          amount: r.amount,
        })),
      ).toEqual(rows);
      expect({
        documentKind: d.data.documentKind.value,
        documentNumber: d.data.documentNumber.value,
        documentDate: d.data.documentDate.value,
        taxable: d.data.taxable.value,
        vat: d.data.vat.value,
        total: d.data.total.value,
      }).toEqual(header);
      // A supplier with no rules: a person checks the lines (as today); nothing else is wrong.
      expect(codes(d)).toEqual(['SUPPLIER_UNKNOWN', 'GENERIC_READER']);
      if (readBy !== 'text') expect(d.checks.map((x) => x.code)).toEqual(['READ_BY_OCR']);
    });
  });

  it('leaves empty what it does not find, and never makes up a value', () => {
    const [d] = extract([
      ['Fornitura gasolio di prova (dato di prova)', 'GASOLIO del 02.03.2026 litri ?'].join('\n'),
    ]);
    // The line naming a product only is not a row; the row with no numbers keeps them empty.
    expect(rowsOf(d)).toEqual([
      expect.objectContaining({
        product: 'DIESEL',
        refuelDate: '2026-03-02',
        liters: null,
        price: null,
        amount: null,
      }),
    ]);
    expect(headerOf(d)).toEqual({
      number: null,
      issueDate: null,
      taxable: null,
      vat: null,
      total: null,
    });
    expect(codes(d)).toEqual(
      expect.arrayContaining([
        'NUMBER_MISSING',
        'ISSUE_DATE_MISSING',
        'LINE_INCOMPLETE',
        'TOTALS_MISSING',
      ]),
    );
  });
});

// --- the supplier, with no silent choice ------------------------------------------------------------

describe('which layout reads the invoice', () => {
  beforeAll(() => {
    // A second supplier with rules of its own, recognized by a word of the SAVO fixture.
    if (!findLayout('prova_consorzio.v1')) {
      registerLayout({
        ...findLayout('savo.v1')!,
        id: 'prova_consorzio.v1',
        title: 'Fornitore di prova',
        recognize: { anchors: ['Autoparco'], min: 1 },
      });
    }
  });

  it('one supplier of the catalog with its layout: that layout', () => {
    expect(extract(savoPlainText(), SAVO_CATALOG)[0].meta?.layoutId).toBe('savo.v1');
  });

  it('none, or one with no layout: the generic reader (decision 3)', () => {
    expect(extract(savoPlainText())[0].meta).toMatchObject({
      layoutId: 'generic.v1',
      supplierInCatalog: false,
    });
    expect(
      extract(savoPlainText(), [{ vatNumber: SUPPLIER_VAT, layoutId: null }])[0].meta,
    ).toMatchObject({
      layoutId: 'generic.v1',
      supplierInCatalog: true,
    });
  });

  it('two with different layouts: the one whose words are in the text', () => {
    const catalog = [...SAVO_CATALOG, { vatNumber: '09876543210', layoutId: 'prova_consorzio.v1' }];
    expect(extract(savoPlainText(), catalog)[0].meta?.layoutId).toBe('prova_consorzio.v1');
  });

  it('two that cannot be told apart: the generic reader and a person decides', () => {
    const catalog = [...SAVO_CATALOG, { vatNumber: '09876543210', layoutId: 'prova_consorzio.v1' }];
    const pages = savoPlainText().map((p) => p.replace('Autoparco', 'Parco'));
    const [d] = extract(pages, catalog);
    expect(d.meta?.layoutId).toBe('generic.v1');
    expect(d.checks).toEqual([
      expect.objectContaining({
        code: 'SUPPLIER_AMBIGUOUS',
        severity: 'BLOCKING',
        acceptable: true,
      }),
    ]);
  });

  it('the excise module registers its checks once, however many times it starts', () => {
    registerExcisePerception();
    registerExcisePerception();
    expect(checksOf(FUEL_INVOICE_SCHEMA_ID)).toEqual([fuelInvoiceChecks]);
  });

  it('a file with no text gives one empty draft for a person', () => {
    const drafts = extractFuelInvoice([], schema, { suppliers: [] });
    expect(drafts).toHaveLength(1);
    expect(drafts[0].data.documentKind.value).toBeNull();
  });

  it('reads the same text the same way (the engine has no state between documents)', () => {
    const lines = textLines(doc(savoPlainText()));
    const a = readDocument(findLayout('savo.v1')!, lines);
    const b = readDocument(findLayout('savo.v1')!, lines);
    expect(a.rows).toEqual(b.rows);
  });
});
