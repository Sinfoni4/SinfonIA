import { sectorFeature } from '../../modules/registry.js';
import { hasCommunications, countUnread } from '../communications/communication.service.js';
import { addDays, parseIsoDate, todayInRome } from '../compliance/compliance.dates.js';
import { requireNetwork } from '../network/network.service.js';

import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * Fase 2E-2 (spec §2.9): what the home adds to practices, deadlines and documents.
 *
 * - For a company: the archive (to check, expiring), the communications to read, the functions
 *   of its sector turned on. Each number within the caller's own grants.
 * - For a network: only what the network already owns: its members and invitations, the requests
 *   it made through delegations, the delegations it received, its communications and who of its
 *   people has requests open. Never data of a company outside a delegation.
 */

export const EXPIRING_DAYS = 30;
const DAY_MS = 86_400_000;

export type CompanyOverview = {
  /** Null when the person cannot read the archive. */
  archive: { toVerify: number; expiring: number } | null;
  /** Null when the organization has no network and received nothing, or the person cannot read. */
  communicationsUnread: number | null;
  modules: Array<{ id: string; label: string }>;
};

export async function companyOverview(
  prisma: PrismaClient,
  input: {
    tenantId: string;
    /** Archive: null = not allowed; a user id = only their own documents; undefined = all. */
    archiveUserId: string | null | undefined;
    /** Whether the person may see documents for administrators only. */
    confidential: boolean;
    communications: boolean;
    /** A4-1: whether the person may open a function of the sector. */
    reads: (feature: string) => boolean;
  },
  now = new Date(),
): Promise<CompanyOverview> {
  const org = await prisma.tenant.findUnique({
    where: { id: input.tenantId },
    select: { enabledFeatures: true },
  });
  let archive: CompanyOverview['archive'] = null;
  if (input.archiveUserId !== null) {
    const today = parseIsoDate(todayInRome(now))!;
    const base: Prisma.CompanyDocumentWhereInput = {
      orgId: input.tenantId,
      archivedAt: null,
      ...(input.archiveUserId ? { uploadedBy: input.archiveUserId } : {}),
      ...(input.confidential ? {} : { visibility: 'ORGANIZATION' as const }),
    };
    const [toVerify, expiring] = await Promise.all([
      prisma.companyDocument.count({ where: { ...base, verification: 'TO_REVIEW' } }),
      prisma.companyDocument.count({
        where: {
          ...base,
          verification: { not: 'REJECTED' },
          expiresOn: { gte: today, lte: addDays(today, EXPIRING_DAYS) },
        },
      }),
    ]);
    archive = { toVerify, expiring };
  }
  const communicationsUnread =
    input.communications && (await hasCommunications(prisma, input.tenantId))
      ? await countUnread(prisma, input.tenantId)
      : null;
  return {
    archive,
    communicationsUnread,
    modules: (org?.enabledFeatures ?? [])
      .filter(input.reads)
      .map((id) => ({ id, label: sectorFeature(id)?.label ?? id }))
      .sort((a, b) => a.label.localeCompare(b.label, 'it')),
  };
}

export type NetworkOverview = {
  members: { active: number; pending: number };
  /** Document requests the network made through delegations. */
  requests: { open: number; overdue: number; fulfilled30: number };
  /** Delegations the network received from its companies. */
  grants: { active: number; expiring: number };
  /** Communications of the last 30 days. */
  communications: { sent: number; reached: number; read: number };
  /** Requests open per person of the network who made them, the most first. */
  workload: Array<{ userId: string; email: string; open: number }>;
};

export async function networkOverview(
  prisma: PrismaClient,
  networkId: string,
  now = new Date(),
): Promise<NetworkOverview> {
  await requireNetwork(prisma, networkId);
  const since = new Date(now.getTime() - 30 * DAY_MS);
  const today = parseIsoDate(todayInRome(now))!;
  const mine: Prisma.DocumentRequestWhereInput = {
    requesterOrgId: networkId,
    grantId: { not: null },
  };
  const [members, open, overdue, fulfilled30, active, expiring, sent, byPerson] = await Promise.all(
    [
      prisma.organizationRelation.groupBy({
        by: ['status'],
        where: {
          parentOrgId: networkId,
          relationType: 'MEMBER_OF',
          status: { in: ['ACTIVE', 'PENDING'] },
        },
        _count: { _all: true },
      }),
      prisma.documentRequest.count({ where: { ...mine, status: 'OPEN' } }),
      prisma.documentRequest.count({ where: { ...mine, status: 'OPEN', dueDate: { lt: today } } }),
      prisma.documentRequest.count({
        where: { ...mine, status: 'FULFILLED', fulfilledAt: { gte: since } },
      }),
      prisma.accessGrant.count({
        where: { granteeOrgId: networkId, status: 'ACTIVE', validUntil: { gt: now } },
      }),
      prisma.accessGrant.count({
        where: {
          granteeOrgId: networkId,
          status: 'ACTIVE',
          validUntil: { gt: now, lte: new Date(now.getTime() + 30 * DAY_MS) },
        },
      }),
      prisma.communication.findMany({
        where: { senderOrgId: networkId, createdAt: { gte: since } },
        select: { id: true },
      }),
      prisma.documentRequest.groupBy({
        by: ['requestedBy'],
        where: { ...mine, status: 'OPEN', requestedBy: { not: null } },
        _count: { _all: true },
      }),
    ],
  );
  const ids = sent.map((c) => c.id);
  const [reached, read] = ids.length
    ? await Promise.all([
        prisma.communicationRecipient.count({ where: { communicationId: { in: ids } } }),
        prisma.communicationRecipient.count({
          where: { communicationId: { in: ids }, readAt: { not: null } },
        }),
      ])
    : [0, 0];
  const people = byPerson.map((r) => r.requestedBy).filter((u): u is string => !!u);
  const emails = new Map(
    (
      await prisma.user.findMany({
        where: { id: { in: people } },
        select: { id: true, email: true },
      })
    ).map((u) => [u.id, u.email]),
  );
  const count = (status: 'ACTIVE' | 'PENDING') =>
    members.find((m) => m.status === status)?._count._all ?? 0;
  return {
    members: { active: count('ACTIVE'), pending: count('PENDING') },
    requests: { open, overdue, fulfilled30 },
    grants: { active, expiring },
    communications: { sent: ids.length, reached, read },
    workload: byPerson
      .filter((r) => r.requestedBy)
      .map((r) => ({
        userId: r.requestedBy!,
        email: emails.get(r.requestedBy!) ?? '—',
        open: r._count._all,
      }))
      .sort((a, b) => b.open - a.open),
  };
}
