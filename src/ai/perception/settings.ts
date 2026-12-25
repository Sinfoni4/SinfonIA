import { withTransaction } from '../../data/transactions/transaction.js';

import { PerceptionError } from './errors.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { PrismaClient } from '@prisma/client';

/**
 * SPE F8a: whether an organization uses the engine from its screens. Off for all until the
 * platform administrator turns it on; PERCEPTION_API is the switch of the whole server.
 */

export type PerceptionSwitch = { orgId: string; enabled: boolean };

export async function perceptionEnabled(db: PrismaLike, orgId: string): Promise<boolean> {
  const row = await db.perceptionSettings.findUnique({
    where: { orgId },
    select: { enabled: true },
  });
  return row?.enabled ?? false;
}

export async function requirePerception(db: PrismaLike, orgId: string): Promise<void> {
  if (await perceptionEnabled(db, orgId)) return;
  throw new PerceptionError(
    'La lettura di foto e documenti non è attiva per questa organizzazione',
    'PERCEPTION_OFF',
    403,
  );
}

async function organization(db: PrismaLike, orgId: string) {
  const org = await db.tenant.findUnique({ where: { id: orgId }, select: { id: true } });
  if (!org) throw new PerceptionError('Organizzazione non trovata', 'PERCEPTION_NOT_FOUND', 404);
}

export async function getSwitch(db: PrismaLike, orgId: string): Promise<PerceptionSwitch> {
  await organization(db, orgId);
  return { orgId, enabled: await perceptionEnabled(db, orgId) };
}

export async function setSwitch(
  db: PrismaClient,
  actor: { userId: string },
  orgId: string,
  enabled: boolean,
): Promise<PerceptionSwitch> {
  await organization(db, orgId);
  await withTransaction(db, async (tx) => {
    const before = await perceptionEnabled(tx, orgId);
    if (before === enabled) return;
    await tx.perceptionSettings.upsert({
      where: { orgId },
      create: { orgId, enabled, updatedBy: actor.userId },
      update: { enabled, updatedBy: actor.userId },
    });
    await tx.platformAuditLog.create({
      data: {
        actorUserId: actor.userId,
        action: 'PERCEPTION_SWITCH_CHANGED',
        orgId,
        payload: { enabled, before },
      },
    });
  });
  return { orgId, enabled };
}
