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
  for (const a of AGRI_PROFILE.activities)
    out.push(...usable(`profile.${a.id}`, a.label, a.fields));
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
export function parseFacts(input: unknown, base?: readonly FactDefinition[]): Facts {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new PacRuleError('I dati del caso non sono validi', 400, 'PAC_CASE_FACTS');
  }
  const facts = base ? new Map(base.map((f) => [f.id, f])) : FACTS;
  const out: Facts = {};
  for (const [id, value] of Object.entries(input as Record<string, unknown>)) {
    const def = facts.get(id);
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
      if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e9)
        throw bad();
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

// --- the questions of a rule (Fase 5D-1) ---------------------------------------------------------

/**
 * A question a version of a rule asks the company: yes/no, a number (with its unit) or one choice
 * of a list. It may be asked only when an earlier question has a given answer. The answer is a
 * declaration of the company: it says whether the rule applies, never that the company complies.
 */
export type PacQuestionType = 'boolean' | 'number' | 'choice';

export type PacQuestion = {
  /** q1…q10: stable from one version to the next, so the answers carry over. */
  id: string;
  text: string;
  type: PacQuestionType;
  unit: string | null;
  /** choice: the answers allowed. */
  options: string[];
  /** Asked only when an earlier question has this answer. */
  showIf: { question: string; equals: boolean | number | string } | null;
};

export type PacAnswers = Record<string, boolean | number | string>;

export const PAC_QUESTION_TYPE_LABELS: Record<PacQuestionType, string> = {
  boolean: 'Sì / no',
  number: 'Numero',
  choice: 'Scelta da un elenco',
};

export const MAX_QUESTIONS = 10;
const QUESTION_ID = /^q([1-9]|10)$/;

/** The fact a condition uses for the answer to a question. */
export function answerFactId(questionId: string): string {
  return `answer.${questionId}`;
}

function questionFact(q: PacQuestion): FactDefinition {
  return {
    id: answerFactId(q.id),
    label: `Risposta a «${q.text}»`,
    group: 'Domande della regola',
    type: q.type,
    ...(q.unit ? { unit: q.unit } : {}),
    ...(q.type === 'choice' ? { options: q.options.map((o) => ({ value: o, label: o })) } : {}),
  };
}

/** The facts of the questions, for the console. */
export function questionFacts(questions: readonly PacQuestion[]): FactDefinition[] {
  return questions.map(questionFact);
}

/**
 * The facts a condition can read: those of the questions of the version, then the base list (the
 * facts of the CAP unless another list is given, as for the rules on waste of Fase 7B).
 */
function factLookup(
  questions: readonly PacQuestion[],
  base?: readonly FactDefinition[],
): (id: string) => FactDefinition | undefined {
  const facts = base ? new Map(base.map((f) => [f.id, f])) : FACTS;
  if (questions.length === 0) return (id) => facts.get(id);
  const own = new Map(questions.map((q) => [answerFactId(q.id), questionFact(q)]));
  return (id) => own.get(id) ?? facts.get(id);
}

