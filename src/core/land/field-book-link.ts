import { parseIsoDate, toIsoDate, todayInRome } from '../compliance/compliance.dates.js';
import {
  AUTHORIZATION_SELECT,
  authorizationProblem,
  type AuthorizationProblem,
} from '../field-book/authorization.js';

import { listPlots, parcelLabel, tenureActiveOn, today } from './land.service.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { Prisma } from '@prisma/client';

/**
 * Fase 3D (QD-01, QD-03, QD-04): the field book linked to the land.
 *
 * - The entries of the field book (treatments, fertilizations, harvests) name a plot of the
 *   company (`plotId` in their data) and a crop chosen from the crop plan of the year of their
 *   date: the latest approved version, or the draft when nothing is approved yet.
 * - What may be wrong is shown «da verificare», never blocked: a crop the plan does not have on
 *   that plot on that day, an area over the plot, a plot archived before the entry.
 * - Entries written before keep their text; when it is the name of a plot, the link is proposed
 *   and a person confirms it (a correction of the entry, kept in its history).
 * - The areas of a campaign: per crop, and the totals of the land held, of the plots and of the
 *   plan.
 */

const FIELD_BOOK = 'field_book';
// Fase 4C: the new kinds name a plot too; a field operation without crop skips the plan check.
const LINKED_KINDS = [
  'treatment',
  'fertilization',
  'harvest',
  'sowing',
  'tillage',
  'irrigation',
  'observation',
];
const MAX_ENTRIES = 5000;
/**
 * Fase 4D: an entry written more than this many days after its date is shown «da verificare».
 * A choice of SinfonIA, not checked against an official source: information, not an obligation.
 */
export const LATE_ENTRY_DAYS = 30;
const DAY_MS = 86_400_000;
/** Fase 4D: units that are unusual for a treatment (a dose is not in quintals or tonnes). */
const UNUSUAL_TREATMENT_UNITS: Record<string, string> = { q: 'quintali', t: 'tonnellate' };
/** Fase 4D: what makes two entries of the same kind, day, plot and crop the same thing. */
const SAME_ENTRY_FIELDS = [
  'crop',
  'product',
  'operation',
  'observationType',
  'subject',
  'quantity',
  'unit',
  'volume',
];
const MAX_PROPOSALS = 200;

type PlanLine = {
  plotId: string;
  plotName: string;
  crop: string;
  area: number;
  startDate: string | null;
  harvestDate: string | null;
};

export type PlanSource = { kind: 'version'; version: number } | { kind: 'draft' };

type CampaignPlan = { source: PlanSource; lines: PlanLine[] };

function readLines(json: Prisma.JsonValue | null): PlanLine[] {
  return Array.isArray(json) ? (json as unknown as PlanLine[]) : [];
}

/** Same crop whatever the case and the spaces («grano  Tenero» is «Grano tenero»). */
export function sameText(a: string, b: string): boolean {
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLocaleLowerCase('it');
  return norm(a) === norm(b);
}

/**
 * The plan of each campaign of the organization: its latest approved version, or its draft when
 * nothing is approved yet.
 */
export async function plansByCampaign(
  db: PrismaLike,
  orgId: string,
  campaigns?: number[],
): Promise<Map<number, CampaignPlan>> {
  const plans = await db.cropPlan.findMany({
    where: { orgId, ...(campaigns ? { campaign: { in: campaigns } } : {}) },
    include: {
      versions: { orderBy: { version: 'desc' }, take: 1, select: { version: true, lines: true } },
      lines: { include: { plot: { select: { name: true } } } },
    },
  });
  const out = new Map<number, CampaignPlan>();
  for (const p of plans) {
    const latest = p.versions[0];
    if (latest) {
      out.set(p.campaign, {
        source: { kind: 'version', version: latest.version },
        lines: readLines(latest.lines),
      });
    } else if (p.lines.length > 0) {
      out.set(p.campaign, {
        source: { kind: 'draft' },
        lines: p.lines.map((l) => ({
          plotId: l.plotId,
          plotName: l.plot.name,
          crop: l.crop,
          area: l.area,
          startDate: l.startDate ? toIsoDate(l.startDate) : null,
          harvestDate: l.harvestDate ? toIsoDate(l.harvestDate) : null,
        })),
      });
    }
  }
  return out;
}

