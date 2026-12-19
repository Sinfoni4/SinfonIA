/**
 * Dato di prova: three fuel invoices of a consortium (TD24, cards «Erogazioni Scheda … Targa …»)
 * printed in the two forms an electronic invoice arrives in: the AssoSoftware print and the print
 * of the SdI stylesheet, three invoices in one PDF. Rebuilt from the layout of the real invoices
 * received on 19/12/2026 (decision 2 of F2): names, tax codes, VAT numbers, addresses, plates, IBAN,
 * dates and amounts are invented. The real files are never in the repository.
 */
import { PDFDocument, StandardFonts } from 'pdf-lib';

import { elevenDigitCheck } from '../../../src/ai/perception/shared/normalize/index.js';

const vat = (first10: string) => first10 + String(elevenDigitCheck(first10));
export const PRINT_SUPPLIER_VAT = vat('0246813579');
export const PRINT_CUSTOMER_VAT = vat('0135792468');
export const PRINT_TRANSMITTER_VAT = vat('0987612345');

type Refuel = { day: string; time: string; liters: number; price: number };
type Block = { card: string; plate: string; diesel: Refuel[]; adblue: Refuel[] };
export type PrintInvoice = {
  number: string;
  /** YYYY-MM-DD. */
  date: string;
  blocks: Block[];
};

const FUEL_CONTRIBUTION = 0.012;
const UREA_CONTRIBUTION = 0.084;

const r = (day: string, time: string, liters: number, price: number): Refuel => ({
  day,
  time,
  liters,
  price,
});

export const PRINT_INVOICES: PrintInvoice[] = [
  {
    number: 'S00000101',
    date: '2026-10-31',
    blocks: [
      {
        card: '1101',
        plate: 'AB123CD',
        diesel: [
          r('2026-10-01', '11:02', 440.01, 1.815),
          r('2026-10-03', '07:45', 412.5, 1.815),
          r('2026-10-07', '18:20', 380, 1.799),
          r('2026-10-10', '06:58', 455.25, 1.799),
          r('2026-10-14', '12:31', 401.4, 1.807),
          r('2026-10-18', '09:10', 390.75, 1.807),
          r('2026-10-22', '16:44', 85.2, 1.79),
          r('2026-10-27', '08:05', 420, 1.79),
        ],
        adblue: [
          r('2026-10-03', '07:50', 40.5, 0.89),
          r('2026-10-10', '07:02', 38, 0.89),
          r('2026-10-18', '09:14', 41.2, 0.9),
          r('2026-10-27', '08:09', 36.8, 0.9),
        ],
      },
      {
        card: '202',
        plate: 'EF456GH',
        diesel: [r('2026-10-12', '10:15', 60.4, 1.799), r('2026-10-25', '14:02', 55.1, 1.79)],
        adblue: [],
      },
    ],
  },
  {
    number: 'S00000102',
    date: '2026-10-31',
    blocks: [
      {
        card: '1102',
        plate: 'IL789MN',
        diesel: [
          r('2026-10-02', '05:40', 350.3, 1.815),
          r('2026-10-09', '17:12', 362.9, 1.799),
          r('2026-10-16', '06:21', 341, 1.807),
          r('2026-10-23', '19:03', 330.55, 1.79),
        ],
        adblue: [r('2026-10-09', '17:15', 30.5, 0.89), r('2026-10-23', '19:06', 28, 0.9)],
      },
      {
        card: '203',
        plate: 'OP012QR',
        diesel: [r('2026-10-05', '08:30', 70.2, 1.815), r('2026-10-19', '15:47', 66.8, 1.807)],
        adblue: [],
      },
    ],
  },
  {
    number: 'S00000103',
    date: '2026-10-31',
    blocks: [
      {
        card: '1103',
        plate: 'ST345UV',
        diesel: [r('2026-10-04', '13:13', 300.6, 1.815), r('2026-10-20', '11:48', 310.4, 1.807)],
        adblue: [r('2026-10-04', '13:16', 25.4, 0.89), r('2026-10-20', '11:52', 22.6, 0.9)],
      },
      {
        card: '204',
        plate: 'WZ678YA',
        diesel: [r('2026-10-08', '09:09', 280.25, 1.799), r('2026-10-29', '07:37', 295.75, 1.79)],
        adblue: [r('2026-10-29', '07:40', 19.5, 0.9)],
      },
    ],
  },
];

