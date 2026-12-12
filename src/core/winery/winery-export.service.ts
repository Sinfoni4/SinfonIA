import { createHash } from 'node:crypto';

import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { sectionsPdf, tableFileName, type PdfSection } from '../../shared/table-file.js';
import { parseIsoDate, todayInRome, toIsoDate } from '../compliance/compliance.dates.js';
import { italianDateTime } from '../documents/dossier-documents.js';
import { shiftDay } from '../food-safety/food-periods.js';
import { csvText } from '../sector/sector-records.export.js';

import { loadLedger, replayLedger, type CellarLedger } from './winery-balances.js';
import { centsText, contentOf, toCents, type LedgerState } from './winery-ledger.js';
import { DOCUMENT_TYPE_LABELS, OPERATION_KIND_LABELS, WINERY_LIMITS } from './winery.catalog.js';
import { requireWinery, wineryOf, WineryError, type WineryActor } from './winery.service.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { PrismaClient } from '@prisma/client';

/**
 * Fase 7D-3a (AGR-04): what leaves the cellar register, as CSV or PDF.
 * - The register of a cellar in a period (at most 366 days: a whole campaign from 1 August to
 *   31 July, also when it holds a 29 February): one row per movement, the voided operations kept
 *   with their reason, the balances at the start and at the end.
 * - The stock at a date: every vessel, the packaged stock and the grapes, replayed from the
 *   register up to that day.
 * - The harvest summary of a campaign: the grapes in by origin and the vinifications with their
 *   yield. It is an internal summary, not the harvest declaration.
 * Every file is recorded with its SHA-256: «Verifica un file» says whether a file is one of them,
 * unchanged. SinfonIA sends nothing to the SIAN and does not verify conformity.
 */

export const WINE_REGISTER_FEATURE = 'WINE_REGISTER';
export const WINE_STOCK_FEATURE = 'WINE_STOCK';
export const WINE_HARVEST_FEATURE = 'WINE_HARVEST';
/** Fase 7D-3b: the dossier of a cellar (winery-dossier.service.ts), its PDF and ZIP. */
export const WINE_DOSSIER_FEATURE = 'WINE_DOSSIER';
export const WINE_PACKAGE_FEATURE = 'WINE_PACKAGE';
const WINE_FEATURES = [
  WINE_REGISTER_FEATURE,
  WINE_STOCK_FEATURE,
  WINE_HARVEST_FEATURE,
  WINE_DOSSIER_FEATURE,
  WINE_PACKAGE_FEATURE,
];
const KIND_OF: Record<string, WineExportRow['kind']> = {
  [WINE_REGISTER_FEATURE]: 'register',
  [WINE_STOCK_FEATURE]: 'stock',
  [WINE_HARVEST_FEATURE]: 'harvest',
  [WINE_DOSSIER_FEATURE]: 'dossier',
  [WINE_PACKAGE_FEATURE]: 'package',
};
const MAX_DAYS = 366;
const MAX_OPERATIONS = 20_000;

export type WineFileFormat = 'csv' | 'pdf';
export type WineFile = { fileName: string; mimeType: string; content: Buffer; sha256: string };

const it = (d: string) => d.split('-').reverse().join('/');
/** «1.234,50» from hundredths. */
const amount = (cents: number) => centsText(cents).replace(/ L$/, '');
const unitOf = (u: 'L' | 'KG') => (u === 'KG' ? 'kg' : 'L');

export async function companyName(db: PrismaLike, orgId: string): Promise<string> {
  const t = await db.tenant.findUnique({ where: { id: orgId }, select: { name: true } });
  return t?.name ?? '';
}

type Cellar = Awaited<ReturnType<typeof wineryOf>>;

