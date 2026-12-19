import { cleanLine, isoDay, normalizePlate, parseAmountAs } from '../shared/normalize/index.js';

import type { HeaderRule, LayoutDefinition, Product } from './layout.js';
import type { DocumentText } from '../schemas/registry.js';

/**
 * SPE F2b: the layout engine. It applies a layout (layout.ts) to the text of the pages of a file
 * and gives, for each document in it, the header and the rows of a fuel invoice, each value with
 * the lines it was read from. The rules are those of the excise reader of today
 * (src/core/excise/excise-invoice-parser.ts, unchanged until F3), declared in the layouts, plus what
 * the real invoices of 19/12/2026 showed: rows spread over several lines of text with the VAT rate
 * between price and amount, the «Etichetta: valore» lines of the SdI print with dot decimals, and
 * several invoices in one PDF. Nothing is guessed: what is not found stays empty.
 */

export type TextLine = {
  mediaId: string;
  /** 1-based, as the evidence. */
  page: number;
  line: number;
  /** Clean: no table pipes or Markdown marks. */
  text: string;
  /** As read: the Markdown tables of an OCR keep their pipes here. */
  raw: string;
  ocr: boolean;
};

/** A value and the lines it was read from. */
export type ReadValue = { value: string; lines: TextLine[] };

export type FuelRow = {
  position: number;
  block: string | null;
  plate: string | null;
  product: Product;
  /** YYYY-MM-DD. */
  refuelDate: string | null;
  /** HH:MM. */
  refuelTime: string | null;
  /** Decimal strings with a dot; negative on a credit note. */
  liters: string | null;
  price: string | null;
  amount: string | null;
  /** The litres were not on the row: amount divided by price. */
  litersDerived: boolean;
  lines: TextLine[];
};

export type FuelDocument = {
  layoutId: string;
  kind: 'INVOICE' | 'CREDIT_NOTE';
  number: ReadValue | null;
  issueDate: ReadValue | null;
  taxable: ReadValue | null;
  vat: ReadValue | null;
  total: ReadValue | null;
  supplierVat: ReadValue | null;
  /** Every Italian VAT number in the document (11 digits), in order, each with its first line. */
  vatNumbers: ReadValue[];
  rows: FuelRow[];
  lines: TextLine[];
};

// --- text ------------------------------------------------------------------------------------------

/** The lines of a file with text, numbered per page as the evidence (1-based). */
export function textLines(doc: DocumentText): TextLine[] {
  const out: TextLine[] = [];
  const ocr = doc.readBy !== 'text';
  doc.pages.forEach((page, p) => {
    page.split(/\r?\n/).forEach((raw, l) => {
      const text = cleanLine(raw);
      if (text) out.push({ mediaId: doc.mediaId, page: p + 1, line: l + 1, text, raw, ocr });
    });
  });
  return out;
}

const compiled = new Map<string, RegExp>();
/** Case-insensitive; compiled once per source. A `g` copy is never shared (no lastIndex). */
function re(source: string): RegExp {
  let r = compiled.get(source);
  if (!r) {
    r = new RegExp(source, 'i');
    compiled.set(source, r);
  }
  return r;
}

/** How many of the anchors of a print are in the lines. */
export function anchorsFound(layout: LayoutDefinition, lines: readonly TextLine[]): number {
  return (layout.recognize?.anchors ?? []).filter((a) => lines.some((l) => re(a).test(l.text)))
    .length;
}

export function recognizes(layout: LayoutDefinition, lines: readonly TextLine[]): boolean {
  return layout.recognize !== undefined && anchorsFound(layout, lines) >= layout.recognize.min;
}

/** The documents of a file: a new one at each line matching `documentStart`, if more than one. */
export function splitDocuments(layout: LayoutDefinition, lines: readonly TextLine[]): TextLine[][] {
  if (!layout.documentStart) return [lines.slice()];
  const start = re(layout.documentStart);
  const starts = lines.flatMap((l, i) => (start.test(l.text) ? [i] : []));
  if (starts.length <= 1) return [lines.slice()];
  return starts.map((from, k) => lines.slice(k === 0 ? 0 : from, starts[k + 1] ?? lines.length));
}

// --- numbers, dates, plates ------------------------------------------------------------------------

const NUMBER_TOKEN = /-?\d[\d.,]*\d-?|-?\d/g;

function amountsIn(text: string, format: 'it' | 'dot'): string[] {
  return (text.match(NUMBER_TOKEN) ?? [])
    .map((t) => parseAmountAs(t, format))
    .filter((v): v is string => v !== null);
}

