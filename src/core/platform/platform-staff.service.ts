import { NotFoundError } from '../../data/errors/errors.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { MAX_TECHNICIANS, platformStaffRole, type PlatformStaffRole } from '../authz/platform.js';

import { PlatformActionError, type PlatformActor } from './platform.service.js';

import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * A3-1 (docs/consolidamento/A3_PIANO.md): who works in the console. The owner names and removes
 * the technicians from the console; the owner is set only by the script on the server
 * (scripts/admin/platform-admin.ts), so nobody can change them from the application.
 */

type Tx = Prisma.TransactionClient;

const PLACEHOLDER_EMAIL = /@local\.invalid$/i;

export type PlatformStaffMember = {
  userId: string;
  email: string;
  staff: PlatformStaffRole;
  /** Whether they ever entered a code received at that address. */
  entered: boolean;
  /** A3-2: whether the authenticator app is on. */
  factorActive: boolean;
  /** A technician still in an organization: the console is closed to them until they leave it. */
  inOrganization: boolean;
};

/** The owner first, then the technicians by email. */
export async function listPlatformStaff(
  prisma: Pick<PrismaClient, 'user'>,
): Promise<PlatformStaffMember[]> {
  const people = await prisma.user.findMany({
    where: { platformRole: { not: 'NONE' }, status: 'ACTIVE' },
    orderBy: { email: 'asc' },
    select: {
      id: true,
      email: true,
      platformRole: true,
      emailVerifiedAt: true,
      secondFactor: { select: { confirmedAt: true } },
      memberships: { where: { status: 'ACTIVE' }, select: { id: true }, take: 1 },
    },
  });
  const all = people.flatMap((p) => {
    const staff = platformStaffRole(p.platformRole);
    return staff
      ? [
          {
            userId: p.id,
            email: p.email,
            staff,
            entered: p.emailVerifiedAt !== null,
            factorActive: Boolean(p.secondFactor?.confirmedAt),
            inOrganization: p.memberships.length > 0,
          },
        ]
      : [];
  });
  const owners = all.filter((p) => p.staff === 'OWNER');
  return [...owners, ...all.filter((p) => p.staff !== 'OWNER')];
}

/**
 * The person with that email, or a new account in no organization: nobody can enter with it
 * without the code sent to that address.
 */
async function accountOf(tx: Tx, email: string) {
  const address = email.trim().toLowerCase();
  if (!address.includes('@') || PLACEHOLDER_EMAIL.test(address)) {
    throw new PlatformActionError('Serve un indirizzo email valido');
  }
  const people = await tx.user.findMany({
    where: { email: { equals: address, mode: 'insensitive' } },
    select: {
      id: true,
      email: true,
      status: true,
      platformRole: true,
      memberships: { where: { status: 'ACTIVE' }, select: { id: true }, take: 1 },
    },
    take: 2,
  });
  if (people.length > 1) {
    throw new PlatformActionError('Questo indirizzo appartiene a più account: usane un altro');
  }
  if (people.length === 1) {
    if (people[0].status !== 'ACTIVE') {
      throw new PlatformActionError('L’account con questo indirizzo non è attivo');
    }
    return people[0];
  }
  return tx.user.create({
    data: { email: address },
    select: {
      id: true,
      email: true,
      status: true,
      platformRole: true,
      memberships: { select: { id: true }, take: 1 },
    },
  });
}

/** Takes the role away, with the second factor, and closes every session at once. */
async function removeRole(tx: Tx, userId: string, reason: string): Promise<void> {
  await tx.user.update({
    where: { id: userId },
    data: { platformRole: 'NONE', authVersion: { increment: 1 } },
  });
  await tx.session.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date(), revocationReason: reason },
  });
  // A3-4: what a company had opened to them ends here, also if the role comes back.
  await tx.platformAccess.updateMany({
    where: { requestedBy: userId, status: 'PENDING' },
    data: { status: 'WITHDRAWN', closedAt: new Date() },
  });
  await tx.platformAccess.updateMany({
    where: { requestedBy: userId, status: 'ACTIVE', validUntil: { gt: new Date() } },
    data: { status: 'CLOSED', closedAt: new Date() },
  });
  await tx.platformSecondFactor.deleteMany({ where: { userId } });
  await tx.platformRecoveryCode.deleteMany({ where: { userId } });
}