/** The questions sent by a person, checked: ids, kinds, options, and «only if» on an earlier one. */
export function parseQuestions(input: unknown): PacQuestion[] {
  const fail = (message: string) => new PacRuleError(message, 400, 'PAC_RULE_QUESTION');
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw fail('Domande non valide');
  if (input.length > MAX_QUESTIONS) throw fail(`Al massimo ${MAX_QUESTIONS} domande per versione`);
  const out: PacQuestion[] = [];
  for (const raw of input as unknown[]) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
      throw fail('Domanda non valida');
    const x = raw as Record<string, unknown>;
    const allowed = ['id', 'text', 'type', 'unit', 'options', 'showIf'];
    if (Object.keys(x).some((k) => !allowed.includes(k))) throw fail('Domanda non valida');
    const id = typeof x.id === 'string' ? x.id : '';
    if (!QUESTION_ID.test(id)) throw fail('Ogni domanda ha un codice da q1 a q10');
    if (out.some((q) => q.id === id)) throw fail(`Due domande con lo stesso codice: ${id}`);
    const text = typeof x.text === 'string' ? x.text.trim() : '';
    if (!text || text.length > 300)
      throw fail('Scrivi il testo di ogni domanda (al massimo 300 caratteri)');
    const type = x.type as PacQuestionType;
    if (!['boolean', 'number', 'choice'].includes(type))
      throw fail(`Tipo non valido per «${text}»`);
    const unitRaw = typeof x.unit === 'string' ? x.unit.trim() : '';
    if (unitRaw.length > 20) throw fail(`Unità troppo lunga per «${text}»`);
    const unit = type === 'number' && unitRaw ? unitRaw : null;
    let options: string[] = [];
    if (type === 'choice') {
      if (!Array.isArray(x.options)) throw fail(`Scrivi le risposte possibili per «${text}»`);
      options = [
        ...new Set(
          (x.options as unknown[])
            .map((o) => (typeof o === 'string' ? o.trim() : ''))
            .filter(Boolean),
        ),
      ];
      if (options.length < 2 || options.length > 20 || options.some((o) => o.length > 60)) {
        throw fail(
          `Per «${text}» servono da 2 a 20 risposte possibili, di al massimo 60 caratteri`,
        );
      }
    }
    let showIf: PacQuestion['showIf'] = null;
    if (x.showIf !== undefined && x.showIf !== null) {
      const s = x.showIf as { question?: unknown; equals?: unknown };
      const parent = out.find((q) => q.id === s.question);
      if (!parent) throw fail(`«${text}» può dipendere solo da una domanda che viene prima`);
      showIf = { question: parent.id, equals: checkAnswer(parent, s.equals) };
    }
    out.push({ id, text, type, unit, options, showIf });
  }
  return out;
}

function checkAnswer(q: PacQuestion, value: unknown): boolean | number | string {
  const bad = () =>
    new PacRuleError(`Risposta non valida a «${q.text}»`, 400, 'PAC_ANSWER_INVALID');
  switch (q.type) {
    case 'boolean':
      if (typeof value !== 'boolean') throw bad();
      return value;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e9)
        throw bad();
      return value;
    case 'choice':
      if (typeof value !== 'string' || !q.options.includes(value)) throw bad();
      return value;
  }
}

/**
 * The questions asked, given the answers: a question «only if» is asked when the question it
 * depends on is asked and has that answer.
 */
export function shownQuestions(
  questions: readonly PacQuestion[],
  answers: PacAnswers,
): Set<string> {
  const shown = new Set<string>();
  for (const q of questions) {
    if (
      !q.showIf ||
      (shown.has(q.showIf.question) && answers[q.showIf.question] === q.showIf.equals)
    ) {
      shown.add(q.id);
    }
  }
  return shown;
}

/**
 * Answers sent by a person: each known question is checked; null takes an answer back. Returns the
 * whole set of answers after the change.
 */
export function applyAnswers(
  questions: readonly PacQuestion[],
  before: PacAnswers,
  input: Record<string, unknown>,
): PacAnswers {
  const out: PacAnswers = { ...before };
  for (const [id, value] of Object.entries(input)) {
    const q = questions.find((x) => x.id === id);
    if (!q) throw new PacRuleError(`Domanda sconosciuta: ${id}`, 400, 'PAC_ANSWER_INVALID');
    if (value === null || value === undefined) delete out[id];
    else out[id] = checkAnswer(q, value);
  }
  return out;
}

/**
 * The answers that count, as facts: only the questions of the version, only those asked (an
 * answer kept for a question no longer asked is set aside), only valid values.
 */
export function answerFacts(questions: readonly PacQuestion[], answers: unknown): Facts {
  const given = (
    answers && typeof answers === 'object' && !Array.isArray(answers) ? answers : {}
  ) as Record<string, unknown>;
  const valid: PacAnswers = {};
  for (const q of questions) {
    try {
      if (given[q.id] !== undefined && given[q.id] !== null)
        valid[q.id] = checkAnswer(q, given[q.id]);
    } catch {
      // An answer that no longer fits the question (the question changed): not counted.
    }
  }
  const shown = shownQuestions(questions, valid);
  const facts: Facts = {};
  for (const q of questions) {
    if (valid[q.id] !== undefined && shown.has(q.id)) facts[answerFactId(q.id)] = valid[q.id];
  }
  return facts;
}

