/**
 * SPE F3a: the shadow comparison of the excise invoices (dato di prova).
 * - SAVO, in every form and on the tampered copies: SPE reads the same, nothing to keep.
 * - The generic reader: the same or better (the plates of the cards).
 * - Three invoices in one PDF: SPE finds the three.
 * - What is kept is the name of the field and the kind only: never a value.
 * - With PostgreSQL: the upload keeps the comparison when it is on, nothing when it is off, and goes
 *   on as today when the comparison fails; the invoices uploaded before are read again from the
 *   archive only when the PDF has its text.
 */
import { createHash, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DocumentWorker } from '../src/ai/ocr/document-worker.js';
import { extractFuelInvoice } from '../src/ai/perception/layouts/index.js';
import {
  findSchema,
  type Extraction,
  type SupplierMatch,
} from '../src/ai/perception/schemas/index.js';
import { parseInvoice, type InvoiceReader } from '../src/core/excise/excise-invoice-parser.js';
import { uploadInvoice } from '../src/core/excise/excise-invoices.service.js';
import {
  FUEL_INVOICE_SCHEMA_ID,
  registerExcisePerception,
} from '../src/core/excise/perception/register.js';
import {
  backfillShadow,
  diffReadings,
  shadowReport,
  type TodayReading,
} from '../src/core/excise/perception/shadow.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';

import {
  SUPPLIER_VAT,
  savoMarkdown,
  savoPdf,
  savoPlainText,
  type SavoOptions,
} from './fixtures/excise/savo-invoice.js';
import {
  assoSoftwarePages,
  PRINT_SUPPLIER_VAT,
  sdiPages,
} from './fixtures/perception/fuel-prints.js';

import type { PrismaClient } from '@prisma/client';

registerExcisePerception();
const schema = findSchema(FUEL_INVOICE_SCHEMA_ID)!.schema;
const SAVO_CATALOG: SupplierMatch[] = [{ vatNumber: SUPPLIER_VAT, layoutId: 'savo.v1' }];

const todayOf = (pages: string[], reader: InvoiceReader, supplierKnown: boolean): TodayReading => ({
  pages,
  readBy: 'TEXT',
  reader,
  supplierKnown,
  parsed: parseInvoice(pages, reader),
});
const speOf = (pages: string[], suppliers: SupplierMatch[] = []) =>
  extractFuelInvoice([{ mediaId: 'm', readBy: 'text', pages }], schema, { suppliers });
const drafts0Plate = (pages: string[]) => speOf(pages, SAVO_CATALOG)[0].lines![0].plate.value;
/** Only names of fields and kinds: no value can hide in them. */
const FIELD = /^(lines\.\d+(\.[a-zA-Z]+)?|spe_lines\.\d+|header\.[a-zA-Z]+|checks\.[A-Z_]+)$/;

