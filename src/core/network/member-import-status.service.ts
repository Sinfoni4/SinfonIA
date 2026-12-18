import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';

import { MEMBER_IMPORT_INVITATION } from './member-import.js';
import { requireManager, type ManagerKind } from './member-modules.service.js';
import { NetworkError } from './network.service.js';

import type { PrismaClient } from '@prisma/client';

/**
 * Fase IMP-3: the companies a network or a CAA imported, with the state of each invitation; the
 * invitation sent again, or withdrawn.
 *
 * The network or CAA never reads whether a company was already on the platform: the list has no
 * such column, and the same actions are offered on every company that has not answered yet.
 */

export type ImportedCompanyStatus =
  /** Joined the network, or delegates the CAA now. */
  | 'CONFIRMED'
  /** Waiting for the company. */
  | 'PENDING'
  /** The invitation email waits in the queue. */
  | 'QUEUED'
  /** The invitation expired before anyone accepted it. */
  | 'EXPIRED'
  /** The invitation email could not be sent. */
  | 'EMAIL_FAILED'
  /** The company refused the membership. */
  | 'REFUSED'
  /** The membership started and ended since. */
  | 'ENDED'
  /** The network or CAA withdrew the invitation. */
  | 'WITHDRAWN';

export type ImportedCompany = {
  orgId: string;
  name: string;
  vatNumber: string | null;
  status: ImportedCompanyStatus;
  importedAt: Date;
  fileName: string;
  /** What can be done now: send the invitation again, withdraw it. */
  canResend: boolean;
  canWithdraw: boolean;
};

const OPEN: readonly ImportedCompanyStatus[] = ['PENDING', 'QUEUED', 'EXPIRED', 'EMAIL_FAILED'];

type Row = {
  id: string;
  orgId: string;
  created: boolean;
  email: string | null;
  emailStatus: 'NONE' | 'QUEUED' | 'SENT' | 'FAILED';
  withdrawnAt: Date | null;
  createdAt: Date;
  memberImport: { fileName: string; createdAt: Date };
  org: {
    name: string;
    vatNumber: string | null;
    status: string;
    _count: { memberships: number };
  };
};

const ROW_SELECT = {
  id: true,
  orgId: true,
  created: true,
  email: true,
  emailStatus: true,
  withdrawnAt: true,
  createdAt: true,
  memberImport: { select: { fileName: true, createdAt: true } },
  org: {
    select: {
      name: true,
      vatNumber: true,
      status: true,
      _count: { select: { memberships: { where: { status: 'ACTIVE' as const } } } },
    },
  },
} as const;

/** The state of each row, from the membership or the delegation and from its invitation. */
async function statusesOf(
  prisma: PrismaClient,
  manager: { id: string; kind: ManagerKind },
  rows: Row[],
  now: Date,
): Promise<Map<string, ImportedCompanyStatus>> {
  const orgIds = rows.map((r) => r.orgId);
  const relation = new Map<string, { status: string; refused: boolean }>();
  const delegating = new Set<string>();
  if (orgIds.length && manager.kind === 'network') {
    for (const r of await prisma.organizationRelation.findMany({
      where: { parentOrgId: manager.id, relationType: 'MEMBER_OF', childOrgId: { in: orgIds } },
      select: { childOrgId: true, status: true, refused: true },
    })) {
      relation.set(r.childOrgId, r);
    }
  } else if (orgIds.length) {
    for (const g of await prisma.accessGrant.findMany({
      where: {
        granteeOrgId: manager.id,
        grantorOrgId: { in: orgIds },
        status: 'ACTIVE',
        validFrom: { lte: now },
        validUntil: { gt: now },
      },
      select: { grantorOrgId: true },
    })) {
      delegating.add(g.grantorOrgId);
    }
  }
  // The invitation of the referent of each company created: still open, or expired unused.
  const invited = rows.filter((r) => r.created && r.email);
  const lastInvitation = new Map<string, { expiresAt: Date; acceptedAt: Date | null }>();
  if (invited.length) {
    for (const i of await prisma.invitation.findMany({
      where: {
        orgId: { in: invited.map((r) => r.orgId) },
        revokedAt: null,
      },
      orderBy: { createdAt: 'asc' },
      select: { orgId: true, email: true, expiresAt: true, acceptedAt: true },
    })) {
      lastInvitation.set(`${i.orgId}:${i.email}`, i);
    }
  }

  const result = new Map<string, ImportedCompanyStatus>();
  for (const r of rows) {
    const rel = relation.get(r.orgId);
    let status: ImportedCompanyStatus;
    if (r.withdrawnAt) status = 'WITHDRAWN';
    else if (rel?.status === 'ACTIVE' || delegating.has(r.orgId)) status = 'CONFIRMED';
    else if (rel?.status === 'ENDED') status = rel.refused ? 'REFUSED' : 'ENDED';
    else if (r.created && r.org._count.memberships === 0) {
      const inv = lastInvitation.get(`${r.orgId}:${r.email}`);
      if (r.emailStatus === 'FAILED') status = 'EMAIL_FAILED';
      else if (r.emailStatus === 'QUEUED') status = 'QUEUED';
      else if (inv && !inv.acceptedAt && inv.expiresAt <= now) status = 'EXPIRED';
      else status = 'PENDING';
    } else status = 'PENDING';
    result.set(r.id, status);
  }
  return result;
}

function view(row: Row, status: ImportedCompanyStatus): ImportedCompany {
  return {
    orgId: row.orgId,
    name: row.org.name,
    vatNumber: row.org.vatNumber,
    status,
    importedAt: row.createdAt,
    fileName: row.memberImport.fileName,
    canResend: status === 'EXPIRED' || status === 'EMAIL_FAILED',
    canWithdraw: OPEN.includes(status),
  };
}