export function coverOf(
  company: string,
  winery: Cellar,
  period: string,
  createdAt: string,
): string[] {
  return [
    WINERY_LIMITS,
    `Azienda: ${company}`,
    `Cantina: ${winery.name}${winery.municipality ? `, ${winery.municipality}` : ''}${
      winery.province ? ` (${winery.province})` : ''
    }`,
    `Codice ICQRF: ${winery.icqrfCode ?? '—'} · Codice SIAN: ${winery.sianCode ?? '—'}`,
    `Inizio del registro: ${winery.registerStartOn ? it(toIsoDate(winery.registerStartOn)) : '—'}`,
    period,
    `Creato il ${createdAt}`,
    'L’impronta SHA-256 di questo file resta registrata in SinfonIA: «Verifica un file» nella pagina Cantina dice se un file è questo, senza modifiche.',
  ];
}

async function record(
  db: PrismaClient,
  actor: WineryActor,
  row: { feature: string; format: string; fileName: string; sha256: string; rows: number },
  filters: Record<string, unknown>,
  eventType: string,
) {
  const by = actor.actorOrgId ? { actorOrgId: actor.actorOrgId } : {};
  await withTransaction(db, async (tx) => {
    await tx.registerExport.create({
      data: { orgId: actor.orgId, ...row, filters: { ...filters, ...by }, createdBy: actor.userId },
    });
    await new AuditService(tx).logEvent({
      tenantId: actor.orgId,
      userId: actor.userId,
      eventType,
      payload: { ...filters, ...by, fileName: row.fileName, sha256: row.sha256, rows: row.rows },
    });
  });
}

/** Builds the file (CSV of `rows`, or the PDF), records it and returns it with its SHA-256. */
async function deliver(
  db: PrismaClient,
  actor: WineryActor,
  input: {
    title: string;
    format: WineFileFormat;
    rows: string[][];
    pdf: () => Promise<Buffer>;
    feature: string;
    count: number;
    filters: Record<string, unknown>;
    eventType: string;
  },
): Promise<WineFile> {
  const file =
    input.format === 'csv'
      ? {
          fileName: tableFileName(input.title, 'pdf').replace(/\.pdf$/, '.csv'),
          mimeType: 'text/csv; charset=utf-8',
          content: Buffer.from(csvText(input.rows), 'utf8'),
        }
      : {
          fileName: tableFileName(input.title, 'pdf'),
          mimeType: 'application/pdf',
          content: await input.pdf(),
        };
  const sha256 = createHash('sha256').update(file.content).digest('hex');
  await record(
    db,
    actor,
    {
      feature: input.feature,
      format: input.format,
      fileName: file.fileName,
      sha256,
      rows: input.count,
    },
    input.filters,
    input.eventType,
  );
  return { ...file, sha256 };
}

function dayOrToday(value: string | undefined, label: string, now: Date): string {
  const today = todayInRome(now);
  if (!value) return today;
  const day = parseIsoDate(value);
  if (!day) throw new WineryError(`${label}: data non valida`);
  const iso = toIsoDate(day);
  if (iso > today) throw new WineryError(`${label}: non può essere nel futuro`);
  return iso;
}

// --- balances ------------------------------------------------------------------------------------

export type StockLine = { where: string; productName: string; amount: string; unit: 'L' | 'KG' };

/** The balances of a state: vessels by code, then the packaged stock, then the grapes. */
function balanceLines(
  state: LedgerState,
  ledger: CellarLedger,
  codes: { id: string; code: string }[],
): StockLine[] {
  const lines: StockLine[] = [];
  for (const v of codes) {
    const c = contentOf(state, v.id);
    if (c.cents === 0) continue;
    lines.push({
      where: `Vaso ${v.code}`,
      productName: c.productId ? ledger.productName(c.productId) : '—',
      amount: amount(c.cents),
      unit: 'L',
    });
  }
  const others = (prefix: 'pk:' | 'gr:', where: string, unit: 'L' | 'KG') =>
    [...state.entries()]
      .filter(([key, c]) => key.startsWith(prefix) && c.cents !== 0)
      .map(([key, c]) => ({
        where,
        productName: ledger.productName(key.slice(3)),
        amount: amount(c.cents),
        unit,
      }))
      .sort((a, b) => a.productName.localeCompare(b.productName, 'it'));
  return [...lines, ...others('pk:', 'Confezionato', 'L'), ...others('gr:', 'Uve in carico', 'KG')];
}

