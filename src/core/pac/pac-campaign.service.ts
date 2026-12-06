import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { parseIsoDate, toIsoDate } from '../compliance/compliance.dates.js';
import { readLines } from '../land/crop-plan.js';
import { parcelLabel } from '../land/land-label.js';
import { documentWhere, type DocumentReach } from '../land/land-tenure.js';
import { MAX_AREA_M2 } from '../land/land-units.js';
import { today } from '../land/land.service.js';
import { personLabel } from '../sector/sector-records.service.js';

import { criticalBlockers, describeBlockers } from './pac-blockers.js';
import { appliesTo, companyInterventionsWhere, PacError } from './pac-interventions.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { PacCampaignState, PacRequestStatus, Prisma, PrismaClient } from '@prisma/client';

/**
 * Fase 5A (PAC-01, PAC-03): the CAP campaign of a company, one for each year.
 *
 * - The campaign says which paying agency, which interventions are asked (or evaluated, or left
 *   out) and on which surfaces of the plots, with the crop of each.
 * - Its state follows the work: bozza → raccolta dati → verifica → pronta → consegnata →
 *   da integrare → chiusa. Going back, «da integrare» and closing a draft need a reason; «consegnata»
 *   needs the proof of the delivery, a document of the archive or (Fase 5E-1) the receipt of a
 *   delivery package. Every change of state is kept,
 *   never changed (a trigger and the privileges of the application role in the database too).
 * - The data change only while the campaign is being prepared (bozza, raccolta, verifica, da
 *   integrare): a ready or delivered campaign goes back to «verifica» first.
 * - What may be wrong is shown «da verificare» and never blocks: whether the company is entitled
 *   to an intervention is for the rules of Fase 5B.
 */

export const PAC_STATES: readonly PacCampaignState[] = [
  'DRAFT',
  'COLLECTING',
  'CHECKING',
  'READY',
  'DELIVERED',
  'TO_INTEGRATE',
  'CLOSED',
];

export const PAC_STATE_LABELS: Record<PacCampaignState, string> = {
  DRAFT: 'Bozza',
  COLLECTING: 'Raccolta dati',
  CHECKING: 'In verifica',
  READY: 'Pronta per la consegna',
  DELIVERED: 'Consegnata',
  TO_INTEGRATE: 'Da integrare',
  CLOSED: 'Chiusa',
};

export const PAC_REQUEST_STATUSES: readonly PacRequestStatus[] = [
  'REQUESTED',
  'EVALUATING',
  'EXCLUDED',
];

export const PAC_REQUEST_STATUS_LABELS: Record<PacRequestStatus, string> = {
  REQUESTED: 'Richiesto',
  EVALUATING: 'In valutazione',
  EXCLUDED: 'Escluso',
};

/** Where a campaign may go from each state. */
export const PAC_TRANSITIONS: Record<PacCampaignState, readonly PacCampaignState[]> = {
  DRAFT: ['COLLECTING', 'CLOSED'],
  COLLECTING: ['CHECKING', 'DRAFT'],
  CHECKING: ['READY', 'COLLECTING'],
  READY: ['DELIVERED', 'CHECKING'],
  DELIVERED: ['TO_INTEGRATE', 'CLOSED'],
  TO_INTEGRATE: ['CHECKING', 'DELIVERED'],
  CLOSED: [],
};

const ORDER: Record<PacCampaignState, number> = {
  DRAFT: 0,
  COLLECTING: 1,
  CHECKING: 2,
  READY: 3,
  DELIVERED: 4,
  TO_INTEGRATE: 5,
  CLOSED: 6,
};

/** The states in which the data of a campaign may change. */
export const PAC_EDITABLE: readonly PacCampaignState[] = [
  'DRAFT',
  'COLLECTING',
  'CHECKING',
  'TO_INTEGRATE',
];

/** Whether a move needs a reason: going back, asking an integration, closing a draft. */
export function reasonRequired(from: PacCampaignState, to: PacCampaignState): boolean {
  if (to === 'TO_INTEGRATE') return true;
  if (from === 'DRAFT' && to === 'CLOSED') return true;
  if (from === 'TO_INTEGRATE') return false;
  return ORDER[to] < ORDER[from];
}

const MIN_YEAR = 2000;
const MAX_YEAR = 2100;
const MAX_AGENCY = 120;
const MAX_NOTES = 1000;
const MAX_REASON = 1000;
const MAX_CROP = 120;
const MAX_SURFACES = 200;

export type Actor = { orgId: string; userId: string; actorOrgId?: string };

