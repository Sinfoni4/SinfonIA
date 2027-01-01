import { Prisma } from '@prisma/client';

import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import {
  hasRegister,
  profileDefinitionOf,
  SECTOR_FEATURES,
  sectorFeatureApplies,
  type SectorFeature,
} from '../../modules/registry.js';
import { permitsAll, type Principal } from '../authz/authorization.service.js';
import { administratorWho } from '../authz/notice-audience.js';
import {
  isPlatformAdmin,
  platformStaffRole,
  type PlatformPrincipal,
  type PlatformStaffRole,
} from '../authz/platform.js';
import { featureEnabled, featureOf } from '../features/features.js';
import { readPracticePayload } from '../practice/practice.payload.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { Permission } from '../authz/permissions.js';
import type { PlatformAccessStatus, PrismaClient } from '@prisma/client';

/**
 * A3-4 (docs/consolidamento/A3_PIANO.md): who works on the platform reads the data of a company
 * only while one of its administrators lets them: some parts, some hours, never to change
 * anything. The company ends it when it wants and sees everything that was read.
 */

/** In the outbox: who hears of it is decided when the notice leaves. */
export const PLATFORM_ACCESS = 'PLATFORM_ACCESS';
export type PlatformAccessPayload = {
  accessId: string;
  step: 'requested' | 'accepted' | 'refused';
};

type PartDefinition = {
  label: string;
  /** What whoever accepts must have on everything. */
  permission: Permission;
  /** The function of the sector that must be on, in the dashboard. */
  sector?: SectorFeature;
};
const ofSector = (sector: SectorFeature, label: string): PartDefinition => ({
  label,
  permission: `${sector}.read`,
  sector,
});

/** What can be asked: the same parts a delegation opens. */
export const ACCESS_PARTS: Readonly<Record<string, PartDefinition>> = {
  practices: { label: 'Pratiche', permission: 'practice.read' },
  documents: { label: 'Archivio dei documenti (solo l’elenco)', permission: 'document.read' },
  profile: { label: 'Profilo aziendale', permission: 'organization.manage' },
  land: ofSector('land', 'Terreni'),
  pac: ofSector('pac_campaign', 'Campagne PAC'),
  calls: ofSector('grants', 'Bandi e contributi'),
  waste: ofSector('waste_records', 'Rifiuti e RENTRI'),
  food_safety: ofSector('food_safety', 'HACCP e autocontrollo'),
  winery: ofSector('winery', 'Cantina'),
  excise_refund: ofSector('excise_refund', 'Rimborso accise'),
  // The registers, each on its own.
  ...Object.fromEntries(
    SECTOR_FEATURES.filter((f) => hasRegister(f.id)).map((f) => [
      `sector:${f.id}`,
      ofSector(f.id, f.label),
    ]),
  ),
};

export const ACCESS_HOURS = { usual: 4, max: 24 } as const;
/** An answer within three days, then the request lapses. */
const ANSWER_MS = 3 * 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;
const LISTED = 50;
const LISTED_VIEWS = 500;

type Code =
  | 'PLATFORM_ACCESS_NOT_ALLOWED'
  | 'PLATFORM_ACCESS_INVALID'
  | 'PLATFORM_ACCESS_PART'
  | 'PLATFORM_ACCESS_ENDED';

const STATUS_OF: Record<Code, number> = {
  PLATFORM_ACCESS_NOT_ALLOWED: 409,
  PLATFORM_ACCESS_INVALID: 400,
  PLATFORM_ACCESS_PART: 403,
  PLATFORM_ACCESS_ENDED: 409,
};

export class PlatformAccessRequestError extends Error {
  readonly statusCode: number;
  constructor(
    message: string,
    readonly code: Code = 'PLATFORM_ACCESS_NOT_ALLOWED',
  ) {
    super(message);
    this.name = 'PlatformAccessRequestError';
    this.statusCode = STATUS_OF[code];
  }
}

export type AccessPart = { id: string; label: string };

const partView = (id: string): AccessPart => ({ id, label: ACCESS_PARTS[id]?.label ?? id });

const ORG_PARTS = { module: true, enabledFeatures: true, disabledFeatures: true } as const;
type OrgParts = {
  module: string | null;
  enabledFeatures: readonly string[];
  disabledFeatures: readonly string[];
};