export const BALANCE_HEADER = ['Dove', 'Prodotto', 'Quantità', 'Unità'];
export const balanceRows = (lines: StockLine[]) =>
  lines.map((l) => [l.where, l.productName, l.amount, unitOf(l.unit)]);

async function vesselCodes(db: PrismaLike, orgId: string, wineryId: string) {
  return db.wineVessel.findMany({
    where: { orgId, wineryId },
    select: { id: true, code: true, capacityLiters: true, retiredAt: true },
    orderBy: { code: 'asc' },
  });
}

// --- the register --------------------------------------------------------------------------------

export const REGISTER_HEADER = [
  'N.',
  'Data',
  'Operazione',
  'Movimento',
  'Vaso',
  'Prodotto',
  'Quantità',
  'Unità',
  'Controparte',
  'Partita IVA',
  'Documento',
  'Pratica',
  'Provenienza delle uve',
  'Vitigno',
  'Grado zuccherino',
  'Resa (L/q)',
  'Contenitori e lotto',
  'Motivo',
  'Note',
  'Registrata il',
  'Annullata il',
  'Motivo dell’annullamento',
  'Avvisi accettati',
];

/** The period of a register or a dossier: at most 366 days, never in the future. */
export function periodOf(input: { from?: string; to?: string }, now: Date) {
  const to = dayOrToday(input.to, 'Fine del periodo', now);
  const from = input.from ? dayOrToday(input.from, 'Inizio del periodo', now) : shiftDay(to, -29);
  if (from > to) throw new WineryError('Il periodo finisce prima di cominciare');
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (days >= MAX_DAYS) throw new WineryError(`Al massimo ${MAX_DAYS} giorni per volta`);
  return { from, to };
}

/**
 * The register of a cellar in a period: one row per movement (the voided operations too), the
 * operations themselves, the balances the day before and on the last day.
 */
export async function buildRegister(
  db: PrismaLike,
  actor: WineryActor,
  wineryId: string,
  from: string,
  to: string,
) {
  const ledger = await loadLedger(db, actor.orgId, wineryId);
  const [vessels, operations] = await Promise.all([
    vesselCodes(db, actor.orgId, wineryId),
    db.wineOperation.findMany({
      where: {
        orgId: actor.orgId,
        wineryId,
        occurredOn: { gte: parseIsoDate(from)!, lte: parseIsoDate(to)! },
      },
      include: { movements: { orderBy: { position: 'asc' } } },
      orderBy: [{ occurredOn: 'asc' }, { year: 'asc' }, { number: 'asc' }],
      take: MAX_OPERATIONS + 1,
    }),
  ]);
  if (operations.length > MAX_OPERATIONS) {
    throw new WineryError(`Più di ${MAX_OPERATIONS} operazioni: restringi il periodo`);
  }
  const codes = new Map(vessels.map((v) => [v.id, v.code]));
  const plotIds = [...new Set(operations.map((o) => o.fieldPlotId).filter(Boolean))] as string[];
  const plots = new Map(
    (plotIds.length > 0
      ? await db.fieldPlot.findMany({
          where: { orgId: actor.orgId, id: { in: plotIds } },
          select: { id: true, name: true },
        })
      : []
    ).map((p) => [p.id, p.name]),
  );
  const opening = replayLedger(ledger, ledger.operations, shiftDay(from, -1)).state;
  const closing = replayLedger(ledger, ledger.operations, to).state;

  const rows: string[][] = [];
  /** The archive document of the operation of each row (Fase 7D-3b, for the dossier). */
  const docOf: Array<string | null> = [];
  for (const o of operations) {
    const day = toIsoDate(o.occurredOn);
    const recorded = todayInRome(o.createdAt);
    const kg = o.movements
      .filter((m) => m.unit === 'KG' && m.direction === 'OUT')
      .reduce((t, m) => t + toCents(m.liters), 0);
    const liters = o.movements
      .filter((m) => m.unit === 'L' && m.direction === 'IN')
      .reduce((t, m) => t + toCents(m.liters), 0);
    const common = [
      o.counterpartyName ?? '',
      o.counterpartyVat ?? '',
      [o.documentType ? DOCUMENT_TYPE_LABELS[o.documentType] : '', o.documentNumber ?? '']
        .filter(Boolean)
        .join(' n. '),
      o.practiceSubstance
        ? `${o.practiceVesselId ? `vaso ${codes.get(o.practiceVesselId) ?? '?'}: ` : ''}${o.practiceSubstance}${
            o.practiceQuantity ? ` (${o.practiceQuantity})` : ''
          }`
        : '',
      o.kind === 'GRAPES_IN'
        ? ((o.fieldPlotId ? plots.get(o.fieldPlotId) : null) ??
          o.vineyard ??
          (o.counterpartyName ? `conferite da ${o.counterpartyName}` : ''))
        : '',
      o.grapeVariety ?? '',
      o.sugarContent ?? '',
      o.kind === 'VINIFICATION' && kg > 0
        ? String(Math.round((liters / kg) * 10000) / 100).replace('.', ',')
        : '',
      o.lotCode
        ? `${o.containers ?? ''} × ${String(o.containerLiters ?? '').replace('.', ',')} L · lotto ${o.lotCode}`
        : '',
      o.reason ?? '',
      o.notes ?? '',
      recorded !== day ? it(recorded) : '',
      o.voidedAt ? italianDateTime(o.voidedAt) : '',
      o.voidReason ?? '',
      o.warnings.join(' | '),
    ];
    const head = [`${o.number}/${o.year}`, it(day), OPERATION_KIND_LABELS[o.kind]];
    if (o.movements.length === 0) {
      rows.push([...head, '', '', '', '', '', ...common]);
      docOf.push(o.documentId);
      continue;
    }
    for (const m of o.movements) {
      docOf.push(o.documentId);
      rows.push([
        ...head,
        m.direction === 'IN' ? 'Entrata' : 'Uscita',
        m.unit === 'KG'
          ? 'Uve in carico'
          : m.vesselId
            ? (codes.get(m.vesselId) ?? '?')
            : 'Confezionato',
        ledger.productName(m.productId),
        amount(toCents(m.liters)),
        unitOf(m.unit),
        ...common,
      ]);
    }
  }

  return {
    rows,
    docOf,
    operations,
    startLines: balanceLines(opening, ledger, vessels),
    endLines: balanceLines(closing, ledger, vessels),
    productName: (id: string) => ledger.productName(id),
  };
}