/** What a person may see next to a campaign. */
export type PacReach = {
  /** The archive documents that may be shown or chosen as the proof of the delivery. */
  documents: DocumentReach;
  /** Whether the CAP practices of the year may be shown. */
  practices: boolean;
};

export type PacCheck =
  | { code: 'NO_PAYING_AGENCY' }
  | { code: 'INTERVENTION_UNVERIFIED'; interventionId: string; label: string }
  | { code: 'INTERVENTION_OUT_OF_YEAR'; interventionId: string; label: string }
  | {
      code: 'SURFACE_OVER_PLOT';
      interventionId: string;
      label: string;
      plotId: string;
      plotName: string;
      area: number;
      plotArea: number;
    }
  | { code: 'PLOT_ARCHIVED'; plotId: string; plotName: string }
  | { code: 'PLOT_WITHOUT_TENURE'; plotId: string; plotName: string; parcels: string[] }
  /** Fase 5C: items of the checklist that apply and are not done yet. */
  | { code: 'CHECKLIST_OPEN'; count: number }
  /** Fase 5C: items of the checklist still to be checked by a person. */
  | { code: 'CHECKLIST_TO_VERIFY'; count: number }
  /** Fase 5D-2A: non-conformities not resolved nor closed (never blocking). */
  | { code: 'NONCONFORMITY_OPEN'; count: number }
  /** Fase 5D-2A: corrective actions not done after their date. */
  | { code: 'ACTION_LATE'; count: number }
  /** Fase 5E-2: requests on the campaign still waiting for the company (never blocking). */
  | { code: 'REQUEST_OPEN'; count: number }
  /** Fase 5F-2A: anomaly cases not closed, and those past their deadline (never blocking). */
  | { code: 'ANOMALY_OPEN'; count: number; overdue: number };

export type CampaignSummary = {
  id: string;
  year: number;
  state: PacCampaignState;
  stateLabel: string;
  payingAgency: string | null;
  interventions: number;
  /** Square metres asked, on all the interventions not excluded. */
  area: number;
  deliveredAt: Date | null;
};

export type SurfaceView = {
  id: string;
  plotId: string;
  plotName: string;
  crop: string | null;
  area: number;
};

export type CampaignInterventionView = {
  id: string;
  interventionId: string | null;
  code: string;
  name: string;
  status: PacRequestStatus;
  statusLabel: string;
  notes: string | null;
  /** The entry of the catalog was checked by the platform. */
  verified: boolean;
  own: boolean;
  area: number;
  surfaces: SurfaceView[];
};

export type CampaignEventView = {
  id: string;
  fromState: PacCampaignState | null;
  toState: PacCampaignState;
  reason: string | null;
  documentId: string | null;
  /** Fase 5E-1: the package whose receipt proved the delivery. */
  packageId: string | null;
  changedBy: string | null;
  byDelegation: boolean;
  createdAt: Date;
};

export type CampaignView = CampaignSummary & {
  notes: string | null;
  editable: boolean;
  /** The states it may go to now, with whether a reason or a document is needed. */
  next: Array<{ state: PacCampaignState; label: string; reason: boolean; document: boolean }>;
  delivery: { id: string; title: string } | null;
  /** Fase 5E-1: the delivery package whose receipt proves the delivery. */
  deliveryPackage: { id: string; recipientName: string; receivedAt: Date | null } | null;
  /** The interventions of the campaign, with their surfaces. */
  lines: CampaignInterventionView[];
  checks: PacCheck[];
  events: CampaignEventView[];
  /** The CAP practices of the same year; null when the person may not see them. */
  practices: Array<{ id: string; name: string; status: string }> | null;
};

// --- values --------------------------------------------------------------------------------------

function line(value: string | null | undefined, label: string, max: number): string | null {
  const clean = (value ?? '').trim().replace(/\s+/g, ' ');
  if (clean.length > max) throw new PacError(`${label}: al massimo ${max} caratteri`);
  return clean || null;
}

function notesOf(value: string | null | undefined, label = 'Note', max = MAX_NOTES) {
  const clean = (value ?? '').trim();
  if (clean.length > max) throw new PacError(`${label}: al massimo ${max} caratteri`);
  return clean || null;
}

export function campaignYearOf(value: string | number): number {
  const y = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(y) || y < MIN_YEAR || y > MAX_YEAR) {
    throw new PacError('Campagna non valida: un anno, per esempio 2027');
  }
  return y;
}

