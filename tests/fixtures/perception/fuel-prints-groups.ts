/**
 * Dato di prova (SPE F3c): the older form of the two prints, where a row with no amount
 * («AB - AB123CD Erogazione del 01/10/24 - Ore 11:02 - Km 1») comes before each product, and the
 * ways the AssoSoftware print breaks an article over the lines and over two pages. Names, plates,
 * VAT numbers, dates and amounts are invented; the real files are never in the repository.
 */
import { PRINT_CUSTOMER_VAT, PRINT_SUPPLIER_VAT } from './fuel-prints.js';

export type GroupRow = {
  product: 'DIESEL' | 'ADBLUE' | 'FUEL_CONTRIBUTION' | 'UREA_CONTRIBUTION' | 'OTHER';
  plate: string | null;
  refuelDate: string | null;
  refuelTime: string | null;
  liters: string;
  price: string;
  amount: string;
};

/** `label`: what comes before «Erogazione»; none: the same vehicle as the row before. */
type Item =
  | {
      label?: string;
      day: string;
      time: string;
      product: 'DIESEL' | 'ADBLUE';
      q: number;
      p: number;
    }
  | { contribution: true; q: number; p: number };

const ITEMS: Item[] = [
  { label: 'ROS - AB123CD', day: '2024-10-01', time: '11:02', product: 'DIESEL', q: 300, p: 1.5 },
  { day: '2024-10-04', time: '07:45', product: 'DIESEL', q: 200.5, p: 1.6 },
  // A pump started and not used.
  { day: '2024-10-05', time: '07:46', product: 'DIESEL', q: 0, p: 1.6 },
  { contribution: true, q: 500.5, p: 0.012 },
  { label: '- EF456GH', day: '2024-10-02', time: '09:10', product: 'ADBLUE', q: 40, p: 0.9 },
  { day: '2024-10-09', time: '18:20', product: 'ADBLUE', q: 35.5, p: 0.9 },
  { contribution: true, q: 75.5, p: 0.084 },
  {
    label: 'TRATTORE AGRICOLO - AB 123 C',
    day: '2024-10-11',
    time: '06:30',
    product: 'DIESEL',
    q: 80,
    p: 1.55,
  },
  { contribution: true, q: 80, p: 0.012 },
];

const cents = (v: number) => Math.round(v * 100 + 1e-6) / 100;
const it = (v: number, d = 2) =>
  v
    .toFixed(d)
    .replace('.', ',')
    .replace(/\B(?=(\d{3})+,)/g, '.');
const decimals = (i: Item) => ('contribution' in i || i.product === 'DIESEL' ? 3 : 2);
const taxable = cents(ITEMS.reduce((s, i) => s + cents(i.q * i.p), 0));
const vat = cents(taxable * 0.22);
const total = cents(taxable + vat);
const short = (day: string) => {
  const [y, m, d] = day.split('-');
  return `${d}/${m}/${y.slice(2)}`;
};

export const GROUPS_HEADER = {
  documentNumber: 'V00000201',
  documentDate: '2024-10-31',
  taxable: taxable.toFixed(2),
  vat: vat.toFixed(2),
  total: total.toFixed(2),
  supplierVat: PRINT_SUPPLIER_VAT,
};

export const GROUPS_ROWS: GroupRow[] = (() => {
  let plate: string | null = null;
  let fuel = '';
  return ITEMS.filter((i) => {
    return i.q !== 0;
  }).map((i) => {
    const numbers = {
      liters: i.q.toFixed(2),
      price: i.p.toFixed(decimals(i)),
      amount: cents(i.q * i.p).toFixed(2),
    };
    if ('contribution' in i) {
      const product =
        fuel === 'ADBLUE' ? ('UREA_CONTRIBUTION' as const) : ('FUEL_CONTRIBUTION' as const);
      return { product, plate: null, refuelDate: null, refuelTime: null, ...numbers };
    }
    if (i.label) plate = i.label.replace(/^.*- /, '').replace(/ /g, '');
    fuel = i.product;
    return { product: i.product, plate, refuelDate: i.day, refuelTime: i.time, ...numbers };
  });
})();