export async function exportRegister(
  db: PrismaClient,
  actor: WineryActor,
  wineryId: string,
  input: { from?: string; to?: string; format: WineFileFormat },
  now = new Date(),
): Promise<WineFile> {
  await requireWinery(db, actor.orgId);
  const winery = await wineryOf(db, actor, wineryId);
  const { from, to } = periodOf(input, now);
  const { rows, operations, startLines, endLines } = await buildRegister(
    db,
    actor,
    wineryId,
    from,
    to,
  );
  const company = await companyName(db, actor.orgId);
  const title = `Registro di cantina ${winery.name} dal ${it(from)} al ${it(to)}`;
  const createdAt = italianDateTime(now);
  return deliver(db, actor, {
    title,
    format: input.format,
    rows: [REGISTER_HEADER, ...rows],
    pdf: () => {
      const sections: PdfSection[] = [
        {
          heading: `Saldi al ${it(shiftDay(from, -1))} (prima del periodo)`,
          rows: [BALANCE_HEADER, ...balanceRows(startLines)],
        },
        {
          heading: 'Operazioni',
          note: 'Una riga per movimento. Le operazioni annullate restano, con il motivo, e non contano nei saldi.',
          rows: [REGISTER_HEADER, ...rows],
        },
        {
          heading: `Saldi al ${it(to)}`,
          rows: [BALANCE_HEADER, ...balanceRows(endLines)],
        },
      ];
      return sectionsPdf({
        title,
        cover: coverOf(company, winery, `Periodo: dal ${it(from)} al ${it(to)}`, createdAt),
        footer: `${title} – creato il ${createdAt} – registro interno, conformità non verificata`,
        sections,
      });
    },
    feature: WINE_REGISTER_FEATURE,
    count: operations.length,
    filters: { wineryId, from, to },
    eventType: 'WINE_REGISTER_EXPORTED',
  });
}

