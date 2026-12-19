/**
 * SPE F1a (ADR-012): a scanned PDF read with the OCR of the server keeps its pages, so each line of
 * a fuel invoice points to the page it is on. The lines read stay the same as when the pages came
 * as one block. Dato di prova: the anonymized SAVO invoice of the fixtures.
 */
import { describe, expect, it } from 'vitest';

import { DocumentTextExtractor, type OcrEngine } from '../src/ai/ocr/text-extraction.js';
import { parseInvoice } from '../src/core/excise/excise-invoice-parser.js';
import { readInvoicePdf, type InvoiceReaders } from '../src/core/excise/excise-invoice-reader.js';

import { savoPlainText } from './fixtures/excise/savo-invoice.js';

import type { ImagePreprocessor, PdfExtractor } from '../src/ai/ocr/document-worker.js';

/** The SAVO text cut in two pages, at the second block of refuellings. */
function twoPages(): [string, string] {
  const lines = savoPlainText()[0].split('\n');
  const blocks = lines.flatMap((l, i) => (/^Erogazioni Scheda/i.test(l) ? [i] : []));
  expect(blocks.length).toBeGreaterThan(1);
  const cut = blocks[1];
  return [lines.slice(0, cut).join('\n'), lines.slice(cut).join('\n')];
}

const scannedPdf = Buffer.from('%PDF-1.7 scanned');

function worker(pages: number): PdfExtractor & ImagePreprocessor {
  return {
    extract: () =>
      Promise.resolve({
        totalPages: pages,
        text: null,
        images: Array.from({ length: pages }, (_, i) => Buffer.from(`page-${i + 1}`)),
      }),
    preprocess: (image: Buffer) => Promise.resolve(image),
    terminate: () => Promise.resolve(),
  };
}

describe('OCR of a scanned PDF, page by page', () => {
  it('gives the text of each page, and the same joined text as before', async () => {
    const pages = ['prima pagina 01/07/2026', 'seconda pagina 1.234,56'];
    const ocrEngine: OcrEngine = {
      recognize: (image: Buffer) => {
        const n = Number(/page-(\d+)/.exec(image.toString())![1]);
        return Promise.resolve({ text: pages[n - 1], confidence: 90 });
      },
      terminate: () => Promise.resolve(),
    };
    const extractor = new DocumentTextExtractor({ ocrEngine, documentWorker: worker(2) });
    const result = await extractor.extract(scannedPdf, 'pdf');
    expect(result).toMatchObject({
      source: 'ocr_pdf',
      pages: 2,
      ocrPages: 2,
      text: pages.join('\n'),
      pageTexts: pages,
    });
  });

  it('leaves the PDFs with a text layer as they were', async () => {
    const documentWorker: PdfExtractor & ImagePreprocessor = {
      ...worker(1),
      extract: () =>
        Promise.resolve({ totalPages: 1, text: 'testo', images: [], pageTexts: ['testo'] }),
    };
    const ocrEngine: OcrEngine = {
      recognize: () => Promise.reject(new Error('no OCR for a text layer')),
      terminate: () => Promise.resolve(),
    };
    const result = await new DocumentTextExtractor({ ocrEngine, documentWorker }).extract(
      scannedPdf,
      'pdf',
    );
    expect(result.source).toBe('pdf_text');
    expect(result.pageTexts).toBeUndefined();
  });
});

describe('a scanned fuel invoice read on the server', () => {
  const readers = (local: { text: string; pages: number; pageTexts?: string[] }) =>
    ({
      pdf: worker(2),
      mistral: null,
      tesseract: { extract: () => Promise.resolve(local) },
    }) as unknown as InvoiceReaders;

  it('keeps the page of each line, with the same lines as one block', async () => {
    const pages = twoPages();
    const text = await readInvoicePdf(
      scannedPdf,
      readers({ text: pages.join('\n'), pages: 2, pageTexts: pages }),
      {
        cloudOcr: false,
      },
    );
    expect(text).toMatchObject({ format: 'PDF_IMAGE', readBy: 'TESSERACT', totalPages: 2 });
    expect(text.pages).toEqual(pages);

    const byPage = parseInvoice(text.pages, 'SAVO');
    const oneBlock = parseInvoice([pages.join('\n')], 'SAVO');
    const withoutPage = (l: { page: number }) => ({ ...l, page: 0 });
    expect(byPage.lines.map(withoutPage)).toEqual(oneBlock.lines.map(withoutPage));
    expect({ ...byPage, lines: [] }).toEqual({ ...oneBlock, lines: [] });

    const pagesOfLines = new Set(byPage.lines.map((l) => l.page));
    expect([...pagesOfLines].sort()).toEqual([1, 2]);
    // The block opened on page 2 has all its lines there.
    const secondBlock = byPage.lines.find((l) => l.page === 2)!.block;
    expect(byPage.lines.filter((l) => l.block === secondBlock).every((l) => l.page === 2)).toBe(
      true,
    );
  });

  it('falls back to one block when the reader gives no pages', async () => {
    const pages = twoPages();
    const text = await readInvoicePdf(scannedPdf, readers({ text: pages.join('\n'), pages: 2 }), {
      cloudOcr: false,
    });
    expect(text.pages).toEqual([pages.join('\n')]);
  });
});
