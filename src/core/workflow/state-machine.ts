import type { PracticeState } from '../types/workflow.types.js';

/**
 * Single source of truth for the practice lifecycle.
 *
 * Policy: an operator cannot complete a practice that was never validated.
 * `CREATED -> SUBMITTED` remains available for integrations that submit
 * without an explicit validation step.
 *
 * Fase 2B: a draft is opened (`DRAFT -> CREATED`); any practice not closed yet can be cancelled,
 * but only through the cancellation, which asks for a reason (never a plain transition).
 */
export const PRACTICE_STATES = [
  'DRAFT',
  'CREATED',
  'VALIDATED',
  'SUBMITTED',
  'FAILED',
  'COMPLETED',
  'CANCELLED',
] as const satisfies readonly PracticeState[];

export const ALLOWED_TRANSITIONS: Readonly<Record<PracticeState, ReadonlyArray<PracticeState>>> = {
  DRAFT: ['CREATED'],
  CREATED: ['VALIDATED', 'SUBMITTED'],
  VALIDATED: ['SUBMITTED', 'COMPLETED'],
  SUBMITTED: ['COMPLETED', 'FAILED'],
  FAILED: [],
  COMPLETED: [],
  CANCELLED: [],
};

/** Fase 2B: the states no transition leaves: the practice is closed. */
export const CLOSED_STATES: readonly PracticeState[] = ['COMPLETED', 'FAILED', 'CANCELLED'];

export function isClosedState(state: PracticeState): boolean {
  return CLOSED_STATES.includes(state);
}

/** Fase 2B: the practices that can still be cancelled (with a reason). */
export function canCancel(state: PracticeState): boolean {
  return !isClosedState(state);
}

export function canTransition(from: PracticeState, to: PracticeState): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function allowedNextStates(from: PracticeState): ReadonlyArray<PracticeState> {
  return ALLOWED_TRANSITIONS[from];
}

/**
 * Fase 2B: the states in the words of the specification (§2.5). «In verifica» covers the
 * validated and the sent practices, told apart in brackets; «in attesa dell'azienda» is not a
 * state but is computed from the open requests (see `waitingOnCompany`).
 */
export const PRACTICE_STATE_LABELS: Readonly<Record<PracticeState, string>> = {
  DRAFT: 'bozza',
  CREATED: 'aperta',
  VALIDATED: 'in verifica (validata)',
  SUBMITTED: 'in verifica (inviata)',
  COMPLETED: 'completata',
  FAILED: 'esito negativo',
  CANCELLED: 'annullata',
};

export function practiceStateLabel(state: PracticeState): string {
  return PRACTICE_STATE_LABELS[state] ?? state;
}