// --- the stock at a date -------------------------------------------------------------------------

export type StockView = {
  winery: { id: string; name: string; registerStartOn: string | null };
  on: string;
  /** The day comes before the start of the register: nothing was recorded yet. */
  beforeStart: boolean;
  vessels: {
    vesselId: string;
    code: string;
    capacityLiters: string;
    retired: boolean;
    productName: string | null;
    liters: string;
  }[];
  packaged: { productName: string; liters: string }[];
  grapes: { productName: string; kg: string }[];
};

export async function stockAt(
  db: PrismaLike,
  actor: WineryActor,
  wineryId: string,
  on: string | undefined,
  now = new Date(),
): Promise<StockView> {
  await requireWinery(db, actor.orgId);
  const winery = await wineryOf(db, actor, wineryId);
  const day = dayOrToday(on, 'Data della giacenza', now);
  const ledger = await loadLedger(db, actor.orgId, wineryId);
  const vessels = await vesselCodes(db, actor.orgId, wineryId);
  const { state } = replayLedger(ledger, ledger.operations, day);
  const start = winery.registerStartOn ? toIsoDate(winery.registerStartOn) : null;
  const of = (prefix: 'pk:' | 'gr:') =>
    [...state.entries()]
      .filter(([key, c]) => key.startsWith(prefix) && c.cents !== 0)
      .map(([key, c]) => ({ productName: ledger.productName(key.slice(3)), cents: c.cents }))
      .sort((a, b) => a.productName.localeCompare(b.productName, 'it'));
  return {
    winery: { id: winery.id, name: winery.name, registerStartOn: start },
    on: day,
    beforeStart: start === null || day < start,
    vessels: vessels.map((v) => {
      const c = contentOf(state, v.id);
      return {
        vesselId: v.id,
        code: v.code,
        capacityLiters: v.capacityLiters.toFixed(2),
        retired: v.retiredAt !== null && toIsoDate(v.retiredAt) <= day,
        productName: c.cents !== 0 && c.productId ? ledger.productName(c.productId) : null,
        liters: (c.cents / 100).toFixed(2),
      };
    }),
    packaged: of('pk:').map((p) => ({
      productName: p.productName,
      liters: (p.cents / 100).toFixed(2),
    })),
    grapes: of('gr:').map((p) => ({ productName: p.productName, kg: (p.cents / 100).toFixed(2) })),
  };
}

const STOCK_HEADER = ['Dove', 'Capacità (L)', 'Prodotto', 'Quantità', 'Unità'];

export async function exportStock(
  db: PrismaClient,
  actor: WineryActor,
  wineryId: string,
  input: { on?: string; format: WineFileFormat },
  now = new Date(),
): Promise<WineFile> {
  const view = await stockAt(db, actor, wineryId, input.on, now);
  const winery = await wineryOf(db, actor, wineryId);
  const comma = (v: string) => amount(toCents(v));
  const rows = [
    STOCK_HEADER,
    ...view.vessels
      .filter((v) => !v.retired || toCents(v.liters) !== 0)
      .map((v) => [
        `Vaso ${v.code}`,
        comma(v.capacityLiters),
        v.productName ?? 'vuoto',
        comma(v.liters),
        'L',
      ]),
    ...view.packaged.map((p) => ['Confezionato', '', p.productName, comma(p.liters), 'L']),
    ...view.grapes.map((g) => ['Uve in carico', '', g.productName, comma(g.kg), 'kg']),
  ];
  const company = await companyName(db, actor.orgId);
  const title = `Giacenza della cantina ${view.winery.name} al ${it(view.on)}`;
  const createdAt = italianDateTime(now);
  return deliver(db, actor, {
    title,
    format: input.format,
    rows,
    pdf: () =>
      sectionsPdf({
        title,
        cover: [
          ...coverOf(company, winery, `Giacenza al ${it(view.on)}, a fine giornata`, createdAt),
          ...(view.beforeStart
            ? ['La data viene prima dell’inizio del registro: nel registro non c’è ancora nulla.']
            : []),
        ],
        footer: `${title} – creato il ${createdAt} – registro interno, conformità non verificata`,
        sections: [
          {
            heading: 'Giacenza',
            note: 'Ricalcolata dalla giacenza iniziale e dalle operazioni in vigore fino a quel giorno compreso.',
            rows,
          },
        ],
      }),
    feature: WINE_STOCK_FEATURE,
    count: rows.length - 1,
    filters: { wineryId, on: view.on },
    eventType: 'WINE_STOCK_EXPORTED',
  });
}

