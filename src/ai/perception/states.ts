import type { PerceptionDraftStatus, PerceptionJobStatus } from '@prisma/client';

/**
 * SPE F1b: the states of a job and of a draft (docs/perception/ARCHITECTURE.md §4). The database
 * refuses every other passage with a trigger (migration 20270222100000_perception_f1b);
 * tests/spe-f1b.states.test.ts tries every pair on both, so the two lists cannot drift apart.
 */

export const JOB_TRANSITIONS: Readonly<
  Record<PerceptionJobStatus, readonly PerceptionJobStatus[]>
> = {
  QUEUED: ['PROCESSING', 'FAILED', 'EXPIRED'],
  // Back to QUEUED: the read is tried again (lease lost, provider not reachable).
  PROCESSING: ['READ', 'FAILED', 'QUEUED'],
  READ: ['EXPIRED'],
  FAILED: ['QUEUED', 'EXPIRED'],
  EXPIRED: [],
};

export const DRAFT_TRANSITIONS: Readonly<
  Record<PerceptionDraftStatus, readonly PerceptionDraftStatus[]>
> = {
  EXTRACTED: ['NEEDS_CLARIFICATION', 'VALIDATING', 'REJECTED', 'EXPIRED'],
  NEEDS_CLARIFICATION: ['VALIDATING', 'REJECTED', 'EXPIRED'],
  // ADR-009: AUTO_APPROVED only with the ON_ISSUES policy and no blocking check open.
  VALIDATING: ['NEEDS_CLARIFICATION', 'READY_FOR_REVIEW', 'AUTO_APPROVED', 'REJECTED'],
  READY_FOR_REVIEW: ['APPROVED', 'NEEDS_CLARIFICATION', 'REJECTED', 'EXPIRED'],
  AUTO_APPROVED: ['HANDOFF_SENT'],
  APPROVED: ['HANDOFF_SENT'],
  HANDOFF_SENT: ['COMPLETED', 'DOMAIN_REJECTED'],
  // The domain module refused it: a person corrects it and sends it again, or gives it up.
  DOMAIN_REJECTED: ['READY_FOR_REVIEW', 'REJECTED'],
  COMPLETED: [],
  REJECTED: [],
  EXPIRED: [],
};

export const JOB_INITIAL: PerceptionJobStatus = 'QUEUED';
export const DRAFT_INITIAL: PerceptionDraftStatus = 'EXTRACTED';

export function canMoveJob(from: PerceptionJobStatus, to: PerceptionJobStatus): boolean {
  return JOB_TRANSITIONS[from].includes(to);
}

export function canMoveDraft(from: PerceptionDraftStatus, to: PerceptionDraftStatus): boolean {
  return DRAFT_TRANSITIONS[from].includes(to);
}