export type PlotChoice = {
  id: string;
  name: string;
  /** Square metres today. */
  area: number;
  /** The crops of the plan on this plot, by campaign. */
  crops: Record<string, string[]>;
};

/** The plots an entry of the field book may name, with their crops per campaign. */
export async function plotChoices(db: PrismaLike, orgId: string): Promise<PlotChoice[]> {
  const [plots, plans] = await Promise.all([listPlots(db, orgId), plansByCampaign(db, orgId)]);
  return plots.map((p) => {
    const crops: Record<string, string[]> = {};
    for (const [campaign, plan] of plans) {
      const here = plan.lines.filter((l) => l.plotId === p.id).map((l) => l.crop);
      if (here.length > 0) crops[String(campaign)] = [...new Set(here)];
    }
    return { id: p.id, name: p.name, area: p.area, crops };
  });
}

export type FieldBookCheck =
  /** The plan of that year has not this crop on this plot on that day. */
  | {
      kind: 'FIELD_BOOK_CROP_NOT_IN_PLAN';
      label: string;
      recordId: string;
      date: string;
      plot: string;
      crop: string;
      campaign: number;
    }
  /** The area treated or fertilized is more than the plot. */
  | {
      kind: 'FIELD_BOOK_AREA_OVER_PLOT';
      label: string;
      recordId: string;
      area: number;
      plotArea: number;
    }
  /** The plot was archived before the date of the entry. */
  | { kind: 'FIELD_BOOK_PLOT_ARCHIVED'; label: string; recordId: string; date: string }
  /** Fase 4A-1: the product is written by hand, not chosen from the catalog. */
  | { kind: 'FIELD_BOOK_PRODUCT_UNKNOWN'; label: string; recordId: string; product: string }
  /** Fase 4A-1: the product is not verified (of the company, or not yet checked). */
  | { kind: 'FIELD_BOOK_PRODUCT_UNVERIFIED'; label: string; recordId: string; product: string }
  /** SPE F6b: on the day of the entry the authorization had expired or was revoked. */
  | {
      kind: 'FIELD_BOOK_PRODUCT_AUTHORIZATION';
      label: string;
      recordId: string;
      product: string;
      state: AuthorizationProblem['state'];
      since: string | null;
    }
  /** Fase 4A-2: the operator of a treatment is written by hand. */
  | { kind: 'FIELD_BOOK_OPERATOR_UNKNOWN'; label: string; recordId: string; operator: string }
  /** Fase 4A-2: the operator has no licence, or it had expired on the day of the treatment. */
  | {
      kind: 'FIELD_BOOK_OPERATOR_LICENSE';
      label: string;
      recordId: string;
      operator: string;
      expiresOn: string | null;
    }
  /** Fase 4A-2: the functional check of the equipment had expired on the day of the treatment. */
  | {
      kind: 'FIELD_BOOK_EQUIPMENT_CHECK';
      label: string;
      recordId: string;
      equipment: string;
      due: string;
    }
  /** Fase 4D: written more than LATE_ENTRY_DAYS days after its date. */
  | {
      kind: 'FIELD_BOOK_LATE_ENTRY';
      label: string;
      recordId: string;
      date: string;
      recordedOn: string;
      days: number;
    }
  /** Fase 4D: entries that say the same thing (e.g. a message sent twice). */
  | { kind: 'FIELD_BOOK_DUPLICATE'; label: string; recordId: string; recordIds: string[] }
  /** Fase 4D: a harvest before the sowing of that crop on that plot in that year. */
  | {
      kind: 'FIELD_BOOK_HARVEST_BEFORE_SOWING';
      label: string;
      recordId: string;
      sowingDate: string;
    }
  /** Fase 4D: a treatment in quintals or tonnes. */
  | { kind: 'FIELD_BOOK_UNIT_UNUSUAL'; label: string; recordId: string; unit: string };

