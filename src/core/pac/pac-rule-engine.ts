import { AGRI_PROFILE } from '../../modules/agri-profile.js';
import { ITALIAN_REGIONS, regionLabel } from '../../modules/italian-regions.js';

import type { PacRuleCertainty } from '@prisma/client';

/**
 * Fase 5B (PAC-05): whether a rule of the CAP applies to a company, decided only by deterministic
 * conditions on a fixed list of facts. Never by the AI, never by a guess:
 *
 * - every condition is true, false or unknown (three values): a fact that is missing is unknown;
 * - «tutte»: false if one is false, else unknown if one is unknown; «almeno una»: the opposite;
 * - the rule applies only if everything is true. When something is unknown the outcome is
 *   «da verificare», never «non applicabile»; a rule not confirmed says «da verificare» too;
 * - an exception that is true makes the rule not apply; an exception unknown makes it «da
 *   verificare».
 *
 * Pure functions: the facts come from outside (a sample case in 5B, a real company in 5C).
 */

export class PacRuleError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'PacRuleError';
  }
}

// --- the facts ----------------------------------------------------------------------------------

export type FactType = 'number' | 'choice' | 'list' | 'boolean';

export type FactDefinition = {
  id: string;
  label: string;
  /** Where the fact comes from, shown as a group. */
  group: string;
  type: FactType;
  unit?: string;
  /** choice and list: the allowed values (a list of codes has none: any code). */
  options?: ReadonlyArray<{ value: string; label: string }>;
};

export type FactValue = number | string | string[] | boolean | null;
export type Facts = Record<string, FactValue | undefined>;

function profileFacts(): FactDefinition[] {
  const out: FactDefinition[] = [
    {
      id: 'profile.activities',
      label: 'Attività dell’azienda',
      group: 'Profilo aziendale',
      type: 'list',
      options: AGRI_PROFILE.activities.map((a) => ({ value: a.id, label: a.label })),
    },
  ];
  const usable = (
    prefix: string,
    groupLabel: string,
    fields: typeof AGRI_PROFILE.common,
  ): FactDefinition[] =>
    fields
      .filter((f) => f.type === 'number' || f.type === 'choice')
      .filter((f) => !(prefix === 'profile.common' && f.key === 'region'))
      .map((f) => ({
        id: `${prefix}.${f.key}`,
        label: groupLabel ? `${groupLabel}: ${f.label}` : f.label,
        group: 'Profilo aziendale',
        type: f.type === 'number' ? ('number' as const) : ('choice' as const),
        ...(f.options ? { options: f.options } : {}),
      }));
  out.push(...usable('profile.common', '', AGRI_PROFILE.common));
  for (const a of AGRI_PROFILE.activities) out.push(...usable(`profile.${a.id}`, a.label, a.fields));
  return out;
}

/** The facts a condition can use, in the order shown to people. */
export const PAC_FACTS: readonly FactDefinition[] = [
  { id: 'campaign.year', label: 'Anno della campagna', group: 'Campagna PAC', type: 'number' },
  {
    id: 'company.region',
    label: 'Regione della sede',
    group: 'Azienda',
    type: 'choice',
    options: ITALIAN_REGIONS,
  },
  ...profileFacts(),
  {
    id: 'campaign.interventions',
    label: 'Interventi richiesti nella campagna (codici)',
    group: 'Campagna PAC',
    type: 'list',
  },
  {
    id: 'campaign.area',
    label: 'Superficie richiesta nella campagna',
    group: 'Campagna PAC',
    type: 'number',
    unit: 'ha',
  },
  {
    id: 'land.area',
    label: 'Superficie degli appezzamenti in uso',
    group: 'Terreni',
    type: 'number',
    unit: 'ha',
  },
  {
    id: 'land.tenureMissing',
    label: 'Appezzamenti senza titolo di conduzione nell’anno',
    group: 'Terreni',
    type: 'boolean',
  },
];

const FACTS = new Map(PAC_FACTS.map((f) => [f.id, f]));

export function factDefinition(id: string): FactDefinition | undefined {
  return FACTS.get(id);
}

