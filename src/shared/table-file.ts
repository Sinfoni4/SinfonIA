import ExcelJS from 'exceljs';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

/**
 * The exports of the dashboard (practices, usage) as Excel or PDF files, from the same CSV text
 * the dashboard already receives: one table, a header row and the data rows. Values are never
 * interpreted as formulas.
 */

export type TableFormat = 'xlsx' | 'pdf';

export type TableFile = { fileName: string; mimeType: string; content: Buffer };

type Cell = string;

/** Parses CSV text (comma or semicolon, quoted fields, an optional BOM). */
export function parseCsv(text: string): Cell[][] {
  const source = text.replace(/^\uFEFF/, '');
  const firstLine = source.split(/\r?\n/, 1)[0] ?? '';
  const separator =
    (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: Cell[][] = [];
  let row: Cell[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === separator) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c !== ''));
}

/** A number for Excel only when it is plainly one: codes with leading zeros stay text. */
function asNumber(value: string): number | null {
  if (!/^-?(0|[1-9]\d{0,13})(\.\d+)?$/.test(value)) return null;
  return Number(value);
}

/** A file name without accents or symbols, from the title. */
export function tableFileName(title: string, format: TableFormat): string {
  const base = title
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\w-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  return `${base || 'export'}.${format}`;
}

async function toXlsx(title: string, rows: Cell[][]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SinfonIA';
  // A sheet name: at most 31 characters, none of []:*?/\
  const name =
    title
      .replace(/[[\]:*?/\\]/g, ' ')
      .trim()
      .slice(0, 31) || 'Export';
  const sheet = workbook.addWorksheet(name);
  const [header = [], ...data] = rows;
  sheet.addRow(header);
  for (const r of data) {
    // A text starting with = + - @ is never a formula: ExcelJS writes strings as strings.
    sheet.addRow(r.map((c) => asNumber(c) ?? c));
  }
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  if (header.length > 0 && data.length > 0) {
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: header.length } };
  }
  header.forEach((_, i) => {
    const longest = Math.max(...rows.map((r) => (r[i] ?? '').length));
    sheet.getColumn(i + 1).width = Math.min(50, Math.max(10, longest + 2));
  });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/** Keeps only the characters the standard PDF font can draw (Italian letters, € and « » too). */
function drawable(font: PDFFont, text: string): string {
  let out = '';
  for (const ch of text.replace(/[\r\n\t]+/g, ' ')) {
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      // An emoji or a character outside the font: left out.
    }
  }
  return out.trim();
}

function fit(font: PDFFont, text: string, size: number, width: number): string {
  if (font.widthOfTextAtSize(text, size) <= width) return text;
  let cut = text;
  while (cut.length > 1 && font.widthOfTextAtSize(`${cut}…`, size) > width) cut = cut.slice(0, -1);
  return `${cut}…`;
}

/** Most lines a cell takes in the PDF: a longer text ends with «…». */
export const PDF_MAX_CELL_LINES = 8;

/**
 * A cell's text broken into lines that fit the column, at the spaces; a word longer than the
 * column is split. At most `maxLines` lines: the last one ends with «…» when text is left out.
 */
export function wrapCell(
  font: PDFFont,
  text: string,
  size: number,
  width: number,
  maxLines = PDF_MAX_CELL_LINES,
): string[] {
  const fits = (s: string) => font.widthOfTextAtSize(s, size) <= width;
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const joined = line ? `${line} ${word}` : word;
    if (fits(joined)) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    line = word;
    // A word wider than the column: split it where it no longer fits.
    while (!fits(line) && line.length > 1) {
      let cut = line.length - 1;
      while (cut > 1 && !fits(line.slice(0, cut))) cut--;
      lines.push(line.slice(0, cut));
      line = line.slice(cut);
    }
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  // The last kept line always ends with «…»: text follows it.
  let last = kept[maxLines - 1];
  while (last.length > 1 && !fits(`${last}…`)) last = last.slice(0, -1);
  kept[maxLines - 1] = `${last}…`;
  return kept;
}

/** Columns as wide as their content asks (40 to 220 pt), scaled to fill the usable width. */
function columnWidths(font: PDFFont, rows: Cell[][], size: number, usable: number): number[] {
  const columns = Math.max(1, ...rows.map((r) => r.length));
  const wants = Array.from({ length: columns }, (_, i) =>
    Math.min(220, Math.max(40, ...rows.map((r) => font.widthOfTextAtSize(r[i] ?? '', size) + 8))),
  );
  const scale = usable / wants.reduce((a, b) => a + b, 0);
  return wants.map((w) => w * scale);
}

