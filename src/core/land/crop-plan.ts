import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { parseIsoDate, toIsoDate } from '../compliance/compliance.dates.js';
import { personLabel } from '../sector/sector-records.service.js';

import { formatHectares, MAX_AREA_M2 } from './land-units.js';
import { LandError, listPlots, type Actor } from './land.service.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { CropStart, Prisma, PrismaClient } from '@prisma/client';

/**
 * Fase 3C (QD-01): the crop plan of a company for a campaign (a calendar year).
 *
 * - The draft is a list of lines: a crop on a plot, with its area and dates. A plot may have more
 *   lines (more cycles, or a mixed plot). Lines are added, corrected and removed freely.
 * - Approving copies the draft into version 1, 2, 3…: a version is never changed nor deleted (a
 *   trigger and the privileges of the application role in the database too). The draft stays, for
 *   the next version.
 * - Next to each plot, the crops of the year before (its latest approved version): rotations.
 * - What cannot be right is refused (harvest before the start, no area); what may be wrong is
 *   shown «da verificare» and never blocks.
 *
 * Who changes the land changes the draft; only the company approves (not through a delegation).
 */

export const CROP_STARTS: readonly CropStart[] = ['SEMINA', 'TRAPIANTO'];
const MIN_CAMPAIGN = 2000;
const MAX_CAMPAIGN = 2100;
const MAX_TEXT = 80;
const MAX_NOTES = 1000;

export type CropLineInput = {
  plotId: string;
  crop: string;
  variety?: string | null;
  /** Square metres. */
  area: number;
  start?: CropStart | null;
  /** ISO days. */
  startDate?: string | null;
  harvestDate?: string | null;
  notes?: string | null;
};

/** A line as shown, and as copied into a version. */
export type CropLineView = {
  id: string;
  plotId: string;
  plotName: string;
  crop: string;
  variety: string | null;
  area: number;
  start: CropStart | null;
  startDate: string | null;
  harvestDate: string | null;
  notes: string | null;
};

export type CropCheck =
  /** Lines of a plot that are there at the same time cover more than the plot. */
  | { kind: 'AREA_OVER_PLOT'; label: string; plotId: string; area: number; plotArea: number }
  /** The plot has no parcels today, so its area is unknown. */
  | { kind: 'PLOT_WITHOUT_PARCELS'; label: string; plotId: string }
  /** The harvest falls outside the year of the campaign. */
  | { kind: 'HARVEST_OUTSIDE_CAMPAIGN'; label: string; lineId: string; harvestDate: string };

export type VersionSummary = {
  id: string;
  version: number;
  approvedAt: Date;
  approvedBy: string | null;
  lines: number;
};

export type CropPlanView = {
  campaign: number;
  draft: CropLineView[];
  versions: VersionSummary[];
  /** Whether the draft differs from the latest approved version (or nothing is approved yet). */
  changed: boolean;
  /** The crops of the year before on each plot, from its latest approved version. */
  previous: Record<string, string[]>;
  checks: CropCheck[];
  /** The crops the company already wrote, to suggest them. */
  cropNames: string[];
};

export type CropPlanVersionView = {
  id: string;
  campaign: number;
  version: number;
  approvedAt: Date;
  approvedBy: string | null;
  lines: CropLineView[];
};

/** A campaign: a calendar year. */
export function campaignOf(value: string | number): number {
  const year = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(year) || year < MIN_CAMPAIGN || year > MAX_CAMPAIGN) {
    throw new LandError('Campagna non valida: un anno, per esempio 2027');
  }
  return year;
}

function text(value: string | null | undefined, label: string, max: number): string | null {
  const clean = (value ?? '').trim().replace(/\s+/g, ' ');
  if (clean.length > max) throw new LandError(`${label}: al massimo ${max} caratteri`);
  return clean || null;
}

function dayOf(value: string | null | undefined, label: string): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const d = parseIsoDate(value);
  if (!d) throw new LandError(`${label}: data non valida`);
  return d;
}

