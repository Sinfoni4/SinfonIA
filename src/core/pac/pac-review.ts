import { parseIsoDate, todayInRome } from '../compliance/compliance.dates.js';
import { syncPacInternalDeadline } from '../compliance/linked-deadlines.js';

import type { PrismaTx } from '../../data/types/prisma.js';
import type { PacCampaignState, PacChecklistItem, PacOutcome } from '@prisma/client';

/**
 * Fase 5D-2A (PAC-09): the periodic verification of an item of a CAP checklist. A rule may ask the
 * company to verify itself every N months while it applies: the first verification is due N months
 * after the item began to apply, the next ones N months after the last verification not cancelled.
 * It is an internal deadline of the company, never a deadline of law; it stops when the item no
 * longer applies, is «non pertinente», or the campaign is closed.
 */

/** The same day N months later; the last day of the month when that day does not exist. */
export function addMonths(date: Date, months: number): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() + months;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(date.getUTCDate(), last)));
}

type ReviewItem = Pick<
  PacChecklistItem,
  'outcome' | 'decision' | 'status' | 'removedAt' | 'appliesSince'
>;

/** Whether the item asks for its periodic verification now. */
export function reviewApplies(item: Omit<ReviewItem, 'appliesSince'>): boolean {
  const effective: PacOutcome = item.decision ?? item.outcome;
  return !item.removedAt && effective === 'APPLIES' && item.status !== 'NOT_RELEVANT';
}

/** When the next periodic verification is due, or null when none is asked. */
export function nextReview(
  item: ReviewItem,
  everyMonths: number | null,
  state: PacCampaignState,
  lastCheckedOn: Date | null,
): Date | null {
  if (!everyMonths || state === 'CLOSED' || !reviewApplies(item)) return null;
  const base = lastCheckedOn ?? item.appliesSince;
  return base ? addMonths(base, everyMonths) : null;
}

/**
 * Keeps «applica dal» and the deadline of the next periodic verification of an item in step.
 * Returns the date of the next verification, if any.
 */
export async function syncReview(
  tx: PrismaTx,
  orgId: string,
  itemId: string,
  campaign: { year: number; state: PacCampaignState },
  actorUserId: string | null,
  now = new Date(),
  /** A person took the item up again: a deadline closed (by hand too) opens again. */
  reopen = false,
): Promise<Date | null> {
  const item = await tx.pacChecklistItem.findUniqueOrThrow({
    where: { id: itemId },
    include: {
      rule: { select: { code: true } },
      ruleVersion: { select: { reviewEveryMonths: true } },
    },
  });
  const applies = reviewApplies(item);
  let appliesSince = item.appliesSince;
  if (applies && !appliesSince) {
    appliesSince = parseIsoDate(todayInRome(now));
    await tx.pacChecklistItem.update({ where: { id: itemId }, data: { appliesSince } });
  } else if (!applies && appliesSince) {
    appliesSince = null;
    await tx.pacChecklistItem.update({ where: { id: itemId }, data: { appliesSince: null } });
  }
  const months = item.ruleVersion.reviewEveryMonths;
  const last = months
    ? await tx.pacCheck.findFirst({
        where: { itemId, cancelledAt: null },
        orderBy: [{ checkedOn: 'desc' }, { createdAt: 'desc' }],
        select: { checkedOn: true },
      })
    : null;
  const due = nextReview(
    { ...item, appliesSince },
    months,
    campaign.state,
    last?.checkedOn ?? null,
  );
  await syncPacInternalDeadline(tx, {
    orgId,
    link: { pacReviewItemId: itemId },
    desired: due
      ? {
          title: `Verifica periodica interna PAC ${campaign.year} – ${item.rule.code} (non è una scadenza di legge)`,
          dueDate: due,
        }
      : null,
    now,
    actorUserId,
    reopen,
  });
  return due;
}