async function toPdf(title: string, rows: Cell[][]): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  pdf.setCreator('SinfonIA');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const [header = [], ...data] = rows.map((r) => r.map((c) => drawable(font, c)));
  // A4 landscape, 36 pt margins.
  const pageSize: [number, number] = [842, 595];
  const margin = 36;
  const size = 8;
  const lineHeight = 14;
  const usable = pageSize[0] - 2 * margin;
  const widths = columnWidths(font, [header, ...data], size, usable);

  let page: PDFPage = pdf.addPage(pageSize);
  let y = 0;
  let pageNumber = 0;
  // A cell goes on more lines instead of being cut: the row is as tall as its longest cell.
  const lineStep = size + 3;
  const wrapRow = (cells: string[], f: PDFFont) =>
    widths.map((w, i) => wrapCell(f, cells[i] ?? '', size, w - 6));
  const rowHeight = (lines: string[][]) =>
    Math.max(1, ...lines.map((l) => l.length)) * lineStep + (lineHeight - lineStep);
  const drawRow = (lines: string[][], f: PDFFont) => {
    let x = margin;
    lines.forEach((cellLines, i) => {
      cellLines.forEach((text, n) => {
        page.drawText(text, { x: x + 3, y: y - n * lineStep, size, font: f });
      });
      x += widths[i];
    });
  };
  const headerLines = wrapRow(header, bold);
  const newPage = (first: boolean) => {
    if (!first) page = pdf.addPage(pageSize);
    pageNumber++;
    y = pageSize[1] - margin;
    page.drawText(fit(bold, drawable(bold, title), 13, usable), {
      x: margin,
      y,
      size: 13,
      font: bold,
    });
    page.drawText(`Pagina ${pageNumber}`, {
      x: pageSize[0] - margin - 50,
      y: margin / 2,
      size: 8,
      font,
      color: rgb(0.4, 0.4, 0.4),
    });
    y -= 24;
    drawRow(headerLines, bold);
    y -= rowHeight(headerLines) - lineHeight;
    page.drawLine({
      start: { x: margin, y: y - 4 },
      end: { x: pageSize[0] - margin, y: y - 4 },
      thickness: 0.5,
      color: rgb(0.6, 0.6, 0.6),
    });
    y -= lineHeight + 2;
  };
  newPage(true);
  if (data.length === 0) {
    page.drawText('Nessun dato.', { x: margin, y, size, font });
  }
  for (const r of data) {
    const lines = wrapRow(r, font);
    const height = rowHeight(lines);
    // A row is never split across pages (a row taller than a page cannot happen: 8 lines at most).
    if (y - height + lineHeight < margin + lineHeight) newPage(false);
    drawRow(lines, font);
    y -= height;
    // A thin line between rows, so a row on more lines reads as one.
    page.drawLine({
      start: { x: margin, y: y + lineHeight - 4 },
      end: { x: pageSize[0] - margin, y: y + lineHeight - 4 },
      thickness: 0.25,
      color: rgb(0.85, 0.85, 0.85),
    });
  }
  return Buffer.from(await pdf.save());
}

/** The body of a conversion request: the CSV of an export the person already received. */
export const TABLE_FILE_MAX_CSV = 5 * 1024 * 1024;

/** The CSV of an export as an Excel or PDF file, named after its title. */
export async function tableFile(input: {
  title: string;
  csv: string;
  format: TableFormat;
}): Promise<TableFile> {
  return tableFileFromRows({ title: input.title, rows: parseCsv(input.csv), format: input.format });
}

/** A table (a header row and the data rows) as an Excel or PDF file, named after its title. */
export async function tableFileFromRows(input: {
  title: string;
  rows: string[][];
  format: TableFormat;
}): Promise<TableFile> {
  const { rows } = input;
  return input.format === 'xlsx'
    ? {
        fileName: tableFileName(input.title, 'xlsx'),
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        content: await toXlsx(input.title, rows),
      }
    : {
        fileName: tableFileName(input.title, 'pdf'),
        mimeType: 'application/pdf',
        content: await toPdf(input.title, rows),
      };
}

// --- Fase 5D-2B: a PDF of several sections (the dossier of a CAP campaign) ----------------------

