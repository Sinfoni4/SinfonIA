import { ExciseError } from './excise-rates.js';

import type { ExciseInvoiceReading, PrismaClient } from '@prisma/client';

/**
 * SPE F3b: who reads the fuel invoices of an organization, set by the platform administrator
 * (decision 4a), with the shadow comparison beside it (decision 1a: at least 20 invoices compared,
 * none read worse by SPE, before the move). Going back to LEGACY takes effect at the next upload;
 * the invoices already uploaded do not change.
 */

/** Decision 1a: of the invoices that can be compared (F3c: not the files with several invoices). */
export const SHADOW_READY_AT = 20;

export const shadowReady = (n: {
  total: number;
  documents: number;
  worse: number;
  failed: number;
}): boolean => n.total - n.documents >= SHADOW_READY_AT && n.worse === 0 && n.failed === 0;

export type ReadingView = {
  orgId: string;
  reader: ExciseInvoiceReading;
  autoValidateOcr: boolean;
  shadow: {
    total: number;
    same: number;
    better: number;
    worse: number;
    documents: number;
    failed: number;
    /** Decision 1a met: the move still needs the platform administrator. */
    ready: boolean;
  };
};

async function orgExists(db: PrismaClient, orgId: string) {
  const org = await db.tenant.findUnique({ where: { id: orgId }, select: { id: true } });
  if (!org) throw new ExciseError('Organizzazione non trovata', 'EXCISE_NOT_FOUND', 404);
}

export async function getReading(db: PrismaClient, orgId: string): Promise<ReadingView> {
  await orgExists(db, orgId);
  const [settings, outcomes] = await Promise.all([
    db.exciseSettings.findUnique({ where: { orgId } }),
    db.exciseInvoiceShadow.groupBy({ by: ['outcome'], where: { orgId }, _count: { _all: true } }),
  ]);
  const count = (o: string) => outcomes.find((r) => r.outcome === o)?._count._all ?? 0;
  const total = outcomes.reduce((s, r) => s + r._count._all, 0);
  const worse = count('SPE_WORSE');
  const failed = count('FAILED');
  return {
    orgId,
    reader: settings?.reader ?? 'LEGACY',
    autoValidateOcr: settings?.autoValidateOcr ?? false,
    shadow: {
      total,
      same: count('SAME'),
      better: count('SPE_BETTER'),
      worse,
      documents: count('DOCUMENTS'),
      failed,
      ready: shadowReady({ total, documents: count('DOCUMENTS'), worse, failed }),
    },
  };
}

export async function setReading(
  db: PrismaClient,
  actor: { userId: string },
  orgId: string,
  input: { reader: ExciseInvoiceReading; autoValidateOcr: boolean },
): Promise<ReadingView> {
  await orgExists(db, orgId);
  const before = await getReading(db, orgId);
  await db.$transaction(async (tx) => {
    await tx.exciseSettings.upsert({
      where: { orgId },
      create: {
        orgId,
        reader: input.reader,
        autoValidateOcr: input.autoValidateOcr,
        updatedBy: actor.userId,
      },
      update: {
        reader: input.reader,
        autoValidateOcr: input.autoValidateOcr,
        updatedBy: actor.userId,
      },
    });
    await tx.platformAuditLog.create({
      data: {
        actorUserId: actor.userId,
        action: 'EXCISE_READING_CHANGED',
        orgId,
        payload: {
          reader: input.reader,
          autoValidateOcr: input.autoValidateOcr,
          enabled: input.autoValidateOcr,
          before: { reader: before.reader, autoValidateOcr: before.autoValidateOcr },
          shadow: { total: before.shadow.total, worse: before.shadow.worse },
        },
      },
    });
  });
  return getReading(db, orgId);
}