function areaOf(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > MAX_AREA_M2) {
    throw new PacError('Superficie: un numero intero di m² maggiore di zero');
  }
  return value;
}

async function log(db: PrismaLike, actor: Actor, eventType: string, payload: object) {
  await new AuditService(db).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType,
    payload: { ...payload, ...(actor.actorOrgId ? { byDelegation: true } : {}) },
  });
}

async function campaignRow(db: PrismaLike, orgId: string, id: string) {
  const row = await db.pacCampaign.findFirst({ where: { id, orgId } });
  if (!row) throw new NotFoundError('Campaign not found');
  return row;
}

function requireEditable(state: PacCampaignState) {
  if (!PAC_EDITABLE.includes(state)) {
    throw new PacError(
      `La campagna è «${PAC_STATE_LABELS[state]}»: per cambiarla riportala in verifica`,
      409,
      'PAC_LOCKED',
    );
  }
}

/** A line of a campaign, with the campaign itself, editable. */
async function editableIntervention(db: PrismaLike, orgId: string, id: string) {
  const row = await db.pacCampaignIntervention.findFirst({
    where: { id, orgId },
    include: { campaign: { select: { id: true, state: true, year: true } } },
  });
  if (!row) throw new NotFoundError('Campaign intervention not found');
  requireEditable(row.campaign.state);
  return row;
}

// --- reading -------------------------------------------------------------------------------------

type InterventionRow = Prisma.PacCampaignInterventionGetPayload<{
  include: {
    surfaces: true;
    intervention: {
      select: { orgId: true; verification: true; fromYear: true; toYear: true; archivedAt: true };
    };
  };
}>;

const counted = (i: { status: PacRequestStatus }) => i.status !== 'EXCLUDED';
const areaOfLine = (i: { surfaces: Array<{ area: number }> }) =>
  i.surfaces.reduce((n, s) => n + s.area, 0);

export async function listCampaigns(db: PrismaLike, orgId: string): Promise<CampaignSummary[]> {
  const rows = await db.pacCampaign.findMany({
    where: { orgId },
    orderBy: { year: 'desc' },
    include: { interventions: { select: { status: true, surfaces: { select: { area: true } } } } },
  });
  return rows.map((c) => ({
    id: c.id,
    year: c.year,
    state: c.state,
    stateLabel: PAC_STATE_LABELS[c.state],
    payingAgency: c.payingAgency,
    interventions: c.interventions.filter(counted).length,
    area: c.interventions.filter(counted).reduce((n, i) => n + areaOfLine(i), 0),
    deliveredAt: c.deliveredAt,
  }));
}

function interventionView(row: InterventionRow): CampaignInterventionView {
  return {
    id: row.id,
    interventionId: row.interventionId,
    code: row.code,
    name: row.name,
    status: row.status,
    statusLabel: PAC_REQUEST_STATUS_LABELS[row.status],
    notes: row.notes,
    verified: row.intervention?.verification === 'VERIFIED',
    own: row.intervention ? row.intervention.orgId !== null : false,
    area: areaOfLine(row),
    surfaces: [...row.surfaces]
      .sort(
        (a, b) =>
          a.plotName.localeCompare(b.plotName, 'it') ||
          a.createdAt.getTime() - b.createdAt.getTime(),
      )
      .map((s) => ({
        id: s.id,
        plotId: s.plotId,
        plotName: s.plotName,
        crop: s.crop,
        area: s.area,
      })),
  };
}

