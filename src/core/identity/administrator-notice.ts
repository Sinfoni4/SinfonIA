import { administratorWho } from '../authz/notice-audience.js';

import type { PrismaLike } from '../../data/types/prisma.js';

/**
 * A3-3 (docs/consolidamento/A3_PIANO.md): the administrators of a company hear of every other one
 * named from the platform console: when the invitation leaves, so that they can still withdraw
 * it, and when that person enters.
 */
export const ADMINISTRATOR_NAMED = 'ADMINISTRATOR_NAMED';

/** Who was named is read from the invitation when the notice leaves: no address is kept here. */
export type AdministratorNamedPayload = { invitationId: string; step: 'invited' | 'entered' };

/** In the log of the platform: the invitations to manage a company sent by the console. */
export const CONSOLE_INVITATIONS = ['FIRST_ADMIN_INVITED', 'ADMIN_INVITED'] as const;
export type ConsoleInvitation = (typeof CONSOLE_INVITATIONS)[number];

/** The administrators of a company to tell, without the person the notice is about. */
export function administratorsToTell(
  prisma: PrismaLike,
  orgId: string,
  exceptUserId?: string | null,
): Promise<Array<{ id: string; email: string }>> {
  return prisma.user.findMany({
    where: {
      status: 'ACTIVE',
      ...(exceptUserId ? { id: { not: exceptUserId } } : {}),
      memberships: {
        some: { orgId, status: 'ACTIVE', ...administratorWho('organization.manage') },
      },
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true, email: true },
  });
}

/** Queues the notice, in the transaction of what it tells; nothing when there is nobody to tell. */
export async function queueAdministratorNamed(
  tx: PrismaLike,
  orgId: string,
  payload: AdministratorNamedPayload,
  exceptUserId?: string,
): Promise<void> {
  if ((await administratorsToTell(tx, orgId, exceptUserId)).length === 0) return;
  await tx.outboxMessage.create({
    data: { tenantId: orgId, eventType: ADMINISTRATOR_NAMED, payload },
  });
}

/** Whether an invitation was sent by the console: the log of the platform cannot be changed. */
export async function sentByConsole(
  prisma: PrismaLike,
  orgId: string,
  invitationId: string,
): Promise<boolean> {
  const row = await prisma.platformAuditLog.findFirst({
    where: {
      orgId,
      action: { in: [...CONSOLE_INVITATIONS] },
      payload: { path: ['invitationId'], equals: invitationId },
    },
    select: { id: true },
  });
  return row !== null;
}
