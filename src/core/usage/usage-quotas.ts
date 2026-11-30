import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { periodBounds } from '../network/network-stats.service.js';

import { USAGE_KINDS, USAGE_LABELS } from './usage.service.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { PrismaClient, UsageKind } from '@prisma/client';

/**
 * Fase 2E-2 (spec §2.11): the space an organization takes and its monthly quotas.
 *
 * - Space: the files of practices, of the archive (every version) and of the registers, summed
 *   when read; nothing is recorded as an event.
 * - Quotas: set by the platform, per kind of usage and month. At 80% and 100% the administrators
 *   are told once per month and threshold; nothing is ever blocked (shadow billing).
 */

export const USAGE_QUOTA_REACHED = 'USAGE_QUOTA_REACHED';
export const QUOTA_THRESHOLDS = [80, 100] as const;
export const MAX_MONTHLY_LIMIT = 10_000_000;

export class UsageQuotaError extends Error {
  readonly statusCode = 400;
  readonly code = 'USAGE_QUOTA_INVALID';
  constructor(message: string) {
    super(message);
    this.name = 'UsageQuotaError';
  }
}

export type StorageUsage = {
  /** Bytes, by where the files are. */
  practices: number;
  archive: number;
  registers: number;
  total: number;
};

/** The space taken by the files of an organization. */
export async function storageOf(prisma: PrismaLike, tenantId: string): Promise<StorageUsage> {
  const [practices, archive, registers] = await Promise.all([
    prisma.practiceAttachment.aggregate({ where: { tenantId }, _sum: { fileSize: true } }),
    prisma.companyDocumentVersion.aggregate({
      where: { orgId: tenantId },
      _sum: { fileSize: true },
    }),
    prisma.sectorRecordAttachment.aggregate({
      where: { orgId: tenantId },
      _sum: { fileSize: true },
    }),
  ]);
  const p = practices._sum.fileSize ?? 0;
  const a = archive._sum.fileSize ?? 0;
  const r = registers._sum.fileSize ?? 0;
  return { practices: p, archive: a, registers: r, total: p + a + r };
}

/** The space taken by every organization, the largest first. */
export async function platformStorage(
  prisma: PrismaClient,
): Promise<Array<{ orgId: string; orgName: string; bytes: number }>> {
  const [practices, archive, registers] = await Promise.all([
    prisma.practiceAttachment.groupBy({ by: ['tenantId'], _sum: { fileSize: true } }),
    prisma.companyDocumentVersion.groupBy({ by: ['orgId'], _sum: { fileSize: true } }),
    prisma.sectorRecordAttachment.groupBy({ by: ['orgId'], _sum: { fileSize: true } }),
  ]);
  const bytes = new Map<string, number>();
  const add = (id: string, n: number | null) => bytes.set(id, (bytes.get(id) ?? 0) + (n ?? 0));
  for (const r of practices) add(r.tenantId, r._sum.fileSize);
  for (const r of archive) add(r.orgId, r._sum.fileSize);
  for (const r of registers) add(r.orgId, r._sum.fileSize);
  const names = new Map(
    (
      await prisma.tenant.findMany({
        where: { id: { in: [...bytes.keys()] } },
        select: { id: true, name: true },
      })
    ).map((t) => [t.id, t.name]),
  );
  return [...bytes]
    .filter(([, n]) => n > 0)
    .map(([orgId, n]) => ({ orgId, orgName: names.get(orgId) ?? '—', bytes: n }))
    .sort((a, b) => b.bytes - a.bytes);
}

export type QuotaStatus = {
  kind: UsageKind;
  monthlyLimit: number;
  /** Used in the current month (reversals subtracted). */
  used: number;
  /** Whole percent of the quota used. */
  percent: number;
};

/** The month (YYYY-MM) of a moment, as the usage pages count it. */
export function monthOf(now: Date): string {
  return periodBounds('month', false, now).from.toISOString().slice(0, 7);
}

/** The quotas of an organization with what was used this month. */
export async function quotaStatus(
  prisma: PrismaLike,
  tenantId: string,
  now = new Date(),
): Promise<QuotaStatus[]> {
  const quotas = await prisma.usageQuota.findMany({
    where: { tenantId },
    select: { kind: true, monthlyLimit: true },
  });
  if (quotas.length === 0) return [];
  const { from, to } = periodBounds('month', false, now);
  const used = await prisma.usageEvent.groupBy({
    by: ['kind'],
    where: {
      tenantId,
      kind: { in: quotas.map((q) => q.kind) },
      occurredAt: { gte: from, lt: to },
    },
    _sum: { quantity: true },
  });
  const usedOf = new Map(used.map((u) => [u.kind, u._sum.quantity ?? 0]));
  return quotas
    .map((q) => {
      const n = Math.max(usedOf.get(q.kind) ?? 0, 0);
      return {
        kind: q.kind,
        monthlyLimit: q.monthlyLimit,
        used: n,
        percent: Math.floor((n * 100) / q.monthlyLimit),
      };
    })
    .sort((a, b) => USAGE_KINDS.indexOf(a.kind) - USAGE_KINDS.indexOf(b.kind));
}

/**
 * The platform sets the quotas of an organization: the given kinds with a limit, the others
 * without. Recorded in the platform log and, without the administrator, in the organization's.
 */
