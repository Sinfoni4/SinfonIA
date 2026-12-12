/** Fase 5B: the rules of the CAP in the platform console, as the API returns them. */

import type { PacQuestion, PacRuleScope } from './pac';

export type PacRuleState =
  'DRAFT' | 'IN_REVIEW' | 'PUBLISHED' | 'SUPERSEDED' | 'RETIRED' | 'REJECTED';

export type PacRuleCertainty = 'CONFIRMED' | 'PROBABLE' | 'TO_VERIFY';
export type PacOutcome = 'APPLIES' | 'NOT_APPLICABLE' | 'TO_VERIFY';

export const PAC_RULE_STATE_LABELS: Record<PacRuleState, string> = {
  DRAFT: 'Bozza',
  IN_REVIEW: 'In revisione',
  PUBLISHED: 'Pubblicata',
  SUPERSEDED: 'Sostituita',
  RETIRED: 'Ritirata',
  REJECTED: 'Respinta',
};

export const PAC_CERTAINTY_LABELS: Record<PacRuleCertainty, string> = {
  CONFIRMED: 'Confermata',
  PROBABLE: 'Probabile',
  TO_VERIFY: 'Da verificare',
};

export const PAC_OUTCOME_LABELS: Record<PacOutcome, string> = {
  APPLIES: 'Si applica',
  NOT_APPLICABLE: 'Non si applica',
  TO_VERIFY: 'Da verificare',
};

export type FactType = 'number' | 'choice' | 'list' | 'boolean';
export type Option = { value: string; label: string };
export type FactDefinition = {
  id: string;
  label: string;
  group: string;
  type: FactType;
  unit?: string;
  options?: Option[];
};
export type ConditionOp =
  'eq' | 'ne' | 'in' | 'gt' | 'gte' | 'lt' | 'lte' | 'has' | 'hasAny' | 'is' | 'known';

export const OP_LABELS: Record<ConditionOp, string> = {
  eq: 'è',
  ne: 'non è',
  in: 'è uno tra',
  gt: 'più di',
  gte: 'almeno',
  lt: 'meno di',
  lte: 'al più',
  has: 'comprende',
  hasAny: 'comprende almeno uno tra',
  is: 'è',
  known: 'è indicato',
};

export type FactValue = number | string | string[] | boolean | null;
export type Facts = Record<string, FactValue>;
export type ConditionLeaf = { fact: string; op: ConditionOp; value?: FactValue };
export type ConditionNode =
  { all: ConditionNode[] } | { any: ConditionNode[] } | { not: ConditionNode } | ConditionLeaf;
export type RuleException = { label: string; when: ConditionNode };

export type FactCatalog = {
  facts: FactDefinition[];
  ops: Record<FactType, ConditionOp[]>;
  regions: Option[];
  /** Fase 7B-1: the scopes a rule of this kind can have. */
  scopes?: Array<{ value: PacRuleScope; label: string }>;
};

/** Fase 7B-1: the console keeps the rules of the CAP and those on waste. */
export type RuleDomain = 'PAC' | 'WASTE' | 'WINE';

export type RuleSource = {
  url: string | null;
  reference: string | null;
  publishedOn: string | null;
};

/** Fase 5C: a day of the year, in the year of the campaign or the one before or after. */
export type RuleDeadline = {
  label: string;
  day: number;
  month: number;
  yearShift: number;
  text: string;
};

export const MONTHS = [
  'gennaio',
  'febbraio',
  'marzo',
  'aprile',
  'maggio',
  'giugno',
  'luglio',
  'agosto',
  'settembre',
  'ottobre',
  'novembre',
  'dicembre',
];