/** The parts a company has: those of a function that is off, or of another sector, are not there. */
export function partsOffered(org: OrgParts): string[] {
  return Object.entries(ACCESS_PARTS)
    .filter(([id, { permission, sector }]) => {
      if (id === 'profile') return profileDefinitionOf(org.module ?? '') !== undefined;
      if (sector) {
        return (
          org.enabledFeatures.includes(sector) && sectorFeatureApplies(sector, org.module ?? '')
        );
      }
      const feature = featureOf(permission);
      return !feature || featureEnabled(org.disabledFeatures, feature);
    })
    .map(([id]) => id);
}

/**
 * The administrators who may answer, without who asked: those who manage the company and may give
 * delegations, whether or not that function is on. A custom role must have both.
 */
export function administratorsWhoAnswer(
  prisma: PrismaLike,
  orgId: string,
  exceptUserIds: readonly string[],
): Promise<Array<{ id: string; email: string }>> {
  return prisma.user.findMany({
    where: {
      status: 'ACTIVE',
      id: { notIn: [...exceptUserIds] },
      memberships: {
        some: {
          orgId,
          status: 'ACTIVE',
          AND: [administratorWho('organization.manage'), administratorWho('grant.issue')],
        },
      },
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true, email: true },
  });
}

/** Whether a person of the company may answer; seeing and closing is of every administrator. */
export function mayAnswer(principal: Principal): boolean {
  return permitsAll(principal, 'organization.manage') && permitsAll(principal, 'grant.issue');
}

const PERSON = { select: { email: true } } as const;
const INCLUDE = {
  org: { select: { name: true } },
  requester: { select: { email: true, platformRole: true } },
  decider: PERSON,
  closer: PERSON,
} satisfies Prisma.PlatformAccessInclude;
type Row = Prisma.PlatformAccessGetPayload<{ include: typeof INCLUDE }>;

export type PlatformAccessView = {
  id: string;
  organization: { id: string; name: string };
  requester: { email: string; staff: PlatformStaffRole | null };
  reason: string;
  requestedParts: AccessPart[];
  requestedHours: number;
  status: PlatformAccessStatus;
  createdAt: string;
  answerBy: string;
  decidedBy: string | null;
  decidedAt: string | null;
  grantedParts: AccessPart[];
  validUntil: string | null;
  closedBy: string | null;
  closedAt: string | null;
};

/** What it is now: a request without an answer and an access past its end are over by themselves. */
function statusAt(
  row: Pick<Row, 'status' | 'answerBy' | 'validUntil'>,
  now: Date,
): PlatformAccessStatus {
  if (row.status === 'PENDING' && row.answerBy <= now) return 'EXPIRED';
  if (row.status === 'ACTIVE' && (!row.validUntil || row.validUntil <= now)) return 'EXPIRED';
  return row.status;
}

function toView(row: Row, now: Date): PlatformAccessView {
  return {
    id: row.id,
    organization: { id: row.orgId, name: row.org.name },
    requester: {
      email: row.requester.email,
      staff: platformStaffRole(row.requester.platformRole),
    },
    reason: row.reason,
    requestedParts: row.requestedParts.map(partView),
    requestedHours: row.requestedHours,
    status: statusAt(row, now),
    createdAt: row.createdAt.toISOString(),
    answerBy: row.answerBy.toISOString(),
    decidedBy: row.decider?.email ?? null,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    grantedParts: row.grantedParts.map(partView),
    validUntil: row.validUntil?.toISOString() ?? null,
    closedBy: row.closer?.email ?? null,
    closedAt: row.closedAt?.toISOString() ?? null,
  };
}

/** In both logs: the platform's, and the company's with the person of the company who acted. */
async function log(
  tx: Prisma.TransactionClient,
  entry: {
    orgId: string;
    event: string;
    accessId: string;
    platformUserId?: string;
    companyUserId?: string;
  },
): Promise<void> {
  const payload = { accessId: entry.accessId };
  await tx.platformAuditLog.create({
    data: {
      actorUserId: entry.platformUserId ?? null,
      action: entry.event,
      orgId: entry.orgId,
      payload,
    },
  });
  await new AuditService(tx).logEvent({
    tenantId: entry.orgId,
    userId: entry.companyUserId ?? null,
    eventType: entry.event,
    payload: { ...(entry.companyUserId ? {} : { byPlatform: true }), ...payload },
  });
}

const queue = (tx: Prisma.TransactionClient, orgId: string, payload: PlatformAccessPayload) =>
  tx.outboxMessage.create({ data: { tenantId: orgId, eventType: PLATFORM_ACCESS, payload } });

// --- the console ----------------------------------------------------------------------------------