// --- what the reader must find ---------------------------------------------------------------------

const round2 = (v: number) => Math.round(v * 100) / 100;
const amount = (liters: number, price: number) => round2(liters * price);
const sumOf = (values: number[]) => round2(values.reduce((s, v) => s + v, 0));

export type ExpectedRow = {
  product: string;
  block: string;
  plate: string | null;
  refuelDate: string | null;
  refuelTime: string | null;
  liters: string;
  price: string;
  amount: string;
};

/** The rows in the order printed: per block, the diesel, its contribution, the AdBlue, its. */
function rowsOf(invoice: PrintInvoice): Array<{
  product: 'DIESEL' | 'ADBLUE' | 'FUEL_CONTRIBUTION' | 'UREA_CONTRIBUTION';
  block: Block;
  refuel: Refuel | null;
  liters: number;
  price: number;
  amount: number;
}> {
  return invoice.blocks.flatMap((block) => {
    const diesel = block.diesel.map((d) => ({
      product: 'DIESEL' as const,
      block,
      refuel: d,
      liters: d.liters,
      price: d.price,
      amount: amount(d.liters, d.price),
    }));
    const fuelLiters = sumOf(block.diesel.map((d) => d.liters));
    const adblue = block.adblue.map((a) => ({
      product: 'ADBLUE' as const,
      block,
      refuel: a,
      liters: a.liters,
      price: a.price,
      amount: amount(a.liters, a.price),
    }));
    const ureaLiters = sumOf(block.adblue.map((a) => a.liters));
    return [
      ...diesel,
      {
        product: 'FUEL_CONTRIBUTION' as const,
        block,
        refuel: null,
        liters: fuelLiters,
        price: FUEL_CONTRIBUTION,
        amount: amount(fuelLiters, FUEL_CONTRIBUTION),
      },
      ...adblue,
      ...(block.adblue.length
        ? [
            {
              product: 'UREA_CONTRIBUTION' as const,
              block,
              refuel: null,
              liters: ureaLiters,
              price: UREA_CONTRIBUTION,
              amount: amount(ureaLiters, UREA_CONTRIBUTION),
            },
          ]
        : []),
    ];
  });
}

const fixed = (v: number, decimals: number) => v.toFixed(decimals);
const priceDecimals = (product: string) => (product === 'ADBLUE' ? 2 : 3);

/** Taxable and VAT of the two summary rows: goods, and the contributions. */
function totalsOf(invoice: PrintInvoice) {
  const rows = rowsOf(invoice);
  const goods = sumOf(rows.filter((x) => !x.product.endsWith('CONTRIBUTION')).map((x) => x.amount));
  const contributions = sumOf(
    rows.filter((x) => x.product.endsWith('CONTRIBUTION')).map((x) => x.amount),
  );
  const vatGoods = round2(goods * 0.22);
  const vatContributions = round2(contributions * 0.22);
  const taxable = round2(goods + contributions);
  const vatAll = round2(vatGoods + vatContributions);
  return {
    summary: [
      [goods, vatGoods],
      [contributions, vatContributions],
    ] as Array<[number, number]>,
    taxable,
    vat: vatAll,
    total: round2(taxable + vatAll),
  };
}

export function expectedOf(invoice: PrintInvoice) {
  const t = totalsOf(invoice);
  return {
    header: {
      documentNumber: invoice.number,
      documentDate: invoice.date,
      taxable: fixed(t.taxable, 2),
      vat: fixed(t.vat, 2),
      total: fixed(t.total, 2),
      supplierVat: PRINT_SUPPLIER_VAT,
    },
    rows: rowsOf(invoice).map((x): ExpectedRow => ({
      product: x.product,
      block: x.block.card,
      plate: x.product === 'DIESEL' || x.product === 'ADBLUE' ? x.block.plate : null,
      refuelDate: x.refuel?.day ?? null,
      refuelTime: x.refuel?.time ?? null,
      liters: fixed(x.liters, 2),
      price: fixed(x.price, x.product.endsWith('CONTRIBUTION') ? 3 : priceDecimals(x.product)),
      amount: fixed(x.amount, 2),
    })),
  };
}

