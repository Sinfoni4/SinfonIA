import { isoDay } from '../shared/normalize/index.js';

import { unwrapP7m } from './p7m.js';
import { childrenOf, EInvoiceError, find, parseXml, textAt, type XmlNode } from './xml-tree.js';

/**
 * SPE F4: the electronic invoices of a file (FatturaPA, technical specifications 1.9.1 of the SdI;
 * the changes of 1.10, from 11/01/2027, do not touch these fields). A file holds one header and one
 * or more bodies: one invoice each. Every value comes from its own field; what is missing, or is not
 * in the form of the specifications, stays null.
 *
 * Each invoice also has a text, written here with the labels of the SdI print: it is what a person
 * reads next to the data, and what the evidence points to (page = the invoice, line = its line).
 */

export type EInvoiceLine = {
  description: string;
  codes: Array<{ type: string; value: string }>;
  quantity: string | null;
  unitPrice: string | null;
  /** A discount or a surcharge changes the unit price. */
  discounted: boolean;
  total: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  other: Array<{ type: string; text: string | null; date: string | null }>;
  /** The line of `text` of each value. */
  at: {
    description: number;
    codes: number[];
    quantity?: number;
    unitPrice?: number;
    total?: number;
    /** The dedicated fields: period and «AltriDatiGestionali». */
    dedicated: number[];
  };
};

export type EInvoice = {
  documentType: string | null;
  number: string | null;
  date: string | null;
  /** Sums of the VAT summary. */
  taxable: string | null;
  vat: string | null;
  total: string | null;
  supplierVat: string | null;
  customerVat: string | null;
  lines: EInvoiceLine[];
  text: string[];
  at: {
    documentType: number[];
    number: number[];
    date: number[];
    taxable: number[];
    vat: number[];
    total: number[];
    supplierVat: number[];
    customerVat: number[];
  };
};

const MAX_INVOICES = 100;

/** «1.81500000» → «1.815»: the decimals that say something, at least two. */
export function decimal(raw: string | null): string | null {
  const m = raw === null ? null : /^(-?)(\d{1,12})(?:\.(\d{1,8}))?$/.exec(raw);
  if (!m) return null;
  const int = m[2].replace(/^0+(?=\d)/, '');
  return `${m[1]}${int}.${(m[3] ?? '').replace(/0+$/, '').padEnd(2, '0')}`;
}

function day(raw: string | null): string | null {
  // xs:date may carry a time zone: «2026-10-31+01:00».
  const m = raw === null ? null : /^(\d{4})-(\d{2})-(\d{2})(?:Z|[+-]\d{2}:\d{2})?$/.exec(raw);
  return m ? isoDay(m[3], m[2], m[1]) : null;
}

/** In cents, exact; null when a summary row has no readable amount. */
function sum(values: Array<string | null>): string | null {
  if (values.length === 0 || values.some((v) => v === null)) return null;
  return (values.reduce((s, v) => s + Math.round(Number(v) * 100), 0) / 100).toFixed(2);
}

function vatOf(party: XmlNode | null): string | null {
  const country = textAt(party, 'DatiAnagrafici/IdFiscaleIVA/IdPaese');
  const code = textAt(party, 'DatiAnagrafici/IdFiscaleIVA/IdCodice');
  return country?.toUpperCase() === 'IT' && code && /^\d{11}$/.test(code) ? code : null;
}

function nameOf(party: XmlNode | null): string | null {
  const who = find(party, 'DatiAnagrafici/Anagrafica');
  return (
    textAt(who, 'Denominazione') ??
    ([textAt(who, 'Nome'), textAt(who, 'Cognome')].filter(Boolean).join(' ') || null)
  );
}

