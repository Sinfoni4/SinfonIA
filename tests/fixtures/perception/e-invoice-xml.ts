/**
 * Dato di prova (SPE F4): e-invoices in XML (FatturaPA), built from the text of the SdI print of the
 * invented invoices, so the XML and its prints say the same; and the signed envelope (.p7m) around
 * a file, with an invented signature. No real file is in the repository.
 */
import { PRINT_CUSTOMER_VAT, PRINT_SUPPLIER_VAT } from './fuel-prints.js';

export type XmlRow = {
  description: string;
  quantity?: string;
  price?: string;
  total: string;
  /** Elements of the row, before and after its fixed ones. */
  codes?: string;
  discount?: string;
  period?: string;
  other?: string;
};
export type XmlInvoice = {
  type?: string;
  number: string;
  date: string;
  total: string | null;
  summary: Array<[taxable: string, vat: string]>;
  rows: XmlRow[];
};

const escape = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const tag = (name: string, value: string | null | undefined) =>
  value === null || value === undefined ? '' : `<${name}>${escape(value)}</${name}>`;

export const plateData = (plate: string, date?: string) =>
  `<AltriDatiGestionali><TipoDato>TARGA</TipoDato>${tag('RiferimentoTesto', plate)}${tag('RiferimentoData', date)}</AltriDatiGestionali>`;
export const articleCode = (type: string, value: string) =>
  `<CodiceArticolo>${tag('CodiceTipo', type)}${tag('CodiceValore', value)}</CodiceArticolo>`;

const party = (vat: string, name: string) =>
  `<DatiAnagrafici><IdFiscaleIVA><IdPaese>IT</IdPaese><IdCodice>${vat}</IdCodice></IdFiscaleIVA><Anagrafica>${tag('Denominazione', name)}</Anagrafica></DatiAnagrafici>`;

function body(v: XmlInvoice): string {
  const rows = v.rows
    .map(
      (r, i) =>
        `<DettaglioLinee><NumeroLinea>${i + 1}</NumeroLinea>${r.codes ?? ''}${tag('Descrizione', r.description)}${tag('Quantita', r.quantity)}${r.quantity ? '<UnitaMisura>LT</UnitaMisura>' : ''}${r.period ?? ''}${tag('PrezzoUnitario', r.price ?? r.total)}${r.discount ?? ''}${tag('PrezzoTotale', r.total)}<AliquotaIVA>22.00</AliquotaIVA>${r.other ?? ''}</DettaglioLinee>`,
    )
    .join('\n');
  const summary = v.summary
    .map(
      ([taxable, vat]) =>
        `<DatiRiepilogo><AliquotaIVA>22.00</AliquotaIVA>${tag('ImponibileImporto', taxable)}${tag('Imposta', vat)}</DatiRiepilogo>`,
    )
    .join('');
  return `<FatturaElettronicaBody><DatiGenerali><DatiGeneraliDocumento>${tag('TipoDocumento', v.type ?? 'TD24')}<Divisa>EUR</Divisa>${tag('Data', v.date)}${tag('Numero', v.number)}${tag('ImportoTotaleDocumento', v.total)}</DatiGeneraliDocumento></DatiGenerali><DatiBeniServizi>${rows}${summary}</DatiBeniServizi><Allegati><NomeAttachment>prova.pdf</NomeAttachment><Attachment>JVBERi0xLjQ=</Attachment></Allegati></FatturaElettronicaBody>`;
}

export function invoiceXml(invoices: XmlInvoice[], encoding = 'UTF-8'): string {
  return `<?xml version="1.0" encoding="${encoding}"?>
<p:FatturaElettronica versione="FPR12" xmlns:p="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2">
<FatturaElettronicaHeader><DatiTrasmissione><IdTrasmittente><IdPaese>IT</IdPaese><IdCodice>09876543210</IdCodice></IdTrasmittente></DatiTrasmissione><CedentePrestatore>${party(PRINT_SUPPLIER_VAT, 'Consorzio di prova & figli (dato di prova)')}</CedentePrestatore><CessionarioCommittente>${party(PRINT_CUSTOMER_VAT, 'Autotrasporti di prova (dato di prova)')}</CessionarioCommittente></FatturaElettronicaHeader>
${invoices.map(body).join('\n')}
</p:FatturaElettronica>`;
}