/** The facts of a case, checked against the list: unknown keys and wrong values are refused. */
export function parseFacts(input: unknown): Facts {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new PacRuleError('I dati del caso non sono validi', 400, 'PAC_CASE_FACTS');
  }
  const out: Facts = {};
  for (const [id, value] of Object.entries(input as Record<string, unknown>)) {
    const def = FACTS.get(id);
    if (!def) throw new PacRuleError(`Dato sconosciuto: ${id}`, 400, 'PAC_CASE_FACTS');
    if (value === null || value === undefined) continue;
    out[id] = checkValue(def, value, `il dato «${def.label}»`);
  }
  return out;
}

function checkValue(def: FactDefinition, value: unknown, what: string): FactValue {
  const bad = () => new PacRuleError(`Valore non valido per ${what}`, 400, 'PAC_RULE_VALUE');
  const option = (v: unknown) => {
    if (typeof v !== 'string' || v.trim() === '' || v.length > 60) throw bad();
    if (def.options && !def.options.some((o) => o.value === v)) throw bad();
    return def.options ? v : v.trim().toUpperCase();
  };
  switch (def.type) {
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e9) throw bad();
      return value;
    case 'boolean':
      if (typeof value !== 'boolean') throw bad();
      return value;
    case 'choice':
      return option(value);
    case 'list':
      if (!Array.isArray(value) || value.length > 100) throw bad();
      return [...new Set(value.map(option))];
  }
}

// --- the conditions -----------------------------------------------------------------------------

export type ConditionOp =
  | 'eq'
  | 'ne'
  | 'in'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'has'
  | 'hasAny'
  | 'is'
  | 'known';

export type ConditionLeaf = { fact: string; op: ConditionOp; value?: FactValue };
export type ConditionNode =
  | { all: ConditionNode[] }
  | { any: ConditionNode[] }
  | { not: ConditionNode }
  | ConditionLeaf;

export type RuleException = { label: string; when: ConditionNode };

const OPS: Record<FactType, readonly ConditionOp[]> = {
  number: ['eq', 'gt', 'gte', 'lt', 'lte', 'known'],
  choice: ['eq', 'ne', 'in', 'known'],
  list: ['has', 'hasAny', 'known'],
  boolean: ['is', 'known'],
};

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

/** For the console: which operations each type of fact allows. */
export const PAC_OPS_BY_TYPE = OPS;

const MAX_DEPTH = 6;
const MAX_LEAVES = 40;

/** A condition tree sent by a person, checked: known facts, allowed operations, right values. */
export function parseCondition(input: unknown): ConditionNode {
  let leaves = 0;
  const fail = (message: string) => new PacRuleError(message, 400, 'PAC_RULE_CONDITION');
  const walk = (node: unknown, depth: number): ConditionNode => {
    if (depth > MAX_DEPTH) throw fail('Condizione troppo annidata');
    if (node === null || typeof node !== 'object' || Array.isArray(node)) {
      throw fail('Condizione non valida');
    }
    const n = node as Record<string, unknown>;
    const keys = Object.keys(n);
    if ('all' in n || 'any' in n) {
      const key = 'all' in n ? 'all' : 'any';
      if (keys.length !== 1 || !Array.isArray(n[key]) || (n[key] as unknown[]).length === 0) {
        throw fail('Un gruppo di condizioni deve contenerne almeno una');
      }
      const children = (n[key] as unknown[]).map((c) => walk(c, depth + 1));
      return key === 'all' ? { all: children } : { any: children };
    }
    if ('not' in n) {
      if (keys.length !== 1) throw fail('Condizione non valida');
      return { not: walk(n.not, depth + 1) };
    }
    if (keys.some((k) => !['fact', 'op', 'value'].includes(k))) throw fail('Condizione non valida');
    leaves += 1;
    if (leaves > MAX_LEAVES) throw fail('Troppe condizioni in una regola');
    const def = typeof n.fact === 'string' ? FACTS.get(n.fact) : undefined;
    if (!def) throw fail(`Dato sconosciuto: ${String(n.fact)}`);
    const op = n.op as ConditionOp;
    if (!OPS[def.type].includes(op)) {
      throw fail(`Operazione non ammessa per «${def.label}»`);
    }
    if (op === 'known') return { fact: def.id, op };
    const what = `la condizione su «${def.label}»`;
    let value: FactValue;
    if (op === 'in' || op === 'hasAny') {
      if (!Array.isArray(n.value) || n.value.length === 0) throw fail(`Scegli i valori per ${what}`);
      value = checkValue({ ...def, type: 'list' }, n.value, what);
    } else if (op === 'has') {
      value = checkValue({ ...def, type: 'choice' }, n.value, what);
    } else {
      value = checkValue(def, n.value, what);
    }
    return { fact: def.id, op, value };
  };
  return walk(input, 1);
}