/** The values of a line as stored; what cannot be right is refused. */
function cleanLine(input: CropLineInput) {
  const crop = text(input.crop, 'Coltura', MAX_TEXT);
  if (!crop) throw new LandError('Coltura: obbligatoria');
  if (!Number.isInteger(input.area) || input.area < 1 || input.area > MAX_AREA_M2) {
    throw new LandError('Superficie: un numero intero di m² maggiore di zero');
  }
  if (input.start && !CROP_STARTS.includes(input.start)) {
    throw new LandError('Semina o trapianto: valore non valido');
  }
  const startDate = dayOf(input.startDate, 'Data di semina o trapianto');
  const harvestDate = dayOf(input.harvestDate, 'Data di raccolta');
  if (startDate && harvestDate && harvestDate < startDate) {
    throw new LandError('La raccolta non può essere prima della semina o del trapianto');
  }
  const notes = (input.notes ?? '').trim();
  if (notes.length > MAX_NOTES) throw new LandError(`Note: al massimo ${MAX_NOTES} caratteri`);
  return {
    crop,
    variety: text(input.variety, 'Varietà', MAX_TEXT),
    area: input.area,
    start: input.start ?? null,
    startDate,
    harvestDate,
    notes: notes || null,
  };
}

type LineRow = Prisma.CropPlanLineGetPayload<{ include: { plot: { select: { name: true } } } }>;

function lineView(l: LineRow): CropLineView {
  return {
    id: l.id,
    plotId: l.plotId,
    plotName: l.plot.name,
    crop: l.crop,
    variety: l.variety,
    area: l.area,
    start: l.start,
    startDate: l.startDate ? toIsoDate(l.startDate) : null,
    harvestDate: l.harvestDate ? toIsoDate(l.harvestDate) : null,
    notes: l.notes,
  };
}

/** What makes two lists of lines the same plan: everything but ids and plot names. */
function fingerprint(lines: CropLineView[]): string {
  return JSON.stringify(
    lines
      .map((l) => [
        l.plotId,
        l.crop,
        l.variety,
        l.area,
        l.start,
        l.startDate,
        l.harvestDate,
        l.notes,
      ])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  );
}

export function readLines(json: Prisma.JsonValue): CropLineView[] {
  return Array.isArray(json) ? (json as unknown as CropLineView[]) : [];
}

/** Two periods meet; an open end runs forever. */
function overlap(a: CropLineView, b: CropLineView): boolean {
  const aFrom = a.startDate ?? '0000-01-01';
  const aTo = a.harvestDate ?? '9999-12-31';
  const bFrom = b.startDate ?? '0000-01-01';
  const bTo = b.harvestDate ?? '9999-12-31';
  return aFrom <= bTo && bFrom <= aTo;
}

/** What to check in a draft, given the area of each plot today (null = archived or unknown). */
export function cropChecks(
  campaign: number,
  lines: CropLineView[],
  plotArea: Map<string, number>,
): CropCheck[] {
  const out: CropCheck[] = [];
  const byPlot = new Map<string, CropLineView[]>();
  for (const l of lines) byPlot.set(l.plotId, [...(byPlot.get(l.plotId) ?? []), l]);
  for (const [plotId, same] of byPlot) {
    const area = plotArea.get(plotId) ?? 0;
    const label = same[0].plotName;
    if (area === 0) {
      out.push({ kind: 'PLOT_WITHOUT_PARCELS', label, plotId });
      continue;
    }
    // The most the plot holds at once: for each line, those at the same time as it.
    const most = Math.max(
      ...same.map((l) => same.filter((o) => overlap(l, o)).reduce((n, o) => n + o.area, 0)),
    );
    if (most > area) {
      out.push({ kind: 'AREA_OVER_PLOT', label, plotId, area: most, plotArea: area });
    }
  }
  for (const l of lines) {
    if (l.harvestDate && Number(l.harvestDate.slice(0, 4)) !== campaign) {
      out.push({
        kind: 'HARVEST_OUTSIDE_CAMPAIGN',
        label: `${l.crop} su ${l.plotName}`,
        lineId: l.id,
        harvestDate: l.harvestDate,
      });
    }
  }
  return out;
}