// --- the harvest summary -------------------------------------------------------------------------

export type HarvestView = {
  winery: { id: string; name: string };
  campaign: number;
  from: string;
  to: string;
  grapes: {
    origin: string;
    kind: 'plot' | 'vineyard' | 'grower';
    productName: string;
    kg: string;
    operations: number;
  }[];
  grapesKg: string;
  vinifications: {
    productName: string;
    kg: string;
    liters: string;
    /** Liters per quintal of grapes. */
    yieldPerQuintal: string;
    threshold: string | null;
    operations: number;
    /** Operations saved with a yield warning the person accepted. */
    overThreshold: number;
  }[];
  totals: { kg: string; liters: string; yieldPerQuintal: string | null };
};

/** The campaign that holds a day: from 1 August of its year to 31 July of the next. */
export const campaignOf = (day: string) =>
  Number(day.slice(5, 7)) >= 8 ? Number(day.slice(0, 4)) : Number(day.slice(0, 4)) - 1;

const yieldOf = (literCents: number, kgCents: number) =>
  kgCents > 0 ? (Math.round((literCents / kgCents) * 10000) / 100).toFixed(2) : null;

export async function harvestSummary(
  db: PrismaLike,
  actor: WineryActor,
  wineryId: string,
  campaign: number | undefined,
  now = new Date(),
): Promise<HarvestView> {
  await requireWinery(db, actor.orgId);
  const winery = await wineryOf(db, actor, wineryId);
  const current = campaignOf(todayInRome(now));
  const year = campaign ?? current;
  if (!Number.isInteger(year) || year < 2000 || year > current) {
    throw new WineryError(
      `Campagna non valida: scegli una campagna fino al ${current}/${current + 1}`,
    );
  }
  const from = `${year}-08-01`;
  const to = `${year + 1}-07-31`;
  const operations = await db.wineOperation.findMany({
    where: {
      orgId: actor.orgId,
      wineryId,
      voidedAt: null,
      kind: { in: ['GRAPES_IN', 'VINIFICATION'] },
      occurredOn: { gte: parseIsoDate(from)!, lte: parseIsoDate(to)! },
    },
    include: { movements: true },
  });
  const productIds = [...new Set(operations.flatMap((o) => o.movements.map((m) => m.productId)))];
  const plotIds = [...new Set(operations.map((o) => o.fieldPlotId).filter(Boolean))] as string[];
  const [products, plots] = await Promise.all([
    db.wineProduct.findMany({
      where: { orgId: actor.orgId, id: { in: productIds } },
      select: { id: true, name: true, yieldThreshold: true },
    }),
    plotIds.length > 0
      ? db.fieldPlot.findMany({
          where: { orgId: actor.orgId, id: { in: plotIds } },
          select: { id: true, name: true },
        })
      : [],
  ]);
  const product = new Map(products.map((p) => [p.id, p]));
  const plotName = new Map(plots.map((p) => [p.id, p.name]));
  const name = (id: string) => product.get(id)?.name ?? '—';

  const grapes = new Map<string, HarvestView['grapes'][number] & { cents: number }>();
  const vin = new Map<
    string,
    { productName: string; kg: number; liters: number; operations: number; over: number }
  >();
  let kgIn = 0;
  for (const o of operations) {
    if (o.kind === 'GRAPES_IN') {
      for (const m of o.movements) {
        const kind: 'plot' | 'vineyard' | 'grower' = o.fieldPlotId
          ? 'plot'
          : o.counterpartyName
            ? 'grower'
            : 'vineyard';
        const origin =
          kind === 'plot'
            ? (plotName.get(o.fieldPlotId!) ?? '—')
            : kind === 'grower'
              ? o.counterpartyName!
              : (o.vineyard ?? '—');
        const key = `${kind}|${origin}|${m.productId}`;
        const entry = grapes.get(key) ?? {
          origin,
          kind,
          productName: name(m.productId),
          kg: '',
          operations: 0,
          cents: 0,
        };
        entry.cents += toCents(m.liters);
        entry.operations += 1;
        kgIn += toCents(m.liters);
        grapes.set(key, entry);
      }
      continue;
    }
    const kg = o.movements
      .filter((m) => m.unit === 'KG' && m.direction === 'OUT')
      .reduce((t, m) => t + toCents(m.liters), 0);
    const ins = o.movements.filter((m) => m.unit === 'L' && m.direction === 'IN');
    const liters = ins.reduce((t, m) => t + toCents(m.liters), 0);
    const pid = ins[0]?.productId ?? '';
    const entry = vin.get(pid) ?? {
      productName: name(pid),
      kg: 0,
      liters: 0,
      operations: 0,
      over: 0,
    };
    entry.kg += kg;
    entry.liters += liters;
    entry.operations += 1;
    if (o.warnings.some((w) => w.startsWith('Resa '))) entry.over += 1;
    vin.set(pid, entry);
  }
  const vinifications = [...vin.entries()]
    .map(([pid, v]) => {
      const t = product.get(pid)?.yieldThreshold;
      return {
        productName: v.productName,
        kg: (v.kg / 100).toFixed(2),
        liters: (v.liters / 100).toFixed(2),
        yieldPerQuintal: yieldOf(v.liters, v.kg) ?? '0.00',
        threshold: t ? t.toFixed(2) : null,
        operations: v.operations,
        overThreshold: v.over,
      };
    })
    .sort((a, b) => a.productName.localeCompare(b.productName, 'it'));
  const kgUsed = [...vin.values()].reduce((t, v) => t + v.kg, 0);
  const litersOut = [...vin.values()].reduce((t, v) => t + v.liters, 0);
  return {
    winery: { id: winery.id, name: winery.name },
    campaign: year,
    from,
    to,
    grapes: [...grapes.values()]
      .map(({ cents, ...g }) => ({ ...g, kg: (cents / 100).toFixed(2) }))
      .sort(
        (a, b) =>
          a.kind.localeCompare(b.kind) ||
          a.origin.localeCompare(b.origin, 'it') ||
          a.productName.localeCompare(b.productName, 'it'),
      ),
    grapesKg: (kgIn / 100).toFixed(2),
    vinifications,
    totals: {
      kg: (kgUsed / 100).toFixed(2),
      liters: (litersOut / 100).toFixed(2),
      yieldPerQuintal: yieldOf(litersOut, kgUsed),
    },
  };
}