/** What may be wrong in a campaign; never blocking. */
async function campaignChecks(
  db: PrismaLike,
  orgId: string,
  campaign: { year: number; payingAgency: string | null },
  rows: InterventionRow[],
): Promise<PacCheck[]> {
  const checks: PacCheck[] = [];
  if (!campaign.payingAgency) checks.push({ code: 'NO_PAYING_AGENCY' });

  for (const r of rows) {
    const label = `${r.code} ${r.name}`;
    if (!r.intervention || r.intervention.verification !== 'VERIFIED') {
      checks.push({ code: 'INTERVENTION_UNVERIFIED', interventionId: r.id, label });
    }
    if (r.intervention && !appliesTo(r.intervention, campaign.year)) {
      checks.push({ code: 'INTERVENTION_OUT_OF_YEAR', interventionId: r.id, label });
    }
  }

  const plotIds = [...new Set(rows.flatMap((r) => r.surfaces.map((s) => s.plotId)))];
  if (plotIds.length === 0) return checks;

  const day = today();
  const first = parseIsoDate(`${campaign.year}-01-01`)!;
  const last = parseIsoDate(`${campaign.year}-12-31`)!;
  const plots = await db.fieldPlot.findMany({
    where: { orgId, id: { in: plotIds } },
    select: {
      id: true,
      name: true,
      archivedAt: true,
      links: {
        // Every link that touched the year: for the area, only the ones in force today count.
        where: { validFrom: { lte: last }, OR: [{ validTo: null }, { validTo: { gt: first } }] },
        select: {
          area: true,
          validFrom: true,
          validTo: true,
          parcel: {
            select: {
              municipality: true,
              sheet: true,
              number: true,
              sub: true,
              tenures: {
                where: {
                  archivedAt: null,
                  validFrom: { lte: last },
                  OR: [{ validTo: null }, { validTo: { gte: first } }],
                },
                select: { id: true },
              },
            },
          },
        },
      },
    },
  });
  const byId = new Map(plots.map((p) => [p.id, p]));
  const areaToday = (p: (typeof plots)[number]) =>
    p.links
      .filter((l) => l.validFrom <= day && (!l.validTo || l.validTo > day))
      .reduce((n, l) => n + l.area, 0);

  for (const r of rows) {
    if (!counted(r)) continue;
    const perPlot = new Map<string, number>();
    for (const s of r.surfaces) perPlot.set(s.plotId, (perPlot.get(s.plotId) ?? 0) + s.area);
    for (const [plotId, area] of perPlot) {
      const p = byId.get(plotId);
      if (!p || p.archivedAt) continue;
      const plotArea = areaToday(p);
      if (area > plotArea) {
        checks.push({
          code: 'SURFACE_OVER_PLOT',
          interventionId: r.id,
          label: `${r.code} ${r.name}`,
          plotId,
          plotName: p.name,
          area,
          plotArea,
        });
      }
    }
  }
  for (const p of plots) {
    if (p.archivedAt) {
      checks.push({ code: 'PLOT_ARCHIVED', plotId: p.id, plotName: p.name });
      continue;
    }
    const missing = [
      ...new Set(
        p.links.filter((l) => l.parcel.tenures.length === 0).map((l) => parcelLabel(l.parcel)),
      ),
    ];
    if (missing.length > 0) {
      checks.push({
        code: 'PLOT_WITHOUT_TENURE',
        plotId: p.id,
        plotName: p.name,
        parcels: missing,
      });
    }
  }
  return checks;
}

/**
 * Fase 5C: what the rules of the CAP read of a campaign: its year and state, the codes and the
 * area of the interventions not excluded, and whether a plot of its surfaces has no conduct title
 * in the year (null when it has no surfaces).
 */
export async function campaignRuleData(
  db: PrismaLike,
  orgId: string,
  id: string,
): Promise<{
  year: number;
  state: PacCampaignState;
  codes: string[];
  area: number;
  tenureMissing: boolean | null;
}> {
  const c = await db.pacCampaign.findFirst({
    where: { id, orgId },
    include: {
      interventions: {
        include: {
          surfaces: true,
          intervention: {
            select: {
              orgId: true,
              verification: true,
              fromYear: true,
              toYear: true,
              archivedAt: true,
            },
          },
        },
      },
    },
  });
  if (!c) throw new NotFoundError('Campaign not found');
  const lines = c.interventions.filter(counted);
  const hasSurfaces = lines.some((l) => l.surfaces.length > 0);
  const checks = hasSurfaces ? await campaignChecks(db, orgId, c, lines) : [];
  return {
    year: c.year,
    state: c.state,
    codes: [...new Set(lines.map((l) => l.code.trim().toUpperCase()))],
    area: lines.reduce((n, l) => n + areaOfLine(l), 0),
    tenureMissing: hasSurfaces ? checks.some((ch) => ch.code === 'PLOT_WITHOUT_TENURE') : null,
  };
}

/** The CAP practices of a year, not cancelled: the link is by the year, read when shown. */
async function practicesOf(db: PrismaLike, orgId: string, year: number) {
  const rows = await db.practice.findMany({
    where: {
      tenantId: orgId,
      cancelledAt: null,
      AND: [
        { payload: { path: ['fields', 'campaignYear'], equals: year } },
        {
          OR: [
            { payload: { path: ['type'], equals: 'agri_cap_practice' } },
            {
              AND: [
                { payload: { path: ['type'], equals: 'agri_practice' } },
                { payload: { path: ['fields', 'procedure'], equals: 'pac' } },
              ],
            },
          ],
        },
      ],
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true, status: true, payload: true },
    take: 50,
  });
  return rows.map((p) => {
    const payload = p.payload as { name?: unknown } | null;
    return {
      id: p.id,
      name: typeof payload?.name === 'string' ? payload.name : 'Pratica',
      status: p.status,
    };
  });
}