/** The widest word a column must hold whole (a date, a code, an e-mail), at most 150 pt. */
const MAX_WORD_WIDTH = 150;

/**
 * Columns of a section: each at least as wide as its longest word (the header in bold too), so a
 * date or a code is never broken; the room left goes to the columns with longer text, as wide as
 * their content asks (up to 220 pt). Only when even the words do not fit are all scaled down.
 */
function sectionColumnWidths(
  font: PDFFont,
  bold: PDFFont,
  header: Cell[],
  data: Cell[][],
  size: number,
  usable: number,
): number[] {
  const columns = Math.max(1, header.length, ...data.map((r) => r.length));
  const wordWidth = (f: PDFFont, text: string) =>
    Math.max(0, ...text.split(/\s+/).map((w) => f.widthOfTextAtSize(w, size)));
  const mins = Array.from({ length: columns }, (_, i) =>
    Math.min(
      MAX_WORD_WIDTH,
      Math.max(
        24,
        wordWidth(bold, header[i] ?? '') + 8,
        ...data.map((r) => wordWidth(font, r[i] ?? '') + 8),
      ),
    ),
  );
  const wants = mins.map((min, i) =>
    Math.max(
      min,
      Math.min(
        220,
        Math.max(
          font.widthOfTextAtSize(header[i] ?? '', size),
          ...data.map((r) => font.widthOfTextAtSize(r[i] ?? '', size)),
        ) + 8,
      ),
    ),
  );
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const minSum = sum(mins);
  const wantSum = sum(wants);
  if (minSum >= usable) return mins.map((w) => (w * usable) / minSum);
  if (wantSum <= usable) return wants.map((w) => (w * usable) / wantSum);
  const share = (usable - minSum) / (wantSum - minSum);
  return mins.map((min, i) => min + (wants[i] - min) * share);
}

/** A part of a PDF of sections: a heading, an optional note, and a table (header row first). */
export type PdfSection = {
  heading: string;
  note?: string;
  /** The header row and the data rows; a section without data rows says «Nessun dato.». */
  rows: string[][];
};

/**
 * A PDF of sections on A4 landscape pages: a cover (title and lines of text), then each section
 * with its table; a table that goes on the next page repeats its heading («segue») and its
 * header row. Every page has the footer and «Pagina X di Y».
 */
export async function sectionsPdf(input: {
  title: string;
  /** The lines of the cover, under the title. */
  cover: string[];
  /** On every page, at the bottom left. */
  footer: string;
  sections: PdfSection[];
}): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(input.title);
  pdf.setCreator('SinfonIA');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pageSize: [number, number] = [842, 595];
  const margin = 36;
  const size = 8;
  const lineStep = size + 3;
  const usable = pageSize[0] - 2 * margin;
  const bottom = margin + 14;

  let page: PDFPage = pdf.addPage(pageSize);
  let y = pageSize[1] - margin;
  const newPage = () => {
    page = pdf.addPage(pageSize);
    y = pageSize[1] - margin;
  };
  /** Paragraph text, broken into lines across the whole width. */
  const paragraph = (text: string, f: PDFFont, textSize: number) => {
    const lines = wrapCell(f, drawable(f, text), textSize, usable, 40);
    for (const l of lines) {
      if (y - textSize < bottom) newPage();
      page.drawText(l, { x: margin, y, size: textSize, font: f });
      y -= textSize + 4;
    }
  };

  paragraph(input.title, bold, 15);
  y -= 6;
  for (const line of input.cover) paragraph(line, font, 10);

  for (const section of input.sections) {
    const [header = [], ...data] = section.rows.map((r) => r.map((c) => drawable(font, c)));
    const widths = sectionColumnWidths(font, bold, header, data, size, usable);
    const wrapRow = (cells: string[], f: PDFFont) =>
      widths.map((w, i) => wrapCell(f, cells[i] ?? '', size, w - 6));
    const rowHeight = (lines: string[][]) =>
      Math.max(1, ...lines.map((l) => l.length)) * lineStep + 3;
    const drawRow = (lines: string[][], f: PDFFont) => {
      let x = margin;
      lines.forEach((cellLines, i) => {
        cellLines.forEach((text, n) => {
          page.drawText(text, { x: x + 3, y: y - n * lineStep, size, font: f });
        });
        x += widths[i];
      });
      y -= rowHeight(lines);
    };
    const headerLines = wrapRow(header, bold);
    const top = (continued: boolean) => {
      page.drawText(
        fit(bold, drawable(bold, `${section.heading}${continued ? ' (segue)' : ''}`), 12, usable),
        { x: margin, y, size: 12, font: bold },
      );
      y -= 18;
      if (!continued && section.note) paragraph(section.note, font, 9);
      if (data.length > 0) {
        drawRow(headerLines, bold);
        page.drawLine({
          start: { x: margin, y: y + lineStep - 2 },
          end: { x: pageSize[0] - margin, y: y + lineStep - 2 },
          thickness: 0.5,
          color: rgb(0.6, 0.6, 0.6),
        });
        y -= 2;
      }
    };
    // A heading never stays alone at the bottom of a page.
    y -= 10;
    if (y - 18 - rowHeight(headerLines) - lineStep * 2 < bottom) newPage();
    top(false);
    if (data.length === 0) {
      page.drawText('Nessun dato.', { x: margin, y, size, font });
      y -= lineStep + 3;
    }
    for (const r of data) {
      const lines = wrapRow(r, font);
      if (y - rowHeight(lines) < bottom) {
        newPage();
        top(true);
      }
      drawRow(lines, font);
      page.drawLine({
        start: { x: margin, y: y + lineStep - 2 },
        end: { x: pageSize[0] - margin, y: y + lineStep - 2 },
        thickness: 0.25,
        color: rgb(0.85, 0.85, 0.85),
      });
    }
  }

  const pages = pdf.getPages();
  const footer = drawable(font, input.footer);
  pages.forEach((p, n) => {
    const number = `Pagina ${n + 1} di ${pages.length}`;
    const grey = rgb(0.4, 0.4, 0.4);
    p.drawText(fit(font, footer, 7, usable - 90), {
      x: margin,
      y: margin / 2,
      size: 7,
      font,
      color: grey,
    });
    p.drawText(number, {
      x: pageSize[0] - margin - font.widthOfTextAtSize(number, 8),
      y: margin / 2,
      size: 8,
      font,
      color: grey,
    });
  });
  return Buffer.from(await pdf.save());
}

