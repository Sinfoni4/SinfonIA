import { todayInRome } from '../compliance/compliance.dates.js';
import { auditDelegatedUse, type DelegatedAccess } from '../delegation/delegation.service.js';

import { PAC_ANOMALY_KIND_LABELS } from './pac-anomaly.service.js';
import { usableAccesses } from './pac-assisted.service.js';
import { criticalBlockers } from './pac-blockers.js';
import { listCampaigns, PAC_STATE_LABELS } from './pac-campaign.service.js';
import { requirePac } from './pac-interventions.js';
import { PAC_PACKAGE_STATE_LABELS } from './pac-package.service.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type {
  DeadlineCertainty,
  PacAnomalyKind,
  PacCampaignState,
  PacPackageState,
} from '@prisma/client';

/**
 * Fase 6C-1 (PAC-10): the dashboard of the work on the assisted companies, for the person asking.
 * Only the companies whose delegation the person can use now, as on «Aziende assistite»: there is
 * no data of any other company, so no threshold is needed. For the delegations that cover the CAP
 * campaigns: the campaign of the year, the requests waiting for an answer, the packages to approve
 * or to download, the open anomaly cases and the CAP deadlines of the next 30 days or overdue.
 * Reading it is a use of each delegation, recorded once a day per person and company.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const HORIZON_DAYS = 30;
const QUEUE_MAX = 50;
const MESSAGE_MAX = 120;
const ITALIAN_YEAR = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric' });

export type DashboardDeadline = {
  orgId: string;
  company: string;
  grantId: string;
  title: string;
  dueDate: string;
  overdue: boolean;
  certainty: DeadlineCertainty;
};

export type DashboardCompany = {
  grantId: string;
  orgId: string;
  name: string;
  validUntil: Date;
  pac: boolean;
  /** The delegation covers the campaigns but the company has not turned them on. */
  pacOff: boolean;
  campaign: {
    id: string;
    year: number;
    state: PacCampaignState;
    stateLabel: string;
    blockers: number;
  } | null;
  requests: { waiting: number; oldestWaitingDays: number | null };
  packages: { toApprove: number; toDownload: number };
  anomalies: { open: number; overdue: number };
  nextDeadline: DashboardDeadline | null;
  /** Fase 6C-2: the delegation allows exporting, so the company can be in the CSV. */
  canExport: boolean;
};

export type DashboardRequest = {
  id: string;
  orgId: string;
  company: string;
  grantId: string;
  campaignId: string;
  year: number;
  message: string;
  createdAt: Date;
  ageDays: number;
  dueDate: string | null;
  overdue: boolean;
};

export type DashboardPackage = {
  id: string;
  orgId: string;
  company: string;
  grantId: string;
  campaignId: string;
  year: number;
  state: PacPackageState;
  stateLabel: string;
  createdAt: Date;
};

export type DashboardCase = {
  id: string;
  orgId: string;
  company: string;
  grantId: string;
  campaignId: string;
  year: number;
  kind: PacAnomalyKind;
  kindLabel: string;
  source: string;
  dueDate: string | null;
  overdue: boolean;
};

export type WorkDashboard = {
  summary: {
    companies: number;
    withPac: number;
    campaigns: Array<{ state: PacCampaignState; label: string; count: number }>;
    blocked: number;
    requestsWaiting: number;
    packagesToApprove: number;
    packagesToDownload: number;
    anomaliesOpen: number;
    anomaliesOverdue: number;
    deadlinesOverdue: number;
    deadlinesNext: number;
  };
  companies: DashboardCompany[];
  queues: {
    requests: DashboardRequest[];
    packages: DashboardPackage[];
    anomalies: DashboardCase[];
  };
  deadlines: DashboardDeadline[];
  horizonDays: number;
};

const day = (d: Date) => d.toISOString().slice(0, 10);

function addDays(isoDay: string, days: number): string {
  return day(new Date(Date.parse(`${isoDay}T00:00:00Z`) + days * DAY_MS));
}

function shorten(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > MESSAGE_MAX ? `${flat.slice(0, MESSAGE_MAX - 1)}…` : flat;
}