export async function getCampaign(
  db: PrismaLike,
  orgId: string,
  id: string,
  reach: PacReach,
): Promise<CampaignView> {
  const c = await db.pacCampaign.findFirst({
    where: { id, orgId },
    include: {
      interventions: {
        orderBy: [{ code: 'asc' }, { createdAt: 'asc' }],
        include: {
          surfaces: true,
          intervention: {
            select: {
              orgId: true,
              verification: true,
              fromYear: true,
              toYear: true,
              archivedAt: true,
            },
          },
        },
      },
      events: { orderBy: { createdAt: 'desc' } },
      deliveryDocument: { select: { id: true, title: true, visibility: true, archivedAt: true } },
      deliveryPackage: { select: { id: true, recipientName: true, receivedAt: true } },
    },
  });
  if (!c) throw new NotFoundError('Campaign not found');

  const [checks, practices, people, checklist, findings, lateActions, requests, anomalies] =
    await Promise.all([
      campaignChecks(db, orgId, c, c.interventions),
      reach.practices ? practicesOf(db, orgId, c.year) : Promise.resolve(null),
      (async () => {
        const ids = [...new Set(c.events.map((e) => e.changedBy).filter((x): x is string => !!x))];
        const users = ids.length
          ? await db.user.findMany({
              where: { id: { in: ids } },
              select: { id: true, email: true },
            })
          : [];
        return new Map(users.map((u) => [u.id, personLabel(u)]));
      })(),
      db.pacChecklistItem.findMany({
        where: { campaignId: c.id, orgId, removedAt: null },
        select: { outcome: true, decision: true, status: true },
      }),
      db.pacNonconformity.count({
        where: { campaignId: c.id, orgId, state: { in: ['OPEN', 'IN_PROGRESS'] } },
      }),
      db.pacCorrectiveAction.count({
        where: {
          orgId,
          status: 'TO_DO',
          dueDate: { lt: today() },
          nonconformity: { campaignId: c.id, state: { in: ['OPEN', 'IN_PROGRESS'] } },
        },
      }),
      db.pacCampaignRequest.count({ where: { campaignId: c.id, orgId, state: 'OPEN' } }),
      db.pacAnomalyCase.findMany({
        where: { campaignId: c.id, orgId, state: { not: 'CLOSED' } },
        select: { dueDate: true },
      }),
    ]);
  // Fase 5C: what the checklist still asks, never blocking.
  const effective = checklist.map((i) => ({ ...i, outcome: i.decision ?? i.outcome }));
  const open = effective.filter((i) => i.outcome === 'APPLIES' && i.status === 'TO_DO').length;
  const toVerify = effective.filter(
    (i) => i.outcome === 'TO_VERIFY' && i.status === 'TO_DO',
  ).length;
  if (open > 0) checks.push({ code: 'CHECKLIST_OPEN', count: open });
  if (toVerify > 0) checks.push({ code: 'CHECKLIST_TO_VERIFY', count: toVerify });
  // Fase 5D-2A: what is not in order yet, never blocking.
  if (findings > 0) checks.push({ code: 'NONCONFORMITY_OPEN', count: findings });
  if (lateActions > 0) checks.push({ code: 'ACTION_LATE', count: lateActions });
  // Fase 5E-2: what was asked and not answered yet.
  if (requests > 0) checks.push({ code: 'REQUEST_OPEN', count: requests });
  // Fase 5F-2A: anomalies still open; the ones past the deadline a person wrote stand out.
  if (anomalies.length > 0) {
    const day = today();
    checks.push({
      code: 'ANOMALY_OPEN',
      count: anomalies.length,
      overdue: anomalies.filter((a) => a.dueDate !== null && a.dueDate < day).length,
    });
  }

  // The proof of the delivery is shown only to who may see that document in the archive.
  const doc = c.deliveryDocument;
  const seen =
    reach.documents === 'all' ||
    (reach.documents === 'organization' && doc?.visibility === 'ORGANIZATION');
  const delivery = doc && seen ? { id: doc.id, title: doc.title } : null;

  const lines = c.interventions.map(interventionView);
  return {
    id: c.id,
    year: c.year,
    state: c.state,
    stateLabel: PAC_STATE_LABELS[c.state],
    payingAgency: c.payingAgency,
    interventions: lines.filter(counted).length,
    area: lines.filter(counted).reduce((n, i) => n + i.area, 0),
    deliveredAt: c.deliveredAt,
    notes: c.notes,
    editable: PAC_EDITABLE.includes(c.state),
    next: PAC_TRANSITIONS[c.state].map((s) => ({
      state: s,
      label: PAC_STATE_LABELS[s],
      reason: reasonRequired(c.state, s),
      document: s === 'DELIVERED',
    })),
    delivery,
    deliveryPackage: c.deliveryPackage,
    lines,
    checks,
    events: c.events.map((e) => ({
      id: e.id,
      fromState: e.fromState,
      toState: e.toState,
      reason: e.reason,
      documentId: e.documentId,
      packageId: e.packageId,
      changedBy: e.changedBy ? (people.get(e.changedBy) ?? null) : null,
      byDelegation: e.byDelegation,
      createdAt: e.createdAt,
    })),
    practices,
  };
}

