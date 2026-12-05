import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { NETWORK_TYPES, NetworkError } from '../network/network.service.js';
import { recordUsage } from '../usage/usage.service.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { CommunicationKind, PrismaClient } from '@prisma/client';

/**
 * Fase 2D (spec §2.7): a network writes to some of its member companies, one, a chosen few or all
 * of them. A company reads it (the first opening is recorded and shown to the network) and may
 * answer; only the network that wrote sees the answer. A communication is never edited: it can
 * only be withdrawn, and then whoever has not opened it no longer sees it.
 *
 * Authorization: an active membership (MEMBER_OF). A company may refuse the informative
 * communications of a network; the service ones always arrive. The log of both organizations says
 * what happened, never the text.
 *
 * Fase 6A-2: a CAA writes the same way to the companies that gave it an active delegation (to the
 * organization: the CAA as a whole); a company may refuse its informative communications too
 * (communication_preference), and answers only while the delegation is active.
 */

type Sender = { id: string; name: string; caa: boolean };

/** The organization that writes: a network (consortium, association) or a CAA. */
async function requireSender(db: PrismaLike, orgId: string): Promise<Sender> {
  const org = await db.tenant.findUnique({
    where: { id: orgId },
    select: { id: true, name: true, type: true },
  });
  if (!org) throw new NotFoundError('Organization not found');
  if (org.type === 'CAA') return { id: org.id, name: org.name, caa: true };
  if (!NETWORK_TYPES.includes(org.type)) {
    throw new NetworkError(
      'Funzione disponibile solo per reti, consorzi, associazioni e CAA',
      403,
      'NOT_A_NETWORK',
    );
  }
  return { id: org.id, name: org.name, caa: false };
}

/** The active delegations from companies to a CAA (to the organization), now. */
function activeCaaGrants(caaId: string, now: Date) {
  return {
    granteeType: 'ORGANIZATION' as const,
    granteeOrgId: caaId,
    status: 'ACTIVE' as const,
    validFrom: { lte: now },
    validUntil: { gt: now },
    grantor: { status: 'ACTIVE' as const, NOT: { disabledFeatures: { has: 'delegations' } } },
  };
}

type Audience = Array<{
  orgId: string;
  name: string;
  municipality: string | null;
  sector: string | null;
  infoCommunications: boolean;
}>;

/** The companies a sender can write to now, by name, with their choice on informative ones. */
async function audienceOf(db: PrismaLike, sender: Sender, only?: string[]): Promise<Audience> {
  if (!sender.caa) {
    const rows = await db.organizationRelation.findMany({
      where: {
        parentOrgId: sender.id,
        relationType: 'MEMBER_OF',
        status: 'ACTIVE',
        child: { status: 'ACTIVE' },
        ...(only ? { childOrgId: { in: only } } : {}),
      },
      orderBy: { child: { name: 'asc' } },
      select: {
        infoCommunications: true,
        child: { select: { id: true, name: true, municipality: true, sector: true } },
      },
    });
    return rows.map((r) => ({
      orgId: r.child.id,
      name: r.child.name,
      municipality: r.child.municipality,
      sector: r.child.sector,
      infoCommunications: r.infoCommunications,
    }));
  }
  const grants = await db.accessGrant.findMany({
    where: {
      ...activeCaaGrants(sender.id, new Date()),
      ...(only ? { grantorOrgId: { in: only } } : {}),
    },
    select: {
      grantor: { select: { id: true, name: true, municipality: true, sector: true } },
    },
  });
  const refused = new Set(
    (
      await db.communicationPreference.findMany({
        where: { senderOrgId: sender.id, infoCommunications: false },
        select: { orgId: true },
      })
    ).map((p) => p.orgId),
  );
  const seen = new Map<string, Audience[number]>();
  for (const { grantor: g } of grants) {
    seen.set(g.id, {
      orgId: g.id,
      name: g.name,
      municipality: g.municipality,
      sector: g.sector,
      infoCommunications: !refused.has(g.id),
    });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, 'it'));
}

