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

import type {
  ExciseLineProduct,
  ExciseRefundMode,
  ExciseSendChannel,
  PrismaClient,
} from '@prisma/client';

/**
 * Fase ART-A2b (ART-32): the refund of a quarter for a company, computed each time it is asked
 * with the engine of ART-A1-1: the diesel lines of the VALIDATED invoices refuelled in the quarter,
 * the vehicles with their possession and the decision of the office, the km of the quarter and the
 * published rate table. Every number leads back to its invoice lines; every line left out has its
 * reason. ART-A4a: the km confirmed per quadro, the fingerprint of the calculation and the approved
 * declarations of the quarter (excise-declarations.service.ts).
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

export type RefundAnomalyCode =
  ExciseAnomalyCode | 'INVOICE_TO_REVIEW' | 'VEHICLE_NOT_CONFIRMED' | 'KM_QUADRO_MISMATCH';

export type RefundAnomaly = {
  code: RefundAnomalyCode;
  blocking: boolean;
  message: string;
  plate: string | null;
  quadro: string | null;
  /** The invoices to open for it. */
  invoices: Array<{ id: string; label: string }>;
};

/** ART-A4a: the km of a vehicle per quadro, to confirm or correct. */
export type KmPlan = {
  plate: string;
  unit: 'km' | 'ore';
  /** The km of the quarter read on the meter (whole), or null without a reading. */
  total: number | null;
  source: 'DECLARED' | 'PROPOSED' | null;
  quadri: Array<{ quadro: string; km: number | null; liters: string }>;
};

/** The calculation of a quarter: what an approved declaration keeps as it was. */
export type RefundCalc = {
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
  kmPlan: KmPlan[];
  /** SHA-256 of what the calculation gives: a different one means something changed. */
  fingerprint: string;
};

export const MODE_LABELS: Record<ExciseRefundMode, string> = {
  COMPENSATION: 'compensazione in F24 (codice tributo 6740)',
  CASH: 'restituzione in denaro',
};

export const CHANNEL_LABELS: Record<ExciseSendChannel, string> = {
  EDI: 'Servizio telematico E.D.I.',
  PEC: 'PEC',
  PAPER: 'cartaceo',
};

/** An approved declaration as the tab lists it. */
export type DeclarationSummary = {
  id: string;
  quarter: string;
  version: number;
  approvedAt: string;
  approvedBy: string;
  viaDelegation: boolean;
  mode: ExciseRefundMode;
  modeLabel: string;
  totalLiters: string;
  totalRefund: string;
  rateTable: { version: number; verified: boolean };
  ratesChecked: boolean;
  reason: string | null;
  superseded: boolean;
  supersededAt: string | null;
  sent: {
    date: string;
    channel: ExciseSendChannel;
    channelLabel: string;
    protocol: string | null;
  } | null;
  outcome: { text: string; at: string } | null;
  pdfSha256: string;
  fingerprint: string;
};