// --- changes -------------------------------------------------------------------------------------

export type CampaignInput = {
  payingAgency?: string | null;
  notes?: string | null;
};

export async function createCampaign(
  prisma: PrismaClient,
  actor: Actor,
  input: CampaignInput & { year: number },
): Promise<{ id: string; year: number }> {
  const year = campaignYearOf(input.year);
  const payingAgency = line(input.payingAgency, 'Organismo pagatore', MAX_AGENCY);
  const notes = notesOf(input.notes);
  return withTransaction(prisma, async (tx) => {
    const exists = await tx.pacCampaign.findFirst({
      where: { orgId: actor.orgId, year },
      select: { id: true },
    });
    if (exists) throw new PacError(`La campagna ${year} esiste già`, 409, 'PAC_EXISTS');
    const row = await tx.pacCampaign.create({
      data: { orgId: actor.orgId, year, payingAgency, notes, createdBy: actor.userId },
    });
    await tx.pacCampaignEvent.create({
      data: {
        orgId: actor.orgId,
        campaignId: row.id,
        fromState: null,
        toState: 'DRAFT',
        changedBy: actor.userId,
        byDelegation: Boolean(actor.actorOrgId),
      },
    });
    await log(tx, actor, 'PAC_CAMPAIGN_CREATED', { campaignId: row.id, year });
    return { id: row.id, year };
  });
}

export async function updateCampaign(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
  input: CampaignInput,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const before = await campaignRow(tx, actor.orgId, id);
    requireEditable(before.state);
    const data: Prisma.PacCampaignUpdateInput = {};
    if (input.payingAgency !== undefined) {
      data.payingAgency = line(input.payingAgency, 'Organismo pagatore', MAX_AGENCY);
    }
    if (input.notes !== undefined) data.notes = notesOf(input.notes);
    await tx.pacCampaign.update({ where: { id }, data });
    await log(tx, actor, 'PAC_CAMPAIGN_UPDATED', { campaignId: id, year: before.year });
    return { id };
  });
}