async function approvers(db: PrismaLike, ids: Array<string | null>) {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  const users = wanted.length
    ? await db.user.findMany({ where: { id: { in: wanted } }, select: { id: true, email: true } })
    : [];
  return new Map(users.map((u) => [u.id, personLabel(u)]));
}

/** The plan of a campaign: draft, versions, the year before and what to check. */
export async function getCropPlan(
  db: PrismaLike,
  orgId: string,
  campaignValue: string | number,
): Promise<CropPlanView> {
  const campaign = campaignOf(campaignValue);
  const [plan, before, plots, names] = await Promise.all([
    db.cropPlan.findUnique({
      where: { orgId_campaign: { orgId, campaign } },
      include: {
        lines: {
          include: { plot: { select: { name: true } } },
          orderBy: [{ createdAt: 'asc' }],
        },
        versions: {
          orderBy: { version: 'desc' },
          select: { id: true, version: true, lines: true, approvedBy: true, createdAt: true },
        },
      },
    }),
    db.cropPlanVersion.findFirst({
      where: { orgId, plan: { campaign: campaign - 1 } },
      orderBy: { version: 'desc' },
      select: { lines: true },
    }),
    listPlots(db, orgId),
    db.cropPlanLine.findMany({
      where: { orgId },
      distinct: ['crop'],
      select: { crop: true },
      orderBy: { crop: 'asc' },
      take: 200,
    }),
  ]);
  const draft = (plan?.lines ?? []).map(lineView);
  const versions = plan?.versions ?? [];
  const who = await approvers(
    db,
    versions.map((v) => v.approvedBy),
  );
  const previous: Record<string, string[]> = {};
  for (const l of readLines(before?.lines ?? null)) {
    previous[l.plotId] = [...new Set([...(previous[l.plotId] ?? []), l.crop])];
  }
  const latest = versions[0];
  return {
    campaign,
    draft,
    versions: versions.map((v) => ({
      id: v.id,
      version: v.version,
      approvedAt: v.createdAt,
      approvedBy: v.approvedBy ? (who.get(v.approvedBy) ?? null) : null,
      lines: readLines(v.lines).length,
    })),
    changed: !latest || fingerprint(readLines(latest.lines)) !== fingerprint(draft),
    previous,
    checks: cropChecks(campaign, draft, new Map(plots.map((p) => [p.id, p.area]))),
    cropNames: names.map((n) => n.crop),
  };
}

export async function getCropPlanVersion(
  db: PrismaLike,
  orgId: string,
  id: string,
): Promise<CropPlanVersionView> {
  const v = await db.cropPlanVersion.findFirst({
    where: { id, orgId },
    include: { plan: { select: { campaign: true } } },
  });
  if (!v) throw new NotFoundError('Crop plan version not found');
  const who = await approvers(db, [v.approvedBy]);
  return {
    id: v.id,
    campaign: v.plan.campaign,
    version: v.version,
    approvedAt: v.createdAt,
    approvedBy: v.approvedBy ? (who.get(v.approvedBy) ?? null) : null,
    lines: readLines(v.lines),
  };
}

async function log(db: PrismaLike, actor: Actor, eventType: string, payload: object) {
  await new AuditService(db).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType,
    payload: { ...payload, ...(actor.actorOrgId ? { byDelegation: true } : {}) },
  });
}

/** A plot of the company, in use: a line can be written only on one of these. */
async function activePlot(db: PrismaLike, orgId: string, plotId: string) {
  const plot = await db.fieldPlot.findFirst({
    where: { id: plotId, orgId, archivedAt: null },
    select: { name: true },
  });
  if (!plot) throw new LandError('Appezzamento non trovato o archiviato');
  return plot;
}