export type RuleVersion = {
  id: string;
  ruleId: string;
  version: number;
  state: PacRuleState;
  stateLabel: string;
  title: string;
  summary: string | null;
  sources: RuleSource[];
  validFrom: string | null;
  validTo: string | null;
  fromYear: number | null;
  toYear: number | null;
  territory: string[];
  interventionCodes: string[];
  conditions: ConditionNode | null;
  conditionsText: string | null;
  exceptions: Array<RuleException & { text: string }>;
  evidence: string[];
  /** Fase 5C: the deadline of the rule, with its text; missing on older APIs. */
  deadline?: RuleDeadline | null;
  /** Fase 5D-1: what it is about, the short reference, the critical evidence, the questions. */
  scope?: PacRuleScope;
  scopeLabel?: string;
  reference?: string | null;
  criticalEvidence?: string[];
  questions?: PacQuestion[];
  /** Fase 5D-2A: a verification of the company every N months while the rule applies. */
  reviewEveryMonths?: number | null;
  certainty: PacRuleCertainty;
  reviewedOn: string | null;
  copiedFrom: number | null;
  createdBy: string | null;
  publishedBy: string | null;
  publishedAt: string | null;
  updatedAt: string;
  next: Array<{ state: PacRuleState; label: string; reason: boolean; allowed: boolean }>;
  editable: boolean;
};

export type RuleSummary = {
  id: string;
  code: string;
  title: string;
  latest: { id: string; version: number; state: PacRuleState; stateLabel: string };
  published: { id: string; version: number } | null;
  updatedAt: string;
};

export type RuleDetail = {
  id: string;
  code: string;
  versions: RuleVersion[];
  events: Array<{
    id: string;
    version: number;
    fromState: PacRuleState | null;
    toState: PacRuleState;
    reason: string | null;
    changedBy: string | null;
    createdAt: string;
  }>;
};

export type RuleCase = {
  id: string;
  name: string;
  description: string | null;
  facts: Facts;
  expected: Record<string, PacOutcome>;
  archivedAt: string | null;
  updatedAt: string;
};

export type Simulation = {
  onDate: string;
  version: { id: string; version: number };
  published: { id: string; version: number } | null;
  cases: Array<{
    id: string;
    name: string;
    outcome: PacOutcome;
    reasons: Array<{ text: string; value: boolean | null }>;
    missing: string[];
    publishedOutcome: PacOutcome | null;
    expected: PacOutcome | null;
    mismatch: boolean;
    changed: boolean;
    /** Fase 5C: the date the deadline would have, when the case says the campaign year. */
    dueDate?: string | null;
  }>;
};

/** A first condition on a fact, with a value that fits it. */
export function newLeaf(fact: FactDefinition, ops: FactCatalog['ops']): ConditionLeaf {
  const op = ops[fact.type][0];
  return { fact: fact.id, op, value: defaultValue(fact, op) };
}

export function defaultValue(fact: FactDefinition, op: ConditionOp): FactValue | undefined {
  if (op === 'known') return undefined;
  if (op === 'in' || op === 'hasAny') return [];
  if (fact.type === 'number') return 0;
  if (fact.type === 'boolean') return true;
  return fact.options?.[0]?.value ?? '';
}

/** A value of a fact in Italian (for a case). */
export function factValueText(fact: FactDefinition | undefined, value: FactValue): string {
  const label = (v: string) => fact?.options?.find((o) => o.value === v)?.label ?? v;
  if (Array.isArray(value)) return value.length ? value.map(label).join(', ') : 'nessuno';
  if (typeof value === 'boolean') return value ? 'sì' : 'no';
  if (typeof value === 'number') {
    return `${value.toLocaleString('it-IT')}${fact?.unit ? ` ${fact.unit}` : ''}`;
  }
  return value === null ? 'non indicato' : label(value);
}

/** Fase 5D-1: the facts of the questions of a version, for the condition editor. */
export function questionFacts(questions: readonly PacQuestion[]): FactDefinition[] {
  return questions.map((q) => ({
    id: `answer.${q.id}`,
    label: `Risposta a «${q.text}»`,
    group: 'Domande della regola',
    type: q.type,
    ...(q.unit ? { unit: q.unit } : {}),
    ...(q.type === 'choice' ? { options: q.options.map((o) => ({ value: o, label: o })) } : {}),
  }));
}
