import { readEInvoices, type EInvoice } from '../../ai/perception/documents/e-invoice.js';
import { isP7m } from '../../ai/perception/documents/p7m.js';
import { EInvoiceError, type EInvoiceErrorCode } from '../../ai/perception/documents/xml-tree.js';
import { detectMedia } from '../../ai/perception/intake/detect.js';
import { extractFuelInvoice } from '../../ai/perception/layouts/index.js';
import { findSchema } from '../../ai/perception/schemas/index.js';

import { speInvoiceOf, type SpeReading } from './excise-invoice-spe.js';
import { ExciseError } from './excise-rates.js';
import { FUEL_INVOICE_SCHEMA_ID, registerExcisePerception } from './perception/register.js';

/**
 * SPE F4: the electronic invoice (.xml, or .xml.p7m) uploaded to the excise module. Its values come
 * from their own fields, on the server; the signature of a .p7m is not verified. The XML is never
 * shown as it is: a person reads the text SinfonIA writes from it.
 */

/** Of one file: they are saved together, each with its lines and checks. */
const MAX_INVOICES_PER_FILE = 30;

const MESSAGES: Record<EInvoiceErrorCode, string> = {
  xml_too_large: 'Il file XML supera 5 MB, il limite delle fatture elettroniche',
  xml_malformed: 'Il file XML è incompleto o rovinato: scaricalo di nuovo e riprova',
  xml_encoding: 'Il file XML ha una codifica dei caratteri che non si può leggere',
  xml_doctype: 'Il file XML contiene istruzioni non ammesse in una fattura elettronica',
  xml_too_complex: 'Il file XML è troppo complesso per essere una fattura elettronica',
  xml_not_invoice: 'Il file XML non è una fattura elettronica',
  xml_simplified: 'La fattura elettronica semplificata non si legge ancora: carica il suo PDF',
  p7m_corrupt: 'Il file .p7m è incompleto o rovinato: scaricalo di nuovo e riprova',
  p7m_no_content: 'Il file .p7m contiene solo la firma, senza la fattura: carica il file XML',
};

function invoicesOf(content: Buffer): EInvoice[] {
  try {
    return readEInvoices(content);
  } catch (err: unknown) {
    if (err instanceof EInvoiceError) {
      throw new ExciseError(MESSAGES[err.code], 'EXCISE_INVALID_FILE');
    }
    throw err;
  }
}

export const isEInvoiceFile = (content: Buffer) => detectMedia(content)?.kind === 'XML';

export function readXmlInvoices(content: Buffer): SpeReading {
  registerExcisePerception();
  const invoices = invoicesOf(content);
  if (invoices.length > MAX_INVOICES_PER_FILE) {
    throw new ExciseError(
      `Il file contiene ${invoices.length} fatture: al massimo ${MAX_INVOICES_PER_FILE} per volta`,
      'EXCISE_INVALID_FILE',
    );
  }
  const pages = invoices.map((i) => i.text.join('\n'));
  const docs = extractFuelInvoice(
    [{ mediaId: 'excise', readBy: 'xml', pages, invoices }],
    findSchema(FUEL_INVOICE_SCHEMA_ID)!.schema,
    { suppliers: [] },
  );
  return {
    text: { format: 'XML', readBy: 'XML', pages, totalPages: pages.length },
    cloudPages: 0,
    // One draft for each invoice, in order. The customer has a field of its own: only that counts
    // to say whether the invoice is the company's.
    invoices: docs.map((d, i) => {
      const { customerVat } = invoices[i];
      return speInvoiceOf(d, customerVat ? [customerVat] : []);
    }),
  };
}

export type InvoiceTextView = { lines: string[]; signed: boolean };

/** The invoice as a text to read next to its data, written from the file kept in the archive. */
export function xmlTextView(content: Buffer, documentIndex: number): InvoiceTextView {
  const invoice = invoicesOf(content).at(documentIndex);
  if (!invoice) throw new ExciseError('Fattura non trovata nel file', 'EXCISE_NOT_FOUND', 404);
  return { lines: invoice.text, signed: isP7m(content) };
}

/**
 * A row left out of the refund though its description or its fuel code says diesel (the reader does
 * not choose between them). From the texts kept with the row: farm diesel says so itself.
 */
export function deniedFuel(line: { product: string; sourceText: string }): boolean {
  if (line.product !== 'OTHER') return false;
  if (/\bCARB 2710194[24]\b/.test(line.sourceText)) return true;
  return (
    /\bCARB \d{8}\b/.test(line.sourceText) &&
    /\b(?:gasolio|diesel|hvo)\b/i.test(line.sourceText) &&
    !/agricol|agevolat|denaturat/i.test(line.sourceText)
  );
}

/** No plate, though the row has one in its own field: another one is written elsewhere. */
export const plateUndecided = (line: { plate: string | null; sourceText: string }) =>
  !line.plate && /Altri dati gestionali: TARGA \S/i.test(line.sourceText);