/** What the console shows of a company: what can be asked, and one's own requests. */
export async function consoleAccesses(
  prisma: PrismaClient,
  orgId: string,
  userId: string,
  now = new Date(),
): Promise<{ parts: AccessPart[]; items: PlatformAccessView[] }> {
  const org = await prisma.tenant.findUnique({
    where: { id: orgId },
    select: ORG_PARTS,
  });
  if (!org) throw new NotFoundError('Organization not found');
  const rows = await prisma.platformAccess.findMany({
    where: { orgId, requestedBy: userId },
    include: INCLUDE,
    orderBy: { createdAt: 'desc' },
    take: LISTED,
  });
  return { parts: partsOffered(org).map(partView), items: rows.map((r) => toView(r, now)) };
}

/** The accesses open now of a person of the platform, for the notice always on their screen. */
export async function openAccesses(
  prisma: PrismaClient,
  userId: string,
  now = new Date(),
): Promise<PlatformAccessView[]> {
  const rows = await prisma.platformAccess.findMany({
    where: {
      requestedBy: userId,
      status: 'ACTIVE',
      validUntil: { gt: now },
      org: { status: 'ACTIVE' },
    },
    include: INCLUDE,
    orderBy: { validUntil: 'asc' },
  });
  return rows.map((r) => toView(r, now));
}

export async function requestAccess(
  prisma: PrismaClient,
  person: Pick<PlatformPrincipal, 'userId'>,
  input: { orgId: string; parts: string[]; hours: number; reason: string },
  now = new Date(),
): Promise<PlatformAccessView> {
  const parts = [...new Set(input.parts)];
  const { orgId } = input;
  try {
    return await withTransaction(prisma, async (tx) => {
      const org = await tx.tenant.findUnique({
        where: { id: orgId },
        select: { status: true, ...ORG_PARTS },
      });
      if (!org) throw new NotFoundError('Organization not found');
      if (org.status !== 'ACTIVE') {
        throw new PlatformAccessRequestError('L’organizzazione non è attiva');
      }
      const offered = partsOffered(org);
      if (parts.length === 0 || parts.some((p) => !offered.includes(p))) {
        throw new PlatformAccessRequestError(
          'Scegli almeno una delle parti attive nell’organizzazione',
          'PLATFORM_ACCESS_INVALID',
        );
      }
      // A request nobody answered leaves room for a new one.
      await tx.platformAccess.updateMany({
        where: { orgId, requestedBy: person.userId, status: 'PENDING', answerBy: { lte: now } },
        data: { status: 'EXPIRED' },
      });
      const open = await tx.platformAccess.findFirst({
        where: {
          orgId,
          requestedBy: person.userId,
          OR: [{ status: 'PENDING' }, { status: 'ACTIVE', validUntil: { gt: now } }],
        },
        select: { status: true },
      });
      if (open) throw alreadyOpen(open.status);
      if ((await administratorsWhoAnswer(tx, orgId, [person.userId])).length === 0) {
        throw new PlatformAccessRequestError(
          'Nell’organizzazione non c’è un altro amministratore che possa rispondere alla richiesta',
        );
      }
      const row = await tx.platformAccess.create({
        data: {
          orgId,
          requestedBy: person.userId,
          reason: input.reason,
          requestedParts: parts,
          requestedHours: input.hours,
          answerBy: new Date(now.getTime() + ANSWER_MS),
        },
        include: INCLUDE,
      });
      await log(tx, {
        orgId,
        event: 'PLATFORM_ACCESS_REQUESTED',
        accessId: row.id,
        platformUserId: person.userId,
      });
      await queue(tx, orgId, { accessId: row.id, step: 'requested' });
      return toView(row, now);
    });
  } catch (err: unknown) {
    // Two requests at the same moment: the database keeps one.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw alreadyOpen('PENDING');
    }
    throw err;
  }
}

const alreadyOpen = (status: PlatformAccessStatus) =>
  new PlatformAccessRequestError(
    status === 'PENDING'
      ? 'Hai già una richiesta in attesa per questa organizzazione'
      : 'Hai già un accesso aperto a questa organizzazione: chiudilo prima di chiederne un altro',
  );

