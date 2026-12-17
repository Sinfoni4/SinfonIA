import { createHash } from 'node:crypto';

import {
  sectionsPdf,
  sectionsXlsx,
  tableFileName,
  type SheetCell,
  type TableFormat,
} from '../../shared/table-file.js';
import { todayInRome, toIsoDate } from '../compliance/compliance.dates.js';

import {
  calculateRefund,
  type ExciseAnomalyCode,
  type ExciseLine,
  type ExciseProduct,
  type ExciseRounding,
  type ExciseVehicle,
} from './excise-engine.js';
import { italian } from './excise-invoice-checks.js';
import { publishedRateTable } from './excise-rate-tables.service.js';
import { ExciseError, isQuarter, quarterBounds, quarterOf } from './excise-rates.js';
import { audit, requireExcise, type ExciseActor } from './excise-vehicles.service.js';

import type { ExciseLineProduct, PrismaClient } from '@prisma/client';

/**
 * Fase ART-A2b (ART-32): the refund of a quarter for a company, computed each time it is asked
 * with the engine of ART-A1-1: the diesel lines of the VALIDATED invoices refuelled in the quarter,
 * the vehicles with their possession and the decision of the office, the km of the quarter and the
 * published rate table. Nothing is stored: the declaration, approved and immutable, is ART-A4.
 * Every number leads back to its invoice lines; every line left out has its reason.
 */

const ROUNDING: ExciseRounding = 'VEHICLE_QUADRO';

export const ROUNDING_LABELS: Record<ExciseRounding, string> = {
  VEHICLE_QUADRO: 'per mezzo e quadro (mezzo centesimo per eccesso)',
  LINE: 'per riga',
};

/** An invoice line as the summary shows it, with its invoice. */
export type RefundLine = {
  lineId: string;
  invoiceId: string;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  creditNote: boolean;
  plate: string | null;
  product: ExciseLineProduct;
  refuelDate: string;
  refuelTime: string | null;
  liters: string;
};

export type RefundRow = {
  plate: string;
  quadro: string;
  liters: string;
  km: number | null;
  /** DECLARED: entered per quadro; PROPOSED: the km of the quarter split by litres. */
  kmSource: 'DECLARED' | 'PROPOSED' | null;
  unit: 'km' | 'ore';
  refundPer1000L: string;
  refund: string;
  special: boolean;
  possessionFrom: string;
  possessionTo: string;
  refuels: number;
  firstRefuel: string;
  lastRefuel: string;
  lines: RefundLine[];
};

export type RefundAnomalyCode = ExciseAnomalyCode | 'INVOICE_TO_REVIEW' | 'VEHICLE_NOT_CONFIRMED';

export type RefundAnomaly = {
  code: RefundAnomalyCode;
  blocking: boolean;
  message: string;
  plate: string | null;
  quadro: string | null;
  /** The invoices to open for it. */
  invoices: Array<{ id: string; label: string }>;
};

export type RefundView = {
  quarter: string;
  orgName: string;
  vatNumber: string | null;
  /** Null when no table of the quarter is published: nothing is computed. */
  rateTable: { quarter: string; version: number; verified: boolean } | null;
  rounding: string;
  computedAt: string;
  totals: { liters: string; refund: string };
  byQuadro: Array<{ quadro: string; liters: string; refund: string }>;
  rows: RefundRow[];
  excluded: Array<RefundLine & { reason: string }>;
  anomalies: RefundAnomaly[];
  blocking: number;
  /** The invoices of the quarter still to review: they are not in the calculation. */
  toReview: number;
};

const PRODUCT: Record<ExciseLineProduct, ExciseProduct> = {
  DIESEL: 'DIESEL',
  // The invoice does not say whether the HVO is certified: the unknown class (out of the pilot).
  HVO: 'HVO_UNKNOWN',
  ADBLUE: 'ADBLUE',
  FUEL_CONTRIBUTION: 'OTHER',
  UREA_CONTRIBUTION: 'OTHER',
  OTHER: 'OTHER',
};

const day = (d: Date) => toIsoDate(d);
const dayLabel = (iso: string) => iso.split('-').reverse().join('/');
const invoiceLabel = (i: { number: string | null; issueDate: Date | null; kind: string }) =>
  `${i.kind === 'CREDIT_NOTE' ? 'Nota di credito' : 'Fattura'}${i.number ? ` n. ${i.number}` : ''}${
    i.issueDate ? ` del ${dayLabel(day(i.issueDate))}` : ''
  }`;

