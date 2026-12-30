import ExcelJS from 'exceljs';

import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { parseCsv } from '../../shared/table-file.js';
import { unpacksWithin } from '../../shared/unpacked-size.js';

import { AreaError, parseDecimal, toSquareMetres } from './land-units.js';
import {
  cleanParcel,
  LandError,
  parcelKey,
  parcelLabel,
  type ParcelInput,
} from './land.service.js';

type CleanParcel = ReturnType<typeof cleanParcel>;

import type { PrismaClient } from '@prisma/client';

/**
 * Fase 3A: parcels from a file of the company (CSV or Excel, from our template). First a preview
 * that says, row by row, what goes in, what is already there and what is wrong; then the import
 * of the good new rows only. Nothing is ever changed or removed by an import.
 */

export const MAX_IMPORT_ROWS = 2000;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** V5: an Excel file is compressed; opened, it takes some 20 times this in memory. */
const MAX_UNPACKED_BYTES = 25 * 1024 * 1024;

export const TEMPLATE_HEADERS = [
  'Comune',
  'Codice comune',
  'Foglio',
  'Particella',
  'Subalterno',
  'Superficie catastale',
  'Unità (ha o m2)',
  'Note',
];

/** The template, with one example row, as CSV (semicolon, for Italian spreadsheets). */
export function templateCsv(): string {
  return (
    String.fromCharCode(0xfeff) +
    [TEMPLATE_HEADERS.join(';'), 'Cormons;D014;12;345;;1,2345;ha;Esempio: da cancellare'].join(
      '\r\n',
    ) +
    '\r\n'
  );
}

/** The column of each field, found by its header (accents, case and spaces ignored). */
const COLUMNS: Record<string, keyof ParcelRow> = {
  comune: 'municipality',
  codicecomune: 'municipalityCode',
  codicecatastale: 'municipalityCode',
  foglio: 'sheet',
  particella: 'number',
  mappale: 'number',
  subalterno: 'sub',
  sub: 'sub',
  superficiecatastale: 'area',
  superficie: 'area',
  unita: 'unit',
  unitahaom2: 'unit',
  note: 'notes',
};

type ParcelRow = {
  municipality: string;
  municipalityCode: string;
  sheet: string;
  number: string;
  sub: string;
  area: string;
  unit: string;
  notes: string;
};

export const headerKey = (h: string) =>
  h
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

/** The rows of a CSV or Excel file, as text (also for the catalog of products, Fase 4A-1). */
export async function rowsOf(input: { fileName: string; content: Buffer }): Promise<string[][]> {
  if (input.content.length > MAX_FILE_BYTES)
    throw new LandError('File troppo grande (massimo 5 MB)');
  if (/\.xlsx$/i.test(input.fileName)) {
    if (!(await unpacksWithin(input.content, MAX_UNPACKED_BYTES))) {
      throw new LandError('File Excel non leggibile o troppo grande: dividilo in più file');
    }
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(input.content as unknown as ArrayBuffer);
    const sheet = workbook.worksheets[0];
    if (!sheet) return [];
    const rows: string[][] = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const values = (row.values as unknown[]).slice(1).map((v) => {
        if (v === null || v === undefined) return '';
        if (typeof v === 'object' && 'text' in v) return String(v.text);
        if (typeof v === 'object' && 'result' in v) return String(v.result);
        if (v instanceof Date) return v.toISOString().slice(0, 10);
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
          return String(v);
        return '';
      });
      rows.push(values);
    });
    return rows;
  }
  if (/\.(csv|txt)$/i.test(input.fileName)) return parseCsv(input.content.toString('utf8'));
  throw new LandError('Formato non letto: usa il modello CSV o un file Excel (.xlsx)');
}

export type ImportRow = {
  /** The line of the file (the header is line 1). */
  line: number;
  label: string | null;
  status: 'NEW' | 'EXISTING' | 'REPEATED' | 'ERROR';
  errors: string[];
};

export type ImportPreview = {
  rows: ImportRow[];
  counts: Record<ImportRow['status'], number>;
};

type Parsed = { line: number; input: ParcelInput | null; errors: string[] };

