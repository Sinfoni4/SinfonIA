/**
 * Dato di prova: six fuel invoices of invented suppliers with no rules of their own, each laid out
 * differently, for the generic reader (F2b, item 7): a table with the plate on each row; the columns
 * in another order; one plate for the whole invoice; the plate in the description; two pages with
 * «riporto»; a credit note. Each comes as the text layer of a PDF and as the Markdown of an OCR,
 * with the result expected.
 */
import { elevenDigitCheck } from '../../../src/ai/perception/shared/normalize/index.js';

const vat = (first10: string) => first10 + String(elevenDigitCheck(first10));
export const LAYOUT_SUPPLIER_VAT = vat('0112233445');
export const LAYOUT_CUSTOMER_VAT = vat('0556677889');

export type LayoutRow = {
  product: 'DIESEL' | 'ADBLUE';
  plate: string;
  refuelDate: string;
  liters: string;
  price: string;
  amount: string;
};

export type LayoutCase = {
  name: string;
  /** The pages: each a list of cells per line (one cell: a line of text). */
  pages: string[][][];
  expected: {
    documentKind: 'invoice' | 'credit_note';
    documentNumber: string;
    documentDate: string;
    taxable: string;
    vat: string;
    total: string;
    rows: LayoutRow[];
  };
};

const it = (v: string, decimals = 2) => {
  const [int, dec] = Math.abs(Number(v)).toFixed(decimals).split('.');
  return `${Number(v) < 0 ? '-' : ''}${int.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${dec}`;
};
const dmy = (iso: string, sep = '/') => iso.split('-').reverse().join(sep);
const spaced = (plate: string) => `${plate.slice(0, 2)} ${plate.slice(2, 5)} ${plate.slice(5)}`;

const ROWS: LayoutRow[] = [
  {
    product: 'DIESEL',
    plate: 'AA111BB',
    refuelDate: '2026-03-02',
    liters: '100.00',
    price: '1.5000',
    amount: '150.00',
  },
  {
    product: 'DIESEL',
    plate: 'CC222DD',
    refuelDate: '2026-03-09',
    liters: '80.50',
    price: '1.6200',
    amount: '130.41',
  },
  {
    product: 'ADBLUE',
    plate: 'AA111BB',
    refuelDate: '2026-03-09',
    liters: '20.00',
    price: '0.9000',
    amount: '18.00',
  },
  {
    product: 'DIESEL',
    plate: 'CC222DD',
    refuelDate: '2026-03-20',
    liters: '120.00',
    price: '1.5800',
    amount: '189.60',
  },
];

function totals(rows: LayoutRow[]) {
  const taxable = rows.reduce((s, r) => s + Math.round(Number(r.amount) * 100), 0) / 100;
  const vatAmount = Math.round(taxable * 22) / 100;
  return {
    taxable: taxable.toFixed(2),
    vat: vatAmount.toFixed(2),
    total: (taxable + vatAmount).toFixed(2),
  };
}

function header(title: string, number: string, date: string): string[][] {
  return [
    ['Carburanti di prova S.r.l. (dato di prova)'],
    [`P.IVA ${LAYOUT_SUPPLIER_VAT}`],
    ['Spett.le Autotrasporti di prova (dato di prova)'],
    [`Partita IVA ${LAYOUT_CUSTOMER_VAT}`],
    [`${title} n. ${number} del ${dmy(date)}`],
  ];
}

function footer(t: { taxable: string; vat: string; total: string }): string[][] {
  return [
    [`Totale imponibile ${it(t.taxable)}`],
    [`Totale IVA ${it(t.vat)}`],
    [`Totale documento ${it(t.total)}`],
  ];
}

const product = (r: LayoutRow) => (r.product === 'DIESEL' ? 'GASOLIO' : 'ADBLUE');

const expectedOf = (
  number: string,
  date: string,
  rows: LayoutRow[],
  kind: 'invoice' | 'credit_note' = 'invoice',
) => {
  const sign = kind === 'credit_note' ? -1 : 1;
  const neg = (v: string) => (sign < 0 ? `-${v}` : v);
  return {
    documentKind: kind,
    documentNumber: number,
    documentDate: date,
    // The totals as printed, without sign: the rows carry it.
    ...totals(rows),
    rows: rows.map((r) => ({ ...r, liters: neg(r.liters), amount: neg(r.amount) })),
  };
};