// --- Fase ART-A2b: a workbook of several sheets (the excise refund of a quarter) ------------------

/** A cell of a sheet: text, a whole number, or a decimal number shown with its decimals. */
export type SheetCell = string | number | { value: number; decimals: number };

/** A sheet name: at most 31 characters, none of []:*?/\, unique in the workbook. */
function sheetName(title: string, used: Set<string>): string {
  const base =
    title
      .replace(/[[\]:*?/\\]/g, ' ')
      .trim()
      .slice(0, 28) || 'Foglio';
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i += 1) name = `${base} ${i}`;
  used.add(name.toLowerCase());
  return name;
}

/**
 * An Excel workbook: a first sheet with the title and the lines of the cover, then one sheet per
 * section (header row first, in bold and frozen). Numbers stay numbers; text is never a formula.
 */
export async function sectionsXlsx(input: {
  title: string;
  cover: string[];
  sections: Array<{ heading: string; note?: string; rows: SheetCell[][] }>;
}): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SinfonIA';
  const used = new Set<string>();
  const first = workbook.addWorksheet(sheetName('Riepilogo', used));
  first.addRow([input.title]).font = { bold: true, size: 13 };
  for (const line of input.cover) first.addRow([line]);
  first.getColumn(1).width = 100;
  for (const section of input.sections) {
    const sheet = workbook.addWorksheet(sheetName(section.heading, used));
    const [header = [], ...data] = section.rows;
    sheet.addRow(header.map((c) => (typeof c === 'object' ? c.value : c)));
    for (const r of data) {
      const row = sheet.addRow(r.map((c) => (typeof c === 'object' ? c.value : c)));
      r.forEach((c, i) => {
        if (typeof c === 'object') {
          row.getCell(i + 1).numFmt = c.decimals > 0 ? `#,##0.${'0'.repeat(c.decimals)}` : '#,##0';
        }
      });
    }
    if (section.note) sheet.addRow([]).getCell(1).value = section.note;
    sheet.getRow(1).font = { bold: true };
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    header.forEach((_, i) => {
      const longest = Math.max(
        ...section.rows.map((r) => {
          const c = r[i];
          return typeof c === 'object' ? String(c.value).length + 3 : String(c ?? '').length;
        }),
      );
      sheet.getColumn(i + 1).width = Math.min(60, Math.max(10, longest + 2));
    });
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