const DATE_DEL = /\bdel\s+(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/i;
const DATE_ANY = /\b(\d{1,2})[./-](\d{1,2})[./-](\d{4})\b/;
const DATE_ISO = /\b(\d{4})-(\d{2})-(\d{2})\b/;
const TIME_IN = /\bOre\s*(\d{1,2})\s*[:.]\s*(\d{2})\b/i;
const KM_IN = /\bKm\.?\s*[\d.,]+/i;
const PLATE_ON_LINE = /\bTarga\s*:?\s*([A-Z0-9][A-Z0-9 -]{3,14})/i;
const ITALIAN_PLATE = /\b([A-Z]{2})\s?(\d{3})\s?([A-Z]{2})\b/;
const PERCENT = /-?\d+(?:[.,]\d+)?\s*%/g;

/** The plate after «Targa»: the Italian pattern first, else the first word (as today). */
function plateAfter(rest: string): string | null {
  const compact = rest.toUpperCase().replace(/[\s.-]/g, '');
  const italian = /^[A-Z]{2}\d{3}[A-Z]{2}/.exec(compact);
  if (italian) return italian[0];
  const word = /^[A-Z0-9]{4,12}/.exec(rest.toUpperCase().replace(/^\W+/, ''));
  return word ? normalizePlate(word[0]) || null : null;
}

function dayOf(text: string): string | null {
  const iso = DATE_ISO.exec(text);
  if (iso) return isoDay(iso[3], iso[2], iso[1]);
  const dmy = /(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/.exec(text);
  return dmy ? isoDay(dmy[1], dmy[2], dmy[3]) : null;
}

const cents = (v: string) => Math.round(Number(v) * 100);
const near = (a: number, b: number, tolerance: number) =>
  Math.abs(Math.round(a * 100) - Math.round(b * 100)) <= Math.round(tolerance * 100);

type Values = Pick<FuelRow, 'liters' | 'price' | 'amount' | 'litersDerived'>;

/** The excise reader of today: the last three numbers; litres from amount and price if missing. */
function lastThree(numbers: readonly string[]): Values {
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

/**
 * The three numbers for which litres × price = amount, in any order of the columns (the amount
 * may also be the net of 22% VAT included in the price). Of the two factors the smaller is the
 * price. When nothing fits, the excise reader of today, and the checks of the line say so.
 */
function byProduct(numbers: readonly string[]): Values {
  const n = numbers.map((v) => Math.abs(Number(v)));
  for (const vatIncluded of [false, true]) {
    let best: { l: number; p: number; a: number } | null = null;
    for (let a = 0; a < n.length; a++) {
      for (let x = 0; x < n.length; x++) {
        for (let y = x + 1; y < n.length; y++) {
          if (x === a || y === a || n[x] === 0 || n[y] === 0) continue;
          const product = n[x] * n[y];
          const fits = vatIncluded ? near(product / 1.22, n[a], 0.02) : near(product, n[a], 0.01);
          if (!fits) continue;
          const [l, p] = n[x] >= n[y] ? [x, y] : [y, x];
          if (!best || n[a] > n[best.a] || (n[a] === n[best.a] && a > best.a)) best = { l, p, a };
        }
      }
    }
    if (best) {
      return {
        liters: numbers[best.l],
        price: numbers[best.p],
        amount: numbers[best.a],
        litersDerived: false,
      };
    }
  }
  return lastThree(numbers);
}

// --- header ----------------------------------------------------------------------------------------

type FieldType = 'text' | 'date' | 'amount' | 'vat';
type Table = Array<{ cells: string[]; line: TextLine }>;

/** The rows of the Markdown tables, separator rows left out (as the excise reader of today). */
function tablesOf(lines: readonly TextLine[]): Table {
  return lines
    .filter((l) => l.raw.trim().startsWith('|'))
    .map((l) => ({
      cells: l.raw
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((c) => cleanLine(c)),
      line: l,
    }))
    .filter((r) => !r.cells.every((c) => /^:?-{2,}:?$/.test(c) || c === ''));
}

function convert(type: FieldType, raw: string, format: 'it' | 'dot'): string | null {
  const text = raw.trim();
  if (!text) return null;
  if (type === 'amount') return amountsIn(text, format)[0] ?? null;
  if (type === 'date') return dayOf(text);
  if (type === 'vat') {
    const digits = /(?:IT)?\s*(\d{11})\b/i.exec(text);
    return digits ? digits[1] : null;
  }
  const word = /^[A-Z0-9][A-Z0-9/-]*/i.exec(text);
  return word ? word[0].replace(/[-/]+$/, '') || null : null;
}

/** One value of the header by the first of its rules that finds it. */
function headerValue(
  rules: readonly HeaderRule[],
  type: FieldType,
  lines: readonly TextLine[],
  table: Table,
  format: 'it' | 'dot',
): ReadValue | null {
  for (const rule of rules) {
    const label = re(rule.label);
    const value = rule.value ? re(rule.value) : null;
    let active = !rule.after;
    let sum = 0;
    const summed: TextLine[] = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!active) {
        if (re(rule.after!).test(line.text)) active = true;
        continue;
      }
      const m = label.exec(line.text);
      if (!m) continue;
      let raw: string | null = null;
      const evidence = [line];
      if (m.length > 1 && m[rule.group] !== undefined) {
        raw = m[rule.group];
      } else {
        const rest = line.text.slice(m.index + m[0].length);
        const here = value ? value.exec(rest) : null;
        if (here) raw = here[rule.group] ?? here[0];
        else if (!value) raw = rest;
        for (let k = 1; raw === null && k <= rule.within && i + k < lines.length; k++) {
          const next = value ? value.exec(lines[i + k].text) : null;
          if (next) {
            raw = next[rule.group] ?? next[0];
            evidence.push(lines[i + k]);
          }
        }
      }
      const converted = raw === null ? null : convert(type, raw, format);
      if (converted === null) continue;
      if (!rule.sum) return { value: converted, lines: evidence };
      sum += cents(converted);
      summed.push(...evidence);
    }
    if (summed.length) return { value: (sum / 100).toFixed(2), lines: summed };
    if (rule.table) {
      for (let r = 0; r < table.length; r++) {
        if (type !== 'amount') {
          const m = label.exec(table[r].cells.join(' '));
          const raw = m && m.length > 1 ? m[rule.group] : undefined;
          const converted = raw === undefined ? null : convert(type, raw, format);
          if (converted !== null) return { value: converted, lines: [table[r].line] };
          continue;
        }
        const cells = table[r].cells;
        for (let c = 0; c < cells.length; c++) {
          const m = label.exec(cells[c]);
          if (!m) continue;
          const after = cells[c].slice(m.index + m[0].length).trim();
          const below = table[r + 1]?.cells[c];
          const cell = after || below;
          if (!cell) continue;
          const converted = convert(type, cell, format);
          if (converted !== null) {
            return { value: converted, lines: after ? [table[r].line] : [table[r + 1].line] };
          }
          // As today: the first cell with the label decides, even if its value does not parse.
          return null;
        }
      }
    }
  }
  return null;
}

// --- rows ------------------------------------------------------------------------------------------

/** A line of text, or two joined (a block header split over two lines), with its sources. */
type Joined = { text: string; src: TextLine[] };

function joined(layout: LayoutDefinition, lines: readonly TextLine[]): Joined[] {
  const out: Joined[] = [];
  const join = layout.joinNext ? re(layout.joinNext) : null;
  for (let i = 0; i < lines.length; i++) {
    if (join?.test(lines[i].text) && i + 1 < lines.length) {
      out.push({ text: `${lines[i].text} ${lines[i + 1].text}`, src: [lines[i], lines[i + 1]] });
      i++;
    } else {
      out.push({ text: lines[i].text, src: [lines[i]] });
    }
  }
  return out;
}

function productOf(layout: LayoutDefinition, description: string): Product | null {
  for (const p of layout.products) if (re(p.match).test(description)) return p.product;
  return null;
}

/** The numbers of a row of `product` values: no date, time, km, plate or VAT rate. */
function rowNumbers(text: string, format: 'it' | 'dot'): string[] {
  const stripped = text
    .replace(new RegExp(DATE_DEL.source, 'gi'), ' ')
    .replace(new RegExp(DATE_ANY.source, 'g'), ' ')
    .replace(new RegExp(DATE_ISO.source, 'g'), ' ')
    .replace(new RegExp(TIME_IN.source, 'gi'), ' ')
    .replace(new RegExp(KM_IN.source, 'gi'), ' ')
    .replace(new RegExp(PLATE_ON_LINE.source, 'gi'), ' ')
    .replace(new RegExp(ITALIAN_PLATE.source, 'g'), ' ')
    .replace(PERCENT, ' ');
  return amountsIn(stripped, format);
}

/** The values of a row: as the excise reader of today, or by litres × price = amount. */
function valuesOf(layout: LayoutDefinition, rest: string): Values {
  if (layout.values === 'product') return byProduct(rowNumbers(rest, layout.numberFormat));
  let tail = rest;
  for (const r of [DATE_DEL, TIME_IN, KM_IN]) {
    const m = r.exec(tail);
    if (m) tail = tail.slice(m.index + m[0].length);
  }
  return lastThree(amountsIn(tail, layout.numberFormat));
}

type RowState = {
  block: string | null;
  blockPlate: string | null;
  headerPlate: string | null;
};

function plateOf(
  layout: LayoutDefinition,
  product: Product,
  text: string,
  state: RowState,
): string | null {
  if (product !== 'DIESEL' && product !== 'HVO' && product !== 'ADBLUE') return null;
  const linePlate = PLATE_ON_LINE.exec(text);
  const anyPlate = ITALIAN_PLATE.exec(text.toUpperCase());
  const onLine = linePlate
    ? plateAfter(linePlate[1])
    : anyPlate
      ? `${anyPlate[1]}${anyPlate[2]}${anyPlate[3]}`
      : null;
  if (layout.plateFrom === 'block') return state.block ? state.blockPlate : onLine;
  return onLine ?? state.blockPlate ?? state.headerPlate;
}

function dateOf(layout: LayoutDefinition, text: string): string | null {
  const del = DATE_DEL.exec(text);
  if (del) return isoDay(del[1], del[2], del[3]);
  if (layout.values === 'last_three') return null;
  const iso = DATE_ISO.exec(text);
  if (iso) return isoDay(iso[3], iso[2], iso[1]);
  const any = DATE_ANY.exec(text);
  return any ? isoDay(any[1], any[2], any[3]) : null;
}

function timeOf(text: string): string | null {
  const t = TIME_IN.exec(text);
  return t ? `${t[1].padStart(2, '0')}:${t[2]}` : null;
}

/** «Erogazioni Scheda …»: opens a block; true when the line was one. */
function blockHeader(layout: LayoutDefinition, text: string, state: RowState): boolean {
  if (!layout.block) return false;
  const header = re(layout.block).exec(text);
  if (!header) return false;
  state.block = header[1].toUpperCase();
  state.blockPlate = plateAfter(header[2] ?? '');
  return true;
}

function rowsOf(layout: LayoutDefinition, lines: readonly TextLine[], credit: boolean): FuelRow[] {
  const rows: FuelRow[] = [];
  const state: RowState = { block: null, blockPlate: null, headerPlate: null };
  const sign = (v: string | null) =>
    v && credit && !v.startsWith('-') && Number(v) !== 0 ? `-${v}` : v;
  const push = (
    product: Product,
    text: string,
    values: Values,
    src: TextLine[],
    extra?: {
      date?: string | null;
      time?: string | null;
    },
  ) => {
    rows.push({
      position: rows.length + 1,
      block: state.block,
      plate: plateOf(layout, product, text, state),
      product,
      refuelDate: extra?.date !== undefined ? extra.date : dateOf(layout, text),
      refuelTime: extra?.time !== undefined ? extra.time : timeOf(text),
      liters: sign(values.liters),
      price: values.price,
      amount: sign(values.amount),
      litersDerived: values.litersDerived,
      lines: src,
    });
  };
  const rowsShape = layout.rows;

  if (rowsShape.shape === 'inline') {
    const start = re(rowsShape.start);
    for (const l of joined(layout, lines)) {
      if (blockHeader(layout, l.text, state)) continue;
      const m = start.exec(l.text);
      if (!m) {
        if (layout.plateHeader) {
          // «Targa: AB123CD» alone, or an Italian plate after «Targa»: not a column heading.
          const plate = PLATE_ON_LINE.exec(l.text);
          const value = plate ? plateAfter(plate[1]) : null;
          if (
            value &&
            (/^[A-Z]{2}\d{3}[A-Z]{2}$/.test(value) || /^Targa\s*:?\s*\S+$/i.test(l.text))
          ) {
            state.headerPlate = value;
          }
        }
        continue;
      }
      // Group 1: the product word; group 2: the rest of the row (the whole line for the generic
      // reader, whose rows may open with a date or a plate).
      const product = productOf(layout, m[1] ?? l.text.slice(m.index)) ?? 'OTHER';
      const rest = m[2] ?? l.text.slice(m.index + m[0].length);
      const values = valuesOf(layout, rest);
      // The generic reader skips a line that only names a product («Fornitura gasolio»).
      if (layout.values === 'product' && !values.amount && !dateOf(layout, rest)) continue;
      push(product, rest, values, l.src);
    }
    return rows;
  }

  if (rowsShape.shape === 'split') {
    const start = re(rowsShape.start);
    const numbers = new RegExp(`(?:${rowsShape.numbers})\\s*$`, 'i');
    let open: Joined[] | null = null;
    for (const l of joined(layout, lines)) {
      if (blockHeader(layout, l.text, state)) {
        open = null;
        continue;
      }
      if (start.test(l.text)) open = [l];
      else if (open) open.push(l);
      else continue;
      const text = open.map((o) => o.text).join(' ');
      const m = numbers.exec(text);
      if (!m) {
        if (open.length >= rowsShape.maxLines) open = null;
        continue;
      }
      const description = text.slice(0, m.index).trim();
      const product = productOf(layout, description);
      const values = m
        .slice(1)
        .map((g, i) => (i + 1 === rowsShape.vatGroup ? null : g))
        .map((g) => (g === null || g === undefined ? null : parseAmountAs(g, layout.numberFormat)))
        .filter((v): v is string => v !== null);
      const src = open.flatMap((o) => o.src);
      open = null;
      if (!product) continue;
      const v = layout.values === 'product' ? byProduct(values) : lastThree(values);
      push(product, description, v, src);
    }
    return rows;
  }

  // «Etichetta: valore»: one record per row, opened by `start`.
  const start = re(rowsShape.start);
  const stop = re(rowsShape.stop);
  const keys = {
    description: re(rowsShape.description),
    quantity: re(rowsShape.quantity),
    price: re(rowsShape.price),
    amount: re(rowsShape.amount),
  };
  type Rec = Partial<{ [K in keyof typeof keys]: { value: string; line: TextLine } }>;
  let record: Rec | null = null;
  const close = () => {
    const r = record;
    record = null;
    if (!r?.description) return;
    const description = r.description.value;
    if (blockHeader(layout, description, state)) return;
    const product = productOf(layout, description);
    if (!product) return;
    const first = (v?: { value: string }) =>
      v ? (amountsIn(v.value, layout.numberFormat)[0] ?? null) : null;
    const liters = first(r.quantity);
    const price = first(r.price);
    const amount = first(r.amount);
    const values =
      liters === null && price !== null && amount !== null && Number(price) !== 0
        ? lastThree([price, amount])
        : { liters, price, amount, litersDerived: false };
    const src = [r.description, r.quantity, r.price, r.amount]
      .filter((v): v is { value: string; line: TextLine } => v !== undefined)
      .map((v) => v.line);
    push(product, description, values, src);
  };
  for (const l of lines) {
    if (stop.test(l.text)) {
      close();
      break;
    }
    if (start.test(l.text)) {
      close();
      record = {};
      continue;
    }
    if (!record) continue;
    for (const key of Object.keys(keys) as Array<keyof typeof keys>) {
      const m = keys[key].exec(l.text);
      if (m && !record[key]) {
        record[key] = { value: l.text.slice(m.index + m[0].length).trim(), line: l };
        break;
      }
    }
  }
  close();
  return rows;
}

// --- the document ----------------------------------------------------------------------------------

/** Every Italian VAT number of the lines, in order, each with the first line it is on. */
export function vatNumbersOf(lines: readonly TextLine[]): ReadValue[] {
  const found = new Map<string, ReadValue>();
  for (const line of lines) {
    for (const m of line.text.matchAll(/\b(?:IT)?(\d{11})\b/gi)) {
      if (!found.has(m[1])) found.set(m[1], { value: m[1], lines: [line] });
    }
  }
  return [...found.values()];
}

/** One document (one invoice) read with a layout. */
export function readDocument(layout: LayoutDefinition, lines: readonly TextLine[]): FuelDocument {
  const table = tablesOf(lines);
  const format = layout.numberFormat;
  const h = layout.header;
  const credit = lines.some((l) => re(h.creditNote).test(l.text));
  return {
    layoutId: layout.id,
    kind: credit ? 'CREDIT_NOTE' : 'INVOICE',
    number: headerValue(h.number, 'text', lines, table, format),
    issueDate: headerValue(h.date, 'date', lines, table, format),
    taxable: headerValue(h.taxable, 'amount', lines, table, format),
    vat: headerValue(h.vat, 'amount', lines, table, format),
    total: headerValue(h.total, 'amount', lines, table, format),
    supplierVat: h.supplierVat.length
      ? headerValue(h.supplierVat, 'vat', lines, table, format)
      : null,
    vatNumbers: vatNumbersOf(lines),
    rows: rowsOf(layout, lines, credit),
    lines: lines.slice(),
  };
}