const TAMPERED: Array<[string, SavoOptions]> = [
  ['as issued', {}],
  [
    'litres × price not the amount',
    { edit: (f) => void (f.blocchi[0].gasolio[0].importo = '520.00') },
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

describe('the shadow comparison (SPE F3a)', () => {
  describe.each([
    ['Markdown', savoMarkdown],
    ['text', savoPlainText],
  ])('SAVO from the %s', (_name, form) => {
    it.each(TAMPERED)('%s: the same, nothing to keep', (_case, options) => {
      const pages = form(options);
      const result = diffReadings(todayOf(pages, 'SAVO', true), speOf(pages, SAVO_CATALOG));
      expect(result).toEqual({
        layoutId: 'savo.v1',
        documents: 1,
        outcome: 'SAME',
        differences: [],
      });
    });
  });

  it('the generic reader: the same values, and the plates today does not find', () => {
    const pages = savoPlainText();
    const result = diffReadings(todayOf(pages, 'GENERIC', false), speOf(pages));
    expect(result.outcome).toBe('SPE_BETTER');
    expect(result.differences.length).toBeGreaterThan(0);
    expect(result.differences.every((d) => d.kind === 'spe_better')).toBe(true);
    expect(result.differences.map((d) => d.field)).toContain('lines.1.plate');
  });

  it.each([
    ['AssoSoftware', assoSoftwarePages],
    ['SdI', sdiPages],
  ])('three invoices in one %s PDF: SPE finds the three', (_name, pages) => {
    const result = diffReadings(todayOf(pages(), 'GENERIC', false), speOf(pages()));
    expect(result.documents).toBe(3);
    // Today's reader mixes the three into one that does not add up; SPE's three add up.
    expect(result.outcome).toBe('DOCUMENTS');
    expect(result.differences).toEqual([]);
  });

  it('several invoices: nothing to compare, only the blocking checks of each (F3c)', () => {
    const drafts = speOf(sdiPages());
    drafts[1].lines![0].plate = { ...drafts[1].lines![0].plate, value: null };
    const result = diffReadings(todayOf(sdiPages(), 'GENERIC', false), drafts);
    expect(result).toMatchObject({
      outcome: 'DOCUMENTS',
      differences: [{ field: 'documents.2.PLATE_MISSING', kind: 'spe_check' }],
    });
  });

  it('a value SPE loses, or reads differently, is worse', () => {
    const pages = savoPlainText();
    const drafts: Extraction[] = speOf(pages, SAVO_CATALOG);
    drafts[0].lines![0].plate = { ...drafts[0].lines![0].plate, value: null };
    drafts[0].lines![1].price = { ...drafts[0].lines![1].price, value: '9.999' };
    const result = diffReadings(todayOf(pages, 'SAVO', true), drafts);
    expect(result.outcome).toBe('SPE_WORSE');
    expect(result.differences).toEqual(
      expect.arrayContaining([
        { field: 'lines.1.plate', kind: 'spe_worse' },
        { field: 'lines.2.price', kind: 'spe_worse' },
      ]),
    );
  });

  it('a line SPE does not find is worse; a line more is better only if the invoice adds up', () => {
    const pages = savoPlainText();
    const fewer = speOf(pages, SAVO_CATALOG);
    fewer[0].lines!.splice(0, 1);
    expect(diffReadings(todayOf(pages, 'SAVO', true), fewer).differences).toEqual(
      expect.arrayContaining([{ field: 'lines.1', kind: 'spe_worse' }]),
    );
    const today = todayOf(pages, 'SAVO', true);
    today.parsed.lines.splice(0, 1);
    const more = diffReadings(today, speOf(pages, SAVO_CATALOG));
    expect(more.differences).toEqual(
      expect.arrayContaining([{ field: 'spe_lines.1', kind: 'spe_better' }]),
    );
  });

  it('numbers written differently are the same number', () => {
    const pages = savoPlainText();
    const drafts = speOf(pages, SAVO_CATALOG);
    const liters = drafts[0].lines![0].liters;
    drafts[0].lines![0].liters = { ...liters, value: `${liters.value}0` };
    expect(diffReadings(todayOf(pages, 'SAVO', true), drafts).outcome).toBe('SAME');
  });

  it('when only SPE adds up, the sums decide the numbers, never a plate', () => {
    const pages = savoPlainText();
    const today = todayOf(pages, 'SAVO', true);
    const tampered = today.parsed.lines.find((l) => l.liters !== null)!;
    tampered.amount = String(Number(tampered.amount) + 10);
    tampered.plate = 'ZZ999ZZ';
    const result = diffReadings(today, speOf(pages, SAVO_CATALOG));
    expect(result.differences).toEqual(
      expect.arrayContaining([
        { field: `lines.${tampered.position}`, kind: 'spe_better' },
        { field: 'checks.LINE_MATH', kind: 'spe_better' },
      ]),
    );
    const plate = drafts0Plate(pages);
    const samePlace = todayOf(pages, 'SAVO', true);
    samePlace.parsed.lines[0].price = '9.999';
    samePlace.parsed.lines[0].plate = plate === 'ZZ999ZZ' ? 'YY999YY' : 'ZZ999ZZ';
    const mixed = diffReadings(samePlace, speOf(pages, SAVO_CATALOG));
    expect(mixed.differences).toEqual(
      expect.arrayContaining([
        { field: 'lines.1.price', kind: 'spe_better' },
        { field: 'lines.1.plate', kind: 'spe_worse' },
      ]),
    );
  });

  it('keeps only names of fields and kinds, never a value', () => {
    const pages = savoPlainText();
    const results = [
      diffReadings(todayOf(pages, 'GENERIC', false), speOf(pages)),
      diffReadings(todayOf(sdiPages(), 'GENERIC', false), speOf(sdiPages())),
    ];
    const all = JSON.stringify(results.map((r) => r.differences));
    for (const r of results) expect(r.differences.every((d) => FIELD.test(d.field))).toBe(true);
    for (const secret of [SUPPLIER_VAT, PRINT_SUPPLIER_VAT, 'AB123CD', '2026-']) {
      expect(all).not.toContain(secret);
    }
  });
});

const DATABASE_URL = process.env.DATABASE_URL;

describe.runIf(Boolean(DATABASE_URL))('the shadow comparison with PostgreSQL (SPE F3a)', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let worker: DocumentWorker;
  let orgId = '';
  let userId = '';
  const actor = () => ({ orgId, userId });
  const readers = () => ({
    pdf: worker,
    mistral: null,
    tesseract: { extract: () => Promise.reject(new Error('mai chiamato')) },
  });
  /** A different PDF each time (the excise module refuses the same file twice). */
  const pdf = async (seed: string) => {
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.load(await savoPdf());
    doc.setTitle(seed);
    return Buffer.from(await doc.save());
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    worker = new DocumentWorker();
    orgId = (
      await new TenantRepository(prisma).createTenant({
        name: `Ombra SPE ${run} (dato di prova)`,
        module: 'artisan',
      })
    ).id;
    await prisma.tenant.update({
      where: { id: orgId },
      data: { enabledFeatures: ['excise_refund'] },
    });
    userId = (
      await new UserRepository(prisma).createUser(orgId, {
        email: `f3a-${run}@spe.local`,
        role: 'ADMIN',
      })
    ).id;
    await prisma.exciseSupplier.upsert({
      where: { vatNumber: SUPPLIER_VAT },
      create: {
        name: 'Consorzio S.A.V.O. (dato di prova)',
        vatNumber: SUPPLIER_VAT,
        plantType: 'ROAD',
        dateRule: 'REFUEL',
        reader: 'SAVO',
      },
      update: { reader: 'SAVO', archivedAt: null },
    });
  });

  afterAll(async () => {
    await worker?.terminate();
    await prisma?.tenant.delete({ where: { id: orgId } }).catch(() => undefined);
    await prisma?.$disconnect();
  });

  it('keeps the comparison of an uploaded invoice when it is on', async () => {
    const detail = await uploadInvoice(
      prisma,
      actor(),
      { fileName: 'savo.pdf', content: await pdf(`on-${run}`) },
      { readers: readers(), archive: null, shadow: true },
    );
    const shadow = await prisma.exciseInvoiceShadow.findUnique({ where: { invoiceId: detail.id } });
    expect(shadow).toMatchObject({
      orgId,
      origin: 'UPLOAD',
      todayReader: 'SAVO',
      layoutId: 'savo.v1',
      documents: 1,
      outcome: 'SAME',
      differences: [],
      errorCode: null,
    });
  });

  it('keeps nothing when it is off', async () => {
    const detail = await uploadInvoice(
      prisma,
      actor(),
      { fileName: 'savo.pdf', content: await pdf(`off-${run}`) },
      { readers: readers(), archive: null },
    );
    expect(await prisma.exciseInvoiceShadow.count({ where: { invoiceId: detail.id } })).toBe(0);
  });

  it('a failed comparison never changes the upload', async () => {
    const before = await uploadInvoice(
      prisma,
      actor(),
      { fileName: 'savo.pdf', content: await pdf(`base-${run}`) },
      { readers: readers(), archive: null },
    );
    // The catalog of the suppliers fails only for SPE: today's reader is not touched.
    const { registerSupplierCatalog } = await import('../src/ai/perception/schemas/index.js');
    const { resetDomainRegistrations } = await import('../src/ai/perception/schemas/index.js');
    registerSupplierCatalog(() => Promise.reject(new TypeError('catalogo non raggiungibile')));
    try {
      const detail = await uploadInvoice(
        prisma,
        actor(),
        { fileName: 'savo.pdf', content: await pdf(`fail-${run}`) },
        { readers: readers(), archive: null, shadow: true },
      );
      expect({ state: detail.state, lines: detail.lines.length }).toEqual({
        state: before.state,
        lines: before.lines.length,
      });
      const shadow = await prisma.exciseInvoiceShadow.findUnique({
        where: { invoiceId: detail.id },
      });
      expect(shadow).toMatchObject({ outcome: 'FAILED', errorCode: 'TypeError', differences: [] });
    } finally {
      resetDomainRegistrations();
      registerExcisePerception();
    }
  });

  it('reads again the invoices uploaded before, from the archive, only when the PDF has text', async () => {
    const content = await pdf(`old-${run}`);
    const old = await uploadInvoice(
      prisma,
      actor(),
      { fileName: 'savo.pdf', content },
      { readers: readers(), archive: null },
    );
    const contentHash = createHash('sha256').update(content).digest('hex');
    const document = await prisma.companyDocument.create({
      data: {
        orgId,
        title: 'Fattura carburante (dato di prova)',
        category: 'invoice',
        source: 'archive',
        versions: {
          create: {
            orgId,
            version: 1,
            fileName: 'savo.pdf',
            mimeType: 'application/pdf',
            fileSize: content.length,
            storagePath: `excise/${run}.pdf`,
            contentHash,
          },
        },
      },
    });
    const store = {
      read: (o: string, p: string) =>
        o === orgId && p === `excise/${run}.pdf`
          ? Promise.resolve(content)
          : Promise.reject(new Error('file non trovato')),
    };
    const scansOnly = {
      extract: () => Promise.resolve({ text: null, pageTexts: null }),
    };
    // A scan: not read (no OCR in the backfill).
    const skipped = await backfillShadow(prisma, store, scansOnly, { orgId });
    expect(skipped).toMatchObject({ scanned: 1, compared: 0 });
    expect(await prisma.exciseInvoiceShadow.count({ where: { invoiceId: old.id } })).toBe(0);

    const counts = await backfillShadow(prisma, store, worker, { orgId });
    expect(counts).toMatchObject({ compared: 1, scanned: 0 });
    expect(
      await prisma.exciseInvoiceShadow.findUnique({ where: { invoiceId: old.id } }),
    ).toMatchObject({
      origin: 'BACKFILL',
      outcome: 'SAME',
    });
    // Once: a second run leaves it, unless asked again.
    const again = await backfillShadow(prisma, store, worker, { orgId });
    expect(again.compared).toBe(0);

    const report = await shadowReport(prisma);
    const mine = report.byOrganization.find((o) => o.orgId === orgId)!;
    expect(mine).toMatchObject({ worse: 0 });
    expect(JSON.stringify(report)).not.toContain(SUPPLIER_VAT);
    await prisma.companyDocument.delete({ where: { id: document.id } });
  });
});