const ORIGIN_LABELS = {
  plot: 'Appezzamento',
  vineyard: 'Vigneto',
  grower: 'Conferitore',
} as const;

export async function exportHarvest(
  db: PrismaClient,
  actor: WineryActor,
  wineryId: string,
  input: { campaign?: number; format: WineFileFormat },
  now = new Date(),
): Promise<WineFile> {
  const view = await harvestSummary(db, actor, wineryId, input.campaign, now);
  const winery = await wineryOf(db, actor, wineryId);
  const comma = (v: string) => amount(toCents(v));
  const grapeRows = [
    ['Provenienza', 'Nome', 'Uve', 'Chili', 'Entrate'],
    ...view.grapes.map((g) => [
      ORIGIN_LABELS[g.kind],
      g.origin,
      g.productName,
      comma(g.kg),
      String(g.operations),
    ]),
  ];
  const vinRows = [
    [
      'Prodotto ottenuto',
      'Chili di uve',
      'Litri',
      'Resa (L/q)',
      'Soglia scritta (L/q)',
      'Vinificazioni',
      'Oltre la soglia',
    ],
    ...view.vinifications.map((v) => [
      v.productName,
      comma(v.kg),
      comma(v.liters),
      comma(v.yieldPerQuintal),
      v.threshold ? comma(v.threshold) : '',
      String(v.operations),
      String(v.overThreshold),
    ]),
  ];
  const label = `${view.campaign}/${view.campaign + 1}`;
  const title = `Riepilogo della vendemmia ${label} ${view.winery.name}`;
  const createdAt = italianDateTime(now);
  const company = await companyName(db, actor.orgId);
  // The CSV keeps both tables, one after the other, with the kind of row in the first column.
  const csvRows = [
    ['Sezione', ...grapeRows[0]],
    ...grapeRows.slice(1).map((r) => ['Uve entrate', ...r]),
    [],
    ['Sezione', ...vinRows[0]],
    ...vinRows.slice(1).map((r) => ['Vinificazioni', ...r]),
  ];
  return deliver(db, actor, {
    title,
    format: input.format,
    rows: csvRows,
    pdf: () =>
      sectionsPdf({
        title,
        cover: [
          'Riepilogo interno: non è la dichiarazione di vendemmia né quella di produzione.',
          ...coverOf(
            company,
            winery,
            `Campagna ${label}: dal ${it(view.from)} al ${it(view.to)}`,
            createdAt,
          ),
          `Uve entrate: ${comma(view.grapesKg)} kg · lavorate: ${comma(view.totals.kg)} kg · litri ottenuti: ${comma(view.totals.liters)}${
            view.totals.yieldPerQuintal
              ? ` · resa media ${comma(view.totals.yieldPerQuintal)} L/q`
              : ''
          }`,
        ],
        footer: `${title} – creato il ${createdAt} – riepilogo interno, conformità non verificata`,
        sections: [
          { heading: 'Uve entrate', rows: grapeRows },
          {
            heading: 'Vinificazioni',
            note: 'La soglia è quella scritta dalla persona sul prodotto; le operazioni annullate non contano.',
            rows: vinRows,
          },
        ],
      }),
    feature: WINE_HARVEST_FEATURE,
    count: view.grapes.length + view.vinifications.length,
    filters: { wineryId, campaign: view.campaign },
    eventType: 'WINE_HARVEST_EXPORTED',
  });
}