// --- the SdI print ---------------------------------------------------------------------------------

export function groupsSdiPages(perPage = 25): string[] {
  const out = [
    'FATTURA ELETTRONICA',
    'Dati del cedente / prestatore',
    `Identificativo fiscale ai fini IVA: IT${PRINT_SUPPLIER_VAT}`,
    'Dati del cessionario / committente',
    `Identificativo fiscale ai fini IVA: IT${PRINT_CUSTOMER_VAT}`,
    'Tipo documento: (fattura differita)TD24',
    'Data documento: (31 ottobre 2024)2024-10-31',
    'Numero documento: V00000201',
    `Importo totale documento: ${total.toFixed(2)}`,
  ];
  let n = 0;
  const line = (description: string, q: string, p: string, a: string) =>
    out.push(
      `Nr. linea: ${++n}`,
      `Descrizione bene/servizio: ${description}`,
      `Quantità: ${q}`,
      `Valore unitario: ${p}`,
      `Valore totale: ${a}`,
      'IVA (%): 22.00',
    );
  for (const i of ITEMS) {
    const values = [i.q.toFixed(2), i.p.toFixed(3), cents(i.q * i.p).toFixed(2)] as const;
    if ('contribution' in i) line('CONTRIBUTO PER SERVIZI PROVA', ...values);
    else {
      const before = i.label ? `${i.label} ` : '';
      line(
        `${before}Erogazione del ${short(i.day)} - Ore ${i.time} - Km 9`,
        '0.00',
        '0.00',
        '0.00',
      );
      line(i.product === 'DIESEL' ? 'GASOLIO AUTOTRAZIONE 5' : 'ADBLUE (UREA)', ...values);
    }
  }
  out.push(
    'Dati di riepilogo per aliquota IVA e natura',
    `Totale imponibile/importo: ${taxable.toFixed(2)}`,
    `Totale imposta: ${vat.toFixed(2)}`,
  );
  const pages: string[] = [];
  for (let i = 0; i < out.length; i += perPage) pages.push(out.slice(i, i + perPage).join('\n'));
  return pages;
}

// --- the AssoSoftware print ------------------------------------------------------------------------

const code = (c: string) => [`${c} (Codifica`, 'Cedente', 'Prestatore)', `${c} (AswArtFor)`];
const PAGE = '\f';

export const assoHead = (number: string, date: string, kind = 'TD24 fattura differita') => [
  'Cedente/prestatore (fornitore)',
  `Identificativo fiscale ai fini IVA: IT${PRINT_SUPPLIER_VAT}`,
  'Cessionario/committente (cliente)',
  `Identificativo fiscale ai fini IVA: IT${PRINT_CUSTOMER_VAT}`,
  'Tipo documento Art. 73 Numero documento Data documento Codice destinatario',
  ...(kind.startsWith('TD24')
    ? [kind, `${number} ${date} ABC1234`]
    : [`${kind} ${number} ${date} ABC1234`]),
  'Cod. articolo Descrizione Quantità Prezzo unitario UM Sconto o',
  'magg. %IVA Prezzo totale',
];
export const assoFoot = (net: number, tax: number) => [
  'RIEPILOGHI IVA E TOTALI',
  `(esigibilità immediata)I 22,00 ${it(net)} ${it(tax)}`,
  'Importo bollo Sconto/Maggiorazione Arr. Totale documento',
  it(cents(net + tax)),
];
export const assoText = (lines: string[]) =>
  lines
    .join('\n')
    .split(`\n${PAGE}\n`)
    .map((p) => p);

/**
 * `broken`: with the page ends seen in the real prints, where the code, the words and the numbers
 * of the article across the two pages are mixed.
 */