/** The invoices of the text of an SdI print, as the XML it was printed from. */
export function invoicesOfPrint(pages: string[]): XmlInvoice[] {
  const lines = pages.join('\n').split('\n');
  const starts = lines.flatMap((l, i) => (l === 'FATTURA ELETTRONICA' ? [i] : []));
  return starts.map((from, k) => {
    const part = lines.slice(from, starts[k + 1]);
    const after = (label: string, text = part) =>
      text
        .find((l) => l.startsWith(label))
        ?.slice(label.length)
        .trim();
    const at = part.flatMap((l, i) => (/\blinea: \d+$/.test(l) ? [i] : []));
    const end = part.findIndex((l) => l.startsWith('Dati di riepilogo'));
    const all = (label: string) =>
      part.filter((l) => l.startsWith(label)).map((l) => l.slice(label.length).trim());
    const vat = all('Totale imposta:');
    return {
      type: /TD\d\d$/.exec(after('Tipo documento:')!)![0],
      number: after('Numero documento:')!,
      date: after('Data documento:')!.slice(-10),
      total: after('Importo totale documento:')!,
      summary: all('Totale imponibile/importo:').map((t, i) => [t, vat[i]]),
      rows: at.map((start, i) => {
        const row = part.slice(start, at[i + 1] ?? end);
        return {
          description: after('Descrizione bene/servizio:', row)!,
          quantity: after('Quantità:', row)!,
          price: after('Valore unitario:', row)!,
          total: after('Valore totale:', row)!,
        };
      }),
    };
  });
}

// --- the signed envelope ---------------------------------------------------------------------------

function der(tagByte: number, ...parts: Buffer[]): Buffer {
  const content = Buffer.concat(parts);
  const n = content.length;
  const length =
    n < 0x80
      ? [n]
      : n < 0x100
        ? [0x81, n]
        : n < 0x10000
          ? [0x82, n >> 8, n & 0xff]
          : [0x83, n >> 16, (n >> 8) & 0xff, n & 0xff];
  return Buffer.concat([Buffer.from([tagByte, ...length]), content]);
}
/** Indefinite length, closed by two zeros (BER, as some signing programs write). */
const open = (tagByte: number, ...parts: Buffer[]) =>
  Buffer.concat([Buffer.from([tagByte, 0x80]), ...parts, Buffer.from([0, 0])]);

const oid = (hex: string) => Buffer.from(hex, 'hex');
const SIGNED = oid('06092a864886f70d010702');
const DATA = oid('06092a864886f70d010701');
const VERSION = der(0x02, Buffer.from([1]));
const DIGESTS = der(0x31, der(0x30, oid('0609608648016503040201')));
const SIGNERS = der(0x31, der(0x30, VERSION, der(0x04, Buffer.from('firma di prova'))));

export function p7m(content: Buffer, form: 'der' | 'ber' | 'detached' = 'der'): Buffer {
  if (form === 'detached') {
    return der(0x30, SIGNED, der(0xa0, der(0x30, VERSION, DIGESTS, der(0x30, DATA), SIGNERS)));
  }
  if (form === 'der') {
    const encap = der(0x30, DATA, der(0xa0, der(0x04, content)));
    return der(0x30, SIGNED, der(0xa0, der(0x30, VERSION, DIGESTS, encap, SIGNERS)));
  }
  const pieces: Buffer[] = [];
  for (let i = 0; i < content.length; i += 1000) {
    pieces.push(der(0x04, content.subarray(i, i + 1000)));
  }
  const encap = open(0x30, DATA, open(0xa0, open(0x24, ...pieces)));
  return open(0x30, SIGNED, open(0xa0, open(0x30, VERSION, DIGESTS, encap, SIGNERS)));
}