// --- the AssoSoftware print ------------------------------------------------------------------------

/** «1.234,56»: as the print, the thousands always grouped. */
const it = (v: number, decimals = 2) => {
  const [int, dec] = Math.abs(v).toFixed(decimals).split('.');
  return `${v < 0 ? '-' : ''}${int.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${dec}`;
};
const dmy = (iso: string, sep: string) => iso.split('-').reverse().join(sep);
const longDay = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('it-IT', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

function assoInvoice(invoice: PrintInvoice): string[] {
  const t = totalsOf(invoice);
  const out = [
    'Cedente/prestatore (fornitore)',
    `Identificativo fiscale ai fini IVA: IT${PRINT_SUPPLIER_VAT}`,
    `Codice fiscale: ${PRINT_SUPPLIER_VAT}`,
    'Denominazione: Consorzio di prova Autoparco (dato di prova)',
    'Regime fiscale: RF01',
    'Indirizzo: Via di prova, 1 - Zona',
    'Comune: Provincia:Città di prova XX',
    'Cap: Nazione:00000 IT',
    'Cessionario/committente (cliente)',
    `Identificativo fiscale ai fini IVA: IT${PRINT_CUSTOMER_VAT}`,
    `Codice fiscale: ${PRINT_CUSTOMER_VAT}`,
    'Denominazione: Autotrasporti di prova (dato di prova)',
    'Indirizzo: Via di prova 2',
    'Comune: Provincia:Città di prova XX',
    'Cap: Nazione:00000 IT',
    'Tipo documento Art. 73 Numero documento Data documento Codice destinatario',
    'TD24 fattura differita di cui',
    "all'art.21, comma 4, lett.",
    'a) DPR 633/72',
    `${invoice.number} ${dmy(invoice.date, '-')} ABC1234`,
    'Cod. articolo Descrizione Quantità Prezzo unitario UM Sconto o',
    'magg. %IVA Prezzo totale',
    `DDT 0000001/A1 del ${dmy(invoice.date, '-').slice(0, 6)}`,
    invoice.date.slice(0, 4),
  ];
  const noise = [
    '. (Codifica',
    'Cedente',
    'Prestatore)',
    '. (ASW)',
    'Altri',
    'Altri dati',
    'Tipo dato: TXT',
    'Rif. testo: Altri #DE#',
    '0,00 .',
  ];
  for (const block of invoice.blocks) {
    out.push(
      '- (Codifica',
      'Cedente',
      'Prestatore)',
      '- (ASW)',
      'Erogazioni Scheda',
      `${block.card}-Targa ${block.plate}`,
      '0,00 .',
    );
    for (const x of rowsOf(invoice).filter((y) => y.block === block)) {
      const numbers = `${it(x.liters)} ${it(x.price, x.product.endsWith('CONTRIBUTION') ? 3 : priceDecimals(x.product))} LT 22,00 ${it(x.amount)}`;
      if (x.product === 'DIESEL' || x.product === 'ADBLUE') {
        const word = x.product === 'DIESEL' ? 'GASOLIO' : 'ADBLUE';
        const [h, m] = x.refuel!.time.split(':');
        out.push(
          ...(word === 'GASOLIO'
            ? ['GASOLIO', '(Codifica Cedente', 'Prestatore)', 'GASOLIO', '(ASW)']
            : ['ADBLUE (Codifica', 'Cedente', 'Prestatore)', 'ADBLUE', '(ASW)']),
          `${word} del`,
          `${dmy(x.refuel!.day, '.')} - Ore ${h}:`,
          `${m} - Km 12345`,
          numbers,
        );
      } else if (x.product === 'FUEL_CONTRIBUTION') {
        out.push(
          'CONGAS',
          '(Codifica Cedente',
          'Prestatore)',
          'CONGAS',
          '(ASW)',
          'CONTRIBUTO',
          'CARBURANTE',
          numbers,
          ...noise,
        );
      } else {
        out.push(
          'CONURE',
          '(Codifica Cedente',
          'Prestatore)',
          'CONURE',
          '(ASW)',
          `CONTRIBUTO UREA ${numbers}`,
          ...noise,
        );
      }
    }
  }
  out.push(
    '------------------------',
    'Causale documento',
    '#DE# Fattura carburante',
    'RIEPILOGHI IVA E TOTALI',
    'esigibilità iva / riferimenti normativi %IVA Spese',
    'accessorie Arr. Totale imponibile Totale imposta',
    ...t.summary.map(
      ([taxable, tax]) => `(esigibilità immediata)I 22,00 ${it(taxable)} ${it(tax)}`,
    ),
    'Importo bollo Sconto/Maggiorazione Arr. Totale documento',
    it(t.total),
    'Modalità pagamento Dettagli Importo',
    'MP05 IBAN',
    'IT00X0000000000000000000000',
    `Data scadenza ${dmy(invoice.date, '-')} ${it(t.total)}`,
  );
  return out;
}

/** The text of the pages of the AssoSoftware print: each invoice from a new page. */
export function assoSoftwarePages(invoices = PRINT_INVOICES, perPage = 70): string[] {
  return invoices.flatMap((invoice) => chunks(assoInvoice(invoice), perPage));
}

// --- the SdI print ---------------------------------------------------------------------------------

function sdiInvoice(invoice: PrintInvoice): string[] {
  const t = totalsOf(invoice);
  const rows = rowsOf(invoice);
  const out = [
    'FATTURA ELETTRONICA',
    'Versione FPR12',
    'Dati relativi alla trasmissione',
    `Identificativo del trasmittente: IT${PRINT_TRANSMITTER_VAT}`,
    'Progressivo di invio: 00000001',
    'Formato Trasmissione: FPR12',
    'Codice identificativo destinatario: ABC1234',
    'Telefono del trasmittente: 00000000',
    'E-mail del trasmittente: prova@esempio.test',
    'Dati del cedente / prestatore',
    'Dati anagrafici',
    `Identificativo fiscale ai fini IVA: IT${PRINT_SUPPLIER_VAT}`,
    `Codice fiscale: ${PRINT_SUPPLIER_VAT}`,
    'Denominazione: Consorzio di prova Autoparco (dato di prova)',
    'Regime fiscale: (ordinario)RF01',
    'Dati della sede',
    'Indirizzo: Via di prova, 1 - Zona',
    'CAP: 00000',
    'Comune: Città di prova',
    'Provincia: XX',
    'Nazione: IT',
    'Dati di iscrizione nel registro delle imprese',
    'Provincia Ufficio Registro Imprese: XX',
    'Numero di iscrizione: 000000',
    'Capitale sociale: 100000.00',
    'Dati del cessionario / committente',
    'Dati anagrafici',
    `Identificativo fiscale ai fini IVA: IT${PRINT_CUSTOMER_VAT}`,
    `Codice Fiscale: ${PRINT_CUSTOMER_VAT}`,
    'Denominazione: Autotrasporti di prova (dato di prova)',
    'Dati della sede',
    'Indirizzo: Via di prova 2',
    'CAP: 00000',
    'Comune: Città di prova',
    'Provincia: XX',
    'Nazione: IT',
    'Versione prodotta con foglio di stile SdI www.fatturapa.gov.it',
    'Versione FPR12',
    'Dati generali del documento',
    'Tipo documento: (fattura differita - art.21 c.4 lett. a - DPR 633/72)TD24',
    'Valuta importi: EUR',
    `Data documento: (${longDay(invoice.date)})${invoice.date}`,
    `Numero documento: ${invoice.number}`,
    `Importo totale documento: ${t.total.toFixed(2)}`,
    'Dati del documento di trasporto',
    'Numero DDT: 0000001/A1',
    `Data DDT: (${longDay(invoice.date)})${invoice.date}`,
    'Numero linea di fattura a cui si riferisce: 1 , 2 , 3',
  ];
  let n = 0;
  const line = (
    description: string,
    qty: string,
    unit: string,
    price: string,
    total: string,
    code = '-',
  ) => {
    n += 1;
    out.push(
      n === 1
        ? `Dati relativi alle linee di dettaglio della fornitura Nr. linea: ${n}`
        : `Nr. linea: ${n}`,
      'Codifica articolo',
      'Tipo: Codifica Cedente Prestatore',
      `Valore: ${code}`,
      'Tipo: ASW',
      `Valore: ${code}`,
      `Descrizione bene/servizio: ${description}`,
      `Quantità: ${qty}`,
      `Unità di misura: ${unit}`,
      `Valore unitario: ${price}`,
      `Valore totale: ${total}`,
    );
  };
  for (const block of invoice.blocks) {
    line(`Erogazioni Scheda ${block.card}-Targa ${block.plate}`, '0.00', '.', '0.00', '0.00');
    out.push('IVA (%): 22.00');
    for (const x of rows.filter((y) => y.block === block)) {
      const decimals = x.product.endsWith('CONTRIBUTION') ? 3 : priceDecimals(x.product);
      if (x.product === 'DIESEL' || x.product === 'ADBLUE') {
        const word = x.product === 'DIESEL' ? 'GASOLIO' : 'ADBLUE';
        line(
          `${word} del ${dmy(x.refuel!.day, '.')} - Ore ${x.refuel!.time} - Km 12345`,
          x.liters.toFixed(2),
          'LT',
          x.price.toFixed(decimals),
          x.amount.toFixed(2),
          word,
        );
        out.push('IVA (%): 22.00');
      } else {
        line(
          x.product === 'FUEL_CONTRIBUTION' ? 'CONTRIBUTO CARBURANTE' : 'CONTRIBUTO UREA',
          x.liters.toFixed(2),
          'LT',
          x.price.toFixed(decimals),
          x.amount.toFixed(2),
          x.product === 'FUEL_CONTRIBUTION' ? 'CONGAS' : 'CONURE',
        );
        // As printed: the next heading glued to the rate.
        out.push(
          'IVA (%): 22.00Altri dati gestionali',
          'Tipo dato: TXT',
          'Riferimento testo: Altri #DE#',
        );
      }
    }
  }
  out.push('Dati di riepilogo per aliquota IVA e natura');
  for (const [taxable, tax] of t.summary) {
    out.push(
      'Aliquota IVA (%): 22.00',
      `Totale imponibile/importo: ${taxable.toFixed(2)}`,
      `Totale imposta: ${tax.toFixed(2)}`,
      'Esigibilità IVA: (esigibilità immediata)I',
    );
  }
  out.push(
    'Dati relativi al pagamento',
    'Condizioni di pagamento: (pagamento completo)TP02',
    'Modalità: (bonifico)MP05',
    `Data scadenza pagamento: (${longDay(invoice.date)})${invoice.date}`,
    `Importo: ${t.total.toFixed(2)}`,
    'Istituto finanziario: BANCA DI PROVA',
    'Codice IBAN: IT00X0000000000000000000000',
    'Versione prodotta con foglio di stile SdI www.fatturapa.gov.it',
  );
  return out;
}

/** The text of the pages of the SdI print: short pages, so records go across a page break. */
export function sdiPages(invoices = PRINT_INVOICES, perPage = 22): string[] {
  return invoices.flatMap((invoice) => chunks(sdiInvoice(invoice), perPage));
}

function chunks(lines: string[], size: number): string[] {
  const pages: string[] = [];
  for (let i = 0; i < lines.length; i += size) pages.push(lines.slice(i, i + size).join('\n'));
  return pages;
}

/** A PDF with a text layer, one line of text per line of the pages. */
export async function printPdf(pages: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of pages) {
    const page = doc.addPage([595, 842]);
    text.split('\n').forEach((line, i) => {
      page.drawText(line, { x: 30, y: 810 - i * 11, size: 8, font });
    });
  }
  return Buffer.from(await doc.save());
}
