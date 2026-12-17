import { normalizePlate } from './excise-engine.js';

/**
 * Fase ART-A2a (ART-32): the deterministic reader of a fuel invoice, from the text of its pages
 * (text layer of a PDF, or the Markdown of an OCR). No model guesses here: what is not found stays
 * empty, and the checks send the invoice to a person.
 *
 * Reader «SAVO» (configured on the supplier):
 * - «Erogazioni Scheda <n> - Targa <TARGA>» opens a block, valid for the lines after it until the
 *   next one;
 * - «GASOLIO del GG.MM.AAAA - Ore HH:MM - Km N» then litres, price and amount on the right; the
 *   «Km N» of the card is never used (it is not the odometer);
 * - «ADBLUE …», «CONTRIBUTO CARBURANTE», «CONTRIBUTO UREA»: read, left out of the calculation, used
 *   by the checks.
 * Reader «GENERIC»: the same lines, with the plate looked for on the line itself.
 */

export type InvoiceReader = 'SAVO' | 'GENERIC';

export type ParsedProduct =
  'DIESEL' | 'HVO' | 'ADBLUE' | 'FUEL_CONTRIBUTION' | 'UREA_CONTRIBUTION' | 'OTHER';

export type ParsedLine = {
  position: number;
  block: string | null;
  /** Normalized; null when none was found. */
  plate: string | null;
  product: ParsedProduct;
  /** YYYY-MM-DD. */
  refuelDate: string | null;
  /** HH:MM. */
  refuelTime: string | null;
  /** Decimal strings with a dot; negative on a credit note. */
  liters: string | null;
  price: string | null;
  amount: string | null;
  /** The litres were not on the line: amount divided by price. */
  litersDerived: boolean;
  /** 1-based. */
  page: number;
  sourceText: string;
};

export type ParsedInvoice = {
  kind: 'INVOICE' | 'CREDIT_NOTE';
  number: string | null;
  issueDate: string | null;
  /** Every Italian VAT number on the document (11 digits), in order. */
  vatNumbers: string[];
  taxable: string | null;
  vat: string | null;
  total: string | null;
  lines: ParsedLine[];
};

// --- numbers and dates -----------------------------------------------------------------------------

/**
 * An amount as printed: «2.283,35», «38,82», «1,4360», «-12,50», and the dot of an OCR read
 * («344.14», «1.4360»). A dot followed by exactly three digits, with no comma, is a thousands one.
 */
export function parseAmount(token: string | null | undefined): string | null {
  if (!token) return null;
  let text = token.trim().replace(/[€\s]/g, '');
  let negative = false;
  if (/^-/.test(text) || /-$/.test(text)) {
    negative = true;
    text = text.replace(/^-|-$/g, '');
  }
  if (!/^[\d.,]+$/.test(text) || !/\d/.test(text)) return null;
  if (text.includes(',')) {
    if (!/^\d{1,3}(\.\d{3})*,\d+$|^\d+,\d+$/.test(text)) return null;
    text = text.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(text)) {
    text = text.replace(/\./g, '');
  } else if (!/^\d+(\.\d+)?$/.test(text)) {
    return null;
  }
  const [int, dec] = text.split('.');
  const clean = `${String(Number(int))}${dec !== undefined ? `.${dec}` : ''}`;
  return negative && Number(clean) !== 0 ? `-${clean}` : clean;
}

