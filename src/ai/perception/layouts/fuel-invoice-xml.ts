import { normalizePlate } from '../shared/normalize/index.js';

import { findLayout } from './catalog.js';
import { readRecords, type FuelDocument, type RowRecord, type TextLine } from './engine.js';

import type { Product } from './layout.js';
import type { EInvoice, EInvoiceLine } from '../documents/e-invoice.js';
import type { CheckResult } from '../drafts/contracts.js';

/**
 * SPE F4: a fuel invoice from its XML. Header and numbers are those of the fields. The vehicle, the
 * day and the product have no single place, so in this order and with no silent choice:
 * - plate: «AltriDatiGestionali» with TipoDato TARGA (the place the specifications give it) and the
 *   description, read with the rules of the SdI print (SPE F3c). Two different plates: none, and a
 *   person decides. «MezzoTrasporto» is the vehicle that delivers, not the one refuelled: not used;
 * - day: the description, else the date beside the plate, else a period of one day;
 * - product: the description, with the fuel code (CodiceTipo CARB) where it says more or otherwise.
 */

export const XML_LAYOUT_ID = 'fatturapa_xml.v1';
/** The rows of an XML are described in the words of the print. */
const ROW_RULES = 'fatturapa_sdi.v1';

/** CodiceValore of a CARB code (technical specifications 1.9.1, unchanged in 1.10). */
const FUEL_CODES: Readonly<Record<string, Product>> = {
  // Petrol.
  '27101245': 'OTHER',
  '27101249': 'OTHER',
  // Gas oil at least 80% of biological origin.
  '27101942': 'HVO',
  '27101944': 'DIESEL',
  // Gas oil with the colour of a reduced excise duty (farm use): it has no refund.
  '27102011': 'OTHER',
};

const issue = (code: string, message: string, ref: string | null): CheckResult => ({
  code,
  severity: 'BLOCKING',
  message,
  ref,
  acceptable: true,
  accepted: null,
});

function platesOf(line: EInvoiceLine): { plates: string[]; date: string | null } {
  const found = line.other.filter((o) => o.type.trim().toUpperCase() === 'TARGA');
  const plates = found
    .map((o) => normalizePlate(o.text ?? ''))
    .filter((p) => /^[A-Z0-9]{4,12}$/.test(p));
  return { plates: [...new Set(plates)], date: found.find((o) => o.date)?.date ?? null };
}

function recordOf(line: EInvoiceLine, lineAt: (n: number) => TextLine): RowRecord {
  const { plates, date } = platesOf(line);
  const code = line.codes.find((c) => c.type.trim().toUpperCase() === 'CARB')?.value.trim();
  const oneDay =
    line.periodStart && (line.periodEnd ?? line.periodStart) === line.periodStart
      ? line.periodStart
      : null;
  // With a discount the price that gives the amount is the net one.
  const net =
    line.discounted && line.total && line.quantity && Number(line.quantity) !== 0
      ? String(Math.round((Number(line.total) / Number(line.quantity)) * 1e5) / 1e5)
      : line.unitPrice;
  const from = [
    line.at.description,
    ...(code ? line.at.codes : []),
    ...(plates.length || date || oneDay ? line.at.dedicated : []),
    line.at.quantity,
    line.at.unitPrice,
    line.at.total,
  ];
  return {
    description: line.description,
    liters: line.quantity,
    price: net,
    amount: line.total,
    plates,
    date: date ?? oneDay,
    coded: code ? (FUEL_CODES[code] ?? null) : null,
    lines: [...new Set(from)].filter((n): n is number => n !== undefined).map(lineAt),
  };
}

export function readXmlInvoice(
  invoice: EInvoice,
  mediaId: string,
  page: number,
): { doc: FuelDocument; checks: CheckResult[] } {
  const rules = findLayout(ROW_RULES);
  if (!rules) throw new Error('Regole delle righe non registrate');
  const lineAt = (n: number): TextLine => ({
    mediaId,
    page,
    line: n,
    text: invoice.text[n - 1],
    raw: invoice.text[n - 1],
    ocr: false,
  });
  const at = (value: string | null, lines: number[]) =>
    value === null ? null : { value, lines: lines.map(lineAt) };
  const credit = invoice.documentType === 'TD04';
  const { rows, conflicts } = readRecords(
    rules,
    invoice.lines.map((l) => recordOf(l, lineAt)),
    credit,
  );
  const checks = conflicts.map((c) =>
    c.kind === 'plate'
      ? issue(
          'PLATE_CONFLICT',
          `Riga ${c.position}: i campi della fattura e la descrizione hanno targhe diverse. Scrivi quella giusta.`,
          `line:${c.position}`,
        )
      : issue(
          'PRODUCT_CONFLICT',
          `Riga ${c.position}: la descrizione e il codice del carburante non concordano (gasolio, benzina o gasolio agevolato). Non è contata nel rimborso: controllala.`,
          `line:${c.position}`,
        ),
  );
  const vatNumbers = [
    at(invoice.supplierVat, invoice.at.supplierVat),
    at(invoice.customerVat, invoice.at.customerVat),
  ].filter((v) => v !== null);
  return {
    doc: {
      layoutId: XML_LAYOUT_ID,
      kind: credit ? 'CREDIT_NOTE' : 'INVOICE',
      number: at(invoice.number, invoice.at.number),
      issueDate: at(invoice.date, invoice.at.date),
      taxable: at(invoice.taxable, invoice.at.taxable),
      vat: at(invoice.vat, invoice.at.vat),
      total: at(invoice.total, invoice.at.total),
      supplierVat: at(invoice.supplierVat, invoice.at.supplierVat),
      vatNumbers,
      rows,
      lines: invoice.text.map((_, i) => lineAt(i + 1)),
    },
    checks,
  };
}
