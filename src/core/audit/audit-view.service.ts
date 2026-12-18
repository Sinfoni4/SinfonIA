import { readPracticePayload } from '../practice/practice.payload.js';

import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * The activity log of an organization for its administrators (P13, docs/PROGETTO_FRONTEND_V2.md
 * §3). Events are stored with free payloads: only a fixed list of plain fields leaves the server,
 * people are shown by email (never placeholder emails of chat accounts) and practices by name.
 * Identifiers of sessions, outbox messages or invitations are never shown.
 */

const SHOWN_FIELDS = [
  'role',
  // The demo login (DEMO_LOGIN): the code was shown on screen, not sent by email.
  'demo',
  'from',
  'to',
  'permission',
  'channel',
  'scope',
  'rows',
  'category',
  'dueDate',
  'name',
  'frequency',
  'scheduledExport',
  // Done by the platform console (FE7), whose administrator is not a member.
  'byPlatform',
  // A1: «confirmed» or «corrected»; the values themselves are never in the audit.
  'outcome',
  // H10: the topic of a request to an operator (a button, never free text).
  'topic',
  // A4: a practice given back to nobody.
  'unassigned',
  // MF9: the other organization of a membership, and which side acted.
  'organization',
  'by',
  // MF8: what a delegation allows and what was done through it (never data of the practices).
  'operations',
  'action',
  // A05: the step of the module set on a practice, or cleared.
  'subState',
  'cleared',
  // AGX-02: an identifier «set» or «removed», never its value.
  'taxCode',
  'vatNumber',
  // AGX-05: which expected document of the practice a file is (a key of the module).
  'expectedKey',
  // AGX-10: the chat account shortened (last digits), never the whole id.
  'ref',
  // The background of the Telegram Mini App (#rrggbb or «default»).
  'miniAppBackground',
  // Fase 2B: a practice saved as a draft; a withdrawn comment that was an internal note.
  'draft',
  'internal',
  // Fase 2C: a deadline that follows a document or a practice («document», «practice»), and the
  // quiet hours of the organization (on or off, first and last hour).
  'source',
  'quietHours',
  'quietFrom',
  'quietTo',
  // Fase 2C-2: the reminder and «sollecito» days (as text), operators reminded (the chat preferred
  // for notices uses «from» and «to», listed above).
  'reminderDays',
  'overdueDays',
  'remindOperators',
  // Fase 2D: the kind of a communication (SERVICE, INFO), confidential, informative ones received.
  'kind',
  'confidential',
  'enabled',
  // Fase 2E-2: a quota warning (threshold in percent, used, quota).
  'threshold',
  'used',
  'quota',
  // Fase 3A: the parcel of a link of a plot, its area (in hectares, as text), the imported file,
  // and a change made through a delegation.
  'parcel',
  'area',
  'fileName',
  'byDelegation',
  // Fase 3C: the campaign of a crop plan and the number of an approved version.
  'campaign',
  'version',
  // Fase 5A: the year of a CAP campaign, the code of an intervention, how many surfaces (the web
  // read them already; Fase 5C adds them here, where they were missing).
  'year',
  'code',
  'count',
  // Fase 5C: the code of a CAP rule in the checklist of a campaign.
  'rule',
] as const;

type ShownField = (typeof SHOWN_FIELDS)[number];

export type AuditPerson = {
  userId: string;
  email: string | null;
  /**
   * Fase DEL-ATT: a person who is not a member and acted through a delegation given by this
   * organization, with the delegated organization (null for a delegation to the person).
   */
  delegate?: { organization: string | null };
};

export type AuditEventView = {
  id: string;
  at: Date;
  type: string;
  actor: AuditPerson | null;
  /** The person the event is about (role change, revocation, delivery of an export). */
  target: AuditPerson | null;
  practice: { id: string; name: string | null } | null;
  /** Export period, when the event is an export. */
  period: string | null;
  details: Partial<Record<ShownField, string | number | boolean>>;
};