export async function addCropLine(
  prisma: PrismaClient,
  actor: Actor,
  campaignValue: string | number,
  input: CropLineInput,
): Promise<{ id: string }> {
  const campaign = campaignOf(campaignValue);
  const data = cleanLine(input);
  return withTransaction(prisma, async (tx) => {
    const plot = await activePlot(tx, actor.orgId, input.plotId);
    const plan = await tx.cropPlan.upsert({
      where: { orgId_campaign: { orgId: actor.orgId, campaign } },
      create: { orgId: actor.orgId, campaign },
      update: {},
      select: { id: true },
    });
    const created = await tx.cropPlanLine.create({
      data: {
        orgId: actor.orgId,
        planId: plan.id,
        plotId: input.plotId,
        ...data,
        createdBy: actor.userId,
      },
      select: { id: true },
    });
    await log(tx, actor, 'CROP_PLAN_LINE_ADDED', {
      campaign,
      name: `${data.crop} su ${plot.name}`,
      area: formatHectares(data.area),
    });
    return created;
  });
}

export async function updateCropLine(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
  input: CropLineInput,
): Promise<{ id: string }> {
  const data = cleanLine(input);
  return withTransaction(prisma, async (tx) => {
    const line = await tx.cropPlanLine.findFirst({
      where: { id, orgId: actor.orgId },
      select: { plotId: true, plan: { select: { campaign: true } } },
    });
    if (!line) throw new NotFoundError('Crop plan line not found');
    const plot = await activePlot(tx, actor.orgId, input.plotId);
    await tx.cropPlanLine.update({ where: { id }, data: { plotId: input.plotId, ...data } });
    await log(tx, actor, 'CROP_PLAN_LINE_UPDATED', {
      campaign: line.plan.campaign,
      name: `${data.crop} su ${plot.name}`,
      area: formatHectares(data.area),
    });
    return { id };
  });
}

/** Takes a line out of the draft; the approved versions keep it as they were. */
export async function removeCropLine(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const line = await tx.cropPlanLine.findFirst({
      where: { id, orgId: actor.orgId },
      select: {
        crop: true,
        plot: { select: { name: true } },
        plan: { select: { campaign: true } },
      },
    });
    if (!line) throw new NotFoundError('Crop plan line not found');
    await tx.cropPlanLine.delete({ where: { id } });
    await log(tx, actor, 'CROP_PLAN_LINE_REMOVED', {
      campaign: line.plan.campaign,
      name: `${line.crop} su ${line.plot.name}`,
    });
    return { id };
  });
}

/** Copies the draft into the next version, which is never changed again. */
export async function approveCropPlan(
  prisma: PrismaClient,
  actor: Actor,
  campaignValue: string | number,
): Promise<{ id: string; version: number }> {
  const campaign = campaignOf(campaignValue);
  return withTransaction(prisma, async (tx) => {
    const plan = await tx.cropPlan.findUnique({
      where: { orgId_campaign: { orgId: actor.orgId, campaign } },
      include: {
        lines: { include: { plot: { select: { name: true } } }, orderBy: { createdAt: 'asc' } },
        versions: { orderBy: { version: 'desc' }, take: 1, select: { version: true, lines: true } },
      },
    });
    const lines = (plan?.lines ?? []).map(lineView);
    if (!plan || lines.length === 0) {
      throw new LandError('La bozza è vuota: aggiungi almeno una coltura', 409, 'PLAN_EMPTY');
    }
    const latest = plan.versions[0];
    if (latest && fingerprint(readLines(latest.lines)) === fingerprint(lines)) {
      throw new LandError(
        `Nessuna modifica dalla versione ${latest.version}`,
        409,
        'PLAN_UNCHANGED',
      );
    }
    const version = (latest?.version ?? 0) + 1;
    const created = await tx.cropPlanVersion.create({
      data: {
        orgId: actor.orgId,
        planId: plan.id,
        version,
        lines,
        approvedBy: actor.userId,
      },
      select: { id: true },
    });
    await log(tx, actor, 'CROP_PLAN_APPROVED', { campaign, version, rows: lines.length });
    return { id: created.id, version };
  });
}