function isoDay(d: string, m: string, y: string): string | null {
  const year = y.length === 2 ? `20${y}` : y;
  const day = Number(d);
  const month = Number(m);
  if (!/^\d{4}$/.test(year) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const check = new Date(`${iso}T00:00:00Z`);
  return check.getUTCDate() === day ? iso : null;
}

const NUMBER_TOKEN = /-?\d[\d.,]*\d-?|-?\d/g;

function amountsIn(text: string): string[] {
  return (text.match(NUMBER_TOKEN) ?? []).map((t) => parseAmount(t)).filter((v) => v !== null);
}

// --- lines -----------------------------------------------------------------------------------------

/** A line of text without the table pipes and Markdown marks, spaces collapsed. */
export function cleanLine(raw: string): string {
  return raw
    .replace(/\*\*|__|`/g, '')
    .replace(/^#+\s*/, '')
    .replace(/[|¦]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const BLOCK_HEADER = /Erogazioni\s+Scheda\s*(?:n\.?\s*)?([A-Z0-9]+)\s*[-–—]?\s*Targa\s*:?\s*(.*)$/i;
const PRODUCT_LINE =
  /^(?:\(|\[)?\s*(GASOLIO|GASOLO|DIESEL|HVO|AD\s*-?\s*BLUE|CONTRIBUTO\s+CARBURANTE|CONTRIBUTO\s+UREA)\b(.*)$/i;
const DATE_IN = /\bdel\s+(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/i;
const TIME_IN = /\bOre\s*(\d{1,2})[:.](\d{2})\b/i;
const KM_IN = /\bKm\.?\s*[\d.,]+/i;
const PLATE_ON_LINE = /\bTarga\s*:?\s*([A-Z0-9][A-Z0-9 -]{3,14})/i;
const ITALIAN_PLATE = /\b([A-Z]{2})\s?(\d{3})\s?([A-Z]{2})\b/;

/** The plate after «Targa»: the Italian pattern first, else the first word. */
function plateAfter(rest: string): string | null {
  const compact = rest.toUpperCase().replace(/[\s.-]/g, '');
  const italian = /^[A-Z]{2}\d{3}[A-Z]{2}/.exec(compact);
  if (italian) return italian[0];
  const word = /^[A-Z0-9]{4,12}/.exec(rest.toUpperCase().replace(/^\W+/, ''));
  return word ? normalizePlate(word[0]) || null : null;
}

function productOf(word: string): ParsedProduct {
  const w = word.toUpperCase().replace(/\s|-/g, '');
  if (w.startsWith('CONTRIBUTOCARBURANTE')) return 'FUEL_CONTRIBUTION';
  if (w.startsWith('CONTRIBUTOUREA')) return 'UREA_CONTRIBUTION';
  if (w === 'HVO') return 'HVO';
  if (w === 'ADBLUE') return 'ADBLUE';
  return 'DIESEL';
}

/** Litres, price and amount: the last three numbers after the date, time and «Km» of the line. */
function valuesOf(rest: string): Pick<ParsedLine, 'liters' | 'price' | 'amount' | 'litersDerived'> {
  let tail = rest;
  for (const re of [DATE_IN, TIME_IN, KM_IN]) {
    const m = re.exec(tail);
    if (m) tail = tail.slice(m.index + m[0].length);
  }
  const numbers = amountsIn(tail);
  const amount = numbers.at(-1) ?? null;
  const price = numbers.length >= 2 ? (numbers.at(-2) ?? null) : null;
  let liters = numbers.length >= 3 ? (numbers.at(-3) ?? null) : null;
  let litersDerived = false;
  if (!liters && amount && price && Number(price) !== 0) {
    liters = (Math.round((Number(amount) / Number(price)) * 100) / 100).toFixed(2);
    litersDerived = true;
  }
  return { liters, price, amount, litersDerived };
}

// --- header and totals -----------------------------------------------------------------------------

type Table = string[][];

/** The rows of the Markdown tables of a page, separator rows left out. */
function tablesOf(page: string): Table {
  return page
    .split(/\r?\n/)
    .filter((l) => l.trim().startsWith('|'))
    .map((l) =>
      l
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((c) => cleanLine(c)),
    )
    .filter((cells) => !cells.every((c) => /^:?-{2,}:?$/.test(c) || c === ''));
}

/** The value under a header cell of a table, or after the label on the same cell. */
function cellValue(rows: Table, label: RegExp): string | null {
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      const m = label.exec(cell);
      if (!m) continue;
      const after = cell.slice(m.index + m[0].length).trim();
      if (after) return after;
      const below = rows[r + 1]?.[c];
      if (below) return below;
    }
  }
  return null;
}

function amountAfter(lines: string[], rows: Table, label: RegExp): string | null {
  for (const line of lines) {
    const m = label.exec(line);
    if (!m) continue;
    const value = amountsIn(line.slice(m.index + m[0].length))[0];
    if (value) return value;
  }
  const cell = cellValue(rows, label);
  return cell ? (amountsIn(cell)[0] ?? null) : null;
}

const NUMBER_LABELS = [
  /\b(?:Fattura|Nota\s+di\s+credito|Documento)\s+(?:n(?:r|um(?:ero)?)?\.?|°|º)\s*:?\s*([A-Z]{0,3}[0-9][0-9/\-A-Z]{0,15})/i,
  /\bNumero\s*(?:documento|fattura)?\s*:?\s*([A-Z]{0,3}[0-9][0-9/\-A-Z]{0,15})/i,
  /\bN(?:r|um)?\.?\s*(?:documento|fattura|doc\.?)\s*:?\s*([A-Z]{0,3}[0-9][0-9/\-A-Z]{0,15})/i,
];
const DATE_LABELS = [
  /\bData\s*(?:documento|fattura|del\s+documento|doc\.?|emissione)?\s*:?\s*(\d{1,2})[./-](\d{1,2})[./-](\d{4})/i,
  /\b(?:Fattura|Nota\s+di\s+credito|Documento)\b[^\n]{0,40}?\bdel\s+(\d{1,2})[./-](\d{1,2})[./-](\d{4})/i,
];
const TAXABLE_LABEL = /\bTotale\s+imponibile\b|\bImponibile\s+totale\b/i;
const VAT_LABEL = /\bTotale\s+I\.?\s?V\.?\s?A\.?(?!\s*compresa)\b|\bImposta\s+totale\b/i;
const TOTAL_LABEL =
  /\bTotale\s+(?:documento|fattura|da\s+pagare|a\s+pagare|generale)\b|\bNetto\s+a\s+pagare\b/i;

function headerValue(lines: string[], rows: Table, labels: RegExp[]): RegExpExecArray | null {
  for (const re of labels) {
    for (const line of lines) {
      const m = re.exec(line);
      if (m) return m;
    }
    for (const row of rows) {
      const m = re.exec(row.join(' '));
      if (m) return m;
    }
  }
  return null;
}

// --- the invoice -----------------------------------------------------------------------------------

export function parseInvoice(pages: readonly string[], reader: InvoiceReader): ParsedInvoice {
  const allLines = pages.flatMap((p) => p.split(/\r?\n/).map(cleanLine)).filter(Boolean);
  const rows = pages.flatMap(tablesOf);
  const text = allLines.join('\n');
  const creditNote = /\bNOTA\s+(?:DI\s+)?CREDITO\b/i.test(text);

  const lines: ParsedLine[] = [];
  let block: string | null = null;
  let blockPlate: string | null = null;
  pages.forEach((page, index) => {
    for (const raw of page.split(/\r?\n/)) {
      const line = cleanLine(raw);
      if (!line) continue;
      const header = BLOCK_HEADER.exec(line);
      if (header && reader === 'SAVO') {
        block = header[1].toUpperCase();
        blockPlate = plateAfter(header[2] ?? '');
        continue;
      }
      const product = PRODUCT_LINE.exec(line);
      if (!product) continue;
      const rest = product[2] ?? '';
      const kind = productOf(product[1]);
      const date = DATE_IN.exec(rest);
      const time = TIME_IN.exec(rest);
      const values = valuesOf(rest);
      const linePlate = PLATE_ON_LINE.exec(rest);
      const anyPlate = ITALIAN_PLATE.exec(rest.toUpperCase());
      const plate =
        reader === 'SAVO' && block
          ? blockPlate
          : linePlate
            ? plateAfter(linePlate[1])
            : anyPlate
              ? `${anyPlate[1]}${anyPlate[2]}${anyPlate[3]}`
              : null;
      const sign = (v: string | null) =>
        v && creditNote && !v.startsWith('-') && Number(v) !== 0 ? `-${v}` : v;
      lines.push({
        position: lines.length + 1,
        block: reader === 'SAVO' ? block : null,
        plate: kind === 'DIESEL' || kind === 'HVO' || kind === 'ADBLUE' ? plate : null,
        product: kind,
        refuelDate: date ? isoDay(date[1], date[2], date[3]) : null,
        refuelTime: time ? `${time[1].padStart(2, '0')}:${time[2]}` : null,
        liters: sign(values.liters),
        price: values.price,
        amount: sign(values.amount),
        litersDerived: values.litersDerived,
        page: index + 1,
        sourceText: line.slice(0, 300),
      });
    }
  });

  const numberMatch = headerValue(allLines, rows, NUMBER_LABELS);
  const dateMatch = headerValue(allLines, rows, DATE_LABELS);
  const vatNumbers = [
    ...new Set((text.match(/\b(?:IT)?\d{11}\b/gi) ?? []).map((v) => v.slice(-11))),
  ];

  return {
    kind: creditNote ? 'CREDIT_NOTE' : 'INVOICE',
    number: numberMatch ? numberMatch[1].replace(/[-/]+$/, '') : null,
    issueDate: dateMatch ? isoDay(dateMatch[1], dateMatch[2], dateMatch[3]) : null,
    vatNumbers,
    taxable: amountAfter(allLines, rows, TAXABLE_LABEL),
    vat: amountAfter(allLines, rows, VAT_LABEL),
    total: amountAfter(allLines, rows, TOTAL_LABEL),
    lines,
  };
}
