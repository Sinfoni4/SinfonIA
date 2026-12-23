import { quarterOf } from './excise-rates.js';

/**
 * Fase ART-A2a (ART-32): the checks of a fuel invoice before its litres count. Pure: the same
 * invoice and lines give the same result, computed again at every change, so nothing goes stale.
 *
 * A BLOCKING check keeps the invoice in review; some can be let pass by a person with a reason
 * (`acceptable`), the others must be fixed. A WARNING is shown and does not stop the validation.
 * Nothing is ever dropped in silence.
 */

export type CheckSeverity = 'BLOCKING' | 'WARNING';

export type CheckCode =
  | 'NUMBER_MISSING'
  | 'ISSUE_DATE_MISSING'
  | 'NO_FUEL_LINES'
  | 'LINE_INCOMPLETE'
  | 'LINE_MATH'
  | 'LITERS_DERIVED'
  | 'FUEL_CONTRIBUTION'
  | 'UREA_CONTRIBUTION'
  | 'TOTALS_MISSING'
  | 'TOTALS'
  | 'TOTALS_VAT'
  | 'PLATE_MISSING'
  | 'PLATE_FORMAT'
  | 'PRODUCT_CONFLICT'
  | 'DATE_MISSING'
  | 'DATE_AFTER_INVOICE'
  | 'QUARTER_SPAN'
  | 'DUPLICATE'
  | 'NEW_PLATE'
  | 'CREDIT_NOTE_LINK'
  | 'CUSTOMER_VAT'
  | 'SUPPLIER_UNKNOWN'
  | 'GENERIC_READER';

export type CheckIssue = {
  code: CheckCode;
  severity: CheckSeverity;
  message: string;
  /** The line or block it is about; part of the key of an acceptance. */
  ref: string | null;
  lineId: string | null;
  /** A person may let it pass with a reason. */
  acceptable: boolean;
  /** Let pass: by whom is in the activity log. */
  accepted: { reason: string } | null;
};

export type CheckLine = {
  id: string;
  position: number;
  block: string | null;
  plate: string | null;
  product: 'DIESEL' | 'HVO' | 'ADBLUE' | 'FUEL_CONTRIBUTION' | 'UREA_CONTRIBUTION' | 'OTHER';
  refuelDate: string | null;
  liters: string | null;
  price: string | null;
  amount: string | null;
  litersDerived: boolean;
  excludedReason: string | null;
  /** SPE F4: the XML names diesel and something else for the same row. */
  productConflict?: boolean;
  /** SPE F4: the XML has different plates for the row. */
  plateConflict?: boolean;
};

export type CheckInvoice = {
  kind: 'INVOICE' | 'CREDIT_NOTE';
  number: string | null;
  issueDate: string | null;
  taxable: string | null;
  vat: string | null;
  total: string | null;
  creditOfId: string | null;
  /** The VAT number of the company is on the invoice; null when the company has none on file. */
  customerVatFound: boolean | null;
  supplierKnown: boolean;
  reader: 'SAVO' | 'GENERIC';
  /** Another invoice of the company with the same supplier, number, date and total. */
  duplicateOf: { number: string | null; issueDate: string | null } | null;
};

export type CheckContext = {
  /** Plates of the vehicles of the company a person confirmed. */
  knownPlates: ReadonlySet<string>;
  /** `[{ code, ref, reason }]` let pass by a person. */
  accepted: ReadonlyArray<{ code: string; ref: string | null; reason: string }>;
};

const ITALIAN_PLATE = /^[A-Z]{2}\d{3}[A-Z]{2}$/;
const FUEL = new Set(['DIESEL', 'HVO']);