/** Whether a company can still answer a sender: member of the network, or delegating the CAA. */
async function stillLinked(db: PrismaLike, senderOrgId: string, orgId: string): Promise<boolean> {
  const [member, grant] = await Promise.all([
    db.organizationRelation.findFirst({
      where: {
        parentOrgId: senderOrgId,
        childOrgId: orgId,
        relationType: 'MEMBER_OF',
        status: 'ACTIVE',
      },
      select: { id: true },
    }),
    db.accessGrant.findFirst({
      where: { ...activeCaaGrants(senderOrgId, new Date()), grantorOrgId: orgId },
      select: { id: true },
    }),
  ]);
  return member !== null || grant !== null;
}

export const COMMUNICATION_SENT = 'COMMUNICATION_SENT';
export const COMMUNICATION_REPLIED = 'COMMUNICATION_REPLIED';

export const MAX_TITLE = 120;
export const MAX_BODY = 4000;
export const MAX_REPLY = 2000;
export const MAX_RECIPIENTS = 500;
const SHORT_ID = 8;

export const COMMUNICATION_KINDS = [
  'SERVICE',
  'INFO',
] as const satisfies readonly CommunicationKind[];

export class CommunicationError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 409 = 400,
    readonly code = 'COMMUNICATION_INVALID',
  ) {
    super(message);
    this.name = 'CommunicationError';
  }
}

/** Payload of the outbox message that tells one company about a communication. */
export type CommunicationSentPayload = { communicationId: string; orgId: string };
/** Payload of the outbox message that tells the network about an answer. */
export type CommunicationRepliedPayload = { communicationId: string; replyId: string };

export type SentSummary = {
  id: string;
  shortId: string;
  kind: CommunicationKind;
  title: string;
  confidential: boolean;
  createdAt: Date;
  withdrawnAt: Date | null;
  recipients: number;
  read: number;
  replies: number;
};

export type SentDetail = SentSummary & {
  body: string;
  companies: Array<{
    orgId: string;
    name: string;
    municipality: string | null;
    readAt: Date | null;
  }>;
  answers: Array<{
    id: string;
    orgId: string;
    organization: string;
    body: string;
    createdAt: Date;
  }>;
};

export type ReceivedSummary = {
  id: string;
  shortId: string;
  network: string;
  kind: CommunicationKind;
  title: string;
  confidential: boolean;
  createdAt: Date;
  readAt: Date | null;
  withdrawn: boolean;
};

export type ReceivedDetail = ReceivedSummary & {
  body: string;
  /** The network can still be answered: not withdrawn, membership still active. */
  canReply: boolean;
  answers: Array<{ id: string; body: string; createdAt: Date }>;
};

function clean(text: string, max: number, label: string): string {
  const value = text.replace(/\r\n/g, '\n').trim();
  if (value.length === 0) throw new CommunicationError(`${label}: scrivi qualcosa`);
  if (value.length > max) {
    throw new CommunicationError(`${label}: al massimo ${max} caratteri`);
  }
  return value;
}

/**
 * Sends a communication. `recipients`: every active member, or the chosen ones (all of them must
 * be active members). Informative ones skip the companies that refused them from this network.
 */
