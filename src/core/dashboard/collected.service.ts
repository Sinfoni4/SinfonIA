import { sectorFeature, sectorFeatureApplies, type SectorFeature } from '../../modules/registry.js';
import {
  authorize,
  PermissionDeniedError,
  permits,
  type Principal,
} from '../authz/authorization.service.js';
import { SECTOR_PERMISSIONS, sectorPermissionOf, type Permission } from '../authz/permissions.js';
import { addDays, parseIsoDate, toIsoDate, todayInRome } from '../compliance/compliance.dates.js';
import { missingForQuarter, openQuarter } from '../excise/excise-notices.js';
import { quarterLabel } from '../excise/excise-refund.service.js';
import { getFoodSafetyOverview } from '../food-safety/food-safety.service.js';
import { incompleteReasons } from '../sector/register-review.js';
import { getWasteOverview } from '../waste/waste.service.js';

import type { PrismaClient, RecordReviewState } from '@prisma/client';

/**
 * M10e-1 (docs/mobile/PIANO_M10E.md): what «Dati raccolti» may show, and what is still to
 * complete. Reading only; each module counts with its own rules, so the page and the module never
 * disagree.
 *
 * Who sees it: the people who read at least one module for the whole organization (administrators
 * and operators; never a collaborator, who reads their own entries only). Each module appears only
 * when it is on in the dashboard and the person reads all of it.
 */

/** The archive, next to the functions of the sector. */
export const ARCHIVE = 'documents';
export const ARCHIVE_LABEL = 'Archivio';

const STORAGE_DAYS = 30;
/** The incomplete entries whose reasons are read to say what is missing. */
const REASONS_MAX = 500;

export type CollectedModule = { id: string; label: string };

export type CollectedAccess = {
  orgId: string;
  userId: string;
  /** The modules the person reads for the whole organization, on in the dashboard. */
  modules: CollectedModule[];
  /** Registers on only for the phone: their entries are not in the dashboard. */
  phoneOnly: string[];
  /** Whether the person sees the documents for administrators only. */
  confidential: boolean;
  /** Whether the person checks the documents of the practices. */
  attachments: boolean;
};

/** Whether a permission reaches the whole organization (never the caller's own data only). */
function readsAll(principal: Principal, permission: Permission): boolean {
  try {
    return authorize(principal, permission).scope === 'tenant';
  } catch {
    return false;
  }
}