const num = (v: string | null) => (v === null || v === '' ? null : Number(v));
const cents = (v: number) => Math.round(v * 100);
/** «2.283,35»: Italian, with the thousands always grouped (the locale leaves 4 digits alone). */
export function italian(v: number, decimals = 2): string {
  const [int, dec] = Math.abs(v).toFixed(decimals).split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${v < 0 ? '-' : ''}${grouped}${dec ? `,${dec}` : ''}`;
}
const euro = (v: number) => italian(v);
const liters = (v: number) => italian(v);
const day = (iso: string) => iso.split('-').reverse().join('/');

/** Close within a tolerance in euro (or litres). */
function near(a: number, b: number, tolerance: number): boolean {
  return Math.abs(cents(a) - cents(b)) <= Math.round(tolerance * 100);
}

export function checkInvoice(
  invoice: CheckInvoice,
  lines: readonly CheckLine[],
  context: CheckContext,
): CheckIssue[] {
  const issues: CheckIssue[] = [];
  const add = (
    code: CheckCode,
    severity: CheckSeverity,
    message: string,
    options: { ref?: string | null; lineId?: string | null; acceptable?: boolean } = {},
  ) => {
    const ref = options.ref ?? null;
    const accepted = options.acceptable
      ? (context.accepted.find((a) => a.code === code && (a.ref ?? null) === ref) ?? null)
      : null;
    issues.push({
      code,
      severity,
      message,
      ref,
      lineId: options.lineId ?? null,
      acceptable: options.acceptable ?? false,
      accepted: accepted ? { reason: accepted.reason } : null,
    });
  };
  const counted = lines.filter((l) => !l.excludedReason);
  const fuel = counted.filter((l) => FUEL.has(l.product));
  const sign = invoice.kind === 'CREDIT_NOTE' ? -1 : 1;

  // The document itself.
  if (invoice.duplicateOf) {
    const which = [
      invoice.duplicateOf.number ? `n. ${invoice.duplicateOf.number}` : null,
      invoice.duplicateOf.issueDate ? `del ${day(invoice.duplicateOf.issueDate)}` : null,
    ]
      .filter(Boolean)
      .join(' ');
    add(
      'DUPLICATE',
      'BLOCKING',
      `La fattura è già stata importata${which ? ` (${which})` : ''}: scartala.`,
    );
  }
  if (!invoice.number) {
    add('NUMBER_MISSING', 'BLOCKING', 'Numero della fattura non letto: scrivilo.');
  }
  if (!invoice.issueDate) {
    add('ISSUE_DATE_MISSING', 'BLOCKING', 'Data della fattura non letta: scrivila.');
  }
  if (invoice.customerVatFound === false) {
    add(
      'CUSTOMER_VAT',
      'BLOCKING',
      'La partita IVA dell’impresa non compare sulla fattura: controlla che sia intestata a lei.',
      { acceptable: true },
    );
  }
  if (!invoice.supplierKnown) {
    add(
      'SUPPLIER_UNKNOWN',
      'WARNING',
      'Fornitore non nel catalogo: conta la data del rifornimento. Chiedi di aggiungerlo se è un impianto privato.',
    );
  }
  if (invoice.reader === 'GENERIC') {
    add(
      'GENERIC_READER',
      'BLOCKING',
      'Il fornitore non ha regole di lettura: controlla che ci siano tutte le righe di gasolio, con targa e litri.',
      { acceptable: true },
    );
  }
  if (invoice.kind === 'CREDIT_NOTE' && !invoice.creditOfId) {
    add(
      'CREDIT_NOTE_LINK',
      'BLOCKING',
      'Nota di credito: collegala alla fattura che corregge, così i litri si tolgono dal trimestre giusto.',
    );
  }

  // The lines.
  if (fuel.length === 0) {
    add(
      'NO_FUEL_LINES',
      'BLOCKING',
      'Nessuna riga di gasolio letta: se la fattura è di altro (canoni, servizi, bolli) non entra nel rimborso, altrimenti controlla il documento.',
    );
  }
  for (const line of counted) {
    const tag = `Riga ${line.position}`;
    const l = num(line.liters);
    const p = num(line.price);
    const a = num(line.amount);
    const isFuel = FUEL.has(line.product);
    if (isFuel && (l === null || l === 0)) {
      add('LINE_INCOMPLETE', 'BLOCKING', `${tag}: litri non letti, scrivili.`, {
        ref: line.id,
        lineId: line.id,
      });
    }
    if (l !== null && p !== null && a !== null && !near(l * p, a, 0.01)) {
      add(
        'LINE_MATH',
        'BLOCKING',
        `${tag}: ${liters(l)} litri × ${italian(p, 4).replace(/0+$/, '').replace(/,$/, '')} € fa ${euro(l * p)} €, non ${euro(a)} €.`,
        { ref: line.id, lineId: line.id, acceptable: true },
      );
    }
    if (line.litersDerived && isFuel) {
      add(
        'LITERS_DERIVED',
        'WARNING',
        `${tag}: litri non stampati in modo leggibile, ricavati da importo e prezzo: controllali.`,
        { ref: line.id, lineId: line.id },
      );
    }
    if (line.productConflict) {
      add(
        'PRODUCT_CONFLICT',
        'BLOCKING',
        `${tag}: la descrizione e il codice del carburante non concordano, quindi non è contata nel rimborso. Se è gasolio, correggi il prodotto.`,
        { ref: line.id, lineId: line.id, acceptable: true },
      );
    }
    if (isFuel) {
      if (!line.plate) {
        const why = line.plateConflict
          ? 'il campo della targa e la descrizione non concordano, scrivi quella giusta.'
          : 'manca la targa, scrivila.';
        add('PLATE_MISSING', 'BLOCKING', `${tag}: ${why}`, { ref: line.id, lineId: line.id });
      } else if (!ITALIAN_PLATE.test(line.plate)) {
        add(
          'PLATE_FORMAT',
          'BLOCKING',
          `${tag}: la targa ${line.plate} non è nel formato italiano (macchina agricola, rimorchio o targa estera?): controllala, e verifica che il mezzo abbia diritto al rimborso.`,
          { ref: line.id, lineId: line.id, acceptable: true },
        );
      }
      if (!line.refuelDate) {
        add('DATE_MISSING', 'BLOCKING', `${tag}: manca la data del rifornimento, scrivila.`, {
          ref: line.id,
          lineId: line.id,
        });
      } else if (invoice.issueDate && line.refuelDate > invoice.issueDate) {
        add(
          'DATE_AFTER_INVOICE',
          'BLOCKING',
          `${tag}: rifornimento del ${day(line.refuelDate)}, dopo la fattura del ${day(invoice.issueDate)}.`,
          { ref: line.id, lineId: line.id },
        );
      }
    }
  }
  const quarters = new Set(fuel.filter((l) => l.refuelDate).map((l) => quarterOf(l.refuelDate!)));
  if (quarters.size > 1) {
    add(
      'QUARTER_SPAN',
      'WARNING',
      `I rifornimenti cadono in più trimestri (${[...quarters].sort().join(', ')}): ognuno conta nel suo.`,
    );
  }
  const newPlates = [
    ...new Set(
      fuel
        .map((l) => l.plate)
        .filter((p): p is string =>
          Boolean(p && ITALIAN_PLATE.test(p) && !context.knownPlates.has(p)),
        ),
    ),
  ];
  for (const plate of newPlates) {
    add(
      'NEW_PLATE',
      'WARNING',
      `Targa ${plate}: mezzo da confermare nella scheda Mezzi (tipo, classe Euro e massa).`,
      { ref: plate },
    );
  }

  // Contributions per block: the litres they are paid on are the litres of the block. A line left
  // out of the refund is still on the invoice: it counts here, as in the totals.
  if (invoice.reader === 'SAVO') {
    const blocks = [...new Set(lines.map((l) => l.block).filter((b): b is string => b !== null))];
    for (const block of blocks) {
      const inBlock = lines.filter((l) => l.block === block);
      for (const [product, contribution, code, label] of [
        ['DIESEL', 'FUEL_CONTRIBUTION', 'FUEL_CONTRIBUTION', 'gasolio'],
        ['ADBLUE', 'UREA_CONTRIBUTION', 'UREA_CONTRIBUTION', 'AdBlue'],
      ] as const) {
        const goods = inBlock.filter(
          (l) => l.product === product || (product === 'DIESEL' && l.product === 'HVO'),
        );
        if (goods.length === 0) continue;
        const contributions = inBlock.filter((l) => l.product === contribution);
        const sum = goods.reduce((s, l) => s + (num(l.liters) ?? 0), 0);
        const plate = goods.find((l) => l.plate)?.plate;
        const where = `Scheda ${block}${plate ? ` (${plate})` : ''}`;
        if (contributions.length === 0) {
          add(
            code,
            'BLOCKING',
            `${where}: manca la riga «Contributo ${contribution === 'FUEL_CONTRIBUTION' ? 'carburante' : 'urea'}» che conferma i litri di ${label}.`,
            { ref: block, acceptable: true },
          );
          continue;
        }
        const paid = contributions.reduce((s, l) => s + (num(l.liters) ?? 0), 0);
        // Petrol pays the fuel contribution too: refuelled in the block, but never refunded.
        const petrol =
          product === 'DIESEL'
            ? inBlock
                .filter((l) => l.product === 'OTHER' && l.refuelDate !== null)
                .reduce((s, l) => s + (num(l.liters) ?? 0), 0)
            : 0;
        if (!near(sum, paid, 0.01) && !(petrol !== 0 && near(sum + petrol, paid, 0.01))) {
          add(
            code,
            'BLOCKING',
            `${where}: le righe di ${label} fanno ${liters(sum)} litri, il contributo ne conta ${liters(paid)}.`,
            { ref: block, acceptable: true },
          );
        }
      }
    }
  }

  // Totals: every line read adds up to the taxable amount, and the VAT to the total.
  const taxable = num(invoice.taxable);
  const total = num(invoice.total);
  const vat = num(invoice.vat);
  if (taxable === null || total === null) {
    add(
      'TOTALS_MISSING',
      'BLOCKING',
      `Non ho letto ${taxable === null && total === null ? 'imponibile e totale' : taxable === null ? 'l’imponibile' : 'il totale'} della fattura: scrivilo, serve a vedere che non manchi nessuna riga.`,
    );
  } else {
    const sum = lines.reduce((s, l) => s + (num(l.amount) ?? 0), 0);
    if (!near(Math.abs(sum), Math.abs(taxable), 0.02)) {
      add(
        'TOTALS',
        'BLOCKING',
        `Le righe lette fanno ${euro(sign * Math.abs(sum))} €, l’imponibile è ${euro(taxable)} €: manca o è letta male qualche riga.`,
        { acceptable: true },
      );
    }
    const expectedVat = vat ?? total - taxable;
    if (!near(Math.abs(taxable) + Math.abs(expectedVat), Math.abs(total), 0.01)) {
      add(
        'TOTALS_VAT',
        'BLOCKING',
        `Imponibile ${euro(taxable)} € più IVA ${euro(expectedVat)} € non fa il totale ${euro(total)} €.`,
        { acceptable: true },
      );
    } else if (
      !near(Math.abs(expectedVat), Math.abs(taxable) * 0.22, 0.05 + Math.abs(taxable) * 0.0005)
    ) {
      add(
        'TOTALS_VAT',
        'BLOCKING',
        `L’IVA di ${euro(expectedVat)} € non è il 22% dell’imponibile (${euro(Math.abs(taxable) * 0.22)} €).`,
        { acceptable: true },
      );
    }
  }
  return issues;
}

/** Whether the checks leave the invoice free to count. */
export function openBlocking(issues: readonly CheckIssue[]): CheckIssue[] {
  return issues.filter((i) => i.severity === 'BLOCKING' && !i.accepted);
}