export async function changeState(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
  input: {
    to: PacCampaignState;
    reason?: string | null;
    documentId?: string | null;
    /** Fase 5E-1: or a delivery package of the campaign, received. */
    packageId?: string | null;
  },
  reach: PacReach,
): Promise<{ id: string; state: PacCampaignState }> {
  if (!PAC_STATES.includes(input.to)) throw new PacError('Stato non valido');
  const reason = notesOf(input.reason, 'Motivo', MAX_REASON);
  return withTransaction(prisma, async (tx) => {
    const before = await campaignRow(tx, actor.orgId, id);
    if (!PAC_TRANSITIONS[before.state].includes(input.to)) {
      throw new PacError(
        `Da «${PAC_STATE_LABELS[before.state]}» non si passa a «${PAC_STATE_LABELS[input.to]}»`,
        409,
        'PAC_TRANSITION',
      );
    }
    if (reasonRequired(before.state, input.to) && !reason) {
      throw new PacError('Scrivi il motivo del cambio di stato');
    }
    // Fase 5D-1: not «pronta», nor delivered, while a critical evidence is missing.
    if (input.to === 'READY' || input.to === 'DELIVERED') {
      const blockers = await criticalBlockers(tx, actor.orgId, id);
      if (blockers.length > 0) {
        throw new PacError(describeBlockers(blockers), 409, 'PAC_CRITICAL_EVIDENCE');
      }
    }
    let documentId: string | null = null;
    let packageId: string | null = null;
    const data: Prisma.PacCampaignUpdateInput = { state: input.to };
    if (input.to === 'DELIVERED' && input.packageId) {
      // Fase 5E-1: the receipt of a package delivered through SinfonIA.
      const received = await tx.pacPackage.findFirst({
        where: { id: input.packageId, orgId: actor.orgId, campaignId: id, state: 'RECEIVED' },
        select: { id: true, receivedAt: true },
      });
      if (!received) throw new PacError('Pacchetto ricevuto non trovato in questa campagna');
      packageId = received.id;
      data.deliveryPackage = { connect: { id: received.id } };
      data.deliveryDocument = { disconnect: true };
      data.deliveredAt = received.receivedAt ?? new Date();
    } else if (input.to === 'DELIVERED') {
      if (!input.documentId) {
        throw new PacError(
          'Per segnare la consegna scegli la ricevuta nell’archivio, o un pacchetto ricevuto',
        );
      }
      const where = documentWhere(reach.documents);
      const doc = where
        ? await tx.companyDocument.findFirst({
            where: { ...where, id: input.documentId, orgId: actor.orgId, archivedAt: null },
            select: { id: true },
          })
        : null;
      if (!doc) throw new PacError('Documento non trovato nell’archivio');
      documentId = doc.id;
      data.deliveryDocument = { connect: { id: doc.id } };
      data.deliveryPackage = { disconnect: true };
      data.deliveredAt = new Date();
    }
    await tx.pacCampaign.update({ where: { id }, data });
    await tx.pacCampaignEvent.create({
      data: {
        orgId: actor.orgId,
        campaignId: id,
        fromState: before.state,
        toState: input.to,
        reason,
        documentId,
        packageId,
        changedBy: actor.userId,
        byDelegation: Boolean(actor.actorOrgId),
      },
    });
    await log(tx, actor, 'PAC_CAMPAIGN_STATE_CHANGED', {
      campaignId: id,
      year: before.year,
      from: before.state,
      to: input.to,
      ...(documentId ? { documentId } : {}),
      ...(packageId ? { packageId } : {}),
    });
    return { id, state: input.to };
  });
}

export async function addIntervention(
  prisma: PrismaClient,
  actor: Actor,
  campaignId: string,
  input: { interventionId: string; status?: PacRequestStatus; notes?: string | null },
): Promise<{ id: string }> {
  if (input.status && !PAC_REQUEST_STATUSES.includes(input.status)) {
    throw new PacError('Stato della richiesta non valido');
  }
  const notes = notesOf(input.notes);
  return withTransaction(prisma, async (tx) => {
    const campaign = await campaignRow(tx, actor.orgId, campaignId);
    requireEditable(campaign.state);
    const intervention = await tx.pacIntervention.findFirst({
      where: { AND: [companyInterventionsWhere(actor.orgId), { id: input.interventionId }] },
    });
    if (!intervention) throw new PacError('Intervento non trovato nel catalogo');
    const twice = await tx.pacCampaignIntervention.findFirst({
      where: { campaignId, interventionId: intervention.id },
      select: { id: true },
    });
    if (twice) {
      throw new PacError('L’intervento è già nella campagna', 409, 'PAC_DUPLICATE');
    }
    const row = await tx.pacCampaignIntervention.create({
      data: {
        orgId: actor.orgId,
        campaignId,
        interventionId: intervention.id,
        code: intervention.code,
        name: intervention.name,
        status: input.status ?? 'EVALUATING',
        notes,
        createdBy: actor.userId,
      },
    });
    await log(tx, actor, 'PAC_CAMPAIGN_INTERVENTION_ADDED', {
      campaignId,
      year: campaign.year,
      campaignInterventionId: row.id,
      code: row.code,
    });
    return { id: row.id };
  });
}

export async function updateIntervention(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
  input: { status?: PacRequestStatus; notes?: string | null },
): Promise<{ id: string }> {
  if (input.status && !PAC_REQUEST_STATUSES.includes(input.status)) {
    throw new PacError('Stato della richiesta non valido');
  }
  return withTransaction(prisma, async (tx) => {
    const before = await editableIntervention(tx, actor.orgId, id);
    const data: Prisma.PacCampaignInterventionUpdateInput = {};
    if (input.status) data.status = input.status;
    if (input.notes !== undefined) data.notes = notesOf(input.notes);
    await tx.pacCampaignIntervention.update({ where: { id }, data });
    await log(tx, actor, 'PAC_CAMPAIGN_INTERVENTION_UPDATED', {
      campaignId: before.campaignId,
      campaignInterventionId: id,
      ...(input.status ? { from: before.status, to: input.status } : {}),
    });
    return { id };
  });
}