export type AuditPage = {
  items: AuditEventView[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
};

const PLACEHOLDER_EMAIL = /@local\.invalid$/i;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Fase DEL-ATT: the people among `userIds` who acted through a delegation given by the
 * organization: the delegated person, or a named person of a delegated organization, whatever the
 * state of the delegation now (the same rule that lets their events into the log). The latest
 * delegation names the organization. The organization already sees these people in «Deleghe».
 */
async function delegatesOf(
  prisma: PrismaClient,
  orgId: string,
  userIds: string[],
): Promise<Map<string, { email: string | null; organization: string | null }>> {
  const found = new Map<string, { email: string | null; organization: string | null }>();
  if (userIds.length === 0) return found;
  const grants = await prisma.accessGrant.findMany({
    where: {
      grantorOrgId: orgId,
      OR: [
        { granteeUserId: { in: userIds } },
        { beneficiaries: { some: { userId: { in: userIds } } } },
      ],
    },
    orderBy: { createdAt: 'desc' },
    select: {
      granteeUser: { select: { id: true, email: true } },
      granteeOrg: { select: { name: true } },
      beneficiaries: {
        where: { userId: { in: userIds } },
        select: { userId: true, user: { select: { email: true } } },
      },
    },
  });
  const email = (value: string) => (PLACEHOLDER_EMAIL.test(value) ? null : value);
  for (const g of grants) {
    if (g.granteeUser && userIds.includes(g.granteeUser.id) && !found.has(g.granteeUser.id)) {
      found.set(g.granteeUser.id, { email: email(g.granteeUser.email), organization: null });
    }
    for (const b of g.beneficiaries) {
      if (!found.has(b.userId)) {
        found.set(b.userId, {
          email: email(b.user.email),
          organization: g.granteeOrg?.name ?? null,
        });
      }
    }
  }
  return found;
}

export async function listAuditEvents(
  prisma: PrismaClient,
  input: {
    tenantId: string;
    page: number;
    limit: number;
    types?: string[];
    userId?: string;
    from?: Date;
    to?: Date;
  },
): Promise<AuditPage> {
  const where: Prisma.AuditLogWhereInput = {
    tenantId: input.tenantId,
    ...(input.types?.length ? { eventType: { in: input.types } } : {}),
    ...(input.userId ? { userId: input.userId } : {}),
    ...(input.from || input.to
      ? {
          createdAt: {
            ...(input.from ? { gte: input.from } : {}),
            ...(input.to ? { lte: input.to } : {}),
          },
        }
      : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (input.page - 1) * input.limit,
      take: input.limit,
      select: { id: true, createdAt: true, eventType: true, userId: true, payload: true },
    }),
  ]);

  const payloads = rows.map((r) => record(r.payload));
  const targetOf = (p: Record<string, unknown>) => text(p.targetUserId) ?? text(p.recipientUserId);

  // People and practices of this organization only: an id of elsewhere resolves to nothing.
  const userIds = new Set<string>();
  rows.forEach((r, i) => {
    if (r.userId) userIds.add(r.userId);
    const target = targetOf(payloads[i]);
    if (target) userIds.add(target);
  });
  const practiceIds = new Set(
    payloads.map((p) => text(p.practiceId)).filter((id): id is string => Boolean(id)),
  );
  const [members, practices] = await Promise.all([
    userIds.size
      ? prisma.membership.findMany({
          where: { orgId: input.tenantId, userId: { in: [...userIds] } },
          select: { userId: true, user: { select: { email: true } } },
        })
      : Promise.resolve([]),
    practiceIds.size
      ? prisma.practice.findMany({
          where: { tenantId: input.tenantId, id: { in: [...practiceIds] } },
          select: { id: true, payload: true },
        })
      : Promise.resolve([]),
  ]);
  const emails = new Map(
    members.map((m) => [m.userId, PLACEHOLDER_EMAIL.test(m.user.email) ? null : m.user.email]),
  );
  const delegates = await delegatesOf(
    prisma,
    input.tenantId,
    [...userIds].filter((id) => !emails.has(id)),
  );
  const names = new Map(practices.map((p) => [p.id, readPracticePayload(p.payload).name]));
  const person = (userId: string | undefined | null): AuditPerson | null => {
    if (!userId) return null;
    if (emails.has(userId)) return { userId, email: emails.get(userId) ?? null };
    const delegate = delegates.get(userId);
    return delegate
      ? { userId, email: delegate.email, delegate: { organization: delegate.organization } }
      : null;
  };

  const items = rows.map((r, i): AuditEventView => {
    const p = payloads[i];
    const details: AuditEventView['details'] = {};
    for (const key of SHOWN_FIELDS) {
      const value = p[key];
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        details[key] = value;
      }
    }
    const practiceId = text(p.practiceId);
    return {
      id: r.id,
      at: r.createdAt,
      type: r.eventType,
      actor: person(r.userId),
      target: person(targetOf(p)),
      // A deleted practice keeps its event, without a name.
      practice: practiceId ? { id: practiceId, name: names.get(practiceId) ?? null } : null,
      period: text(record(p.filter).type) ?? null,
      details,
    };
  });

  return {
    items,
    total,
    page: input.page,
    limit: input.limit,
    totalPages: Math.ceil(total / input.limit),
  };
}