/** The refund of a quarter (default: the current one). */
export async function getRefund(
  db: PrismaClient,
  actor: ExciseActor,
  quarterInput?: string,
): Promise<RefundView> {
  await requireExcise(db, actor.orgId);
  const quarter = quarterInput ?? quarterOf(todayInRome());
  if (!isQuarter(quarter)) throw new ExciseError('Trimestre come «2026-Q3»', 'EXCISE_INVALID');
  const { start, end } = quarterBounds(quarter);
  const from = new Date(`${start}T00:00:00Z`);
  const to = new Date(`${end}T00:00:00Z`);

  const [org, table, lineRows, vehicleRows, readings, pending] = await Promise.all([
    db.tenant.findUnique({ where: { id: actor.orgId }, select: { name: true, vatNumber: true } }),
    publishedRateTable(db, quarter),
    db.exciseInvoiceLine.findMany({
      where: {
        orgId: actor.orgId,
        refuelDate: { gte: from, lte: to },
        invoice: { state: 'VALIDATED' },
      },
      include: {
        invoice: {
          select: {
            id: true,
            number: true,
            issueDate: true,
            kind: true,
            supplier: { select: { dateRule: true } },
          },
        },
      },
      orderBy: [{ refuelDate: 'asc' }, { refuelTime: 'asc' }, { position: 'asc' }],
    }),
    db.exciseVehicle.findMany({ where: { orgId: actor.orgId }, include: { possession: true } }),
    db.exciseKmReading.findMany({
      where: { orgId: actor.orgId, quarter },
      include: { vehicle: { select: { plate: true } } },
    }),
    db.exciseInvoice.findMany({
      where: {
        orgId: actor.orgId,
        state: 'TO_REVIEW',
        OR: [
          { lines: { some: { refuelDate: { gte: from, lte: to } } } },
          { issueDate: { gte: from, lte: to } },
        ],
      },
      select: { id: true, number: true, issueDate: true, kind: true },
      orderBy: [{ issueDate: 'asc' }, { createdAt: 'asc' }],
    }),
  ]);

  const lines = new Map<string, RefundLine>();
  const engineLines: ExciseLine[] = [];
  for (const l of lineRows) {
    if (!l.refuelDate) continue;
    const view: RefundLine = {
      lineId: l.id,
      invoiceId: l.invoice.id,
      invoiceNumber: l.invoice.number,
      invoiceDate: l.invoice.issueDate ? day(l.invoice.issueDate) : null,
      creditNote: l.invoice.kind === 'CREDIT_NOTE',
      plate: l.plate,
      product: l.product,
      refuelDate: day(l.refuelDate),
      refuelTime: l.refuelTime,
      liters: l.liters.toString(),
    };
    lines.set(l.id, view);
    engineLines.push({
      id: l.id,
      plate: l.plate,
      product: PRODUCT[l.product],
      refuelDate: view.refuelDate,
      liters: view.liters,
      dateRule: l.invoice.supplier?.dateRule ?? 'REFUEL',
      excludedReason: l.excludedReason,
    });
  }

  const pendingAnomalies: RefundAnomaly[] = pending.map((i) => ({
    code: 'INVOICE_TO_REVIEW',
    blocking: true,
    message: `${invoiceLabel(i)}: da rivedere, non entra nel calcolo.`,
    plate: null,
    quadro: null,
    invoices: [{ id: i.id, label: invoiceLabel(i) }],
  }));
  const base = {
    quarter,
    orgName: org?.name ?? '',
    vatNumber: org?.vatNumber ?? null,
    rounding: ROUNDING_LABELS[ROUNDING],
    computedAt: new Date().toISOString(),
    toReview: pending.length,
  };
  if (!table) {
    return {
      ...base,
      rateTable: null,
      totals: { liters: '0.00', refund: '0.00' },
      byQuadro: [],
      rows: [],
      excluded: [],
      anomalies: pendingAnomalies,
      blocking: pendingAnomalies.length,
    };
  }

  const vehicles: ExciseVehicle[] = vehicleRows.map((v) => ({
    plate: v.plate,
    euroClass: v.euroClass,
    maxMassKg: v.maxMassKg,
    special: v.special,
    eligibility: v.eligibility,
    possession: v.possession.map((p) => ({
      from: day(p.fromDate),
      to: p.toDate ? day(p.toDate) : null,
    })),
  }));
  // Whole km (or hours) for the engine: a tenth is dropped, never added (the limit stays strict).
  const kmTotals = readings.map((r) => ({
    plate: r.vehicle.plate,
    km: Math.max(0, Math.floor(Number(r.endReading.minus(r.startReading)))),
  }));
  const result = calculateRefund({ quarter, lines: engineLines, vehicles, kmTotals }, table, {
    rounding: ROUNDING,
  });

  const invoicesOf = (ids: string[]) => {
    const seen = new Map<string, string>();
    for (const id of ids) {
      const l = lines.get(id);
      if (!l || seen.has(l.invoiceId)) continue;
      seen.set(
        l.invoiceId,
        `${l.creditNote ? 'Nota di credito' : 'Fattura'}${l.invoiceNumber ? ` n. ${l.invoiceNumber}` : ''}`,
      );
    }
    return [...seen].map(([id, label]) => ({ id, label }));
  };
  const status = new Map(vehicleRows.map((v) => [v.plate, v.status]));
  const rows: RefundRow[] = result.rows.map((r) => {
    const own = r.lineIds.flatMap((id) => {
      const l = lines.get(id);
      return l ? [l] : [];
    });
    const dates = own.map((l) => l.refuelDate).sort();
    return {
      plate: r.plate,
      quadro: r.quadro,
      liters: r.liters,
      km: r.km,
      kmSource: r.kmSource,
      unit: r.special ? 'ore' : 'km',
      refundPer1000L: r.refundPer1000L,
      refund: r.refund,
      special: r.special,
      possessionFrom: r.possessionFrom,
      possessionTo: r.possessionTo,
      refuels: own.length,
      firstRefuel: dates[0] ?? '',
      lastRefuel: dates.at(-1) ?? '',
      lines: own,
    };
  });
  // A vehicle created from an invoice counts only once a person has confirmed it in «Mezzi».
  const notConfirmed: RefundAnomaly[] = [...new Set(rows.map((r) => r.plate))]
    .filter((plate) => status.get(plate) === 'TO_CONFIRM')
    .map((plate) => ({
      code: 'VEHICLE_NOT_CONFIRMED',
      blocking: true,
      message: `Mezzo ${plate}: da confermare nella scheda Mezzi.`,
      plate,
      quadro: null,
      invoices: [],
    }));
  const anomalies = [
    ...pendingAnomalies,
    ...notConfirmed,
    ...result.anomalies.map((a) => ({
      code: a.code,
      blocking: a.blocking,
      message: a.message,
      plate: a.plate ?? null,
      quadro: a.quadro ?? null,
      invoices: invoicesOf(a.lineIds),
    })),
  ].sort((a, b) => Number(b.blocking) - Number(a.blocking));
  return {
    ...base,
    rateTable: result.rateTable,
    totals: result.totals,
    byQuadro: result.byQuadro,
    rows,
    excluded: result.excluded.flatMap((e) => {
      const l = lines.get(e.lineId);
      return l ? [{ ...l, reason: e.reason }] : [];
    }),
    anomalies,
    blocking: anomalies.filter((a) => a.blocking).length,
  };
}