export async function sendCommunication(
  prisma: PrismaClient,
  input: {
    /** The sender: a network or (Fase 6A-2) a CAA. */
    networkId: string;
    actorUserId: string;
    kind: CommunicationKind;
    title: string;
    body: string;
    confidential?: boolean;
    recipients: { all: true } | { orgIds: string[] };
  },
): Promise<{ id: string; recipients: number; skipped: number }> {
  const title = clean(input.title, MAX_TITLE, 'Titolo').replace(/\s+/g, ' ');
  const body = clean(input.body, MAX_BODY, 'Testo');
  return withTransaction(prisma, async (tx) => {
    const network = await requireSender(tx, input.networkId);
    const chosen = 'orgIds' in input.recipients ? [...new Set(input.recipients.orgIds)] : null;
    if (chosen && chosen.length === 0) throw new CommunicationError('Scegli almeno un’azienda');
    if (chosen && chosen.length > MAX_RECIPIENTS) {
      throw new CommunicationError(`Al massimo ${MAX_RECIPIENTS} aziende per invio`);
    }
    const members = (await audienceOf(tx, network, chosen ?? undefined)).map((m) => ({
      childOrgId: m.orgId,
      infoCommunications: m.infoCommunications,
    }));
    if (chosen && members.length !== chosen.length) {
      throw new CommunicationError(
        network.caa
          ? 'Alcune aziende scelte non hanno più una delega attiva al CAA: ricarica la pagina'
          : 'Alcune aziende scelte non aderiscono più alla rete: ricarica la pagina',
        409,
        'NOT_A_MEMBER',
      );
    }
    const reached = members.filter((m) => input.kind === 'SERVICE' || m.infoCommunications);
    if (reached.length === 0) {
      throw new CommunicationError(
        members.length === 0
          ? network.caa
            ? 'Nessuna azienda ha una delega attiva al CAA'
            : 'La rete non ha aziende aderenti attive'
          : network.caa
            ? 'Nessuna delle aziende scelte riceve comunicazioni informative dal CAA'
            : 'Nessuna delle aziende scelte riceve comunicazioni informative dalla rete',
      );
    }
    if (reached.length > MAX_RECIPIENTS) {
      throw new CommunicationError(`Al massimo ${MAX_RECIPIENTS} aziende per invio`);
    }
    const communication = await tx.communication.create({
      data: {
        senderOrgId: input.networkId,
        createdBy: input.actorUserId,
        kind: input.kind,
        title,
        body,
        confidential: input.confidential ?? false,
      },
      select: { id: true },
    });
    await tx.communicationRecipient.createMany({
      data: reached.map((m) => ({ communicationId: communication.id, orgId: m.childOrgId })),
    });
    // One notice per company: its own quiet hours, its own administrators.
    await tx.outboxMessage.createMany({
      data: reached.map((m) => ({
        tenantId: m.childOrgId,
        eventType: COMMUNICATION_SENT,
        payload: { communicationId: communication.id, orgId: m.childOrgId },
      })),
    });
    // Fase 2E-2: counted to the network that writes, one per company reached.
    await recordUsage(tx, [
      {
        key: `communication:${communication.id}`,
        tenantId: input.networkId,
        userId: input.actorUserId,
        kind: 'COMMUNICATION_SENT',
        quantity: reached.length,
      },
    ]);
    const audit = new AuditService(tx);
    await audit.logEvent({
      tenantId: input.networkId,
      userId: input.actorUserId,
      eventType: 'COMMUNICATION_SENT',
      payload: {
        communicationId: communication.id,
        kind: input.kind,
        rows: reached.length,
        ...(input.confidential ? { confidential: true } : {}),
      },
    });
    for (const m of reached) {
      await audit.logEvent({
        tenantId: m.childOrgId,
        userId: null,
        eventType: 'COMMUNICATION_RECEIVED',
        payload: {
          communicationId: communication.id,
          kind: input.kind,
          organization: network.name,
        },
      });
    }
    return {
      id: communication.id,
      recipients: reached.length,
      skipped: members.length - reached.length,
    };
  });
}

const SUMMARY_SELECT = {
  id: true,
  kind: true,
  title: true,
  confidential: true,
  createdAt: true,
  withdrawnAt: true,
  _count: { select: { recipients: true, replies: true } },
} as const;

export type CommunicationTarget = {
  orgId: string;
  name: string;
  municipality: string | null;
  sector: string | null;
  /** False: the company refused the informative communications of this network. */
  infoCommunications: boolean;
};

/**
 * The companies a network can write to: its active members, with their minimal profile only.
 * Fase 6A-2: for a CAA, the companies with an active delegation to it.
 */
export async function listTargets(
  prisma: PrismaClient,
  networkId: string,
): Promise<CommunicationTarget[]> {
  return audienceOf(prisma, await requireSender(prisma, networkId));
}

