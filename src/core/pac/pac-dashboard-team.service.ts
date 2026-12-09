import { createHash } from 'node:crypto';

import { todayInRome } from '../compliance/compliance.dates.js';
import { auditDelegatedUse } from '../delegation/delegation.service.js';
import {
  MIN_COMPANIES,
  periodBounds,
  type StatsPeriodKind,
} from '../network/network-stats.service.js';
import { csvCell } from '../notifications/notification-log.service.js';

import { usableAccesses } from './pac-assisted.service.js';
import { recordReading, workDashboard } from './pac-dashboard.service.js';
import { PacError } from './pac-interventions.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { UserRole } from '@prisma/client';

/**
 * Fase 6C-2 (PAC-10, second part) of the dashboard of the work on the assisted companies:
 * - the processing times (median and 90th percentile) on the companies the person can follow,
 *   shown only when at least MIN_COMPANIES companies contribute to them, for fixed periods;
 * - the workloads of the people of the organization, for who manages its people: numbers only,
 *   never the companies;
 * - the CSV of the progress per company, only of the delegations that allow exporting, recorded
 *   in the register of the exports and in the activity of each company included.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const BOM = String.fromCharCode(0xfeff);

export type TimeStat = {
  /** Days, with one decimal; null when fewer than `threshold` companies contribute. */
  median: number | null;
  p90: number | null;
  items: number;
  companies: number;
};

export type DashboardTimes = {
  period: { kind: StatsPeriodKind; previous: boolean; from: string; to: string };
  threshold: number;
  /** From a request of the delegate to the first answer of the company, answered in the period. */
  firstAnswer: TimeStat;
  /** From a package prepared to its receipt by the delegate, received in the period. */
  packageReceived: TimeStat;
};

/** The median of sorted values: the middle one, or the mean of the two in the middle. */
export function median(sorted: number[]): number | null {
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** The 90th percentile of sorted values, by the nearest rank. */
export function percentile90(sorted: number[]): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.ceil(sorted.length * 0.9) - 1];
}

const oneDecimal = (days: number) => Math.round(days * 10) / 10;

function timeStat(samples: Array<{ orgId: string; days: number }>): TimeStat {
  const companies = new Set(samples.map((s) => s.orgId)).size;
  const sorted = samples.map((s) => s.days).sort((a, b) => a - b);
  const shown = companies >= MIN_COMPANIES;
  const m = median(sorted);
  const p = percentile90(sorted);
  return {
    median: shown && m !== null ? oneDecimal(m) : null,
    p90: shown && p !== null ? oneDecimal(p) : null,
    items: samples.length,
    companies,
  };
}

export async function dashboardTimes(
  db: PrismaLike,
  input: { userId: string; orgId: string; kind: StatsPeriodKind; previous: boolean },
  now = new Date(),
): Promise<DashboardTimes> {
  const { from, to } = periodBounds(input.kind, input.previous, now);
  const answers: Array<{ orgId: string; days: number }> = [];
  const packages: Array<{ orgId: string; days: number }> = [];
  for (const access of await usableAccesses(db, input, now)) {
    if (!access.pac) continue;
    const orgId = access.grantorOrgId;
    const requests = await db.pacCampaignRequest.findMany({
      where: {
        orgId,
        grantId: access.grantId,
        answers: { some: { createdAt: { gte: from, lt: to } } },
      },
      select: {
        createdAt: true,
        answers: { orderBy: { createdAt: 'asc' }, take: 1, select: { createdAt: true } },
      },
    });
    for (const r of requests) {
      const first = r.answers[0]?.createdAt;
      // Only the requests whose first answer is in the period.
      if (!first || first < from || first >= to) continue;
      answers.push({ orgId, days: (first.getTime() - r.createdAt.getTime()) / DAY_MS });
    }
    const received = await db.pacPackage.findMany({
      where: { orgId, grantId: access.grantId, receivedAt: { gte: from, lt: to } },
      select: { createdAt: true, receivedAt: true },
    });
    for (const p of received) {
      if (!p.receivedAt) continue;
      packages.push({ orgId, days: (p.receivedAt.getTime() - p.createdAt.getTime()) / DAY_MS });
    }
    if (requests.length > 0 || received.length > 0) {
      await recordReading(db, access, input.userId, now);
    }
  }
  return {
    period: {
      kind: input.kind,
      previous: input.previous,
      from: from.toISOString().slice(0, 10),
      to: new Date(to.getTime() - DAY_MS).toISOString().slice(0, 10),
    },
    threshold: MIN_COMPANIES,
    firstAnswer: timeStat(answers),
    packageReceived: timeStat(packages),
  };
}

export type TeamWorkload = {
  userId: string;
  email: string;
  role: UserRole;
  /** Delegations of the organization the person can use. */
  delegations: number;
  /** Requests the person opened that still wait for the company. */
  requestsWaiting: number;
  /** Packages the person prepared, to approve by the company or to download. */
  packagesWaiting: number;
  /** Anomaly cases the person opened, not closed. */
  anomaliesOpen: number;
};