// --- the files ------------------------------------------------------------------------------------

const PRODUCT_LABELS: Record<ExciseLineProduct, string> = {
  DIESEL: 'Gasolio',
  HVO: 'HVO',
  ADBLUE: 'AdBlue',
  FUEL_CONTRIBUTION: 'Contributo carburante',
  UREA_CONTRIBUTION: 'Contributo urea',
  OTHER: 'Altro',
};

const quarterLabel = (quarter: string) => `${quarter.slice(6)}° trimestre ${quarter.slice(0, 4)}`;

type Section = { heading: string; note?: string; rows: SheetCell[][] };

/** The sections of the files: numbers as numbers (Excel), as Italian text in the PDF. */
function refundSections(view: RefundView): Section[] {
  // Litres and euro with two decimals, in Excel as numbers.
  const n = (v: string): SheetCell => ({ value: Number(v), decimals: 2 });
  const invoice = (l: RefundLine) =>
    `${l.creditNote ? 'NC' : 'Fatt.'} ${l.invoiceNumber ?? '?'}${l.invoiceDate ? ` del ${dayLabel(l.invoiceDate)}` : ''}`;
  const sections: Section[] = [];
  for (const q of view.byQuadro) {
    const own = view.rows.filter((r) => r.quadro === q.quadro);
    sections.push({
      heading: `Quadro ${q.quadro}`,
      note: `Rimborso ${italian(Number(own[0]?.refundPer1000L ?? '0'), 2)} € ogni 1.000 litri.`,
      rows: [
        [
          'Targa',
          'Inizio possesso',
          'Fine possesso',
          'Mezzo speciale',
          'Litri',
          'Km (ore per i mezzi speciali)',
          'Origine dei km',
          'Rimborso (€)',
        ],
        ...own.map((r) => [
          r.plate,
          dayLabel(r.possessionFrom),
          dayLabel(r.possessionTo),
          r.special ? 'Sì' : 'No',
          n(r.liters),
          r.km ?? '',
          r.kmSource === 'PROPOSED'
            ? 'proposti, da confermare'
            : r.km === null
              ? 'mancanti'
              : 'dichiarati',
          n(r.refund),
        ]),
        ['Totale quadro', '', '', '', n(q.liters), '', '', n(q.refund)],
      ],
    });
  }
  sections.push({
    heading: 'Riepilogo per targa e quadro',
    rows: [
      ['Targa', 'Quadro', 'Periodo dei rifornimenti', 'Rifornimenti', 'Litri', 'Rimborso (€)'],
      ...view.rows.map((r) => [
        r.plate,
        r.quadro,
        `${dayLabel(r.firstRefuel)} – ${dayLabel(r.lastRefuel)}`,
        r.refuels,
        n(r.liters),
        n(r.refund),
      ]),
      [
        'Totale',
        '',
        '',
        view.rows.reduce((s, r) => s + r.refuels, 0),
        n(view.totals.liters),
        n(view.totals.refund),
      ],
    ],
  });
  sections.push({
    heading: 'Dettaglio dei rifornimenti',
    rows: [
      ['Targa', 'Quadro', 'Data', 'Ora', 'Fattura', 'Litri'],
      ...view.rows.flatMap((r) =>
        r.lines.map((l) => [
          r.plate,
          r.quadro,
          dayLabel(l.refuelDate),
          l.refuelTime ?? '',
          invoice(l),
          n(l.liters),
        ]),
      ),
    ],
  });
  sections.push({
    heading: 'Righe lasciate fuori dal calcolo',
    rows: [
      ['Targa', 'Prodotto', 'Data', 'Fattura', 'Litri', 'Motivo'],
      ...view.excluded.map((l) => [
        l.plate ?? '',
        PRODUCT_LABELS[l.product],
        dayLabel(l.refuelDate),
        invoice(l),
        n(l.liters),
        l.reason,
      ]),
    ],
  });
  sections.push({
    heading: 'Anomalie da risolvere prima della dichiarazione',
    rows: [
      ['Tipo', 'Anomalia'],
      ...view.anomalies.map((a) => [a.blocking ? 'Da risolvere' : 'Avviso', a.message]),
    ],
  });
  return sections;
}