/** What the person sees on the page; throws PermissionDeniedError for who sees only their own. */
export async function collectedAccess(
  prisma: PrismaClient,
  principal: Principal,
): Promise<CollectedAccess> {
  const features = SECTOR_PERMISSIONS.filter((p) => readsAll(principal, p)).flatMap((p) => {
    const parts = sectorPermissionOf(p);
    return parts?.operation === 'read' ? [parts.feature] : [];
  });
  const archive = readsAll(principal, 'document.read');
  if (features.length === 0 && !archive) throw new PermissionDeniedError('document.read');
  const org = await prisma.tenant.findUniqueOrThrow({
    where: { id: principal.tenantId },
    select: { module: true, enabledFeatures: true, miniAppFeatures: true },
  });
  const usable = features.filter(
    (f) => sectorFeatureApplies(f, org.module) && sectorFeature(f)?.ready,
  );
  const label = (id: SectorFeature) => sectorFeature(id)?.label ?? id;
  const modules: CollectedModule[] = usable
    .filter((f) => org.enabledFeatures.includes(f))
    .map((id) => ({ id: id, label: label(id) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'it'));
  if (archive) modules.push({ id: ARCHIVE, label: ARCHIVE_LABEL });
  return {
    orgId: principal.tenantId,
    userId: principal.userId,
    modules,
    phoneOnly: usable
      .filter(
        (f) =>
          org.miniAppFeatures.includes(f) &&
          !org.enabledFeatures.includes(f) &&
          (sectorFeature(f)?.records?.length ?? 0) > 0,
      )
      .map(label)
      .sort((a, b) => a.localeCompare(b, 'it')),
    confidential: permits(principal, 'document.confidential'),
    // A4-1: what is to verify is named only to who can verify it.
    attachments:
      readsAll(principal, 'attachment.read') && readsAll(principal, 'attachment.validate'),
  };
}

export type PendingItem = {
  /** What is missing: the page knows where each one is completed. */
  key:
    | 'IN_REVIEW'
    | 'CORRECTED'
    | 'INCOMPLETE'
    | 'DRAFT'
    | 'HACCP_DUE'
    | 'HACCP_NC'
    | 'WASTE_FORMS'
    | 'WASTE_STORAGE'
    | 'EXCISE_INVOICES'
    | 'EXCISE_VEHICLES'
    | 'EXCISE_KM'
    | 'PAC_REQUESTS'
    | 'PAC_ANOMALIES'
    | 'ARCHIVE_REVIEW'
    | 'PRACTICE_DOCUMENTS';
  label: string;
  count: number;
  detail: string | null;
};

export type PendingModule = CollectedModule & {
  items: PendingItem[];
  /** The module could not be read: said on the page, never shown as «nothing missing». */
  failed: boolean;
};

export type CollectedPending = { total: number; modules: PendingModule[]; phoneOnly: string[] };

/** How many of them are late, as a detail; null when none. */
function late(n: number, one: string, many: string): string | null {
  return n === 0 ? null : `${n} ${n === 1 ? one : many}`;
}

async function registerPending(
  prisma: PrismaClient,
  orgId: string,
  feature: string,
): Promise<PendingItem[]> {
  const kinds = (sectorFeature(feature)?.records ?? []).filter((k) => k.review);
  if (kinds.length === 0) return [];
  const where = { orgId, feature, voidedAt: null };
  const [groups, incomplete] = await Promise.all([
    prisma.sectorRecord.groupBy({ by: ['reviewState'], where, _count: { _all: true } }),
    prisma.sectorRecord.findMany({
      where: { ...where, reviewState: 'INCOMPLETE' },
      select: { kind: true, data: true },
      take: REASONS_MAX,
    }),
  ]);
  const of = (state: RecordReviewState) =>
    groups.find((g) => g.reviewState === state)?._count._all ?? 0;
  const reasons = new Map<string, number>();
  for (const r of incomplete) {
    const kind = kinds.find((k) => k.kind === r.kind);
    if (!kind) continue;
    for (const reason of incompleteReasons(kind, (r.data ?? {}) as Record<string, unknown>)) {
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }
  }
  const why = [...reasons].sort((a, b) => b[1] - a[1]).map(([r, n]) => `${r} (${n})`);
  return [
    { key: 'IN_REVIEW', label: 'Voci da approvare', count: of('IN_REVIEW'), detail: null },
    {
      key: 'CORRECTED',
      label: 'Voci rettificate da approvare di nuovo',
      count: of('CORRECTED'),
      detail: null,
    },
    {
      key: 'INCOMPLETE',
      label: 'Voci incomplete',
      count: of('INCOMPLETE'),
      detail: why.length > 0 ? why.join(' · ') : null,
    },
    { key: 'DRAFT', label: 'Bozze', count: of('DRAFT'), detail: null },
  ];
}

async function foodPending(
  prisma: PrismaClient,
  access: CollectedAccess,
  now: Date,
): Promise<PendingItem[]> {
  const { establishments } = await getFoodSafetyOverview(
    prisma,
    { orgId: access.orgId, userId: access.userId, documents: 'none', seesAll: true },
    now,
  );
  const due = establishments.flatMap((e) => e.points.filter((p) => p.due));
  return [
    {
      key: 'HACCP_DUE',
      label: 'Controlli da fare',
      count: due.length,
      detail: null,
    },
    {
      key: 'HACCP_NC',
      label: 'Non conformità aperte',
      count: establishments.reduce((n, e) => n + e.openNonConformities, 0),
      detail: null,
    },
  ];
}

async function wastePending(
  prisma: PrismaClient,
  access: CollectedAccess,
  now: Date,
): Promise<PendingItem[]> {
  const today = todayInRome(now);
  const [{ counts }, storage] = await Promise.all([
    getWasteOverview(
      prisma,
      { orgId: access.orgId, userId: access.userId, documents: 'none' },
      now,
    ),
    prisma.complianceDeadline.findMany({
      where: {
        tenantId: access.orgId,
        wasteSiteId: { not: null },
        status: 'OPEN',
        dueDate: { lte: addDays(parseIsoDate(today)!, STORAGE_DAYS) },
      },
      select: { dueDate: true },
    }),
  ]);
  return [
    {
      key: 'WASTE_FORMS',
      label: 'Quarte copie da ricevere',
      count: counts.openForms,
      detail: late(counts.overdueForms, 'oltre il termine', 'oltre il termine'),
    },
    {
      key: 'WASTE_STORAGE',
      label: `Depositi da svuotare entro ${STORAGE_DAYS} giorni`,
      count: storage.length,
      detail: late(
        storage.filter((d) => toIsoDate(d.dueDate) < today).length,
        'oltre il termine',
        'oltre il termine',
      ),
    },
  ];
}

async function excisePending(
  prisma: PrismaClient,
  orgId: string,
  now: Date,
): Promise<PendingItem[]> {
  const today = todayInRome(now);
  const quarter = await openQuarter(prisma, orgId, today);
  const [invoices, vehicles, missing] = await Promise.all([
    prisma.exciseInvoice.count({ where: { orgId, state: 'TO_REVIEW' } }),
    prisma.exciseVehicle.count({ where: { orgId, archivedAt: null, status: 'TO_CONFIRM' } }),
    quarter ? missingForQuarter(prisma, orgId, quarter) : null,
  ]);
  return [
    { key: 'EXCISE_INVOICES', label: 'Fatture da rivedere', count: invoices, detail: null },
    { key: 'EXCISE_VEHICLES', label: 'Mezzi da confermare', count: vehicles, detail: null },
    {
      key: 'EXCISE_KM',
      label: 'Mezzi senza i km del trimestre',
      count: missing?.missingKm.length ?? 0,
      detail: quarter ? quarterLabel(quarter) : null,
    },
  ];
}

async function pacPending(prisma: PrismaClient, orgId: string, now: Date): Promise<PendingItem[]> {
  const before = { lt: parseIsoDate(todayInRome(now))! };
  const requests = { orgId, state: 'OPEN' as const };
  const cases = { orgId, state: { not: 'CLOSED' as const } };
  const [open, openLate, anomalies, anomaliesLate] = await Promise.all([
    prisma.pacCampaignRequest.count({ where: requests }),
    prisma.pacCampaignRequest.count({ where: { ...requests, dueDate: before } }),
    prisma.pacAnomalyCase.count({ where: cases }),
    prisma.pacAnomalyCase.count({ where: { ...cases, dueDate: before } }),
  ]);
  return [
    {
      key: 'PAC_REQUESTS',
      label: 'Richieste senza risposta',
      count: open,
      detail: late(openLate, 'scaduta', 'scadute'),
    },
    {
      key: 'PAC_ANOMALIES',
      label: 'Anomalie aperte',
      count: anomalies,
      detail: late(anomaliesLate, 'scaduta', 'scadute'),
    },
  ];
}

async function documentsPending(
  prisma: PrismaClient,
  access: CollectedAccess,
): Promise<PendingItem[]> {
  const tenantId = access.orgId;
  const [archive, practices] = await Promise.all([
    prisma.companyDocument.count({
      where: {
        orgId: tenantId,
        archivedAt: null,
        verification: 'TO_REVIEW',
        ...(access.confidential ? {} : { visibility: 'ORGANIZATION' as const }),
      },
    }),
    // As on the home: read with doubts or not read at all, until a person confirms or rejects.
    access.attachments
      ? prisma.practiceAttachment.count({
          where: {
            tenantId,
            validatedAt: null,
            rejectedAt: null,
            OR: [
              {
                ocrStatus: 'COMPLETED',
                ocrResult: { path: ['reviewRequired'], equals: true },
              },
              { ocrStatus: 'FAILED' },
            ],
          },
        })
      : 0,
  ]);
  return [
    { key: 'ARCHIVE_REVIEW', label: 'Documenti da verificare', count: archive, detail: null },
    {
      key: 'PRACTICE_DOCUMENTS',
      label: 'Documenti delle pratiche da verificare',
      count: practices,
      detail: null,
    },
  ];
}

function pendingOf(
  prisma: PrismaClient,
  access: CollectedAccess,
  module: string,
  now: Date,
): Promise<PendingItem[]> {
  switch (module) {
    case ARCHIVE:
      return documentsPending(prisma, access);
    case 'food_safety':
      return foodPending(prisma, access, now);
    case 'waste_records':
      return wastePending(prisma, access, now);
    case 'excise_refund':
      return excisePending(prisma, access.orgId, now);
    case 'pac_campaign':
      return pacPending(prisma, access.orgId, now);
    default:
      return registerPending(prisma, access.orgId, module);
  }
}

/**
 * What is still to complete, module by module: only the modules with something missing, or that
 * could not be read. Modules without a rule that says what is missing never appear.
 */
export async function collectedPending(
  prisma: PrismaClient,
  access: CollectedAccess,
  onError: (module: string, err: unknown) => void = () => undefined,
  now = new Date(),
): Promise<CollectedPending> {
  const modules = await Promise.all(
    access.modules.map(async (m): Promise<PendingModule> => {
      try {
        const items = await pendingOf(prisma, access, m.id, now);
        return { ...m, items: items.filter((i) => i.count > 0), failed: false };
      } catch (err: unknown) {
        onError(m.id, err);
        return { ...m, items: [], failed: true };
      }
    }),
  );
  const shown = modules.filter((m) => m.failed || m.items.length > 0);
  return {
    total: shown.reduce((n, m) => n + m.items.reduce((s, i) => s + i.count, 0), 0),
    modules: shown,
    phoneOnly: access.phoneOnly,
  };
}