/** A use of the delegation through a summary page, at most once a day per person and delegation. */
export async function recordReading(
  db: PrismaLike,
  access: DelegatedAccess,
  userId: string,
  now: Date,
  action = 'pac.dashboard',
): Promise<void> {
  const recent = await db.auditLog.findFirst({
    where: {
      tenantId: access.grantorOrgId,
      userId,
      eventType: 'DELEGATED_ACCESS',
      createdAt: { gt: new Date(now.getTime() - DAY_MS) },
      AND: [
        { payload: { path: ['action'], equals: action } },
        { payload: { path: ['grantId'], equals: access.grantId } },
      ],
    },
    select: { id: true },
  });
  if (!recent) await auditDelegatedUse(db, access, userId, action);
}

export async function workDashboard(
  db: PrismaLike,
  input: { userId: string; orgId: string },
  now = new Date(),
): Promise<WorkDashboard> {
  const today = todayInRome(now);
  const horizon = addDays(today, HORIZON_DAYS);
  const year = Number(ITALIAN_YEAR.format(now));
  const companies: DashboardCompany[] = [];
  const requests: DashboardRequest[] = [];
  const packages: DashboardPackage[] = [];
  const anomalies: DashboardCase[] = [];
  const deadlines: DashboardDeadline[] = [];

  for (const access of await usableAccesses(db, input, now)) {
    const row: DashboardCompany = {
      grantId: access.grantId,
      orgId: access.grantorOrgId,
      name: access.grantorName,
      validUntil: access.validUntil,
      pac: access.pac,
      pacOff: false,
      campaign: null,
      requests: { waiting: 0, oldestWaitingDays: null },
      packages: { toApprove: 0, toDownload: 0 },
      anomalies: { open: 0, overdue: 0 },
      nextDeadline: null,
      canExport: access.operations.includes('EXPORT'),
    };
    companies.push(row);
    if (!access.pac) continue;
    try {
      await requirePac(db, access.grantorOrgId);
    } catch {
      row.pacOff = true;
      continue;
    }
    const orgId = access.grantorOrgId;
    const where = { grantId: access.grantId, orgId, company: access.grantorName };

    const campaigns = await listCampaigns(db, orgId);
    const years = new Map(campaigns.map((c) => [c.id, c.year]));
    const chosen = campaigns.find((c) => c.year === year) ?? campaigns[0];
    if (chosen) {
      row.campaign = {
        id: chosen.id,
        year: chosen.year,
        state: chosen.state,
        stateLabel: chosen.stateLabel,
        blockers: (await criticalBlockers(db, orgId, chosen.id)).length,
      };
    }

    // Requests that wait for an answer of the company, on any campaign.
    const waiting = await db.pacCampaignRequest.findMany({
      where: { orgId, state: 'OPEN' },
      orderBy: { createdAt: 'asc' },
      select: { id: true, campaignId: true, message: true, createdAt: true, dueDate: true },
    });
    row.requests.waiting = waiting.length;
    if (waiting[0]) {
      row.requests.oldestWaitingDays = Math.floor(
        (now.getTime() - waiting[0].createdAt.getTime()) / DAY_MS,
      );
    }
    for (const r of waiting) {
      const due = r.dueDate ? day(r.dueDate) : null;
      requests.push({
        ...where,
        id: r.id,
        campaignId: r.campaignId,
        year: years.get(r.campaignId) ?? 0,
        message: shorten(r.message),
        createdAt: r.createdAt,
        ageDays: Math.floor((now.getTime() - r.createdAt.getTime()) / DAY_MS),
        dueDate: due,
        overdue: due !== null && due < today,
      });
    }

    // Packages of this delegation: prepared by the delegate and waiting for the company, or
    // approved and waiting to be downloaded. Those of other recipients are never shown.
    const open = await db.pacPackage.findMany({
      where: {
        orgId,
        grantId: access.grantId,
        OR: [{ state: 'APPROVED' }, { state: 'PREPARED', byDelegation: true }],
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, campaignId: true, state: true, createdAt: true },
    });
    for (const p of open) {
      if (p.state === 'PREPARED') row.packages.toApprove += 1;
      else row.packages.toDownload += 1;
      packages.push({
        ...where,
        id: p.id,
        campaignId: p.campaignId,
        year: years.get(p.campaignId) ?? 0,
        state: p.state,
        stateLabel: PAC_PACKAGE_STATE_LABELS[p.state],
        createdAt: p.createdAt,
      });
    }

    // Open anomaly cases: kind, source and deadline only (never the description).
    const cases = await db.pacAnomalyCase.findMany({
      where: { orgId, state: { not: 'CLOSED' } },
      orderBy: [{ dueDate: { sort: 'asc', nulls: 'last' } }, { receivedOn: 'asc' }],
      select: { id: true, campaignId: true, kind: true, source: true, dueDate: true },
    });
    for (const c of cases) {
      const due = c.dueDate ? day(c.dueDate) : null;
      const overdue = due !== null && due < today;
      row.anomalies.open += 1;
      if (overdue) row.anomalies.overdue += 1;
      anomalies.push({
        ...where,
        id: c.id,
        campaignId: c.campaignId,
        year: years.get(c.campaignId) ?? 0,
        kind: c.kind,
        kindLabel: PAC_ANOMALY_KIND_LABELS[c.kind],
        source: c.source,
        dueDate: due,
        overdue,
      });
    }

    // CAP deadlines still open: overdue or due within the horizon.
    const due = await db.complianceDeadline.findMany({
      where: {
        tenantId: orgId,
        category: 'PAC',
        status: 'OPEN',
        dueDate: { lte: new Date(`${horizon}T00:00:00Z`) },
      },
      orderBy: { dueDate: 'asc' },
      select: { title: true, dueDate: true, certainty: true },
    });
    for (const d of due) {
      const dueDate = day(d.dueDate);
      const item: DashboardDeadline = {
        ...where,
        title: d.title,
        dueDate,
        overdue: dueDate < today,
        certainty: d.certainty,
      };
      deadlines.push(item);
      if (!row.nextDeadline) row.nextDeadline = item;
    }

    await recordReading(db, access, input.userId, now);
  }

  const byState = new Map<PacCampaignState, number>();
  for (const c of companies) {
    if (c.campaign) byState.set(c.campaign.state, (byState.get(c.campaign.state) ?? 0) + 1);
  }
  const urgency = (dueDate: string | null, created: Date) =>
    `${dueDate ?? '9999-12-31'}|${created.toISOString()}`;
  requests.sort((a, b) =>
    urgency(a.dueDate, a.createdAt).localeCompare(urgency(b.dueDate, b.createdAt)),
  );
  packages.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  anomalies.sort((a, b) => (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31'));
  deadlines.sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  return {
    summary: {
      companies: companies.length,
      withPac: companies.filter((c) => c.pac && !c.pacOff).length,
      campaigns: (Object.keys(PAC_STATE_LABELS) as PacCampaignState[])
        .filter((s) => byState.has(s))
        .map((s) => ({ state: s, label: PAC_STATE_LABELS[s], count: byState.get(s) ?? 0 })),
      blocked: companies.filter((c) => (c.campaign?.blockers ?? 0) > 0).length,
      requestsWaiting: requests.length,
      packagesToApprove: packages.filter((p) => p.state === 'PREPARED').length,
      packagesToDownload: packages.filter((p) => p.state === 'APPROVED').length,
      anomaliesOpen: anomalies.length,
      anomaliesOverdue: anomalies.filter((a) => a.overdue).length,
      deadlinesOverdue: deadlines.filter((d) => d.overdue).length,
      deadlinesNext: deadlines.filter((d) => !d.overdue).length,
    },
    companies: companies.sort((a, b) => a.name.localeCompare(b.name, 'it')),
    queues: {
      requests: requests.slice(0, QUEUE_MAX),
      packages: packages.slice(0, QUEUE_MAX),
      anomalies: anomalies.slice(0, QUEUE_MAX),
    },
    deadlines: deadlines.slice(0, QUEUE_MAX),
    horizonDays: HORIZON_DAYS,
  };
}