/** What a network sent, newest first. */
export async function listSent(
  prisma: PrismaClient,
  networkId: string,
  query: { limit?: number; before?: Date } = {},
): Promise<SentSummary[]> {
  const rows = await prisma.communication.findMany({
    where: { senderOrgId: networkId, ...(query.before ? { createdAt: { lt: query.before } } : {}) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: Math.min(Math.max(query.limit ?? 50, 1), 100),
    select: SUMMARY_SELECT,
  });
  const read = rows.length
    ? await prisma.communicationRecipient.groupBy({
        by: ['communicationId'],
        where: { communicationId: { in: rows.map((r) => r.id) }, readAt: { not: null } },
        _count: { _all: true },
      })
    : [];
  const readOf = new Map(read.map((r) => [r.communicationId, r._count._all]));
  return rows.map((r) => ({
    id: r.id,
    shortId: r.id.slice(0, SHORT_ID),
    kind: r.kind,
    title: r.title,
    confidential: r.confidential,
    createdAt: r.createdAt,
    withdrawnAt: r.withdrawnAt,
    recipients: r._count.recipients,
    read: readOf.get(r.id) ?? 0,
    replies: r._count.replies,
  }));
}

/** One communication of the network, with who read it and the answers. */
export async function getSent(
  prisma: PrismaClient,
  networkId: string,
  id: string,
): Promise<SentDetail> {
  const row = await prisma.communication.findFirst({
    where: { id, senderOrgId: networkId },
    select: {
      ...SUMMARY_SELECT,
      body: true,
      recipients: {
        orderBy: { org: { name: 'asc' } },
        select: {
          orgId: true,
          readAt: true,
          org: { select: { name: true, municipality: true } },
        },
      },
      replies: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          orgId: true,
          body: true,
          createdAt: true,
          org: { select: { name: true } },
        },
      },
    },
  });
  if (!row) throw new NotFoundError('Communication not found');
  return {
    id: row.id,
    shortId: row.id.slice(0, SHORT_ID),
    kind: row.kind,
    title: row.title,
    confidential: row.confidential,
    createdAt: row.createdAt,
    withdrawnAt: row.withdrawnAt,
    recipients: row._count.recipients,
    read: row.recipients.filter((r) => r.readAt).length,
    replies: row._count.replies,
    body: row.body,
    companies: row.recipients.map((r) => ({
      orgId: r.orgId,
      name: r.org.name,
      municipality: r.org.municipality,
      readAt: r.readAt,
    })),
    answers: row.replies.map((r) => ({
      id: r.id,
      orgId: r.orgId,
      organization: r.org.name,
      body: r.body,
      createdAt: r.createdAt,
    })),
  };
}

/** Withdraws a communication: whoever has not opened it no longer sees it. */
export async function withdrawCommunication(
  prisma: PrismaClient,
  input: { networkId: string; id: string; actorUserId: string },
): Promise<{ withdrawnAt: Date }> {
  return withTransaction(prisma, async (tx) => {
    const now = new Date();
    const updated = await tx.communication.updateMany({
      where: { id: input.id, senderOrgId: input.networkId, withdrawnAt: null },
      data: { withdrawnAt: now, withdrawnBy: input.actorUserId },
    });
    if (updated.count === 0) {
      const exists = await tx.communication.findFirst({
        where: { id: input.id, senderOrgId: input.networkId },
        select: { id: true },
      });
      if (!exists) throw new NotFoundError('Communication not found');
      throw new CommunicationError('La comunicazione è già stata ritirata', 409, 'WITHDRAWN');
    }
    await new AuditService(tx).logEvent({
      tenantId: input.networkId,
      userId: input.actorUserId,
      eventType: 'COMMUNICATION_WITHDRAWN',
      payload: { communicationId: input.id },
    });
    return { withdrawnAt: now };
  });
}

/** A withdrawn communication stays visible only to the companies that had opened it. */
const VISIBLE = { OR: [{ communication: { withdrawnAt: null } }, { readAt: { not: null } }] };