/** Who asked withdraws the request, or closes the access before its end. */
export async function endOwnAccess(
  prisma: PrismaClient,
  userId: string,
  id: string,
  now = new Date(),
): Promise<void> {
  await withTransaction(prisma, async (tx) => {
    const row = await tx.platformAccess.findFirst({
      where: { id, requestedBy: userId },
      select: { orgId: true },
    });
    if (!row) throw new NotFoundError('Access not found');
    const end = { closedBy: userId, closedAt: now };
    const own = { id, orgId: row.orgId, requestedBy: userId };
    const withdrawn = await tx.platformAccess.updateMany({
      where: { ...own, status: 'PENDING', answerBy: { gt: now } },
      data: { status: 'WITHDRAWN', ...end },
    });
    const closed =
      withdrawn.count === 0 &&
      (await tx.platformAccess.updateMany({
        where: { ...own, status: 'ACTIVE', validUntil: { gt: now } },
        data: { status: 'CLOSED', ...end },
      }));
    if (closed && closed.count === 0) throw ended();
    await log(tx, {
      orgId: row.orgId,
      event: withdrawn.count > 0 ? 'PLATFORM_ACCESS_WITHDRAWN' : 'PLATFORM_ACCESS_CLOSED',
      accessId: id,
      platformUserId: userId,
    });
  });
}

const ended = () =>
  new PlatformAccessRequestError(
    'Questa richiesta o questo accesso è già concluso',
    'PLATFORM_ACCESS_ENDED',
  );

// --- the company ----------------------------------------------------------------------------------

export async function companyAccesses(
  prisma: PrismaClient,
  orgId: string,
  now = new Date(),
): Promise<PlatformAccessView[]> {
  const rows = await prisma.platformAccess.findMany({
    where: { orgId },
    include: INCLUDE,
    orderBy: { createdAt: 'desc' },
    take: LISTED,
  });
  return rows.map((r) => toView(r, now));
}

export type AccessAnswer = { accept: false } | { accept: true; parts: string[]; hours: number };

export async function answerAccess(
  prisma: PrismaClient,
  principal: Principal,
  id: string,
  answer: AccessAnswer,
  now = new Date(),
): Promise<PlatformAccessView> {
  const { tenantId: orgId, userId } = principal;
  if (!mayAnswer(principal)) {
    throw new PlatformAccessRequestError(
      'Risponde un amministratore che può dare deleghe',
      'PLATFORM_ACCESS_PART',
    );
  }
  return withTransaction(prisma, async (tx) => {
    const row = await tx.platformAccess.findFirst({ where: { id, orgId }, include: INCLUDE });
    if (!row) throw new NotFoundError('Access not found');
    if (statusAt(row, now) !== 'PENDING') throw ended();
    if (row.requestedBy === userId) {
      throw new PlatformAccessRequestError(
        'Nessuno risponde alla propria richiesta: serve un altro amministratore',
      );
    }
    const parts = answer.accept ? [...new Set(answer.parts)] : [];
    if (answer.accept) {
      if (!isPlatformAdmin(row.requester.platformRole)) {
        throw new PlatformAccessRequestError('Chi ha chiesto l’accesso non lavora più su SinfonIA');
      }
      if (
        parts.length === 0 ||
        parts.some((p) => !row.requestedParts.includes(p)) ||
        answer.hours > row.requestedHours
      ) {
        throw new PlatformAccessRequestError(
          'Puoi concedere solo le parti e le ore chieste, o meno',
          'PLATFORM_ACCESS_INVALID',
        );
      }
      const unseen = parts.filter(
        (p) => !ACCESS_PARTS[p] || !permitsAll(principal, ACCESS_PARTS[p].permission),
      );
      if (unseen.length > 0) {
        throw new PlatformAccessRequestError(
          `Non puoi aprire una parte che non vedi per intero: ${unseen.map((p) => partView(p).label).join(', ')}`,
          'PLATFORM_ACCESS_PART',
        );
      }
    }
    const done = await tx.platformAccess.updateMany({
      // Two administrators at the same moment: the first answer counts.
      where: { id, orgId, status: 'PENDING', answerBy: { gt: now } },
      data: {
        decidedBy: userId,
        decidedAt: now,
        ...(answer.accept
          ? {
              status: 'ACTIVE' as const,
              grantedParts: parts,
              validUntil: new Date(now.getTime() + answer.hours * HOUR_MS),
            }
          : { status: 'REFUSED' as const }),
      },
    });
    if (done.count === 0) throw ended();
    await log(tx, {
      orgId,
      event: answer.accept ? 'PLATFORM_ACCESS_ACCEPTED' : 'PLATFORM_ACCESS_REFUSED',
      accessId: id,
      companyUserId: userId,
    });
    await queue(tx, orgId, { accessId: id, step: answer.accept ? 'accepted' : 'refused' });
    return toView(
      await tx.platformAccess.findFirstOrThrow({ where: { id, orgId }, include: INCLUDE }),
      now,
    );
  });
}