function cover(view: RefundView): string[] {
  const table = view.rateTable;
  return [
    `${view.orgName}${view.vatNumber ? ` – P.IVA ${view.vatNumber}` : ''}`,
    `${quarterLabel(view.quarter)}`,
    table
      ? `Tabella aliquote ${table.quarter} versione ${table.version}${table.verified ? '' : ' – NON ancora verificata sull’informativa ADM'}`
      : 'Tabella aliquote del trimestre non pubblicata: rimborso non calcolato',
    `Litri di gasolio: ${italian(Number(view.totals.liters))} – Rimborso: ${italian(Number(view.totals.refund))} €`,
    `Arrotondamento ${view.rounding}`,
    `Calcolato il ${new Date(view.computedAt).toLocaleString('it-IT', { timeZone: 'Europe/Rome' })}`,
    `Anomalie da risolvere: ${view.blocking}`,
    'Riepilogo di lavoro: non è la dichiarazione e non ha valore fiscale.',
  ];
}

export type RefundFile = { fileName: string; mimeType: string; content: Buffer; sha256: string };

/** The summary of the quarter as a PDF or Excel file; every export goes to the activity log. */
export async function exportRefund(
  db: PrismaClient,
  actor: ExciseActor,
  quarter: string | undefined,
  format: TableFormat,
): Promise<RefundFile> {
  const view = await getRefund(db, actor, quarter);
  if (!view.rateTable) {
    throw new ExciseError(
      `Nessuna tabella aliquote pubblicata per il ${quarterLabel(view.quarter)}: il riepilogo non si può esportare`,
      'EXCISE_NO_RATE_TABLE',
      409,
    );
  }
  const title = `Rimborso accise ${view.quarter} ${view.orgName}`;
  const sections = refundSections(view);
  const content =
    format === 'xlsx'
      ? await sectionsXlsx({ title, cover: cover(view), sections })
      : await sectionsPdf({
          title: `Rimborso accise gasolio – ${quarterLabel(view.quarter)}`,
          cover: cover(view),
          footer: `${view.orgName} – ${view.quarter} – riepilogo di lavoro, non è la dichiarazione`,
          sections: sections.map((s) => ({
            heading: s.heading,
            ...(s.note ? { note: s.note } : {}),
            rows: s.rows.map((r) => r.map(cellText)),
          })),
        });
  const sha256 = createHash('sha256').update(content).digest('hex');
  await audit(db, actor, 'excise.refund.exported', {
    quarter: view.quarter,
    format,
    rateTable: `${view.rateTable.quarter} v${view.rateTable.version}`,
    refund: view.totals.refund,
    sha256,
  });
  return {
    fileName: tableFileName(title, format),
    mimeType:
      format === 'xlsx'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'application/pdf',
    content,
    sha256,
  };
}

/** A cell of the PDF: numbers in Italian, km and counts without decimals. */
const cellText = (c: SheetCell) =>
  typeof c === 'string' ? c : typeof c === 'number' ? italian(c, 0) : italian(c.value, c.decimals);