/** What a company received, newest first. */
export async function listReceived(
  prisma: PrismaClient,
  orgId: string,
  query: { unread?: boolean; limit?: number; before?: Date } = {},
): Promise<ReceivedSummary[]> {
  const rows = await prisma.communicationRecipient.findMany({
    where: {
      orgId,
      ...VISIBLE,
      ...(query.unread ? { readAt: null } : {}),
      ...(query.before ? { createdAt: { lt: query.before } } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: Math.min(Math.max(query.limit ?? 50, 1), 100),
    select: {
      readAt: true,
      communication: {
        select: {
          id: true,
          kind: true,
          title: true,
          confidential: true,
          createdAt: true,
          withdrawnAt: true,
          sender: { select: { name: true } },
        },
      },
    },
  });
  return rows.map(({ readAt, communication: c }) => ({
    id: c.id,
    shortId: c.id.slice(0, SHORT_ID),
    network: c.sender.name,
    kind: c.kind,
    title: c.title,
    confidential: c.confidential,
    createdAt: c.createdAt,
    readAt,
    withdrawn: c.withdrawnAt !== null,
  }));
}

/** Fase 2E: whether a company belongs to a network or received communications (for its menu). */
export async function hasCommunications(prisma: PrismaClient, orgId: string): Promise<boolean> {
  const now = new Date();
  const [member, received, caa] = await Promise.all([
    prisma.organizationRelation.findFirst({
      where: { childOrgId: orgId, relationType: 'MEMBER_OF', status: 'ACTIVE' },
      select: { id: true },
    }),
    prisma.communicationRecipient.findFirst({ where: { orgId }, select: { id: true } }),
    // Fase 6A-2: a company that delegates a CAA can hear from it.
    prisma.accessGrant.findFirst({
      where: {
        grantorOrgId: orgId,
        granteeType: 'ORGANIZATION',
        status: 'ACTIVE',
        validUntil: { gt: now },
        granteeOrg: { type: 'CAA', status: 'ACTIVE' },
      },
      select: { id: true },
    }),
  ]);
  return member !== null || received !== null || caa !== null;
}

export async function countUnread(prisma: PrismaClient, orgId: string): Promise<number> {
  return prisma.communicationRecipient.count({
    where: { orgId, readAt: null, communication: { withdrawnAt: null } },
  });
}

/** The communication id from a short code of the company's ones (as written in chat). */
export async function resolveReceivedCode(
  prisma: PrismaClient,
  orgId: string,
  code: string,
): Promise<string> {
  const value = code.trim().toLowerCase();
  if (!/^[0-9a-f-]{6,36}$/.test(value)) throw new NotFoundError('Communication not found');
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT c."id" FROM "communication" c
    JOIN "communication_recipient" r ON r."communication_id" = c."id"
    WHERE r."org_id" = ${orgId}::uuid AND c."id"::text LIKE ${`${value}%`}
      AND (c."withdrawn_at" IS NULL OR r."read_at" IS NOT NULL)
    LIMIT 2`;
  if (rows.length !== 1 || !rows[0]) throw new NotFoundError('Communication not found');
  return rows[0].id;
}

/**
 * Opens a communication for a person of the company: the first opening marks it as read (for the
 * whole company) and is recorded.
 */
export async function openReceived(
  prisma: PrismaClient,
  input: { orgId: string; id: string; userId: string; markRead?: boolean },
): Promise<ReceivedDetail> {
  const row = await prisma.communicationRecipient.findFirst({
    where: { orgId: input.orgId, communicationId: input.id, ...VISIBLE },
    select: {
      id: true,
      readAt: true,
      communication: {
        select: {
          id: true,
          senderOrgId: true,
          kind: true,
          title: true,
          body: true,
          confidential: true,
          createdAt: true,
          withdrawnAt: true,
          sender: { select: { name: true } },
          replies: {
            where: { orgId: input.orgId },
            orderBy: { createdAt: 'asc' },
            select: { id: true, body: true, createdAt: true },
          },
        },
      },
    },
  });
  if (!row) throw new NotFoundError('Communication not found');
  let readAt = row.readAt;
  if (!readAt && input.markRead !== false) {
    const now = new Date();
    const marked = await prisma.communicationRecipient.updateMany({
      where: { id: row.id, readAt: null },
      data: { readAt: now, readBy: input.userId },
    });
    if (marked.count === 1) {
      readAt = now;
      await new AuditService(prisma).logEvent({
        tenantId: input.orgId,
        userId: input.userId,
        eventType: 'COMMUNICATION_READ',
        payload: { communicationId: input.id, organization: row.communication.sender.name },
      });
    }
  }
  const c = row.communication;
  const linked = await stillLinked(prisma, c.senderOrgId, input.orgId);
  return {
    id: c.id,
    shortId: c.id.slice(0, SHORT_ID),
    network: c.sender.name,
    kind: c.kind,
    title: c.title,
    body: c.body,
    confidential: c.confidential,
    createdAt: c.createdAt,
    readAt,
    withdrawn: c.withdrawnAt !== null,
    canReply: c.withdrawnAt === null && linked,
    answers: c.replies,
  };
}

/** The company answers; only the network that wrote reads it, and is told. */
export async function replyToCommunication(
  prisma: PrismaClient,
  input: { orgId: string; id: string; userId: string; body: string },
): Promise<{ id: string }> {
  const body = clean(input.body, MAX_REPLY, 'Risposta');
  return withTransaction(prisma, async (tx) => {
    const row = await tx.communicationRecipient.findFirst({
      where: { orgId: input.orgId, communicationId: input.id },
      select: {
        org: { select: { name: true } },
        communication: {
          select: { senderOrgId: true, withdrawnAt: true, sender: { select: { name: true } } },
        },
      },
    });
    if (!row || (row.communication.withdrawnAt !== null && !(await wasRead(tx, input)))) {
      throw new NotFoundError('Communication not found');
    }
    if (row.communication.withdrawnAt !== null) {
      throw new CommunicationError(
        'La comunicazione è stata ritirata da chi l’ha inviata',
        409,
        'WITHDRAWN',
      );
    }
    if (!(await stillLinked(tx, row.communication.senderOrgId, input.orgId))) {
      throw new CommunicationError(
        'L’azienda non aderisce più alla rete, o non ha più una delega attiva al CAA: non è possibile rispondere',
        403,
        'NOT_A_MEMBER',
      );
    }
    const reply = await tx.communicationReply.create({
      data: { communicationId: input.id, orgId: input.orgId, authorId: input.userId, body },
      select: { id: true },
    });
    await tx.outboxMessage.create({
      data: {
        tenantId: row.communication.senderOrgId,
        eventType: COMMUNICATION_REPLIED,
        payload: { communicationId: input.id, replyId: reply.id },
      },
    });
    const audit = new AuditService(tx);
    await audit.logEvent({
      tenantId: input.orgId,
      userId: input.userId,
      eventType: 'COMMUNICATION_REPLIED',
      payload: { communicationId: input.id, organization: row.communication.sender.name },
    });
    await audit.logEvent({
      tenantId: row.communication.senderOrgId,
      userId: null,
      eventType: 'COMMUNICATION_REPLY_RECEIVED',
      payload: { communicationId: input.id, organization: row.org.name },
    });
    return reply;
  });
}

async function wasRead(
  tx: Pick<PrismaClient, 'communicationRecipient'>,
  input: { orgId: string; id: string },
): Promise<boolean> {
  const r = await tx.communicationRecipient.findFirst({
    where: { orgId: input.orgId, communicationId: input.id, readAt: { not: null } },
    select: { id: true },
  });
  return r !== null;
}

/**
 * The company chooses whether to receive the informative communications of one of its networks
 * (the service ones always arrive). Recorded in the log of both.
 */
export async function setInfoCommunications(
  prisma: PrismaClient,
  input: { relationId: string; orgId: string; actorUserId: string; enabled: boolean },
): Promise<{ infoCommunications: boolean }> {
  return withTransaction(prisma, async (tx) => {
    const relation = await tx.organizationRelation.findFirst({
      where: { id: input.relationId, childOrgId: input.orgId, relationType: 'MEMBER_OF' },
      select: {
        infoCommunications: true,
        parentOrgId: true,
        parent: { select: { name: true } },
        child: { select: { name: true } },
      },
    });
    if (!relation) throw new NotFoundError('Membership not found');
    if (relation.infoCommunications === input.enabled) {
      return { infoCommunications: input.enabled };
    }
    await tx.organizationRelation.update({
      where: { id: input.relationId },
      data: { infoCommunications: input.enabled },
    });
    const audit = new AuditService(tx);
    await audit.logEvent({
      tenantId: input.orgId,
      userId: input.actorUserId,
      eventType: 'NETWORK_INFO_COMMUNICATIONS_CHANGED',
      payload: {
        relationId: input.relationId,
        organization: relation.parent.name,
        enabled: input.enabled,
      },
    });
    await audit.logEvent({
      tenantId: relation.parentOrgId,
      userId: null,
      eventType: 'NETWORK_INFO_COMMUNICATIONS_CHANGED',
      payload: {
        relationId: input.relationId,
        organization: relation.child.name,
        enabled: input.enabled,
      },
    });
    return { infoCommunications: input.enabled };
  });
}

/**
 * Fase 6A-2: the company chooses whether to receive the informative communications of a CAA it
 * delegated (the service ones always arrive), from the delegation. Recorded in the log of both.
 */
export async function setCaaInfoCommunications(
  prisma: PrismaClient,
  input: { grantId: string; orgId: string; actorUserId: string; enabled: boolean },
): Promise<{ infoCommunications: boolean }> {
  return withTransaction(prisma, async (tx) => {
    const grant = await tx.accessGrant.findFirst({
      where: { id: input.grantId, grantorOrgId: input.orgId },
      select: {
        grantor: { select: { name: true } },
        granteeOrg: { select: { id: true, name: true, type: true } },
      },
    });
    if (!grant) throw new NotFoundError('Delegation not found');
    const caa = grant.granteeOrg;
    if (caa?.type !== 'CAA') {
      throw new CommunicationError('Questa scelta vale solo per le deleghe a un CAA');
    }
    const current = await tx.communicationPreference.findUnique({
      where: { orgId_senderOrgId: { orgId: input.orgId, senderOrgId: caa.id } },
      select: { infoCommunications: true },
    });
    if ((current?.infoCommunications ?? true) === input.enabled) {
      return { infoCommunications: input.enabled };
    }
    await tx.communicationPreference.upsert({
      where: { orgId_senderOrgId: { orgId: input.orgId, senderOrgId: caa.id } },
      create: {
        orgId: input.orgId,
        senderOrgId: caa.id,
        infoCommunications: input.enabled,
        updatedBy: input.actorUserId,
      },
      update: { infoCommunications: input.enabled, updatedBy: input.actorUserId },
    });
    const audit = new AuditService(tx);
    await audit.logEvent({
      tenantId: input.orgId,
      userId: input.actorUserId,
      eventType: 'CAA_INFO_COMMUNICATIONS_CHANGED',
      payload: { grantId: input.grantId, organization: caa.name, enabled: input.enabled },
    });
    await audit.logEvent({
      tenantId: caa.id,
      userId: null,
      eventType: 'CAA_INFO_COMMUNICATIONS_CHANGED',
      payload: { grantId: input.grantId, organization: grant.grantor.name, enabled: input.enabled },
    });
    return { infoCommunications: input.enabled };
  });
}

/** Fase 6A-2: the companies that refused the informative communications of these CAAs. */
export async function caaInfoRefusals(
  db: PrismaLike,
  orgId: string,
  caaIds: readonly string[],
): Promise<Set<string>> {
  if (caaIds.length === 0) return new Set();
  const rows = await db.communicationPreference.findMany({
    where: { orgId, senderOrgId: { in: [...caaIds] }, infoCommunications: false },
    select: { senderOrgId: true },
  });
  return new Set(rows.map((r) => r.senderOrgId));
}