/** Fase IMP-3: the companies imported by a network or a CAA, latest first. */
export async function listImportedCompanies(
  prisma: PrismaClient,
  input: { managerOrgId: string; now?: Date },
): Promise<{ kind: ManagerKind; companies: ImportedCompany[] }> {
  const manager = await requireManager(prisma, input.managerOrgId);
  const rows: Row[] = await prisma.memberImportCompany.findMany({
    where: { managerOrgId: manager.id },
    orderBy: [{ createdAt: 'desc' }, { line: 'asc' }],
    select: ROW_SELECT,
  });
  const statuses = await statusesOf(prisma, manager, rows, input.now ?? new Date());
  return { kind: manager.kind, companies: rows.map((r) => view(r, statuses.get(r.id)!)) };
}

async function rowOf(
  prisma: PrismaClient,
  manager: { id: string; kind: ManagerKind },
  orgId: string,
  now: Date,
) {
  const row: Row | null = await prisma.memberImportCompany.findUnique({
    where: { managerOrgId_orgId: { managerOrgId: manager.id, orgId } },
    select: ROW_SELECT,
  });
  if (!row) {
    throw new NotFoundError('Azienda non trovata tra quelle importate');
  }
  const status = (await statusesOf(prisma, manager, [row], now)).get(row.id)!;
  return { row, status };
}

/**
 * Fase IMP-3: sends the invitation again when it expired or could not leave. The new email
 * withdraws the previous invitation, as every attempt does.
 */
export async function resendImportInvitation(
  prisma: PrismaClient,
  input: { managerOrgId: string; actorUserId: string; orgId: string; now?: Date },
): Promise<ImportedCompany> {
  const now = input.now ?? new Date();
  const manager = await requireManager(prisma, input.managerOrgId);
  const { row, status } = await rowOf(prisma, manager, input.orgId, now);
  if (status !== 'EXPIRED' && status !== 'EMAIL_FAILED') {
    throw new NetworkError("L'invito si può rinviare solo se è scaduto o non è partito", 409);
  }
  await withTransaction(prisma, async (tx) => {
    await tx.memberImportCompany.update({
      where: { id: row.id },
      data: { emailStatus: 'QUEUED', emailError: null },
    });
    await tx.outboxMessage.create({
      data: {
        tenantId: row.orgId,
        eventType: MEMBER_IMPORT_INVITATION,
        payload: { importCompanyId: row.id },
        nextAttemptAt: now,
      },
    });
    await new AuditService(tx).logEvent({
      tenantId: manager.id,
      userId: input.actorUserId,
      eventType: 'MEMBER_IMPORT_RESENT',
      payload: { organization: row.org.name },
    });
  });
  return view({ ...row, emailStatus: 'QUEUED' }, 'QUEUED');
}

/**
 * Fase IMP-3: withdraws the invitation of a company that has not answered yet. The membership
 * waiting is closed; a company the import created and nobody ever entered is suspended (not
 * deleted), and its invitation cancelled. A company already on the platform is not touched.
 */
export async function withdrawImportInvitation(
  prisma: PrismaClient,
  input: { managerOrgId: string; actorUserId: string; orgId: string; now?: Date },
): Promise<ImportedCompany> {
  const now = input.now ?? new Date();
  const manager = await requireManager(prisma, input.managerOrgId);
  const { row, status } = await rowOf(prisma, manager, input.orgId, now);
  if (!OPEN.includes(status)) {
    throw new NetworkError("L'azienda ha già risposto: l'invito non si può ritirare", 409);
  }
  await withTransaction(prisma, async (tx) => {
    const audit = new AuditService(tx);
    if (manager.kind === 'network') {
      const { count } = await tx.organizationRelation.updateMany({
        where: {
          parentOrgId: manager.id,
          childOrgId: row.orgId,
          relationType: 'MEMBER_OF',
          status: 'PENDING',
        },
        data: { status: 'ENDED', endedAt: now, endedBy: input.actorUserId },
      });
      // The company sees the invitation leave its «Adesioni», and why.
      if (count === 1) {
        await audit.logEvent({
          tenantId: row.orgId,
          userId: null,
          eventType: 'NETWORK_INVITATION_WITHDRAWN',
          payload: { organization: manager.name },
        });
      }
    }
    // Only a company nobody ever entered: one that has people now stays as it is.
    const members = await tx.membership.count({ where: { orgId: row.orgId } });
    if (row.created && members === 0) {
      await tx.invitation.updateMany({
        where: { orgId: row.orgId, acceptedAt: null, revokedAt: null },
        data: { revokedAt: now },
      });
      const { count } = await tx.tenant.updateMany({
        where: { id: row.orgId, status: 'ACTIVE' },
        data: { status: 'SUSPENDED' },
      });
      if (count === 1) {
        await audit.logEvent({
          tenantId: row.orgId,
          userId: null,
          eventType: 'ORGANIZATION_SUSPENDED',
          payload: { organization: manager.name, by: manager.kind },
        });
        await tx.platformAuditLog.create({
          data: {
            actorUserId: input.actorUserId,
            action: 'ORGANIZATION_SUSPENDED',
            orgId: row.orgId,
            payload: { via: 'import', organization: manager.name },
          },
        });
      }
    }
    await tx.memberImportCompany.update({
      where: { id: row.id },
      data: { withdrawnAt: now },
    });
    await audit.logEvent({
      tenantId: manager.id,
      userId: input.actorUserId,
      eventType: 'MEMBER_IMPORT_WITHDRAWN',
      payload: { organization: row.org.name },
    });
  });
  return view({ ...row, withdrawnAt: now }, 'WITHDRAWN');
}