export async function removeIntervention(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const before = await editableIntervention(tx, actor.orgId, id);
    await tx.pacCampaignIntervention.delete({ where: { id } });
    await log(tx, actor, 'PAC_CAMPAIGN_INTERVENTION_REMOVED', {
      campaignId: before.campaignId,
      campaignInterventionId: id,
      code: before.code,
    });
    return { id };
  });
}

export type SurfaceInput = { plotId: string; crop?: string | null; area: number };

/** Surfaces of the plots for an intervention: a plot of the company, in use. */
export async function addSurfaces(
  prisma: PrismaClient,
  actor: Actor,
  campaignInterventionId: string,
  items: readonly SurfaceInput[],
): Promise<{ added: number }> {
  if (items.length === 0) throw new PacError('Scegli almeno un appezzamento');
  if (items.length > MAX_SURFACES) {
    throw new PacError(`Al massimo ${MAX_SURFACES} superfici per volta`);
  }
  const clean = items.map((i) => ({
    plotId: i.plotId,
    crop: line(i.crop, 'Coltura', MAX_CROP),
    area: areaOf(i.area),
  }));
  return withTransaction(prisma, async (tx) => {
    const before = await editableIntervention(tx, actor.orgId, campaignInterventionId);
    const ids = [...new Set(clean.map((i) => i.plotId))];
    const plots = await tx.fieldPlot.findMany({
      where: { orgId: actor.orgId, id: { in: ids }, archivedAt: null },
      select: { id: true, name: true },
    });
    const names = new Map(plots.map((p) => [p.id, p.name]));
    if (names.size !== ids.length) throw new PacError('Appezzamento non trovato o archiviato');
    await tx.pacCampaignSurface.createMany({
      data: clean.map((i) => ({
        orgId: actor.orgId,
        campaignInterventionId,
        plotId: i.plotId,
        plotName: names.get(i.plotId)!,
        crop: i.crop,
        area: i.area,
        createdBy: actor.userId,
      })),
    });
    await log(tx, actor, 'PAC_CAMPAIGN_SURFACES_ADDED', {
      campaignId: before.campaignId,
      campaignInterventionId,
      count: clean.length,
      area: clean.reduce((n, i) => n + i.area, 0),
    });
    return { added: clean.length };
  });
}

export async function removeSurface(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const row = await tx.pacCampaignSurface.findFirst({
      where: { id, orgId: actor.orgId },
      select: { id: true, campaignInterventionId: true, plotId: true, area: true },
    });
    if (!row) throw new NotFoundError('Surface not found');
    const parent = await editableIntervention(tx, actor.orgId, row.campaignInterventionId);
    await tx.pacCampaignSurface.delete({ where: { id } });
    await log(tx, actor, 'PAC_CAMPAIGN_SURFACE_REMOVED', {
      campaignId: parent.campaignId,
      campaignInterventionId: row.campaignInterventionId,
      plotId: row.plotId,
      area: row.area,
    });
    return { id };
  });
}

export type CropPlanProposal = {
  /** The approved version of the crop plan they come from; null when none is approved. */
  version: number | null;
  approvedAt: string | null;
  lines: Array<{ plotId: string; plotName: string; crop: string; area: number }>;
};

/** The surfaces the approved crop plan of the year proposes; plots in use only. */
export async function cropPlanProposals(
  db: PrismaLike,
  orgId: string,
  campaignId: string,
): Promise<CropPlanProposal> {
  const campaign = await campaignRow(db, orgId, campaignId);
  const version = await db.cropPlanVersion.findFirst({
    where: { orgId, plan: { orgId, campaign: campaign.year } },
    orderBy: { version: 'desc' },
  });
  if (!version) return { version: null, approvedAt: null, lines: [] };
  const lines = readLines(version.lines);
  const plots = await db.fieldPlot.findMany({
    where: { orgId, archivedAt: null, id: { in: [...new Set(lines.map((l) => l.plotId))] } },
    select: { id: true, name: true },
  });
  const names = new Map(plots.map((p) => [p.id, p.name]));
  return {
    version: version.version,
    approvedAt: toIsoDate(version.createdAt),
    lines: lines
      .filter((l) => names.has(l.plotId) && l.area > 0)
      .map((l) => ({
        plotId: l.plotId,
        plotName: names.get(l.plotId)!,
        crop: l.crop,
        area: l.area,
      })),
  };
}