/** Fase 4D: the plot of an entry, by its link or, when written by hand, by its name. */
function plotKey(data: Prisma.JsonValue): string {
  const id = field(data, 'plotId');
  return typeof id === 'string' ? id : `~${normal(textOf(field(data, 'plot')))}`;
}

function normal(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('it-IT');
}

/** Fase 4D: checks of the values of the entries, among themselves and against when they were written. */
function valueChecks(rows: EntryRow[]): FieldBookCheck[] {
  const out: FieldBookCheck[] = [];
  const groups = new Map<string, EntryRow[]>();
  for (const r of rows) {
    const date = r.occurredOn ? toIsoDate(r.occurredOn) : null;
    if (date) {
      const recordedOn = todayInRome(r.createdAt);
      const days = Math.round(
        (parseIsoDate(recordedOn)!.getTime() - r.occurredOn!.getTime()) / DAY_MS,
      );
      if (days > LATE_ENTRY_DAYS) {
        out.push({
          kind: 'FIELD_BOOK_LATE_ENTRY',
          label: entryLabel(r),
          recordId: r.id,
          date,
          recordedOn,
          days,
        });
      }
      const same = SAME_ENTRY_FIELDS.map((k) => {
        const v = field(r.data, k);
        return typeof v === 'string' ? normal(v) : typeof v === 'number' ? String(v) : '';
      });
      const key = JSON.stringify([r.kind, date, plotKey(r.data), ...same]);
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    const unit = field(r.data, 'unit');
    if (r.kind === 'treatment' && typeof unit === 'string' && UNUSUAL_TREATMENT_UNITS[unit]) {
      out.push({
        kind: 'FIELD_BOOK_UNIT_UNUSUAL',
        label: entryLabel(r),
        recordId: r.id,
        unit: UNUSUAL_TREATMENT_UNITS[unit],
      });
    }
  }
  for (const same of groups.values()) {
    if (same.length < 2) continue;
    // The oldest is the original: the others are shown as its possible copies.
    const [first, ...rest] = [...same].sort(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
    );
    out.push({
      kind: 'FIELD_BOOK_DUPLICATE',
      label: entryLabel(first),
      recordId: first.id,
      recordIds: rest.map((r) => r.id),
    });
  }
  // A harvest before every sowing of its crop on its plot in that year.
  const sowings = rows.filter((r) => r.kind === 'sowing' && r.occurredOn);
  for (const h of rows) {
    const crop = textOf(field(h.data, 'crop'));
    if (h.kind !== 'harvest' || !h.occurredOn || !crop) continue;
    const year = h.occurredOn.getUTCFullYear();
    const dates = sowings
      .filter(
        (s) =>
          s.occurredOn!.getUTCFullYear() === year &&
          plotKey(s.data) === plotKey(h.data) &&
          sameText(textOf(field(s.data, 'crop')), crop),
      )
      .map((s) => toIsoDate(s.occurredOn!))
      .sort();
    const harvested = toIsoDate(h.occurredOn);
    if (dates.length > 0 && dates[0] > harvested) {
      out.push({
        kind: 'FIELD_BOOK_HARVEST_BEFORE_SOWING',
        label: entryLabel(h),
        recordId: h.id,
        sowingDate: dates[0],
      });
    }
  }
  return out;
}

/** Fase 4A-2: operators and equipment of the treatments. */
async function registryChecks(db: PrismaLike, rows: EntryRow[]): Promise<FieldBookCheck[]> {
  const treatments = rows.filter((r) => r.kind === 'treatment');
  const ids = (key: string) => [
    ...new Set(
      treatments.map((r) => field(r.data, key)).filter((v): v is string => typeof v === 'string'),
    ),
  ];
  const [operators, equipment] = await Promise.all([
    db.fieldOperator.findMany({
      where: { id: { in: ids('operatorId') } },
      select: { id: true, licenseRecord: { select: { dueDate: true, voidedAt: true } } },
    }),
    db.fieldEquipment.findMany({
      where: { id: { in: ids('equipmentId') } },
      select: { id: true, functionalCheckDue: true },
    }),
  ]);
  const operatorOf = new Map(operators.map((o) => [o.id, o]));
  const equipmentOf = new Map(equipment.map((e) => [e.id, e]));
  const out: FieldBookCheck[] = [];
  for (const r of treatments) {
    const date = r.occurredOn ? toIsoDate(r.occurredOn) : null;
    const label = entryLabel(r);
    const operatorName = textOf(field(r.data, 'operator'));
    const operatorId = field(r.data, 'operatorId');
    if (typeof operatorId !== 'string') {
      if (operatorName) {
        out.push({
          kind: 'FIELD_BOOK_OPERATOR_UNKNOWN',
          label,
          recordId: r.id,
          operator: operatorName,
        });
      }
    } else {
      const license = operatorOf.get(operatorId)?.licenseRecord;
      const expiresOn = license?.dueDate ? toIsoDate(license.dueDate) : null;
      if (!license || license.voidedAt || (date && expiresOn && expiresOn < date)) {
        out.push({
          kind: 'FIELD_BOOK_OPERATOR_LICENSE',
          label,
          recordId: r.id,
          operator: operatorName,
          expiresOn: license && !license.voidedAt ? expiresOn : null,
        });
      }
    }
    const equipmentId = field(r.data, 'equipmentId');
    const due =
      typeof equipmentId === 'string' ? equipmentOf.get(equipmentId)?.functionalCheckDue : null;
    if (date && due && toIsoDate(due) < date) {
      out.push({
        kind: 'FIELD_BOOK_EQUIPMENT_CHECK',
        label,
        recordId: r.id,
        equipment: textOf(field(r.data, 'equipment')),
        due: toIsoDate(due),
      });
    }
  }
  return out;
}

/** The kinds of entry that name a product (Fase 4A-1). */
const PRODUCT_KINDS = ['treatment', 'fertilization'];

/** «Rame · Vite del 10/03/2027»: the date as people write it. */
function entryLabel(r: { title: string; occurredOn: Date | null }): string {
  const date = r.occurredOn ? toIsoDate(r.occurredOn) : null;
  return `${r.title}${date ? ` del ${date.split('-').reverse().join('/')}` : ''}`;
}

/** Fase 4A-1: products written by hand or not verified; SPE F6b: no longer authorized that day. */
async function productChecks(db: PrismaLike, rows: EntryRow[]): Promise<FieldBookCheck[]> {
  const withProduct = rows.filter((r) => PRODUCT_KINDS.includes(r.kind));
  const ids = [
    ...new Set(
      withProduct
        .map((r) => field(r.data, 'productId'))
        .filter((v): v is string => typeof v === 'string'),
    ),
  ];
  const verified = new Map(
    (
      await db.plantProduct.findMany({
        where: { id: { in: ids }, verification: 'VERIFIED', orgId: null },
        select: { id: true, ...AUTHORIZATION_SELECT },
      })
    ).map((p) => [p.id, p]),
  );
  const out: FieldBookCheck[] = [];
  for (const r of withProduct) {
    const product = textOf(field(r.data, 'product'));
    const id = field(r.data, 'productId');
    if (!product) continue;
    if (typeof id !== 'string') {
      out.push({
        kind: 'FIELD_BOOK_PRODUCT_UNKNOWN',
        label: entryLabel(r),
        recordId: r.id,
        product,
      });
    } else if (!verified.has(id)) {
      out.push({
        kind: 'FIELD_BOOK_PRODUCT_UNVERIFIED',
        label: entryLabel(r),
        recordId: r.id,
        product,
      });
    } else if (r.occurredOn) {
      const problem = authorizationProblem(verified.get(id)!, toIsoDate(r.occurredOn));
      if (problem) {
        out.push({
          kind: 'FIELD_BOOK_PRODUCT_AUTHORIZATION',
          label: entryLabel(r),
          recordId: r.id,
          product,
          ...problem,
        });
      }
    }
  }
  return out;
}

type EntryRow = {
  id: string;
  kind: string;
  title: string;
  data: Prisma.JsonValue;
  occurredOn: Date | null;
  createdAt: Date;
};

/** The entries of the field book that may name a plot (not voided), the latest first. */
function fieldBookEntries(db: PrismaLike, orgId: string): Promise<EntryRow[]> {
  return db.sectorRecord.findMany({
    where: { orgId, feature: FIELD_BOOK, kind: { in: LINKED_KINDS }, voidedAt: null },
    select: { id: true, kind: true, title: true, data: true, occurredOn: true, createdAt: true },
    orderBy: [{ occurredOn: 'desc' }, { createdAt: 'desc' }],
    take: MAX_ENTRIES,
  });
}

function field(data: Prisma.JsonValue, key: string): unknown {
  return data && typeof data === 'object' && !Array.isArray(data) ? data[key] : undefined;
}

/** A text value of an entry, or nothing. */
function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** The checks of the field book against the land and the crop plan. */
export async function fieldBookChecks(db: PrismaLike, orgId: string): Promise<FieldBookCheck[]> {
  const all = await fieldBookEntries(db, orgId);
  const products = [
    ...(await productChecks(db, all)),
    ...(await registryChecks(db, all)),
    ...valueChecks(all),
  ];
  const rows = all.filter((r) => typeof field(r.data, 'plotId') === 'string');
  if (rows.length === 0) return products;
  const campaigns = [
    ...new Set(rows.filter((r) => r.occurredOn).map((r) => r.occurredOn!.getUTCFullYear())),
  ];
  const [plans, plots, archived] = await Promise.all([
    plansByCampaign(db, orgId, campaigns),
    listPlots(db, orgId),
    db.fieldPlot.findMany({
      where: { orgId, archivedAt: { not: null } },
      select: { id: true, archivedAt: true },
    }),
  ]);
  const areaOf = new Map(plots.map((p) => [p.id, p.area]));
  const archivedOn = new Map(archived.map((p) => [p.id, p.archivedAt!]));
  const out: FieldBookCheck[] = [];
  for (const r of rows) {
    const plotId = field(r.data, 'plotId') as string;
    const plotName = textOf(field(r.data, 'plot'));
    const date = r.occurredOn ? toIsoDate(r.occurredOn) : null;
    const label = entryLabel(r);
    const gone = archivedOn.get(plotId);
    if (gone && r.occurredOn && gone <= r.occurredOn) {
      out.push({ kind: 'FIELD_BOOK_PLOT_ARCHIVED', label, recordId: r.id, date: date! });
    }
    const crop = field(r.data, 'crop');
    const campaign = r.occurredOn?.getUTCFullYear();
    const plan = campaign !== undefined ? plans.get(campaign) : undefined;
    if (date && typeof crop === 'string' && plan) {
      const there = plan.lines.some(
        (l) =>
          l.plotId === plotId &&
          sameText(l.crop, crop) &&
          (!l.startDate || l.startDate <= date) &&
          (!l.harvestDate || date <= l.harvestDate),
      );
      if (!there) {
        out.push({
          kind: 'FIELD_BOOK_CROP_NOT_IN_PLAN',
          label,
          recordId: r.id,
          date,
          plot: plotName,
          crop,
          campaign: campaign!,
        });
      }
    }
    const hectares = field(r.data, 'area');
    const plotArea = areaOf.get(plotId);
    if (typeof hectares === 'number' && plotArea && Math.round(hectares * 10_000) > plotArea) {
      out.push({
        kind: 'FIELD_BOOK_AREA_OVER_PLOT',
        label,
        recordId: r.id,
        area: Math.round(hectares * 10_000),
        plotArea,
      });
    }
  }
  return [...out, ...products];
}

export type MatchProposal = {
  recordId: string;
  title: string;
  kind: string;
  date: string | null;
  /** The plot as written in the entry. */
  plotText: string;
  /** The plot of the same name, if there is one. */
  proposed: { id: string; name: string } | null;
};

/** Entries of the field book without a plot: the plot of the same name is proposed. */
export async function matchProposals(db: PrismaLike, orgId: string): Promise<MatchProposal[]> {
  const [rows, plots] = await Promise.all([fieldBookEntries(db, orgId), listPlots(db, orgId)]);
  return rows
    .filter((r) => typeof field(r.data, 'plotId') !== 'string')
    .slice(0, MAX_PROPOSALS)
    .map((r) => {
      const plotText = textOf(field(r.data, 'plot'));
      const same = plots.find((p) => sameText(p.name, plotText));
      return {
        recordId: r.id,
        title: r.title,
        kind: r.kind,
        date: r.occurredOn ? toIsoDate(r.occurredOn) : null,
        plotText,
        proposed: same ? { id: same.id, name: same.name } : null,
      };
    });
}

export type AreaSummary = {
  campaign: number;
  /** Where the crops come from: the latest approved version, the draft, or nothing yet. */
  source: PlanSource | null;
  crops: Array<{ crop: string; area: number; plots: string[] }>;
  totals: {
    /** Cadastral area of the parcels held today (a title in force), square metres. */
    held: number;
    /** Area of the plots today. */
    plots: number;
    /** Area in the plan. */
    planned: number;
  };
  /** Parcels held today without a cadastral area: not in the total. */
  heldWithoutArea: string[];
};

/** The areas of a campaign: per crop, and the land held, the plots and the plan. */
export async function areaSummary(
  db: PrismaLike,
  orgId: string,
  campaign: number,
): Promise<AreaSummary> {
  const day = today();
  const [plans, plots, held] = await Promise.all([
    plansByCampaign(db, orgId, [campaign]),
    listPlots(db, orgId),
    db.landParcel.findMany({
      where: {
        orgId,
        archivedAt: null,
        tenures: { some: { archivedAt: null, ...tenureActiveOn(day) } },
      },
      select: { municipality: true, sheet: true, number: true, sub: true, cadastralArea: true },
    }),
  ]);
  const plan = plans.get(campaign) ?? null;
  const byCrop = new Map<string, { crop: string; area: number; plots: Set<string> }>();
  for (const l of plan?.lines ?? []) {
    const key = l.crop.trim().toLocaleLowerCase('it');
    const entry = byCrop.get(key) ?? { crop: l.crop, area: 0, plots: new Set<string>() };
    entry.area += l.area;
    entry.plots.add(l.plotName);
    byCrop.set(key, entry);
  }
  return {
    campaign,
    source: plan?.source ?? null,
    crops: [...byCrop.values()]
      .map((c) => ({ crop: c.crop, area: c.area, plots: [...c.plots].sort() }))
      .sort((a, b) => b.area - a.area || a.crop.localeCompare(b.crop, 'it')),
    totals: {
      held: held.reduce((n, p) => n + (p.cadastralArea ?? 0), 0),
      plots: plots.reduce((n, p) => n + p.area, 0),
      planned: (plan?.lines ?? []).reduce((n, l) => n + l.area, 0),
    },
    heldWithoutArea: held.filter((p) => p.cadastralArea === null).map((p) => parcelLabel(p)),
  };
}