function parse(rows: string[][]): Parsed[] {
  const [header, ...data] = rows;
  if (!header) throw new LandError('Il file è vuoto');
  const columns = header.map((h) => COLUMNS[headerKey(h)]);
  if (
    !columns.includes('municipality') ||
    !columns.includes('sheet') ||
    !columns.includes('number')
  ) {
    throw new LandError('Mancano le colonne Comune, Foglio e Particella: usa il modello');
  }
  if (data.length > MAX_IMPORT_ROWS) {
    throw new LandError(`Al massimo ${MAX_IMPORT_ROWS} righe per file`);
  }
  return data.map((cells, i) => {
    const row: Partial<ParcelRow> = {};
    columns.forEach((c, j) => {
      if (c) row[c] = (cells[j] ?? '').trim();
    });
    const errors: string[] = [];
    let area: number | null = null;
    if (row.area) {
      const unit = (row.unit || 'ha').toLowerCase().replace(/[²\s]/g, '').replace('mq', 'm2');
      if (unit !== 'ha' && unit !== 'm2') {
        errors.push('Unità: «ha» o «m2»');
      } else {
        try {
          area = toSquareMetres(parseDecimal(row.area), unit);
        } catch (err) {
          errors.push(err instanceof AreaError ? err.message : 'Superficie non valida');
        }
      }
    }
    if (!row.municipality) errors.push('Comune mancante');
    if (!row.sheet) errors.push('Foglio mancante');
    if (!row.number) errors.push('Particella mancante');
    return {
      line: i + 2,
      input: errors.length
        ? null
        : {
            municipality: row.municipality!,
            municipalityCode: row.municipalityCode || null,
            sheet: row.sheet!,
            number: row.number!,
            sub: row.sub || null,
            cadastralArea: area,
            notes: row.notes || null,
          },
      errors,
    };
  });
}

/** The cleaning of the service, without saving: a wrong value becomes an error of its row. */
async function checked(
  prisma: PrismaClient,
  orgId: string,
  parsed: Parsed[],
): Promise<Array<ImportRow & { input: CleanParcel | null }>> {
  const existing = new Set(
    (
      await prisma.landParcel.findMany({
        where: { orgId, archivedAt: null },
        select: { municipality: true, sheet: true, number: true, sub: true },
      })
    ).map(parcelKey),
  );
  const seen = new Set<string>();
  return parsed.map((p): ImportRow & { input: CleanParcel | null } => {
    if (!p.input)
      return { line: p.line, label: null, status: 'ERROR', errors: p.errors, input: null };
    try {
      const clean = cleanParcel(p.input);
      const key = parcelKey(clean);
      const label = parcelLabel(clean);
      if (existing.has(key))
        return { line: p.line, label, status: 'EXISTING', errors: [], input: null };
      if (seen.has(key))
        return { line: p.line, label, status: 'REPEATED', errors: [], input: null };
      seen.add(key);
      return { line: p.line, label, status: 'NEW', errors: [], input: clean };
    } catch (err) {
      return {
        line: p.line,
        label: null,
        status: 'ERROR',
        errors: [err instanceof Error ? err.message : 'Riga non valida'],
        input: null,
      };
    }
  });
}

function summary(rows: ImportRow[]): ImportPreview {
  const counts = { NEW: 0, EXISTING: 0, REPEATED: 0, ERROR: 0 };
  for (const r of rows) counts[r.status]++;
  return {
    rows: rows.map(({ line, label, status, errors }) => ({ line, label, status, errors })),
    counts,
  };
}

export async function previewImport(
  prisma: PrismaClient,
  orgId: string,
  file: { fileName: string; content: Buffer },
): Promise<ImportPreview> {
  return summary(await checked(prisma, orgId, parse(await rowsOf(file))));
}

/** Saves the new rows of the file (the same preview, read again): never changes existing ones. */
export async function commitImport(
  prisma: PrismaClient,
  actor: { orgId: string; userId: string },
  file: { fileName: string; content: Buffer },
): Promise<ImportPreview> {
  const rows = await checked(prisma, actor.orgId, parse(await rowsOf(file)));
  const fresh = rows.filter((r) => r.status === 'NEW' && r.input);
  await withTransaction(prisma, async (tx) => {
    if (fresh.length) {
      await tx.landParcel.createMany({
        data: fresh.map((r) => ({ orgId: actor.orgId, createdBy: actor.userId, ...r.input! })),
      });
    }
    await new AuditService(tx).logEvent({
      tenantId: actor.orgId,
      userId: actor.userId,
      eventType: 'LAND_PARCELS_IMPORTED',
      payload: { rows: fresh.length, fileName: file.fileName.slice(0, 120) },
    });
  });
  return summary(rows);
}