export function groupsAssoPages(broken = false): string[] {
  const out = assoHead('V00000201', '31-10-2024');
  let fuels = 0;
  let contributions = 0;
  for (const i of ITEMS) {
    const numbers = `${it(i.q)} ${it(i.p, decimals(i))} LT 22,00 ${it(cents(i.q * i.p))}`;
    if ('contribution' in i) {
      contributions += 1;
      if (broken && contributions === 1) {
        out.push(`CONTRIBUTO PER ${numbers}`, PAGE, ...code('CONSER'), 'SERVIZI PROVA');
      } else out.push(...code('CONSER'), 'CONTRIBUTO PER', 'SERVIZI PROVA', numbers);
      continue;
    }
    fuels += 1;
    const [dm, y] = [short(i.day).slice(0, 5), short(i.day).slice(5)];
    const label = i.label ? [i.label] : [];
    if (broken && fuels === 1) {
      // The heading goes on in the next page, after its second code.
      out.push(
        '- (Codifica',
        'Cedente',
        'Prestatore)',
        ...label,
        `Erogazione del ${dm}`,
        '.',
        PAGE,
      );
      out.push(`- (AswArtFor) ${y} - Ore ${i.time} - Km`, '12345');
    } else if (broken && fuels === 4) {
      // The whole heading before its code, still in the page of the article above.
      out.push(
        ...label,
        `Erogazione del ${dm}`,
        `${y} - Ore ${i.time} - Km 9`,
        '.',
        PAGE,
        ...code('-'),
      );
    } else if (i.label?.startsWith('TRATTORE')) {
      out.push(...code('-'), 'TRATTORE', 'AGRICOLO - AB 123', `C Erogazione del ${dm.slice(0, 2)}`);
      out.push(`${dm.slice(2)}${y} - Ore ${i.time} -`, 'Km 9', '.');
    } else {
      out.push(...code('-'), ...label, `Erogazione del ${dm}`, `${y} - Ore ${i.time} - Km 9`, '.');
    }
    const c = i.product === 'DIESEL' ? '15' : '7';
    if (broken && fuels === 2) out.push(`GASOLIO ${numbers}`, PAGE, ...code(c), 'AUTOTRAZIONE 5');
    else if (i.product === 'DIESEL') out.push(...code(c), 'GASOLIO', 'AUTOTRAZIONE 5', numbers);
    else out.push(...code(c), `ADBLUE (UREA) ${numbers}`);
  }
  out.push(...assoFoot(taxable, vat));
  return assoText(out);
}

/** The newer form: the card on three lines, the product broken before «del», petrol, one litre. */
export function cardAssoPages(): { pages: string[]; petrol: string } {
  const rows: Array<[string[], number, number]> = [
    [['GASOLIO', 'AUTOTRAZIONE 5', 'del 03.06.2025 - Ore', '11:02 - Km 123456'], 400, 1.5],
    [['GASOLIO del', '05.06.2025 - Ore 07:', '45 - Km 9'], 1.2, 1.699],
    [['SENZA PIOMBO del', '06.06.2025 - Ore 08:', '10 - Km 1234'], 10, 1.8],
    [['CONTRIBUTO', 'CARBURANTE'], 411.2, 0.012],
  ];
  const out = [
    ...assoHead('S00000301', '30-06-2025'),
    ...code('-'),
    'Erogazioni Scheda',
    '1101-Targa',
    'AB123CD',
    '0,00 .',
  ];
  let net = 0;
  for (const [words, q, p] of rows) {
    net = cents(net + cents(q * p));
    out.push(...code('ART'), ...words, `${it(q)} ${it(p, 3)} LT 22,00 ${it(cents(q * p))}`);
  }
  out.push(...assoFoot(net, cents(net * 0.22)));
  return { pages: assoText(out), petrol: '10.00' };
}

/** Of something else: a fee out of VAT and a service, with the stamp beside the total. */
export function feeAssoPages(): string[] {
  return assoText([
    ...assoHead('S00000401', '15-01-2026', 'TD01 fattura'),
    ...code('QUOTA'),
    'QUOTA ANNUALE DI PROVA',
    '1,00 500,00 N N2 500,00',
    ...code('SERVIZI'),
    'SERVIZI DI PROVA',
    '1,00 10,00 N 22,00 10,00',
    'RIEPILOGHI IVA E TOTALI',
    'operazione esclusa art.15',
    'N2 500,00 0,00',
    '(esigibilità immediata)I 22,00 10,00 2,20',
    'Importo bollo Sconto/Maggiorazione Arr. Totale documento',
    '2,00 512,20',
  ]);
}