function invoiceOf(header: XmlNode, body: XmlNode): EInvoice {
  const text: string[] = [];
  /** The line written (1-based), or none when there is nothing to write. */
  const add = (label: string, value: string | null): number | undefined =>
    value === null ? undefined : text.push(`${label}: ${value}`);
  const lineOf = (n: number | undefined) => (n === undefined ? [] : [n]);

  const supplier = find(header, 'CedentePrestatore');
  const customer = find(header, 'CessionarioCommittente');
  const general = find(body, 'DatiGenerali/DatiGeneraliDocumento');
  const supplierVat = vatOf(supplier);
  const customerVat = vatOf(customer);
  const itVat = (v: string | null) => (v ? `IT${v}` : null);

  text.push('FATTURA ELETTRONICA', 'Dati del cedente / prestatore');
  const atSupplier = add('Identificativo fiscale ai fini IVA', itVat(supplierVat));
  add('Denominazione', nameOf(supplier));
  text.push('Dati del cessionario / committente');
  const atCustomer = add('Identificativo fiscale ai fini IVA', itVat(customerVat));
  add('Denominazione', nameOf(customer));

  text.push('Dati generali del documento');
  const documentType = textAt(general, 'TipoDocumento');
  const number = textAt(general, 'Numero');
  const date = day(textAt(general, 'Data'));
  const total = decimal(textAt(general, 'ImportoTotaleDocumento'));
  const atType = add('Tipo documento', documentType);
  const atDate = add('Data documento', date);
  const atNumber = add('Numero documento', number);
  const atTotal = add('Importo totale documento', total);

  const goods = find(body, 'DatiBeniServizi');
  const lines = childrenOf(goods, 'DettaglioLinee').map((row, i): EInvoiceLine => {
    const description = textAt(row, 'Descrizione') ?? '';
    const codes = childrenOf(row, 'CodiceArticolo').flatMap((c) => {
      const [type, value] = [textAt(c, 'CodiceTipo'), textAt(c, 'CodiceValore')];
      return type && value ? [{ type, value }] : [];
    });
    const other = childrenOf(row, 'AltriDatiGestionali').flatMap((o) => {
      const type = textAt(o, 'TipoDato');
      if (!type) return [];
      const date = day(textAt(o, 'RiferimentoData'));
      return [{ type, text: textAt(o, 'RiferimentoTesto'), date }];
    });
    const quantity = decimal(textAt(row, 'Quantita'));
    const unitPrice = decimal(textAt(row, 'PrezzoUnitario'));
    const rowTotal = decimal(textAt(row, 'PrezzoTotale'));
    add('Nr. linea', textAt(row, 'NumeroLinea') ?? String(i + 1));
    const atCodes = codes.map((c) => text.push(`Codice articolo: ${c.type} ${c.value}`));
    const atDescription = text.push(`Descrizione bene/servizio: ${description}`);
    const atQuantity = add('Quantità', quantity);
    add('Unità di misura', textAt(row, 'UnitaMisura'));
    const atPrice = add('Valore unitario', unitPrice);
    const discounts = childrenOf(row, 'ScontoMaggiorazione');
    for (const d of discounts) {
      const percent = textAt(d, 'Percentuale');
      add(
        'Sconto o maggiorazione',
        `${textAt(d, 'Tipo') ?? ''} ${percent ? `${percent}%` : (textAt(d, 'Importo') ?? '')}`.trim(),
      );
    }
    const atRowTotal = add('Valore totale', rowTotal);
    add('IVA (%)', textAt(row, 'AliquotaIVA'));
    const periodStart = day(textAt(row, 'DataInizioPeriodo'));
    const periodEnd = day(textAt(row, 'DataFinePeriodo'));
    const dedicated = [
      ...lineOf(add('Data inizio periodo', periodStart)),
      ...lineOf(add('Data fine periodo', periodEnd)),
      ...other.map((o) =>
        text.push(`Altri dati gestionali: ${[o.type, o.text, o.date].filter(Boolean).join(' ')}`),
      ),
    ];
    return {
      description,
      codes,
      quantity,
      unitPrice,
      discounted: discounts.length > 0,
      total: rowTotal,
      periodStart,
      periodEnd,
      other,
      at: {
        description: atDescription,
        ...(atQuantity ? { quantity: atQuantity } : {}),
        ...(atPrice ? { unitPrice: atPrice } : {}),
        ...(atRowTotal ? { total: atRowTotal } : {}),
        codes: atCodes,
        dedicated,
      },
    };
  });

  text.push('Dati di riepilogo per aliquota IVA e natura');
  const atTaxable: number[] = [];
  const atVat: number[] = [];
  const summary = childrenOf(goods, 'DatiRiepilogo').map((row) => {
    const taxable = decimal(textAt(row, 'ImponibileImporto'));
    const vat = decimal(textAt(row, 'Imposta'));
    add('IVA (%)', textAt(row, 'AliquotaIVA'));
    add('Natura operazioni', textAt(row, 'Natura'));
    atTaxable.push(...lineOf(add('Totale imponibile/importo', taxable)));
    atVat.push(...lineOf(add('Totale imposta', vat)));
    return { taxable, vat };
  });

  return {
    documentType,
    number,
    date,
    taxable: sum(summary.map((s) => s.taxable)),
    vat: sum(summary.map((s) => s.vat)),
    total,
    supplierVat,
    customerVat,
    lines,
    text,
    at: {
      documentType: lineOf(atType),
      number: lineOf(atNumber),
      date: lineOf(atDate),
      taxable: atTaxable,
      vat: atVat,
      total: lineOf(atTotal),
      supplierVat: lineOf(atSupplier),
      customerVat: lineOf(atCustomer),
    },
  };
}

/** The invoices of an `.xml` or `.xml.p7m` file; an `EInvoiceError` when it is not one. */
export function readEInvoices(content: Buffer): EInvoice[] {
  const root = parseXml(unwrapP7m(content));
  if (root.name === 'FatturaElettronicaSemplificata') throw new EInvoiceError('xml_simplified');
  const header = find(root, 'FatturaElettronicaHeader');
  const bodies = childrenOf(root, 'FatturaElettronicaBody');
  if (root.name !== 'FatturaElettronica' || !header || bodies.length === 0) {
    throw new EInvoiceError('xml_not_invoice');
  }
  if (bodies.length > MAX_INVOICES) throw new EInvoiceError('xml_too_complex');
  return bodies.map((body) => invoiceOf(header, body));
}