/** The workloads of the people of the organization, on its active delegations: numbers only. */
export async function teamWorkloads(
  db: PrismaLike,
  orgId: string,
  now = new Date(),
): Promise<{ delegations: number; people: TeamWorkload[] }> {
  const grants = await db.accessGrant.findMany({
    where: {
      granteeType: 'ORGANIZATION',
      granteeOrgId: orgId,
      status: 'ACTIVE',
      validFrom: { lte: now },
      validUntil: { gt: now },
      grantor: { status: 'ACTIVE', NOT: { disabledFeatures: { has: 'delegations' } } },
    },
    select: { id: true },
  });
  const grantIds = grants.map((g) => g.id);
  const members = await db.membership.findMany({
    where: { orgId, status: 'ACTIVE', user: { status: 'ACTIVE' } },
    select: { userId: true, role: true, user: { select: { email: true } } },
  });
  const [beneficiaries, requests, packages, cases] = await Promise.all([
    db.accessGrantBeneficiary.groupBy({
      by: ['userId'],
      where: { grantId: { in: grantIds }, status: 'ACTIVE' },
      _count: { _all: true },
    }),
    db.pacCampaignRequest.groupBy({
      by: ['openedBy'],
      where: { openerOrgId: orgId, grantId: { in: grantIds }, state: 'OPEN' },
      _count: { _all: true },
    }),
    db.pacPackage.groupBy({
      by: ['preparedBy'],
      where: {
        grantId: { in: grantIds },
        byDelegation: true,
        state: { in: ['PREPARED', 'APPROVED'] },
      },
      _count: { _all: true },
    }),
    db.pacAnomalyCase.groupBy({
      by: ['openedBy'],
      where: { openerOrgId: orgId, grantId: { in: grantIds }, state: { not: 'CLOSED' } },
      _count: { _all: true },
    }),
  ]);
  const count = (
    rows: Array<{ _count: { _all: number } } & Record<string, unknown>>,
    key: string,
  ) => new Map(rows.map((r) => [r[key] as string | null, r._count._all]));
  const byBeneficiary = count(beneficiaries, 'userId');
  const byRequest = count(requests, 'openedBy');
  const byPackage = count(packages, 'preparedBy');
  const byCase = count(cases, 'openedBy');
  return {
    delegations: grantIds.length,
    people: members
      .map((m) => ({
        userId: m.userId,
        email: m.user.email,
        role: m.role,
        delegations: byBeneficiary.get(m.userId) ?? 0,
        requestsWaiting: byRequest.get(m.userId) ?? 0,
        packagesWaiting: byPackage.get(m.userId) ?? 0,
        anomaliesOpen: byCase.get(m.userId) ?? 0,
      }))
      .sort((a, b) => a.email.localeCompare(b.email, 'it')),
  };
}

export type DashboardExport = {
  fileName: string;
  csv: string;
  sha256: string;
  companies: number;
  /** Companies left out because their delegation does not allow exporting. */
  excluded: number;
};

const COLUMNS = [
  'Azienda',
  'Delega valida fino al',
  'Campagna',
  'Stato della campagna',
  'Adempimenti che bloccano «pronta»',
  'Richieste senza risposta',
  'Giorni della richiesta più vecchia',
  'Pacchetti da approvare',
  'Pacchetti da scaricare',
  'Anomalie aperte',
  'Anomalie in ritardo',
  'Prossima scadenza PAC',
  'Data della prossima scadenza',
];

const italianDay = (iso: string) => iso.split('-').reverse().join('/');

/**
 * The progress per company as CSV, only of the delegations that allow exporting. Every company
 * included gets a line in its register of the exports (with the SHA-256 of the file) and a use
 * of the delegation in its activity.
 */
export async function exportWorkDashboard(
  db: PrismaLike,
  input: { userId: string; orgId: string },
  now = new Date(),
): Promise<DashboardExport> {
  const accesses = new Map((await usableAccesses(db, input, now)).map((a) => [a.grantId, a]));
  const data = await workDashboard(db, input, now);
  const rows = data.companies.filter((c) => c.canExport && accesses.has(c.grantId));
  if (rows.length === 0) {
    throw new PacError(
      'Nessuna delega consente l’esportazione: chiedi all’azienda di aggiungerla',
      409,
      'PAC_EXPORT_NOT_ALLOWED',
    );
  }
  const lines = [COLUMNS.map(csvCell).join(';')];
  for (const c of rows) {
    const pac = c.pac && !c.pacOff;
    lines.push(
      [
        c.name,
        italianDay(c.validUntil.toISOString().slice(0, 10)),
        c.campaign ? String(c.campaign.year) : '',
        !c.pac
          ? 'La delega non comprende le campagne PAC'
          : c.pacOff
            ? 'Campagne PAC non attivate'
            : (c.campaign?.stateLabel ?? 'Nessuna campagna'),
        pac && c.campaign ? String(c.campaign.blockers) : '',
        pac ? String(c.requests.waiting) : '',
        c.requests.oldestWaitingDays === null ? '' : String(c.requests.oldestWaitingDays),
        pac ? String(c.packages.toApprove) : '',
        pac ? String(c.packages.toDownload) : '',
        pac ? String(c.anomalies.open) : '',
        pac ? String(c.anomalies.overdue) : '',
        c.nextDeadline?.title ?? '',
        c.nextDeadline ? italianDay(c.nextDeadline.dueDate) : '',
      ]
        .map(csvCell)
        .join(';'),
    );
  }
  // A byte order mark first, so that a spreadsheet reads the accents.
  const csv = BOM + lines.join('\r\n') + '\r\n';
  const sha256 = createHash('sha256').update(csv, 'utf8').digest('hex');
  const fileName = `lavoro-aziende-${todayInRome(now)}.csv`;
  for (const c of rows) {
    const access = accesses.get(c.grantId)!;
    await db.registerExport.create({
      data: {
        orgId: c.orgId,
        feature: 'pac_dashboard',
        format: 'csv',
        fileName,
        sha256,
        rows: 1,
        filters: { byOrgId: input.orgId, grantId: c.grantId },
        createdBy: input.userId,
      },
    });
    await auditDelegatedUse(db, access, input.userId, 'pac.dashboard.export');
  }
  return {
    fileName,
    csv,
    sha256,
    companies: rows.length,
    excluded: data.companies.length - rows.length,
  };
}
