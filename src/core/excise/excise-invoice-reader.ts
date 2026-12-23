import { DocumentWorker, type PdfExtractor } from '../../ai/ocr/document-worker.js';
import { PdfOcrError, type PdfOcr } from '../../ai/ocr/mistral-ocr.js';
import { DocumentTextExtractor, TesseractOcrEngine } from '../../ai/ocr/text-extraction.js';

/**
 * Fase ART-A2a (ART-32): the text of a fuel invoice in PDF, page by page.
 * - A PDF with text (exported by Argo): its text layer, read on the server; nothing leaves it.
 * - A scanned PDF: Mistral OCR (EU), when the server has it and the company did not turn it off;
 *   otherwise, or when Mistral fails, Tesseract on the server. Tesseract loses columns of the
 *   SAVO invoices (litres, plate): the checks then send the invoice to a person.
 */

export type InvoiceText = {
  format: 'PDF_TEXT' | 'PDF_IMAGE' | 'XML';
  readBy: 'TEXT' | 'MISTRAL' | 'TESSERACT' | 'XML';
  pages: string[];
  totalPages: number;
};

export type InvoiceReaders = {
  pdf: PdfExtractor;
  /** Null when the server has no Mistral OCR (EXCISE_CLOUD_OCR off). */
  mistral: PdfOcr | null;
  tesseract: {
    extract(
      content: Buffer,
      kind: 'pdf',
    ): Promise<{ text: string; pages: number; pageTexts?: string[] }>;
  };
};

// A real invoice has hundreds of characters of text; a scan has none or a few stray ones.
const MIN_TEXT_CHARS = 200;
// Scanned pages read on the server, at most (the OCR of a page takes seconds).
const MAX_SCANNED_PAGES = 6;

let defaults: InvoiceReaders | null = null;

/** The readers of the server: one PDF worker and one Tesseract, created at the first invoice. */
export function defaultInvoiceReaders(mistral: PdfOcr | null): InvoiceReaders {
  if (!defaults) {
    const pdf = new DocumentWorker();
    const extractor = new DocumentTextExtractor({
      ocrEngine: new TesseractOcrEngine(),
      maxOcrPdfPages: MAX_SCANNED_PAGES,
      documentWorker: pdf,
    });
    defaults = { pdf, mistral: null, tesseract: extractor };
  }
  return { ...defaults, mistral };
}

export async function readInvoicePdf(
  content: Buffer,
  readers: InvoiceReaders,
  options: { cloudOcr: boolean },
): Promise<InvoiceText> {
  // maxPages 0: a scan is not rendered here, the OCR below reads it.
  const layer = await readers.pdf.extract(content, { maxPages: 0, minTextChars: MIN_TEXT_CHARS });
  if (layer.text !== null) {
    return {
      format: 'PDF_TEXT',
      readBy: 'TEXT',
      pages: layer.pageTexts ?? [layer.text],
      totalPages: layer.totalPages,
    };
  }
  if (options.cloudOcr && readers.mistral) {
    try {
      const ocr = await readers.mistral.read(content);
      return {
        format: 'PDF_IMAGE',
        readBy: 'MISTRAL',
        pages: ocr.pages,
        totalPages: layer.totalPages,
      };
    } catch (err: unknown) {
      if (!(err instanceof PdfOcrError)) throw err;
      // Mistral down or refusing: read on the server rather than leave the invoice unread.
    }
  }
  const local = await readers.tesseract.extract(content, 'pdf');
  return {
    format: 'PDF_IMAGE',
    readBy: 'TESSERACT',
    // SPE (ADR-012): page by page, so each line keeps its page; one block if the reader gives none.
    pages: local.pageTexts?.length ? local.pageTexts : [local.text],
    totalPages: layer.totalPages,
  };
}