export function parseExceptions(input: unknown): RuleException[] {
  if (!Array.isArray(input) || input.length > 20) {
    throw new PacRuleError('Eccezioni non valide', 400, 'PAC_RULE_CONDITION');
  }
  return input.map((e: unknown) => {
    const x = (e ?? {}) as { label?: unknown; when?: unknown };
    const label = typeof x.label === 'string' ? x.label.trim() : '';
    if (!label || label.length > 300) {
      throw new PacRuleError('Ogni eccezione ha un nome', 400, 'PAC_RULE_CONDITION');
    }
    return { label, when: parseCondition(x.when) };
  });
}

// --- evaluation ---------------------------------------------------------------------------------

/** true, false or unknown. */
export type Tri = boolean | null;

function and(values: Tri[]): Tri {
  if (values.includes(false)) return false;
  return values.includes(null) ? null : true;
}

function or(values: Tri[]): Tri {
  if (values.includes(true)) return true;
  return values.includes(null) ? null : false;
}

function known(v: FactValue | undefined): boolean {
  return v !== undefined && v !== null;
}

function evalLeaf(leaf: ConditionLeaf, facts: Facts): Tri {
  const v = facts[leaf.fact];
  if (leaf.op === 'known') return known(v);
  if (!known(v)) return null;
  const target = leaf.value;
  switch (leaf.op) {
    case 'eq':
    case 'is':
      return v === target;
    case 'ne':
      return v !== target;
    case 'in':
      return Array.isArray(target) && target.includes(v as string);
    case 'gt':
      return (v as number) > (target as number);
    case 'gte':
      return (v as number) >= (target as number);
    case 'lt':
      return (v as number) < (target as number);
    case 'lte':
      return (v as number) <= (target as number);
    case 'has':
      return Array.isArray(v) && v.includes(target as string);
    case 'hasAny':
      return Array.isArray(v) && Array.isArray(target) && target.some((t) => v.includes(t));
  }
}

export function evalCondition(node: ConditionNode, facts: Facts, missing?: Set<string>): Tri {
  if ('all' in node) return and(node.all.map((c) => evalCondition(c, facts, missing)));
  if ('any' in node) return or(node.any.map((c) => evalCondition(c, facts, missing)));
  if ('not' in node) {
    const v = evalCondition(node.not, facts, missing);
    return v === null ? null : !v;
  }
  const value = evalLeaf(node, facts);
  if (value === null) missing?.add(node.fact);
  return value;
}

function optionLabel(def: FactDefinition | undefined, value: string): string {
  return def?.options?.find((o) => o.value === value)?.label ?? value;
}

function valueText(def: FactDefinition | undefined, value: FactValue | undefined): string {
  if (Array.isArray(value)) return value.map((v) => `«${optionLabel(def, v)}»`).join(', ');
  if (typeof value === 'boolean') return value ? 'sì' : 'no';
  if (typeof value === 'number') {
    return `${value.toLocaleString('it-IT')}${def?.unit ? ` ${def.unit}` : ''}`;
  }
  if (typeof value === 'string') return `«${optionLabel(def, value)}»`;
  return '';
}

/** A condition in one Italian sentence. */
export function describeCondition(node: ConditionNode): string {
  if ('all' in node) {
    return node.all.length === 1
      ? describeCondition(node.all[0])
      : `tutte: (${node.all.map(describeCondition).join('; ')})`;
  }
  if ('any' in node) {
    return node.any.length === 1
      ? describeCondition(node.any[0])
      : `almeno una: (${node.any.map(describeCondition).join('; ')})`;
  }
  if ('not' in node) return `non (${describeCondition(node.not)})`;
  const def = FACTS.get(node.fact);
  const label = def?.label ?? node.fact;
  if (node.op === 'known') return `${label} è indicato`;
  return `${label} ${OP_LABELS[node.op]} ${valueText(def, node.value)}`;
}

export type RuleContent = {
  validFrom: string | null;
  validTo: string | null;
  fromYear: number | null;
  toYear: number | null;
  territory: string[];
  interventionCodes: string[];
  conditions: ConditionNode | null;
  exceptions: RuleException[];
  certainty: PacRuleCertainty;
};