/** An answer in words. */
export function answerText(q: PacQuestion, value: boolean | number | string): string {
  if (typeof value === 'boolean') return value ? 'sì' : 'no';
  if (typeof value === 'number')
    return `${value.toLocaleString('it-IT')}${q.unit ? ` ${q.unit}` : ''}`;
  return value;
}

// --- the conditions -----------------------------------------------------------------------------

export type ConditionOp =
  'eq' | 'ne' | 'in' | 'gt' | 'gte' | 'lt' | 'lte' | 'has' | 'hasAny' | 'is' | 'known';

export type ConditionLeaf = { fact: string; op: ConditionOp; value?: FactValue };
export type ConditionNode =
  { all: ConditionNode[] } | { any: ConditionNode[] } | { not: ConditionNode } | ConditionLeaf;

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
export function parseCondition(
  input: unknown,
  questions: readonly PacQuestion[] = [],
  base?: readonly FactDefinition[],
): ConditionNode {
  const lookup = factLookup(questions, base);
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
    const def = typeof n.fact === 'string' ? lookup(n.fact) : undefined;
    if (!def) throw fail(`Dato sconosciuto: ${String(n.fact)}`);
    const op = n.op as ConditionOp;
    if (!OPS[def.type].includes(op)) {
      throw fail(`Operazione non ammessa per «${def.label}»`);
    }
    if (op === 'known') return { fact: def.id, op };
    const what = `la condizione su «${def.label}»`;
    let value: FactValue;
    if (op === 'in' || op === 'hasAny') {
      if (!Array.isArray(n.value) || n.value.length === 0)
        throw fail(`Scegli i valori per ${what}`);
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

export function parseExceptions(
  input: unknown,
  questions: readonly PacQuestion[] = [],
  base?: readonly FactDefinition[],
): RuleException[] {
  if (!Array.isArray(input) || input.length > 20) {
    throw new PacRuleError('Eccezioni non valide', 400, 'PAC_RULE_CONDITION');
  }
  return input.map((e: unknown) => {
    const x = (e ?? {}) as { label?: unknown; when?: unknown };
    const label = typeof x.label === 'string' ? x.label.trim() : '';
    if (!label || label.length > 300) {
      throw new PacRuleError('Ogni eccezione ha un nome', 400, 'PAC_RULE_CONDITION');
    }
    return { label, when: parseCondition(x.when, questions, base) };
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
export function describeCondition(
  node: ConditionNode,
  questions: readonly PacQuestion[] = [],
  base?: readonly FactDefinition[],
): string {
  const lookup = factLookup(questions, base);
  const walk = (n: ConditionNode): string => describeWith(n, lookup);
  return walk(node);
}

function describeWith(
  node: ConditionNode,
  lookup: (id: string) => FactDefinition | undefined,
): string {
  const each = (n: ConditionNode) => describeWith(n, lookup);
  if ('all' in node) {
    return node.all.length === 1 ? each(node.all[0]) : `tutte: (${node.all.map(each).join('; ')})`;
  }
  if ('any' in node) {
    return node.any.length === 1
      ? each(node.any[0])
      : `almeno una: (${node.any.map(each).join('; ')})`;
  }
  if ('not' in node) return `non (${each(node.not)})`;
  const def = lookup(node.fact);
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
  /** Fase 5D-1: the questions of the version (the conditions read them as `answer.<id>`). */
  questions?: readonly PacQuestion[];
  /** Fase 7B: the facts the conditions read, when they are not those of the CAP. */
  facts?: readonly FactDefinition[];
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
  const questions = rule.questions ?? [];
  const lookup = factLookup(questions, rule.facts);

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
      text: `Condizioni: ${describeCondition(rule.conditions, questions, rule.facts)}`,
      value: evalCondition(rule.conditions, facts, missing),
    });
  }

  for (const e of rule.exceptions) {
    const hit = evalCondition(e.when, facts, missing);
    // An exception that is true makes the rule not apply: the step is false.
    reasons.push({
      text: `Eccezione «${e.label}»: ${describeCondition(e.when, questions, rule.facts)}`,
      value: hit === null ? null : !hit,
    });
  }

  const all = and(reasons.map((r) => r.value));
  let outcome: PacOutcome =
    all === false ? 'NOT_APPLICABLE' : all === null ? 'TO_VERIFY' : 'APPLIES';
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
    missing: [...missing].map((id) => lookup(id)?.label ?? id),
  };
}
