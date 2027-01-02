import type { PracticeKind } from '../practice/practice.payload.js';

export type PracticeState =
  'DRAFT' | 'CREATED' | 'VALIDATED' | 'SUBMITTED' | 'FAILED' | 'COMPLETED' | 'CANCELLED';

export type TransitionInput = {
  tenantId: string;
  practiceId: string;
  nextState: PracticeState;
  userId: string | null;
  /** Set when the caller reaches only their own practices. */
  ownerUserId?: string;
  /** AGX-07: the organization that acts, when not the practice's one (through a delegation). */
  actorOrgId?: string | null;
  /** Fase 2B: saved as a draft, opened later (counted as opened only then). */
  draft?: boolean;
};

export type CreatePracticeInput = {
  tenantId: string;
  userId: string;
  name: string;
  kind?: PracticeKind;
  metadata?: Record<string, unknown>;
  /** AGX-03: the person the practice is opened for; checked against the organization. */
  holderUserId?: string | null;
  /** AGX-04: who acts, when not the owner (delegated work); recorded in the audit. */
  actorUserId?: string;
  /** AGX-07: the organization that acts, when not the practice's one (through a delegation). */
  actorOrgId?: string | null;
  /** Fase 2B: saved as a draft, opened later (counted as opened only then). */
  draft?: boolean;
};
