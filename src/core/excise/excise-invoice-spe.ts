import { readMedia, type RouterReaders } from '../../ai/perception/documents/router.js';
import { extractFuelInvoice } from '../../ai/perception/layouts/index.js';
import {
  findSchema,
  suppliersOf,
  type Extraction,
  type FieldResult,
} from '../../ai/perception/schemas/index.js';

import { normalizePlate } from './excise-engine.js';
import { FUEL_INVOICE_SCHEMA_ID, registerExcisePerception } from './perception/register.js';

import type { ParsedInvoice, ParsedLine, ParsedProduct } from './excise-invoice-parser.js';
import type { InvoiceReaders, InvoiceText } from './excise-invoice-reader.js';
import type { PrismaClient } from '@prisma/client';

/**
 * SPE F3b: an excise invoice read by the perception engine, for the organizations the platform
 * administrator moved to SPE (excise_settings.reader). The file is read by the router of SPE (text
 * layer; Mistral OCR when the server and the company allow it, with its retries; else Tesseract),
 * and every invoice of the file by the layouts of SPE. Each comes back in the shape of today's
 * reader, so the upload, the checks of the company, the review and the declarations stay as they are.
 */

export type SpeInvoice = {
  parsed: ParsedInvoice;
  supplierVat: string | null;
  layoutId: string | null;
  layoutKind: 'supplier' | 'print' | 'generic' | null;
};

export type SpeReading = {
  text: InvoiceText;
  /** Pages billed by Mistral OCR (OCR_PAGES). */
  cloudPages: number;
  invoices: SpeInvoice[];
};

const READ_BY: Record<string, InvoiceText['readBy']> = {
  text: 'TEXT',
  mistral_ocr: 'MISTRAL',
  tesseract: 'TESSERACT',
};
const PRODUCTS = new Set<ParsedProduct>([
  'DIESEL',
  'HVO',
  'ADBLUE',
  'FUEL_CONTRIBUTION',
  'UREA_CONTRIBUTION',
  'OTHER',
]);
const SOURCE_MAX = 500;

/** The readers of the excise module, as the router of SPE asks for them. */
function routerReaders(readers: InvoiceReaders, file: { totalPages: number }): RouterReaders {
  return {
    // The pages of the PDF, as the excise module keeps them (the OCR may return fewer).
    pdf: {
      extract: async (content, options) => {
        const layer = await readers.pdf.extract(content, options);
        file.totalPages = layer.totalPages;
        return layer;
      },
      terminate: () => readers.pdf.terminate(),
    },
    mistral: readers.mistral,
    tesseract: {
      extract: async (content) => {
        const read = await readers.tesseract.extract(content, 'pdf');
        return {
          text: read.text,
          source: 'ocr_pdf',
          pages: read.pages,
          ocrPages: read.pages,
          ...(read.pageTexts ? { pageTexts: read.pageTexts } : {}),
        };
      },
    },
  };
}

const valueOf = (f: FieldResult | undefined) => f?.value ?? null;

/** The texts the row was read from, and their first page. */
function sourceOf(line: Record<string, FieldResult>): { page: number; sourceText: string } {
  const evidence = ['product', 'liters', 'amount', 'plate']
    .flatMap((k) => line[k]?.evidence ?? [])
    .filter((e, i, all) => all.findIndex((o) => o.page === e.page && o.line === e.line) === i);
  const page = evidence.find((e) => e.page !== undefined)?.page ?? 1;
  const sourceText = evidence
    .map((e) => e.text ?? '')
    .filter(Boolean)
    .join(' · ')
    .slice(0, SOURCE_MAX);
  return { page, sourceText };
}

function lineOf(line: Record<string, FieldResult>, index: number): ParsedLine {
  const product = valueOf(line.product) as ParsedProduct | null;
  const plate = valueOf(line.plate);
  const normalized = plate ? normalizePlate(plate) : null;
  const time = valueOf(line.refuelTime);
  return {
    position: index + 1,
    block: valueOf(line.block),
    // As the database keeps them (excise_invoice_line_plate_format): else a person writes it.
    plate: normalized && /^[A-Z0-9]{4,12}$/.test(normalized) ? normalized : null,
    product: product && PRODUCTS.has(product) ? product : 'OTHER',
    refuelDate: valueOf(line.refuelDate),
    refuelTime: time && /^\d:\d\d$/.test(time) ? `0${time}` : time,
    liters: valueOf(line.liters),
    price: valueOf(line.price),
    amount: valueOf(line.amount),
    litersDerived: valueOf(line.litersDerived) === 'true',
    ...sourceOf(line),
  };
}

export function speInvoiceOf(doc: Extraction, vatNumbers: string[]): SpeInvoice {
  const v = (k: string) => valueOf(doc.data[k]);
  return {
    parsed: {
      kind: v('documentKind') === 'credit_note' ? 'CREDIT_NOTE' : 'INVOICE',
      number: v('documentNumber'),
      issueDate: v('documentDate'),
      vatNumbers,
      taxable: v('taxable'),
      vat: v('vat'),
      total: v('total'),
      lines: (doc.lines ?? []).map(lineOf),
    },
    supplierVat: v('supplierVat'),
    layoutId: doc.meta?.layoutId ?? null,
    layoutKind: doc.meta?.layoutKind ?? null,
  };
}

export async function readWithSpe(
  db: PrismaClient,
  content: Buffer,
  readers: InvoiceReaders,
  options: { cloudOcr: boolean },
): Promise<SpeReading> {
  registerExcisePerception();
  const file = { totalPages: 0 };
  const read = await readMedia(
    { kind: 'PDF', mimeType: 'application/pdf', content },
    // The server has Mistral OCR only with EXCISE_CLOUD_OCR on: then the company decides.
    { mode: readers.mistral ? 'CLOUD_EU' : 'LOCAL_ONLY', orgCloudOcr: options.cloudOcr },
    routerReaders(readers, file),
  );
  const pages = read.pageTexts;
  const text: InvoiceText = {
    format: read.path === 'pdf_text' ? 'PDF_TEXT' : 'PDF_IMAGE',
    readBy: READ_BY[read.readBy] ?? 'TESSERACT',
    pages,
    totalPages: file.totalPages || read.pages,
  };
  const vatNumbers = [
    ...new Set([...pages.join('\n').matchAll(/\b(?:IT)?(\d{11})\b/gi)].map((m) => m[1])),
  ];
  const suppliers = await suppliersOf(db, vatNumbers);
  const schema = findSchema(FUEL_INVOICE_SCHEMA_ID)!.schema;
  const docs = extractFuelInvoice([{ mediaId: 'excise', readBy: read.readBy, pages }], schema, {
    suppliers,
  });
  return {
    text,
    cloudPages: read.cloudPages,
    invoices: docs.map((d) => speInvoiceOf(d, vatNumbers)),
  };
}
