import { OutboxRepository } from '../../data/repositories/outbox.repository.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { todayInRome } from '../compliance/compliance.dates.js';

import { quarterOf } from './excise-rates.js';
import { ExciseError } from './excise-rates.js';
import { quarterLabel } from './excise-refund.service.js';
import {
  audit,
  getExciseOverview,
  requireExcise,
  type ExciseActor,
} from './excise-vehicles.service.js';
import { admWindow, previousQuarter, shiftDays } from './excise-window.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { PrismaClient } from '@prisma/client';

/**
 * Fase ART-A5 (ART-32): the notices of the excise refund in chat, each once (excise_notice).
 *
 * - Invoices to review: in the daily check, when invoices to review appeared since the last
 *   notice, one message with how many there are, to the administrators of the company and to the
 *   people of the association with the delegation on the refund.
 * - Km and vehicles: on the first day of the ADM window of the quarter just closed, and again 10
 *   days before it closes if something is still missing, the company hears which km are missing
 *   and which vehicles are to confirm. The delegate can also ask by hand, once a day.
 */

export const EXCISE_INVOICES_TO_REVIEW = 'EXCISE_INVOICES_TO_REVIEW';
export const EXCISE_KM_REQUEST = 'EXCISE_KM_REQUEST';

export type ExciseInvoicesPayload = { toReview: number; fresh: number };
export type ExciseKmPayload = {
  quarter: string;
  missingKm: string[];
  toConfirm: string[];
  /** The organization of the delegate who asked by hand, if any. */
  askedBy?: string | null;
};

/** What the company still has to give for a quarter: km of its vehicles, vehicles to confirm. */
export async function missingForQuarter(
  db: PrismaLike,
  orgId: string,
  quarter: string,
): Promise<{ missingKm: string[]; toConfirm: string[] }> {
  const overview = await getExciseOverview(
    db,
    { orgId, userId: '', canManage: false },
    { quarter },
  );
  return {
    missingKm: [...overview.missingReadings].sort(),
    toConfirm: overview.vehicles
      .filter((v) => !v.archived && v.status === 'TO_CONFIRM')
      .map((v) => v.plate)
      .sort(),
  };
}

async function declarationSent(db: PrismaLike, orgId: string, quarter: string) {
  const sent = await db.exciseDeclaration.findFirst({
    where: { orgId, quarter, supersededAt: null, sentAt: { not: null } },
    select: { id: true },
  });
  return sent !== null;
}

/**
 * The quarter whose window is open today (the one before the current one), while its declaration
 * has not been sent; null otherwise. Used by the notices and by «Dati raccolti».
 */
export async function openQuarter(
  db: PrismaLike,
  orgId: string,
  today: string,
): Promise<string | null> {
  const quarter = previousQuarter(quarterOf(today));
  const w = admWindow(quarter);
  if (today < w.opens || today > w.closes) return null;
  return (await declarationSent(db, orgId, quarter)) ? null : quarter;
}

/** Records a notice once; true when it is new. */
async function once(
  db: PrismaLike,
  orgId: string,
  kind: 'INVOICE_TO_REVIEW' | 'KM_REQUEST',
  keys: string[],
  createdBy: string | null = null,
): Promise<number> {
  if (keys.length === 0) return 0;
  const made = await db.exciseNotice.createMany({
    data: keys.map((key) => ({ orgId, kind, key, createdBy })),
    skipDuplicates: true,
  });
  return made.count;
}

/** The daily check of one company (from 8:00 in Rome). */
export async function checkExciseNotices(
  prisma: PrismaClient,
  orgId: string,
  now: Date = new Date(),
): Promise<{ invoices: number; kmRequest: string | null }> {
  try {
    await requireExcise(prisma, orgId);
  } catch (err: unknown) {
    if (err instanceof ExciseError) return { invoices: 0, kmRequest: null };
    throw err;
  }
  const today = todayInRome(now);

  const pending = await prisma.exciseInvoice.findMany({
    where: { orgId, state: 'TO_REVIEW' },
    select: { id: true },
  });
  const invoices = await withTransaction(prisma, async (tx) => {
    const fresh = await once(
      tx,
      orgId,
      'INVOICE_TO_REVIEW',
      pending.map((p) => p.id),
    );
    if (fresh > 0) {
      await new OutboxRepository(tx).createMessage({
        tenantId: orgId,
        eventType: EXCISE_INVOICES_TO_REVIEW,
        payload: { toReview: pending.length, fresh } satisfies ExciseInvoicesPayload,
      });
    }
    return fresh;
  });

  const quarter = await openQuarter(prisma, orgId, today);
  let kmRequest: string | null = null;
  if (quarter) {
    const w = admWindow(quarter);
    const stage = today >= shiftDays(w.closes, -10) ? 'LAST' : 'OPEN';
    const missing = await missingForQuarter(prisma, orgId, quarter);
    if (missing.missingKm.length + missing.toConfirm.length > 0) {
      kmRequest = await withTransaction(prisma, async (tx) => {
        if ((await once(tx, orgId, 'KM_REQUEST', [`${quarter}:${stage}`])) === 0) return null;
        await new OutboxRepository(tx).createMessage({
          tenantId: orgId,
          eventType: EXCISE_KM_REQUEST,
          payload: { quarter, ...missing } satisfies ExciseKmPayload,
        });
        return stage;
      });
    }
  }
  return { invoices, kmRequest };
}

/**
 * The delegate asks the company for the km and the vehicles of a quarter: at most once a day,
 * only when something is missing.
 */
export async function askForKm(
  prisma: PrismaClient,
  actor: ExciseActor,
  quarter: string,
): Promise<ExciseKmPayload> {
  await requireExcise(prisma, actor.orgId);
  const missing = await missingForQuarter(prisma, actor.orgId, quarter);
  if (missing.missingKm.length + missing.toConfirm.length === 0) {
    throw new ExciseError(
      `Per il ${quarterLabel(quarter)} non manca nulla: km e mezzi sono a posto`,
      'EXCISE_INVALID',
    );
  }
  const payload: ExciseKmPayload = { quarter, ...missing, askedBy: actor.actorOrgId ?? null };
  await withTransaction(prisma, async (tx) => {
    const key = `${quarter}:ASKED:${todayInRome()}`;
    if ((await once(tx, actor.orgId, 'KM_REQUEST', [key], actor.userId)) === 0) {
      throw new ExciseError(
        'La richiesta è già partita oggi: si può rifare domani',
        'EXCISE_ALREADY_ASKED',
        409,
      );
    }
    await new OutboxRepository(tx).createMessage({
      tenantId: actor.orgId,
      eventType: EXCISE_KM_REQUEST,
      payload,
    });
    await audit(tx, actor, 'excise.km.requested', {
      quarter,
      missingKm: missing.missingKm,
      toConfirm: missing.toConfirm,
    });
  });
  return payload;
}