export type RefundView = RefundCalc & {
  /** The approved declarations of the quarter, the newest first. */
  declarations: DeclarationSummary[];
  /** The declaration in force (not superseded), if any. */
  current: DeclarationSummary | null;
  /** The calculation of today differs from the declaration in force. */
  changed: boolean;
  canApprove: boolean;
  /** A4-2: whether the caller may download the files of the refund. */
  canExport: boolean;
  canManage: boolean;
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

/** The calculation of a quarter (default: the current one), without the declarations. */
export async function computeRefund(
  db: PrismaClient,
  actor: ExciseActor,
  quarterInput?: string,
): Promise<RefundCalc> {
  await requireExcise(db, actor.orgId);
  const quarter = quarterInput ?? quarterOf(todayInRome());
  if (!isQuarter(quarter)) throw new ExciseError('Trimestre come «2026-Q3»', 'EXCISE_INVALID');
  const { start, end } = quarterBounds(quarter);
  const from = new Date(`${start}T00:00:00Z`);
  const to = new Date(`${end}T00:00:00Z`);

  const [org, table, lineRows, vehicleRows, readings, pending, quadri] = await Promise.all([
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
    db.exciseKmQuadro.findMany({
      where: { orgId: actor.orgId, quarter },
      include: { vehicle: { select: { plate: true } } },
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
    const empty = {
      ...base,
      rateTable: null,
      totals: { liters: '0.00', refund: '0.00' },
      byQuadro: [],
      rows: [],
      excluded: [],
      anomalies: pendingAnomalies,
      blocking: pendingAnomalies.length,
      kmPlan: [],
    };
    return { ...empty, fingerprint: fingerprintOf(empty) };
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
  const kmByQuadro = quadri.map((k) => ({ plate: k.vehicle.plate, quadro: k.quadro, km: k.km }));
  const result = calculateRefund(
    { quarter, lines: engineLines, vehicles, kmTotals, kmByQuadro },
    table,
    { rounding: ROUNDING },
  );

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
  // The km of each quadro, with the km of the quarter they must add up to.
  const totalOf = new Map(kmTotals.map((k) => [k.plate, k.km]));
  const kmPlan: KmPlan[] = [...new Set(rows.map((r) => r.plate))].map((plate) => {
    const own = rows.filter((r) => r.plate === plate);
    return {
      plate,
      unit: own[0].unit,
      total: totalOf.get(plate) ?? null,
      source: own[0].kmSource,
      quadri: own.map((r) => ({ quadro: r.quadro, km: r.km, liters: r.liters })),
    };
  });
  const kmMismatch: RefundAnomaly[] = kmPlan.flatMap((k) => {
    if (k.source !== 'DECLARED') return [];
    const sum = k.quadri.reduce((s, q) => s + (q.km ?? 0), 0);
    if (k.total === sum) return [];
    return [
      {
        code: 'KM_QUADRO_MISMATCH' as const,
        blocking: true,
        message:
          k.total === null
            ? `Mezzo ${k.plate}: mancano i ${k.unit} del trimestre letti sul contachilometri, che servono a controllare quelli per quadro.`
            : `Mezzo ${k.plate}: i ${k.unit} per quadro fanno ${sum}, ma quelli del trimestre sono ${k.total}: confermali di nuovo.`,
        plate: k.plate,
        quadro: null,
        invoices: [],
      },
    ];
  });
  const anomalies = [
    ...pendingAnomalies,
    ...notConfirmed,
    ...kmMismatch,
    ...result.anomalies.map((a) => ({
      code: a.code,
      blocking: a.blocking,
      message: a.message,
      plate: a.plate ?? null,
      quadro: a.quadro ?? null,
      invoices: invoicesOf(a.lineIds),
    })),
  ].sort((a, b) => Number(b.blocking) - Number(a.blocking));
  const calc = {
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
    kmPlan,
  };
  return { ...calc, fingerprint: fingerprintOf(calc) };
}

/**
 * What the declaration would say: table, rows with their lines and km, lines left out. The time of
 * the calculation and the anomalies are not part of it.
 */
export function fingerprintOf(calc: Omit<RefundCalc, 'fingerprint'>): string {
  const content = {
    rateTable: calc.rateTable,
    rounding: calc.rounding,
    rows: calc.rows.map((r) => ({
      plate: r.plate,
      quadro: r.quadro,
      liters: r.liters,
      km: r.km,
      kmSource: r.kmSource,
      refundPer1000L: r.refundPer1000L,
      refund: r.refund,
      special: r.special,
      possession: [r.possessionFrom, r.possessionTo],
      lines: r.lines.map((l) => [l.lineId, l.plate, l.refuelDate, l.refuelTime, l.liters]),
    })),
    excluded: calc.excluded.map((l) => [l.lineId, l.liters, l.reason]),
  };
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

const DECLARATION_SELECT = {
  id: true,
  quarter: true,
  version: true,
  approvedAt: true,
  approvedBy: true,
  actorOrgId: true,
  mode: true,
  totalLiters: true,
  totalRefund: true,
  rateTableVersion: true,
  rateTableVerified: true,
  ratesChecked: true,
  reason: true,
  supersededAt: true,
  sentAt: true,
  sentChannel: true,
  sentProtocol: true,
  outcome: true,
  outcomeAt: true,
  pdfSha256: true,
  fingerprint: true,
} as const;

/** The approved declarations of a quarter, the newest first. */
export async function declarationsOf(
  db: PrismaClient,
  orgId: string,
  quarter: string,
): Promise<DeclarationSummary[]> {
  const found = await db.exciseDeclaration.findMany({
    where: { orgId, quarter },
    select: DECLARATION_SELECT,
    orderBy: { version: 'desc' },
  });
  const users = await db.user.findMany({
    where: { id: { in: found.filter((d) => !d.actorOrgId).map((d) => d.approvedBy) } },
    select: { id: true, email: true },
  });
  const orgs = await db.tenant.findMany({
    where: { id: { in: found.flatMap((d) => (d.actorOrgId ? [d.actorOrgId] : [])) } },
    select: { id: true, name: true },
  });
  const email = new Map(users.map((u) => [u.id, u.email]));
  const orgName = new Map(orgs.map((o) => [o.id, o.name]));
  return found.map((d) => ({
    id: d.id,
    quarter: d.quarter,
    version: d.version,
    approvedAt: d.approvedAt.toISOString(),
    // The people of a delegate are not shown to the company: its organization is.
    approvedBy: d.actorOrgId
      ? `${orgName.get(d.actorOrgId) ?? 'associazione'} (con delega)`
      : (email.get(d.approvedBy) ?? 'amministratore'),
    viaDelegation: d.actorOrgId !== null,
    mode: d.mode,
    modeLabel: MODE_LABELS[d.mode],
    totalLiters: d.totalLiters.toFixed(2),
    totalRefund: d.totalRefund.toFixed(2),
    rateTable: { version: d.rateTableVersion, verified: d.rateTableVerified },
    ratesChecked: d.ratesChecked,
    reason: d.reason,
    superseded: d.supersededAt !== null,
    supersededAt: d.supersededAt?.toISOString() ?? null,
    sent:
      d.sentAt && d.sentChannel
        ? {
            date: day(d.sentAt),
            channel: d.sentChannel,
            channelLabel: CHANNEL_LABELS[d.sentChannel],
            protocol: d.sentProtocol,
          }
        : null,
    outcome: d.outcome && d.outcomeAt ? { text: d.outcome, at: d.outcomeAt.toISOString() } : null,
    pdfSha256: d.pdfSha256,
    fingerprint: d.fingerprint,
  }));
}

/** The refund of a quarter (default: the current one), with its approved declarations. */
export async function getRefund(
  db: PrismaClient,
  actor: ExciseActor & { canApprove?: boolean; canManage?: boolean; canExport?: boolean },
  quarterInput?: string,
): Promise<RefundView> {
  const calc = await computeRefund(db, actor, quarterInput);
  const declarations = await declarationsOf(db, actor.orgId, calc.quarter);
  const current = declarations.find((d) => !d.superseded) ?? null;
  return {
    ...calc,
    declarations,
    current,
    changed: current !== null && current.fingerprint !== calc.fingerprint,
    canApprove: actor.canApprove ?? false,
    canExport: actor.canExport ?? false,
    canManage: actor.canManage ?? false,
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

export const quarterLabel = (quarter: string) =>
  `${quarter.slice(6)}° trimestre ${quarter.slice(0, 4)}`;

type Section = { heading: string; note?: string; rows: SheetCell[][] };

/** The sections of the files: numbers as numbers (Excel), as Italian text in the PDF. */
export function refundSections(view: RefundCalc, approved = false): Section[] {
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
    heading: approved
      ? 'Avvisi al momento dell’approvazione'
      : 'Anomalie da risolvere prima della dichiarazione',
    rows: [
      ['Tipo', 'Anomalia'],
      ...view.anomalies.map((a) => [a.blocking ? 'Da risolvere' : 'Avviso', a.message]),
    ],
  });
  return sections;
}

/** How a declaration was approved, for the cover of its files. */
export type Approval = {
  version: number;
  approvedAt: Date;
  approvedBy: string;
  mode: ExciseRefundMode;
  reason: string | null;
  ratesChecked: boolean;
};

export const STATEMENT =
  'Dichiarazione sostitutiva ai sensi degli artt. 47 e 48 del DPR 445/2000: chi approva, consapevole delle sanzioni dell’art. 76 per le dichiarazioni mendaci, attesta che i dati del riepilogo sono veritieri e che i mezzi indicati rispettano i requisiti per il rimborso.';

const timeLabel = (d: Date) => d.toLocaleString('it-IT', { timeZone: 'Europe/Rome' });

export function cover(view: RefundCalc, approval?: Approval): string[] {
  const table = view.rateTable;
  const head = [
    `${view.orgName}${view.vatNumber ? ` – P.IVA ${view.vatNumber}` : ''}`,
    `${quarterLabel(view.quarter)}`,
    table
      ? `Tabella aliquote ${table.quarter} versione ${table.version}${table.verified ? '' : ' – NON ancora verificata sull’informativa ADM'}`
      : 'Tabella aliquote del trimestre non pubblicata: rimborso non calcolato',
    `Litri di gasolio: ${italian(Number(view.totals.liters))} – Rimborso: ${italian(Number(view.totals.refund))} €`,
    `Arrotondamento ${view.rounding}`,
  ];
  if (!approval) {
    return [
      ...head,
      `Calcolato il ${timeLabel(new Date(view.computedAt))}`,
      `Anomalie da risolvere: ${view.blocking}`,
      'Riepilogo di lavoro: non è la dichiarazione e non ha valore fiscale.',
    ];
  }
  return [
    ...head,
    `Dichiarazione approvata – versione ${approval.version} – il ${timeLabel(approval.approvedAt)} da ${approval.approvedBy}`,
    `Modalità: ${MODE_LABELS[approval.mode]}`,
    ...(approval.reason ? [`Motivo della nuova versione: ${approval.reason}`] : []),
    ...(approval.ratesChecked && !view.rateTable?.verified
      ? ['Aliquote controllate sull’informativa ADM da chi ha approvato.']
      : []),
    STATEMENT,
    'Da presentare all’Agenzia delle Dogane con i canali ufficiali: questo file non è il file E.D.I.',
  ];
}

/** The PDF or Excel of a calculation, as a working summary or as an approved declaration. */
export async function renderRefund(
  view: RefundCalc,
  format: TableFormat,
  approval?: Approval,
): Promise<{ fileName: string; mimeType: string; content: Buffer }> {
  const title = approval
    ? `Dichiarazione accise ${view.quarter} v${approval.version} ${view.orgName}`
    : `Rimborso accise ${view.quarter} ${view.orgName}`;
  const sections = refundSections(view, approval !== undefined);
  const lines = cover(view, approval);
  const content =
    format === 'xlsx'
      ? await sectionsXlsx({ title, cover: lines, sections })
      : await sectionsPdf({
          title: approval
            ? `Dichiarazione rimborso accise gasolio – ${quarterLabel(view.quarter)} – versione ${approval.version}`
            : `Rimborso accise gasolio – ${quarterLabel(view.quarter)}`,
          cover: lines,
          footer: approval
            ? `${view.orgName} – ${view.quarter} – dichiarazione approvata, versione ${approval.version}`
            : `${view.orgName} – ${view.quarter} – riepilogo di lavoro, non è la dichiarazione`,
          sections: sections.map((s) => ({
            heading: s.heading,
            ...(s.note ? { note: s.note } : {}),
            rows: s.rows.map((r) => r.map(cellText)),
          })),
        });
  return {
    fileName: tableFileName(title, format),
    mimeType: format === 'xlsx' ? XLSX_MIME : 'application/pdf',
    content,
  };
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export type RefundFile = { fileName: string; mimeType: string; content: Buffer; sha256: string };

/** The summary of the quarter as a PDF or Excel file; every export goes to the activity log. */
export async function exportRefund(
  db: PrismaClient,
  actor: ExciseActor,
  quarter: string | undefined,
  format: TableFormat,
): Promise<RefundFile> {
  const view = await computeRefund(db, actor, quarter);
  if (!view.rateTable) {
    throw new ExciseError(
      `Nessuna tabella aliquote pubblicata per il ${quarterLabel(view.quarter)}: il riepilogo non si può esportare`,
      'EXCISE_NO_RATE_TABLE',
      409,
    );
  }
  const { fileName, mimeType, content } = await renderRefund(view, format);
  const sha256 = createHash('sha256').update(content).digest('hex');
  await audit(db, actor, 'excise.refund.exported', {
    quarter: view.quarter,
    format,
    rateTable: `${view.rateTable.quarter} v${view.rateTable.version}`,
    refund: view.totals.refund,
    sha256,
  });
  return { fileName, mimeType, content, sha256 };
}

/** A cell of the PDF: numbers in Italian, km and counts without decimals. */
const cellText = (c: SheetCell) =>
  typeof c === 'string' ? c : typeof c === 'number' ? italian(c, 0) : italian(c.value, c.decimals);