export type PacOutcome = 'APPLIES' | 'NOT_APPLICABLE' | 'TO_VERIFY';

export const PAC_OUTCOME_LABELS: Record<PacOutcome, string> = {
  APPLIES: 'Si applica',
  NOT_APPLICABLE: 'Non si applica',
  TO_VERIFY: 'Da verificare',
};

export type RuleReason = { text: string; value: Tri };

export type RuleEvaluation = {
  outcome: PacOutcome;
  /** Why, step by step: true, false or unknown. */
  reasons: RuleReason[];
  /** The facts that were missing (labels). */
  missing: string[];
};

function italianDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

const CERTAINTY_TEXT: Record<PacRuleCertainty, string> = {
  CONFIRMED: 'confermata',
  PROBABLE: 'probabile',
  TO_VERIFY: 'da verificare',
};

/** Whether a version of a rule applies to the facts, on a day (YYYY-MM-DD). */
export function evaluateRule(rule: RuleContent, facts: Facts, onDate: string): RuleEvaluation {
  const reasons: RuleReason[] = [];
  const missing = new Set<string>();
  const day = onDate.slice(0, 10);

  if (rule.validFrom || rule.validTo) {
    const inForce =
      (!rule.validFrom || day >= rule.validFrom.slice(0, 10)) &&
      (!rule.validTo || day <= rule.validTo.slice(0, 10));
    const period = [
      rule.validFrom ? `dal ${italianDate(rule.validFrom)}` : '',
      rule.validTo ? `al ${italianDate(rule.validTo)}` : '',
    ]
      .filter(Boolean)
      .join(' ');
    reasons.push({
      text: `In vigore ${period}: ${inForce ? 'sì' : 'no'} il ${italianDate(day)}`,
      value: inForce,
    });
  }

  if (rule.fromYear || rule.toYear) {
    const year = facts['campaign.year'];
    const years =
      rule.fromYear && rule.toYear
        ? `${rule.fromYear}–${rule.toYear}`
        : rule.fromYear
          ? `dal ${rule.fromYear}`
          : `fino al ${rule.toYear}`;
    let value: Tri = null;
    if (typeof year === 'number') {
      value = (!rule.fromYear || year >= rule.fromYear) && (!rule.toYear || year <= rule.toYear);
    } else {
      missing.add('campaign.year');
    }
    reasons.push({ text: `Campagne ${years}`, value });
  }

  if (rule.territory.length > 0) {
    const region = facts['company.region'];
    let value: Tri = null;
    if (typeof region === 'string') value = rule.territory.includes(region);
    else missing.add('company.region');
    reasons.push({
      text: `Territorio: ${rule.territory.map(regionLabel).join(', ')}`,
      value,
    });
  }

  if (rule.interventionCodes.length > 0) {
    const asked = facts['campaign.interventions'];
    let value: Tri = null;
    if (Array.isArray(asked)) value = rule.interventionCodes.some((c) => asked.includes(c));
    else missing.add('campaign.interventions');
    reasons.push({
      text: `Interventi richiesti: almeno uno tra ${rule.interventionCodes.join(', ')}`,
      value,
    });
  }

  if (rule.conditions) {
    reasons.push({
      text: `Condizioni: ${describeCondition(rule.conditions)}`,
      value: evalCondition(rule.conditions, facts, missing),
    });
  }

  for (const e of rule.exceptions) {
    const hit = evalCondition(e.when, facts, missing);
    // An exception that is true makes the rule not apply: the step is false.
    reasons.push({
      text: `Eccezione «${e.label}»: ${describeCondition(e.when)}`,
      value: hit === null ? null : !hit,
    });
  }

  const all = and(reasons.map((r) => r.value));
  let outcome: PacOutcome = all === false ? 'NOT_APPLICABLE' : all === null ? 'TO_VERIFY' : 'APPLIES';
  if (outcome === 'APPLIES' && rule.certainty !== 'CONFIRMED') {
    outcome = 'TO_VERIFY';
    reasons.push({
      text: `La regola non è confermata (certezza: ${CERTAINTY_TEXT[rule.certainty]})`,
      value: null,
    });
  }
  return {
    outcome,
    reasons,
    missing: [...missing].map((id) => FACTS.get(id)?.label ?? id),
  };
}