/** One change at a time, and only while who asks is still the owner. */
async function lockOwner(tx: Tx, actor: PlatformActor): Promise<void> {
  const owner = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "user"
    WHERE "id" = ${actor.userId}::uuid AND "platform_role" = 'PLATFORM_OWNER'
    FOR UPDATE`;
  if (owner.length !== 1) throw new NotFoundError('Platform owner not found');
}

/** Names a technician: an account of its own, in no organization, three at most. */
export async function appointTechnician(
  prisma: PrismaClient,
  email: string,
  actor: PlatformActor,
): Promise<{ userId: string; email: string }> {
  return withTransaction(prisma, async (tx) => {
    await lockOwner(tx, actor);
    const person = await accountOf(tx, email);
    if (platformStaffRole(person.platformRole)) {
      throw new PlatformActionError('Questa persona ha già un ruolo nella console');
    }
    if (person.memberships.length > 0) {
      throw new PlatformActionError(
        'Questo account fa parte di un’azienda: per il Tecnico serve un indirizzo dedicato',
      );
    }
    const now = await tx.user.count({
      where: { platformRole: 'PLATFORM_ADMIN', status: 'ACTIVE' },
    });
    if (now >= MAX_TECHNICIANS) {
      throw new PlatformActionError(`I Tecnici possono essere al massimo ${MAX_TECHNICIANS}`);
    }
    await tx.user.update({ where: { id: person.id }, data: { platformRole: 'PLATFORM_ADMIN' } });
    await tx.platformAuditLog.create({
      data: {
        actorUserId: actor.userId,
        action: 'PLATFORM_TECHNICIAN_APPOINTED',
        payload: { targetUserId: person.id },
      },
    });
    return { userId: person.id, email: person.email };
  });
}

/** The address of a technician, or not found: the owner is not reset from the console. */
export async function technicianEmail(
  prisma: Pick<PrismaClient, 'user'>,
  userId: string,
): Promise<{ email: string }> {
  const person = await prisma.user.findFirst({
    where: { id: userId, platformRole: 'PLATFORM_ADMIN' },
    select: { email: true },
  });
  if (!person) throw new NotFoundError('Technician not found');
  return person;
}

/** Removes a technician, effective at their next request. */
export async function revokeTechnician(
  prisma: PrismaClient,
  userId: string,
  actor: PlatformActor,
): Promise<{ email: string }> {
  return withTransaction(prisma, async (tx) => {
    await lockOwner(tx, actor);
    const person = await tx.user.findFirst({
      where: { id: userId, platformRole: 'PLATFORM_ADMIN' },
      select: { email: true },
    });
    if (!person) throw new NotFoundError('Technician not found');
    await removeRole(tx, userId, 'platform technician revoked');
    await tx.platformAuditLog.create({
      data: {
        actorUserId: actor.userId,
        action: 'PLATFORM_TECHNICIAN_REVOKED',
        payload: { targetUserId: userId },
      },
    });
    return { email: person.email };
  });
}

/**
 * The owner, only from the server: the first one, or another in the place of who lost access
 * (`replace`, asked apart so that it never happens by mistake). Who is replaced has no role left.
 */
export async function setPlatformOwner(
  prisma: PrismaClient,
  email: string,
  options: { replace?: boolean } = {},
): Promise<{ email: string; changed: boolean; replaced: string | null }> {
  return withTransaction(prisma, async (tx) => {
    const current = await tx.user.findFirst({
      where: { platformRole: 'PLATFORM_OWNER' },
      select: { id: true, email: true },
    });
    const person = await accountOf(tx, email);
    if (current?.id === person.id) return { email: person.email, changed: false, replaced: null };
    if (current && !options.replace) {
      throw new PlatformActionError('Un Titolare c’è già: per sostituirlo serve --replace');
    }
    if (current) await removeRole(tx, current.id, 'platform owner replaced');
    await tx.user.update({ where: { id: person.id }, data: { platformRole: 'PLATFORM_OWNER' } });
    await tx.platformAuditLog.create({
      data: {
        actorUserId: null,
        action: 'PLATFORM_OWNER_SET',
        payload: {
          targetUserId: person.id,
          via: 'script',
          ...(current ? { previousUserId: current.id } : {}),
        },
      },
    });
    return { email: person.email, changed: true, replaced: current?.email ?? null };
  });
}

/** The address of the owner, for the notices about the technicians; null while there is none. */
export async function platformOwnerEmail(
  prisma: Pick<PrismaClient, 'user'>,
): Promise<string | null> {
  const owner = await prisma.user.findFirst({
    where: { platformRole: 'PLATFORM_OWNER', status: 'ACTIVE' },
    select: { email: true },
  });
  return owner?.email ?? null;
}