export const LAYOUT_CASES: LayoutCase[] = [
  {
    name: 'tabella con la targa su ogni riga',
    pages: [
      [
        ...header('Fattura', '101/2026', '2026-03-31'),
        ['Data', 'Targa', 'Prodotto', 'Litri', 'Prezzo', 'Importo'],
        ...ROWS.map((r) => [
          dmy(r.refuelDate),
          r.plate,
          product(r),
          it(r.liters),
          it(r.price, 4),
          it(r.amount),
        ]),
        ...footer(totals(ROWS)),
      ],
    ],
    expected: expectedOf('101/2026', '2026-03-31', ROWS),
  },
  {
    name: 'colonne in un altro ordine',
    pages: [
      [
        ...header('Fattura', '102/2026', '2026-03-31'),
        ['Prodotto', 'Importo €', 'Litri', 'Prezzo €/l', 'Targa', 'Data'],
        ...ROWS.map((r) => [
          product(r),
          it(r.amount),
          it(r.liters),
          it(r.price, 4),
          r.plate,
          dmy(r.refuelDate),
        ]),
        ...footer(totals(ROWS)),
      ],
    ],
    expected: expectedOf('102/2026', '2026-03-31', ROWS),
  },
  {
    name: 'una targa per tutta la fattura',
    pages: [
      [
        ...header('Fattura', '103/2026', '2026-03-31'),
        ['Targa: AA111BB'],
        ['Prodotto', 'Data', 'Litri', 'Prezzo', 'Importo'],
        ...ROWS.map((r) => [
          product(r),
          dmy(r.refuelDate),
          it(r.liters),
          it(r.price, 4),
          it(r.amount),
        ]),
        ...footer(totals(ROWS)),
      ],
    ],
    expected: expectedOf(
      '103/2026',
      '2026-03-31',
      ROWS.map((r) => ({ ...r, plate: 'AA111BB' })),
    ),
  },
  {
    name: 'targa nella descrizione',
    pages: [
      [
        ...header('Fattura', '104/2026', '2026-03-31'),
        ['Descrizione', 'Q.tà', 'Prezzo', 'Importo'],
        ...ROWS.map((r) => [
          `Rifornimento ${product(r)} mezzo ${spaced(r.plate)} del ${dmy(r.refuelDate, '.')}`,
          it(r.liters),
          it(r.price, 4),
          it(r.amount),
        ]),
        ...footer(totals(ROWS)),
      ],
    ],
    expected: expectedOf('104/2026', '2026-03-31', ROWS),
  },
  {
    name: 'due pagine con riporto',
    pages: [
      [
        ...header('Fattura', '105/2026', '2026-03-31'),
        ['Data', 'Targa', 'Prodotto', 'Litri', 'Prezzo', 'Importo'],
        ...ROWS.slice(0, 2).map((r) => [
          dmy(r.refuelDate),
          r.plate,
          product(r),
          it(r.liters),
          it(r.price, 4),
          it(r.amount),
        ]),
        [`A riportare ${it(totals(ROWS.slice(0, 2)).taxable)}`],
      ],
      [
        [`Riporto ${it(totals(ROWS.slice(0, 2)).taxable)}`],
        ...ROWS.slice(2).map((r) => [
          dmy(r.refuelDate),
          r.plate,
          product(r),
          it(r.liters),
          it(r.price, 4),
          it(r.amount),
        ]),
        ...footer(totals(ROWS)),
      ],
    ],
    expected: expectedOf('105/2026', '2026-03-31', ROWS),
  },
  {
    name: 'nota di credito',
    pages: [
      [
        ...header('NOTA DI CREDITO', 'NC12/2026', '2026-04-10'),
        ['Data', 'Targa', 'Prodotto', 'Litri', 'Prezzo', 'Importo'],
        ...ROWS.slice(0, 2).map((r) => [
          dmy(r.refuelDate),
          r.plate,
          product(r),
          it(r.liters),
          it(r.price, 4),
          it(r.amount),
        ]),
        ...footer(totals(ROWS.slice(0, 2))),
      ],
    ],
    expected: expectedOf('NC12/2026', '2026-04-10', ROWS.slice(0, 2), 'credit_note'),
  },
];

/** As the text layer of a PDF: cells separated by two spaces. */
export function asText(c: LayoutCase): string[] {
  return c.pages.map((page) => page.map((cells) => cells.join('  ')).join('\n'));
}

/** As the Markdown of an OCR: rows of more than one cell become table rows. */
export function asMarkdown(c: LayoutCase): string[] {
  return c.pages.map((page) => {
    const out: string[] = [];
    let inTable = false;
    for (const cells of page) {
      if (cells.length > 1) {
        out.push(`| ${cells.join(' | ')} |`);
        if (!inTable) out.push(`|${cells.map(() => ' --- ').join('|')}|`);
        inTable = true;
      } else {
        if (inTable) out.push('');
        inTable = false;
        out.push(cells[0]);
      }
    }
    return out.join('\n');
  });
}
