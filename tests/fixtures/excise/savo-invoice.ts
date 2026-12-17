/**
 * Dato di prova: the text of the anonymized SAVO invoice n. 0001419/2026 (fixture
 * invoice-savo-0001419.anon.json), as a PDF text layer and as the Markdown of an OCR, and a PDF
 * with that text. Never a real invoice of a member.
 */
import { readFileSync } from 'node:fs';

import { PDFDocument, StandardFonts } from 'pdf-lib';

type Row = { data: string; ora?: string; litri: string; prezzo: string; importo: string };
type Block = {
  scheda: string;
  targa: string;
  gasolio: Row[];
  adblue?: Row[];
  contributo_carburante?: { litri: string; prezzo: string; importo: string };
  contributo_urea?: { litri: string; prezzo: string; importo: string };
};
export type SavoFixture = {
  fattura: {
    numero: string;
    data: string;
    imponibile_totale: string;
    totale_fattura: string;
  };
  blocchi: Block[];
};

export const SAVO_FIXTURE = JSON.parse(
  readFileSync(new URL('./invoice-savo-0001419.anon.json', import.meta.url), 'utf8'),
) as SavoFixture;

/** Test VAT numbers: the supplier and the company (dato di prova). */
export const SUPPLIER_VAT = '01234567890';
export const CUSTOMER_VAT = '09876543210';

const it = (v: string, decimals = 2) =>
  Number(v).toLocaleString('it-IT', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
const day = (iso: string) => iso.split('-').reverse().join('.');

export type SavoOptions = {
  fixture?: SavoFixture;
  /** Change the invoice before it is written (tampered copies for the checks). */
  edit?: (f: SavoFixture) => void;
  customerVat?: string;
  creditNote?: boolean;
};

function clone(o: SavoOptions): SavoFixture {
  const f = structuredClone(o.fixture ?? SAVO_FIXTURE);
  o.edit?.(f);
  return f;
}

/** The goods lines of the invoice as cells: description, unit, litres, price, amount. */
function goodsRows(f: SavoFixture): string[][] {
  const rows: string[][] = [];
  for (const b of f.blocchi) {
    rows.push([`Erogazioni Scheda ${b.scheda} - Targa ${b.targa}`, '', '', '', '']);
    for (const g of b.gasolio) {
      rows.push([
        `GASOLIO del ${day(g.data)} - Ore ${g.ora ?? '08:00'} - Km 9`,
        'LT',
        it(g.litri),
        it(g.prezzo, 4),
        it(g.importo),
      ]);
    }
    for (const a of b.adblue ?? []) {
      rows.push([
        `ADBLUE del ${day(a.data)} - Ore ${a.ora ?? '08:05'} - Km 9`,
        'LT',
        it(a.litri),
        it(a.prezzo, 4),
        it(a.importo),
      ]);
    }
    for (const [label, c] of [
      ['CONTRIBUTO CARBURANTE', b.contributo_carburante],
      ['CONTRIBUTO UREA', b.contributo_urea],
    ] as const) {
      if (c) rows.push([label, 'LT', it(c.litri), it(c.prezzo, 4), it(c.importo)]);
    }
  }
  return rows;
}

function header(f: SavoFixture, o: SavoOptions): string[] {
  return [
    'Consorzio S.A.V.O. Autoparco (dato di prova)',
    `P.IVA ${SUPPLIER_VAT}`,
    'Spett.le ASSOCIATO TEST',
    `Partita IVA ${o.customerVat ?? CUSTOMER_VAT}`,
    `${o.creditNote ? 'NOTA DI CREDITO' : 'FATTURA'} N. ${f.fattura.numero} del ${f.fattura.data.split('-').reverse().join('/')}`,
  ];
}

function totals(f: SavoFixture): [string, string, string] {
  const taxable = Number(f.fattura.imponibile_totale);
  const total = Number(f.fattura.totale_fattura);
  return [it(String(taxable)), it(String(total - taxable)), it(String(total))];
}

/** As Mistral OCR returns it: Markdown with the lines and the totals in tables. */
export function savoMarkdown(o: SavoOptions = {}): string[] {
  const f = clone(o);
  const [taxable, vat, total] = totals(f);
  return [
    [
      ...header(f, o).map((l) => (l.startsWith('FATTURA') || l.startsWith('NOTA') ? `# ${l}` : l)),
      '',
      '| Descrizione | UM | Quantità | Prezzo | Importo |',
      '| --- | --- | --- | --- | --- |',
      ...goodsRows(f).map((cells) => `| ${cells.join(' | ')} |`),
      '',
      '| Totale Imponibile | Totale IVA | Totale Fattura |',
      '| --- | --- | --- |',
      `| ${taxable} | ${vat} | ${total} |`,
    ].join('\n'),
  ];
}

/** As the text layer of a PDF: one line per row, columns separated by spaces. */
export function savoPlainText(o: SavoOptions = {}): string[] {
  const f = clone(o);
  const [taxable, vat, total] = totals(f);
  return [
    [
      ...header(f, o),
      'Descrizione UM Quantità Prezzo Importo',
      ...goodsRows(f).map((cells) => cells.filter(Boolean).join('  ')),
      `Totale Imponibile ${taxable}`,
      `Totale IVA ${vat}`,
      `Totale Fattura ${total}`,
    ].join('\n'),
  ];
}

/** A PDF with a text layer, from `savoPlainText`. */
export async function savoPdf(o: SavoOptions = {}): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const lines = savoPlainText(o)[0].split('\n');
  let page = doc.addPage([595, 842]);
  let y = 800;
  for (const line of lines) {
    if (y < 40) {
      page = doc.addPage([595, 842]);
      y = 800;
    }
    page.drawText(line, { x: 30, y, size: 8, font });
    y -= 12;
  }
  return Buffer.from(await doc.save());
}