// --- the exports and their check ------------------------------------------------------------------

export type WineExportRow = {
  id: string;
  kind: 'register' | 'stock' | 'harvest' | 'dossier' | 'package';
  fileName: string;
  format: string;
  sha256: string;
  createdAt: string;
  by: string | null;
};

/** The files created about the cellar, newest first; who made them only for the company itself. */
export async function listWineExports(
  db: PrismaLike,
  actor: WineryActor,
): Promise<WineExportRow[]> {
  await requireWinery(db, actor.orgId);
  const rows = await db.registerExport.findMany({
    where: { orgId: actor.orgId, feature: { in: WINE_FEATURES } },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  const ids = [...new Set(rows.map((r) => r.createdBy).filter((x): x is string => !!x))];
  const users =
    !actor.actorOrgId && ids.length > 0
      ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } })
      : [];
  const who = new Map(users.map((u) => [u.id, u.email]));
  return rows.map((r) => {
    const filters = (r.filters ?? {}) as { actorOrgId?: unknown };
    return {
      id: r.id,
      kind: KIND_OF[r.feature] ?? 'register',
      fileName: r.fileName,
      format: r.format,
      sha256: r.sha256,
      createdAt: r.createdAt.toISOString(),
      by: filters.actorOrgId
        ? 'con una delega'
        : r.createdBy
          ? (who.get(r.createdBy) ?? null)
          : null,
    };
  });
}

/** Whether a file is one of those created about the cellar: the same SHA-256. */
export async function verifyWineFile(
  db: PrismaLike,
  actor: WineryActor,
  content: Buffer,
): Promise<{ sha256: string; match: { fileName: string; createdAt: string } | null }> {
  await requireWinery(db, actor.orgId);
  const sha256 = createHash('sha256').update(content).digest('hex');
  const found = await db.registerExport.findFirst({
    where: { orgId: actor.orgId, feature: { in: WINE_FEATURES }, sha256 },
    orderBy: { createdAt: 'asc' },
  });
  return {
    sha256,
    match: found ? { fileName: found.fileName, createdAt: found.createdAt.toISOString() } : null,
  };
}