/** The company ends an access at once. */
export async function closeAccess(
  prisma: PrismaClient,
  orgId: string,
  userId: string,
  id: string,
  now = new Date(),
): Promise<void> {
  await withTransaction(prisma, async (tx) => {
    const row = await tx.platformAccess.findFirst({ where: { id, orgId }, select: { id: true } });
    if (!row) throw new NotFoundError('Access not found');
    const done = await tx.platformAccess.updateMany({
      where: { id, orgId, status: 'ACTIVE', validUntil: { gt: now } },
      data: { status: 'CLOSED', closedBy: userId, closedAt: now },
    });
    if (done.count === 0) throw ended();
    await log(tx, {
      orgId,
      event: 'PLATFORM_ACCESS_CLOSED',
      accessId: id,
      companyUserId: userId,
    });
  });
}

export type AccessReading = {
  at: string;
  part: AccessPart;
  action: string;
  /** The name of what was opened; null for a list, or when it is not there any more. */
  object: string | null;
};

/** What was read during an access, newest first, for the company. */
export async function accessReadings(
  prisma: PrismaClient,
  orgId: string,
  accessId: string,
): Promise<AccessReading[]> {
  const access = await prisma.platformAccess.findFirst({
    where: { id: accessId, orgId },
    select: { id: true },
  });
  if (!access) throw new NotFoundError('Access not found');
  const rows = await prisma.platformAccessView.findMany({
    where: { accessId, orgId },
    orderBy: { createdAt: 'desc' },
    take: LISTED_VIEWS,
  });
  const opened = (part: string) => ({
    in: [...new Set(rows.flatMap((r) => (r.part === part && r.objectId ? [r.objectId] : [])))],
  });
  const [practices, campaigns, applications, wineries] = await Promise.all([
    prisma.practice.findMany({
      where: { tenantId: orgId, id: opened('practices') },
      select: { id: true, payload: true },
    }),
    prisma.pacCampaign.findMany({
      where: { orgId, id: opened('pac') },
      select: { id: true, year: true },
    }),
    prisma.grantApplication.findMany({
      where: { orgId, id: opened('calls') },
      select: { id: true, version: { select: { title: true } } },
    }),
    prisma.winery.findMany({
      where: { orgId, id: opened('winery') },
      select: { id: true, name: true },
    }),
  ]);
  const names = new Map([
    ...practices.map(
      (p) => [p.id, readPracticePayload(p.payload).name ?? 'Pratica senza nome'] as const,
    ),
    ...campaigns.map((c) => [c.id, `Campagna ${c.year}`] as const),
    ...applications.map((a) => [a.id, a.version.title] as const),
    ...wineries.map((w) => [w.id, w.name] as const),
  ]);
  return rows.map((r) => ({
    at: r.createdAt.toISOString(),
    part: partView(r.part),
    action: r.action,
    object: r.objectId ? (names.get(r.objectId) ?? null) : null,
  }));
}

// --- reading --------------------------------------------------------------------------------------

export type OpenAccess = {
  id: string;
  orgId: string;
  userId: string;
  part: string;
  /** All the parts open now: one may name what belongs to another only if that is open too. */
  parts: readonly string[];
};

/**
 * Whether who asked may read a part now: accepted, not past its end, the company active, the part
 * among those granted and its function on. Anything else looks like a missing access. The role
 * and the second factor are checked by the console at every request, before this.
 */
export async function resolveAccess(
  prisma: PrismaLike,
  input: { accessId: string; userId: string; part: string },
  now = new Date(),
): Promise<OpenAccess> {
  const row = await prisma.platformAccess.findFirst({
    where: {
      id: input.accessId,
      requestedBy: input.userId,
      status: 'ACTIVE',
      validUntil: { gt: now },
      org: { status: 'ACTIVE' },
    },
    select: { orgId: true, grantedParts: true, org: { select: ORG_PARTS } },
  });
  if (!row) throw new NotFoundError('Access not found');
  const offered = partsOffered(row.org);
  const parts = row.grantedParts.filter((p) => offered.includes(p));
  if (!parts.includes(input.part)) {
    throw new PlatformAccessRequestError(
      'Questa parte non è compresa nell’accesso concesso dall’azienda',
      'PLATFORM_ACCESS_PART',
    );
  }
  return { id: input.accessId, orgId: row.orgId, userId: input.userId, part: input.part, parts };
}

/** One line for each reading, written before the data is shown: without it nothing is shown. */
export async function recordReading(
  prisma: PrismaLike,
  access: OpenAccess,
  action: string,
  objectId?: string,
): Promise<void> {
  await prisma.platformAccessView.create({
    data: {
      accessId: access.id,
      orgId: access.orgId,
      userId: access.userId,
      part: access.part,
      action,
      objectId: objectId ?? null,
    },
  });
}
