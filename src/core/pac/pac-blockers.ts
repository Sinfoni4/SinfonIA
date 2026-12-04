import type { PrismaLike } from '../../data/types/prisma.js';
import type { PacChecklistStatus, PacOutcome } from '@prisma/client';

/**
 * Fase 5D-1 (PAC-09): a campaign cannot be «pronta» (nor delivered) while an item that applies, or
 * is still to be verified, lacks a critical evidence with a verified document. An item marked «non
 * pertinente» (with its reason) does not block. This is the only blocking check of the campaigns:
 * every other check only warns.
 */

export type PacBlocker = {
  itemId: string;
  ruleCode: string;
  title: string;
  /** The critical evidence still without a verified document. */
  evidence: string[];
};

type ItemForBlockers = {
  id: string;
  outcome: PacOutcome;
  decision: PacOutcome | null;
  status: PacChecklistStatus;
  removedAt: Date | null;
  rule: { code: string };
  ruleVersion: { title: string; criticalEvidence: string[] };
  evidence: Array<{
    evidence: string;
    document: { verification: string; archivedAt: Date | null };
  }>;
};

/** The blockers among items already read (pure). */
export function blockersOf(items: readonly ItemForBlockers[]): PacBlocker[] {
  const out: PacBlocker[] = [];
  for (const i of items) {
    if (i.removedAt || i.status === 'NOT_RELEVANT') continue;
    if ((i.decision ?? i.outcome) === 'NOT_APPLICABLE') continue;
    const lacking = i.ruleVersion.criticalEvidence.filter(
      (label) =>
        !i.evidence.some(
          (e) =>
            e.evidence === label &&
            e.document.verification === 'VERIFIED' &&
            e.document.archivedAt === null,
        ),
    );
    if (lacking.length > 0) {
      out.push({
        itemId: i.id,
        ruleCode: i.rule.code,
        title: i.ruleVersion.title,
        evidence: lacking,
      });
    }
  }
  return out.sort((a, b) => a.ruleCode.localeCompare(b.ruleCode));
}

export async function criticalBlockers(
  db: PrismaLike,
  orgId: string,
  campaignId: string,
): Promise<PacBlocker[]> {
  const items = await db.pacChecklistItem.findMany({
    where: { orgId, campaignId, removedAt: null },
    select: {
      id: true,
      outcome: true,
      decision: true,
      status: true,
      removedAt: true,
      rule: { select: { code: true } },
      ruleVersion: { select: { title: true, criticalEvidence: true } },
      evidence: {
        select: {
          evidence: true,
          document: { select: { verification: true, archivedAt: true } },
        },
      },
    },
  });
  return blockersOf(items);
}

/** The blockers in one sentence, for the error shown to the person. */
export function describeBlockers(blockers: readonly PacBlocker[]): string {
  const shown = blockers
    .slice(0, 5)
    .map((b) => `${b.ruleCode} (${b.evidence.map((e) => `«${e}»`).join(', ')})`)
    .join('; ');
  const more = blockers.length > 5 ? ` e altre ${blockers.length - 5}` : '';
  return `Mancano evidenze critiche con un documento verificato: ${shown}${more}. Collega il documento verificato, oppure segna la voce «non pertinente» con il motivo.`;
}