export async function setQuotas(
  prisma: PrismaClient,
  input: {
    orgId: string;
    quotas: Array<{ kind: UsageKind; monthlyLimit: number | null }>;
    actorUserId: string;
  },
): Promise<QuotaStatus[]> {
  for (const q of input.quotas) {
    if (!USAGE_KINDS.includes(q.kind)) throw new UsageQuotaError('Tipo di consumo sconosciuto');
    if (
      q.monthlyLimit !== null &&
      (!Number.isInteger(q.monthlyLimit) ||
        q.monthlyLimit < 1 ||
        q.monthlyLimit > MAX_MONTHLY_LIMIT)
    ) {
      throw new UsageQuotaError(
        `${USAGE_LABELS[q.kind]}: la quota è un numero intero da 1 a ${MAX_MONTHLY_LIMIT}`,
      );
    }
  }
  await withTransaction(prisma, async (tx) => {
    const org = await tx.tenant.findUnique({ where: { id: input.orgId }, select: { id: true } });
    if (!org) throw new NotFoundError('Organization not found');
    const before = new Map(
      (
        await tx.usageQuota.findMany({
          where: { tenantId: input.orgId },
          select: { kind: true, monthlyLimit: true },
        })
      ).map((q) => [q.kind, q.monthlyLimit]),
    );
    const changed: Record<string, number | null> = {};
    for (const q of input.quotas) {
      const old = before.get(q.kind) ?? null;
      if (old === q.monthlyLimit) continue;
      changed[q.kind] = q.monthlyLimit;
      if (q.monthlyLimit === null) {
        await tx.usageQuota.deleteMany({ where: { tenantId: input.orgId, kind: q.kind } });
      } else {
        await tx.usageQuota.upsert({
          where: { tenantId_kind: { tenantId: input.orgId, kind: q.kind } },
          create: {
            tenantId: input.orgId,
            kind: q.kind,
            monthlyLimit: q.monthlyLimit,
            updatedBy: input.actorUserId,
          },
          update: { monthlyLimit: q.monthlyLimit, updatedBy: input.actorUserId },
        });
      }
    }
    if (Object.keys(changed).length === 0) return;
    await tx.platformAuditLog.create({
      data: {
        actorUserId: input.actorUserId,
        action: 'USAGE_QUOTAS_CHANGED',
        orgId: input.orgId,
        payload: changed,
      },
    });
    await new AuditService(tx).logEvent({
      tenantId: input.orgId,
      userId: null,
      eventType: 'USAGE_QUOTAS_CHANGED',
      payload: { byPlatform: true, rows: Object.keys(changed).length },
    });
  });
  return quotaStatus(prisma, input.orgId);
}

/** Payload of the outbox message that tells the administrators a threshold was reached. */
export type UsageQuotaPayload = {
  kind: UsageKind;
  period: string;
  threshold: number;
  used: number;
  quota: number;
};

/**
 * The daily check of an organization: each threshold reached this month is told once (a unique
 * row per kind, month and threshold); only the highest reached is told when both are new.
 */
export async function checkQuotas(
  prisma: PrismaClient,
  tenantId: string,
  now = new Date(),
): Promise<{ warned: number }> {
  const period = monthOf(now);
  let warned = 0;
  for (const q of await quotaStatus(prisma, tenantId, now)) {
    const reached = QUOTA_THRESHOLDS.filter((t) => q.percent >= t);
    const top = reached.at(-1);
    if (top === undefined) continue;
    const created = await withTransaction(prisma, async (tx) => {
      const existing = await tx.usageQuotaWarning.findMany({
        where: { tenantId, kind: q.kind, period },
        select: { threshold: true },
      });
      if (existing.some((e) => e.threshold >= top)) return false;
      // The lower thresholds are marked too, so that 80% is never told after 100%.
      await tx.usageQuotaWarning.createMany({
        data: reached.map((threshold) => ({
          tenantId,
          kind: q.kind,
          period,
          threshold,
          used: q.used,
          quota: q.monthlyLimit,
        })),
        skipDuplicates: true,
      });
      const payload: UsageQuotaPayload = {
        kind: q.kind,
        period,
        threshold: top,
        used: q.used,
        quota: q.monthlyLimit,
      };
      await tx.outboxMessage.create({
        data: { tenantId, eventType: USAGE_QUOTA_REACHED, payload },
      });
      await new AuditService(tx).logEvent({
        tenantId,
        userId: null,
        eventType: 'USAGE_QUOTA_REACHED',
        payload: { kind: q.kind, threshold: top, used: q.used, quota: q.monthlyLimit },
      });
      return true;
    });
    if (created) warned++;
  }
  return { warned };
}

const MONTHS = [
  'gennaio',
  'febbraio',
  'marzo',
  'aprile',
  'maggio',
  'giugno',
  'luglio',
  'agosto',
  'settembre',
  'ottobre',
  'novembre',
  'dicembre',
];

/** The chat text of a quota warning. */
export function formatQuotaNotice(p: UsageQuotaPayload, link?: string): string {
  const month = MONTHS[Number(p.period.slice(5, 7)) - 1] ?? p.period;
  const label = USAGE_LABELS[p.kind];
  // «Pagine lette con OCR» → «pagine lette con OCR».
  const what = label.charAt(0).toLowerCase() + label.slice(1);
  return [
    p.threshold >= 100
      ? `📊 Avete raggiunto la quota di ${what} prevista per ${month} (${p.used} su ${p.quota}).`
      : `📊 Avete usato l'${p.threshold}% della quota di ${what} prevista per ${month} (${p.used} su ${p.quota}).`,
    'È solo un avviso: il servizio continua a funzionare.',
    ...(link ? [`Dettagli: ${link}`] : []),
  ].join('\n');
}
