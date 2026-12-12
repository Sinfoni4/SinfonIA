import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { isItalianRegion } from '../../modules/italian-regions.js';
import { parseIsoDate, todayInRome, toIsoDate } from '../compliance/compliance.dates.js';
import { WASTE_FACTS } from '../waste/waste-facts.js';
import { WINE_FACTS } from '../winery/winery-facts.js';

import {
  cleanDeadline,
  deadlineIso,
  deadlineOf,
  describeDeadline,
  type RuleDeadline,
} from './pac-deadline.js';
import {
  describeCondition,
  evaluateRule,
  parseCondition,
  parseExceptions,
  parseFacts,
  parseQuestions,
  PAC_FACTS,
  PacRuleError,
  type ConditionNode,
  type FactDefinition,
  type Facts,
  type PacOutcome,
  type PacQuestion,
  type RuleContent,
  type RuleException,
  type RuleReason,
} from './pac-rule-engine.js';

import type {
  PacRuleCertainty,
  PacRuleScope,
  PacRuleState,
  PacRuleVersion,
  PrismaClient,
  RuleDomain,
} from '@prisma/client';

/**
 * Fase 5B (PAC-05, WF-E): the rules of the CAP, kept by the platform from the console.
 *
 * - A rule has a stable code and versions. A version is written as a draft, sent to review and
 *   published by another person (the validator): never by its author. Once sent to review its
 *   content never changes (the database refuses it too); it can only go back to draft, with a
 *   reason, be rejected, be published and later replaced or retired.
 * - Before publishing, the version is tried on invented companies (the sample cases) and compared
 *   with the published one; when a case expects another outcome, publishing needs a reason.
 * - Going back to an older version is a new version copied from it, reviewed like any other.
 * - Nothing here comes from the AI. Since Fase 5C the published versions make the checklist of
 *   the CAP campaigns of the companies (src/core/pac/pac-checklist.service.ts), with the deadline
 *   of the rule when it has one.
 */

type Db = PrismaClient;
type Tx = Prisma.TransactionClient;
export type RuleActor = { userId: string };

export const PAC_RULE_STATE_LABELS: Record<PacRuleState, string> = {
  DRAFT: 'Bozza',
  IN_REVIEW: 'In revisione',
  PUBLISHED: 'Pubblicata',
  SUPERSEDED: 'Sostituita',
  RETIRED: 'Ritirata',
  REJECTED: 'Respinta',
};

export const PAC_RULE_STATES = Object.keys(PAC_RULE_STATE_LABELS) as PacRuleState[];

/** Fase 5D-1: what a rule is about; «altro obbligo» is not a requirement of the CAP. */
export const PAC_RULE_SCOPE_LABELS: Record<PacRuleScope, string> = {
  CONDITIONALITY: 'Condizionalità (CGO e BCAA)',
  SOCIAL_CONDITIONALITY: 'Condizionalità sociale',
  ECOSCHEME: 'Ecoschema',
  RURAL_COMMITMENT: 'Impegno di sviluppo rurale',
  APPLICATION: 'Adempimento della domanda',
  OTHER_OBLIGATION: 'Altro obbligo (non PAC)',
  WASTE_REGISTRATION: 'Iscrizione al RENTRI',
  WASTE_REGISTER: 'Registro di carico e scarico',
  WASTE_FIR: 'Formulario (FIR)',
  WASTE_MUD: 'Dichiarazione MUD',
  WASTE_OTHER: 'Altro obbligo sui rifiuti',
  WINE_REGISTER: 'Registro di cantina',
  WINE_HARVEST: 'Dichiarazione di vendemmia',
  WINE_PRODUCTION: 'Dichiarazione di produzione',
  WINE_STOCK: 'Dichiarazione di giacenza',
  WINE_OTHER: 'Altro obbligo vitivinicolo',
};
export const PAC_RULE_SCOPES = Object.keys(PAC_RULE_SCOPE_LABELS) as PacRuleScope[];

/** Fase 7B-1: the rules of the console are about the CAP or about waste. */
export const RULE_DOMAIN_LABELS: Record<RuleDomain, string> = {
  PAC: 'Regole PAC',
  WASTE: 'Regole sui rifiuti',
  WINE: 'Regole vitivinicole',
};
export const RULE_DOMAINS = Object.keys(RULE_DOMAIN_LABELS) as RuleDomain[];

/** The scopes a rule of each domain can have. */
export const DOMAIN_SCOPES: Record<RuleDomain, PacRuleScope[]> = {
  PAC: PAC_RULE_SCOPES.filter((s) => !s.startsWith('WASTE_') && !s.startsWith('WINE_')),
  WASTE: PAC_RULE_SCOPES.filter((s) => s.startsWith('WASTE_')),
  WINE: PAC_RULE_SCOPES.filter((s) => s.startsWith('WINE_')),
};

/** The facts the conditions of a domain read. */
export function domainFacts(domain: RuleDomain): readonly FactDefinition[] {
  return domain === 'WASTE' ? WASTE_FACTS : domain === 'WINE' ? WINE_FACTS : PAC_FACTS;
}
export const PAC_RULE_CERTAINTIES: PacRuleCertainty[] = ['CONFIRMED', 'PROBABLE', 'TO_VERIFY'];

/** Where a version can go, and whether a reason is needed. */
const TRANSITIONS: Partial<Record<PacRuleState, Array<{ to: PacRuleState; reason: boolean }>>> = {
  DRAFT: [{ to: 'IN_REVIEW', reason: false }],
  IN_REVIEW: [
    { to: 'PUBLISHED', reason: false },
    { to: 'DRAFT', reason: true },
    { to: 'REJECTED', reason: true },
  ],
  PUBLISHED: [{ to: 'RETIRED', reason: true }],
};

/** Only someone other than the author takes these steps. */
const VALIDATOR_ONLY: PacRuleState[] = ['PUBLISHED', 'REJECTED'];

// --- the content of a version -------------------------------------------------------------------

const IsoDate = z
  .string()
  .refine((v) => parseIsoDate(v) !== null, 'Data non valida')
  .nullable()
  .optional();
const Year = z.number().int().min(2000).max(2100).nullable().optional();

const Source = z
  .object({
    url: z.string().trim().url().max(500).nullable().optional(),
    reference: z.string().trim().max(300).nullable().optional(),
    publishedOn: IsoDate,
  })
  .strict()
  .refine((s) => Boolean(s.url || s.reference), 'Ogni fonte ha un link o gli estremi dell’atto');

export const RuleContentInput = z
  .object({
    title: z.string().trim().min(1).max(200),
    summary: z.string().trim().max(4000).nullable().optional(),
    sources: z.array(Source).max(10).optional(),
    validFrom: IsoDate,
    validTo: IsoDate,
    fromYear: Year,
    toYear: Year,
    territory: z.array(z.string()).max(30).optional(),
    interventionCodes: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
    conditions: z.unknown().optional(),
    exceptions: z.unknown().optional(),
    evidence: z.array(z.string().trim().min(1).max(300)).max(20).optional(),
    criticalEvidence: z.array(z.string().trim().min(1).max(300)).max(20).optional(),
    scope: z.enum(PAC_RULE_SCOPES as [PacRuleScope, ...PacRuleScope[]]).optional(),
    reference: z.string().trim().max(40).nullable().optional(),
    questions: z.unknown().optional(),
    reviewEveryMonths: z.number().int().nullable().optional(),
    deadline: z
      .object({
        label: z.string().max(300),
        day: z.number().int(),
        month: z.number().int(),
        yearShift: z.number().int().optional(),
      })
      .strict()
      .nullable()
      .optional(),
    certainty: z.enum(['CONFIRMED', 'PROBABLE', 'TO_VERIFY']).optional(),
    reviewedOn: IsoDate,
  })
  .strict();
export type RuleContentInput = z.infer<typeof RuleContentInput>;

type Source = { url: string | null; reference: string | null; publishedOn: string | null };

function dateOrNull(v: string | null | undefined): Date | null {
  return v ? parseIsoDate(v) : null;
}

async function cleanContent(tx: Tx, input: RuleContentInput, domain: RuleDomain) {
  const fail = (message: string) => new PacRuleError(message, 400, 'PAC_RULE_INVALID');
  const facts = domainFacts(domain);
  if (domain !== 'PAC') {
    // Fase 7B-1: the rules on waste have no campaign: no years, interventions or verifications.
    // Fase 7D-3b: nor have those on the cellar.
    const rules = domain === 'WASTE' ? 'Le regole sui rifiuti' : 'Le regole vitivinicole';
    if (input.fromYear || input.toYear) throw fail(`${rules} non hanno anni di campagna`);
    if ((input.interventionCodes ?? []).length > 0) {
      throw fail(`${rules} non hanno interventi PAC`);
    }
    if (input.reviewEveryMonths) throw fail(`${rules} non hanno verifiche periodiche`);
    // Fase 7B-2: a deadline of these rules comes back every year (MUD, RENTRI fee, declarations…).
    if (input.deadline && (input.deadline.yearShift ?? 0) !== 0) {
      throw fail(
        `Una scadenza ${domain === 'WASTE' ? 'sui rifiuti' : 'vitivinicola'} vale ogni anno: niente anno prima o dopo`,
      );
    }
    if ((input.criticalEvidence ?? []).length > 0) {
      throw fail(`${rules} non hanno evidenze critiche di campagna`);
    }
  }
  if (input.scope && !DOMAIN_SCOPES[domain].includes(input.scope)) {
    throw fail('Ambito non ammesso per questo tipo di regola');
  }
  if (input.fromYear && input.toYear && input.fromYear > input.toYear) {
    throw fail('L’anno iniziale viene dopo quello finale');
  }
  if (input.validFrom && input.validTo && input.validFrom > input.validTo) {
    throw fail('La data di inizio viene dopo quella di fine');
  }
  const territory = [...new Set(input.territory ?? [])];
  if (territory.some((r) => !isItalianRegion(r))) throw fail('Regione sconosciuta');
  const codes = [...new Set((input.interventionCodes ?? []).map((c) => c.toUpperCase()))];
  if (codes.length > 0) {
    const found = await tx.pacIntervention.findMany({
      where: { orgId: null, archivedAt: null, code: { in: codes } },
      select: { code: true },
    });
    const missing = codes.filter((c) => !found.some((f) => f.code.toUpperCase() === c));
    if (missing.length > 0) {
      throw fail(`Interventi non presenti nel catalogo: ${missing.join(', ')}`);
    }
  }
  const questions = parseQuestions(input.questions);
  const conditions =
    input.conditions === undefined || input.conditions === null
      ? null
      : parseCondition(input.conditions, questions, facts);
  const exceptions =
    input.exceptions === undefined ? [] : parseExceptions(input.exceptions, questions, facts);
  const evidence = [...new Set(input.evidence ?? [])];
  const criticalEvidence = [...new Set(input.criticalEvidence ?? [])];
  if (criticalEvidence.some((e) => !evidence.includes(e))) {
    throw fail('Un’evidenza critica deve essere tra le evidenze richieste');
  }
  const deadline = cleanDeadline(input.deadline);
  const reviewEveryMonths = input.reviewEveryMonths ?? null;
  if (reviewEveryMonths !== null && (reviewEveryMonths < 1 || reviewEveryMonths > 12)) {
    throw fail('La verifica periodica va da 1 a 12 mesi');
  }
  const sources: Source[] = (input.sources ?? []).map((s) => ({
    url: s.url ?? null,
    reference: s.reference ?? null,
    publishedOn: s.publishedOn ?? null,
  }));
  return {
    title: input.title,
    summary: input.summary?.trim() || null,
    sources: sources as unknown as Prisma.InputJsonValue,
    validFrom: dateOrNull(input.validFrom),
    validTo: dateOrNull(input.validTo),
    fromYear: input.fromYear ?? null,
    toYear: input.toYear ?? null,
    territory,
    interventionCodes: codes,
    conditions: conditions ? (conditions as Prisma.InputJsonValue) : Prisma.DbNull,
    exceptions: exceptions as unknown as Prisma.InputJsonValue,
    evidence,
    criticalEvidence,
    scope:
      input.scope ??
      (domain === 'WASTE' ? 'WASTE_OTHER' : domain === 'WINE' ? 'WINE_OTHER' : 'APPLICATION'),
    reference: input.reference?.trim() || null,
    questions: questions as unknown as Prisma.InputJsonValue,
    reviewEveryMonths,
    deadlineLabel: deadline?.label ?? null,
    deadlineDay: deadline?.day ?? null,
    deadlineMonth: deadline?.month ?? null,
    deadlineYearShift: deadline?.yearShift ?? 0,
    certainty: input.certainty ?? 'TO_VERIFY',
    reviewedOn: dateOrNull(input.reviewedOn),
  };
}

export function contentOf(v: PacRuleVersion, domain: RuleDomain = 'PAC'): RuleContent {
  return {
    facts: domainFacts(domain),
    validFrom: v.validFrom ? toIsoDate(v.validFrom) : null,
    validTo: v.validTo ? toIsoDate(v.validTo) : null,
    fromYear: v.fromYear,
    toYear: v.toYear,
    territory: v.territory,
    interventionCodes: v.interventionCodes,
    conditions: (v.conditions as ConditionNode | null) ?? null,
    exceptions: (v.exceptions as RuleException[] | null) ?? [],
    certainty: v.certainty,
    questions: questionsOf(v),
  };
}

/** Fase 5D-1: the questions of a version, as saved (checked when written). */
export function questionsOf(v: Pick<PacRuleVersion, 'questions'>): PacQuestion[] {
  return Array.isArray(v.questions) ? (v.questions as unknown as PacQuestion[]) : [];
}

// --- views --------------------------------------------------------------------------------------

export type RuleVersionView = {
  id: string;
  ruleId: string;
  version: number;
  state: PacRuleState;
  stateLabel: string;
  title: string;
  summary: string | null;
  sources: Source[];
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
  /** Fase 5D-1: what it is about, the short reference, the critical evidence, the questions. */
  criticalEvidence: string[];
  scope: PacRuleScope;
  scopeLabel: string;
  reference: string | null;
  questions: PacQuestion[];
  /** Fase 5D-2A: a verification of the company every N months while the rule applies. */
  reviewEveryMonths: number | null;
  /** Fase 5C: the deadline of the rule, with its text. */
  deadline: (RuleDeadline & { text: string }) | null;
  certainty: PacRuleCertainty;
  reviewedOn: string | null;
  copiedFrom: number | null;
  createdBy: string | null;
  publishedBy: string | null;
  publishedAt: string | null;
  updatedAt: string;
  /** What the person asking can do with it. */
  next: Array<{ state: PacRuleState; label: string; reason: boolean; allowed: boolean }>;
  editable: boolean;
};

export type RuleSummaryView = {
  id: string;
  code: string;
  domain: RuleDomain;
  title: string;
  latest: { id: string; version: number; state: PacRuleState; stateLabel: string };
  published: { id: string; version: number } | null;
  updatedAt: string;
};

export type RuleEventView = {
  id: string;
  version: number;
  fromState: PacRuleState | null;
  toState: PacRuleState;
  reason: string | null;
  changedBy: string | null;
  createdAt: string;
};

export type RuleDetailView = {
  id: string;
  code: string;
  domain: RuleDomain;
  versions: RuleVersionView[];
  events: RuleEventView[];
};

async function emailsOf(db: Db | Tx, ids: Array<string | null>): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((i): i is string => Boolean(i)))];
  if (wanted.length === 0) return new Map();
  const users = await db.user.findMany({
    where: { id: { in: wanted } },
    select: { id: true, email: true },
  });
  return new Map(users.map((u) => [u.id, u.email]));
}

function deadlineWithText(
  v: PacRuleVersion,
  domain: RuleDomain = 'PAC',
): (RuleDeadline & { text: string }) | null {
  const d = deadlineOf(v);
  if (!d) return null;
  // Fase 7B-2: a deadline on waste (Fase 7D-3b: or on the cellar) is a day of every year.
  const text =
    domain !== 'PAC'
      ? describeDeadline(d).replace('dell’anno della campagna', 'di ogni anno')
      : describeDeadline(d);
  return { ...d, text };
}

function versionView(
  v: PacRuleVersion,
  emails: Map<string, string>,
  numbers: Map<string, number>,
  actor: RuleActor,
  domain: RuleDomain,
): RuleVersionView {
  const content = contentOf(v, domain);
  const isAuthor = v.createdBy !== null && v.createdBy === actor.userId;
  return {
    id: v.id,
    ruleId: v.ruleId,
    version: v.version,
    state: v.state,
    stateLabel: PAC_RULE_STATE_LABELS[v.state],
    title: v.title,
    summary: v.summary,
    sources: (v.sources as Source[] | null) ?? [],
    validFrom: content.validFrom,
    validTo: content.validTo,
    fromYear: v.fromYear,
    toYear: v.toYear,
    territory: v.territory,
    interventionCodes: v.interventionCodes,
    conditions: content.conditions,
    conditionsText: content.conditions
      ? describeCondition(content.conditions, content.questions, content.facts)
      : null,
    exceptions: content.exceptions.map((e) => ({
      ...e,
      text: describeCondition(e.when, content.questions, content.facts),
    })),
    evidence: v.evidence,
    criticalEvidence: v.criticalEvidence,
    scope: v.scope,
    scopeLabel: PAC_RULE_SCOPE_LABELS[v.scope],
    reference: v.reference,
    questions: [...(content.questions ?? [])],
    reviewEveryMonths: v.reviewEveryMonths,
    deadline: deadlineWithText(v, domain),
    certainty: v.certainty,
    reviewedOn: v.reviewedOn ? toIsoDate(v.reviewedOn) : null,
    copiedFrom: v.copiedFromId ? (numbers.get(v.copiedFromId) ?? null) : null,
    createdBy: v.createdBy ? (emails.get(v.createdBy) ?? null) : null,
    publishedBy: v.publishedBy ? (emails.get(v.publishedBy) ?? null) : null,
    publishedAt: v.publishedAt?.toISOString() ?? null,
    updatedAt: v.updatedAt.toISOString(),
    next: (TRANSITIONS[v.state] ?? []).map((t) => ({
      state: t.to,
      label: PAC_RULE_STATE_LABELS[t.to],
      reason: t.reason,
      allowed: !(VALIDATOR_ONLY.includes(t.to) && isAuthor),
    })),
    editable: v.state === 'DRAFT',
  };
}

export async function listRules(db: Db, domain: RuleDomain = 'PAC'): Promise<RuleSummaryView[]> {
  const rules = await db.pacRule.findMany({
    where: { domain },
    orderBy: { code: 'asc' },
    include: { versions: { orderBy: { version: 'desc' } } },
  });
  return rules
    .filter((r) => r.versions.length > 0)
    .map((r) => {
      const latest = r.versions[0];
      const published = r.versions.find((v) => v.state === 'PUBLISHED') ?? null;
      return {
        id: r.id,
        code: r.code,
        domain: r.domain,
        title: (published ?? latest).title,
        latest: {
          id: latest.id,
          version: latest.version,
          state: latest.state,
          stateLabel: PAC_RULE_STATE_LABELS[latest.state],
        },
        published: published ? { id: published.id, version: published.version } : null,
        updatedAt: latest.updatedAt.toISOString(),
      };
    });
}

export async function getRule(db: Db, actor: RuleActor, id: string): Promise<RuleDetailView> {
  const rule = await db.pacRule.findUnique({
    where: { id },
    include: {
      versions: { orderBy: { version: 'desc' } },
      events: { orderBy: { createdAt: 'desc' } },
    },
  });
  if (!rule) throw new PacRuleError('Regola non trovata', 404, 'PAC_RULE_NOT_FOUND');
  const emails = await emailsOf(db, [
    ...rule.versions.flatMap((v) => [v.createdBy, v.publishedBy]),
    ...rule.events.map((e) => e.changedBy),
  ]);
  const numbers = new Map(rule.versions.map((v) => [v.id, v.version]));
  return {
    id: rule.id,
    code: rule.code,
    domain: rule.domain,
    versions: rule.versions.map((v) => versionView(v, emails, numbers, actor, rule.domain)),
    events: rule.events.map((e) => ({
      id: e.id,
      version: numbers.get(e.versionId) ?? 0,
      fromState: e.fromState,
      toState: e.toState,
      reason: e.reason,
      changedBy: e.changedBy ? (emails.get(e.changedBy) ?? null) : null,
      createdAt: e.createdAt.toISOString(),
    })),
  };
}

// --- writing ------------------------------------------------------------------------------------

async function logPlatform(
  tx: Tx,
  actor: RuleActor,
  action: string,
  payload: Record<string, string | null>,
) {
  await tx.platformAuditLog.create({
    data: { actorUserId: actor.userId, action, orgId: null, payload },
  });
}

function label(code: string, v: { version: number; title: string }): string {
  return `${code} v${v.version} – ${v.title}`;
}

/** Serializes the writes on one rule (versions, states). */
async function lockRule(tx: Tx, ruleId: string) {
  const rows = await tx.$queryRaw<Array<{ code: string }>>`
    SELECT code FROM pac_rule WHERE id = ${ruleId}::uuid FOR UPDATE`;
  if (rows.length === 0) throw new PacRuleError('Regola non trovata', 404, 'PAC_RULE_NOT_FOUND');
  return rows[0].code;
}

const CODE = /^[A-Z0-9][A-Z0-9_.-]{1,39}$/;

export async function createRule(
  db: Db,
  actor: RuleActor,
  input: { code: string } & RuleContentInput,
  domain: RuleDomain = 'PAC',
): Promise<{ id: string; versionId: string }> {
  const { code: rawCode, ...rest } = input;
  const code = rawCode.trim().toUpperCase();
  if (!CODE.test(code)) {
    throw new PacRuleError(
      'Il codice usa lettere maiuscole, cifre, punto, trattino o trattino basso (2–40 caratteri)',
      400,
      'PAC_RULE_INVALID',
    );
  }
  const content = RuleContentInput.parse(rest);
  return db.$transaction(async (tx) => {
    if (await tx.pacRule.findUnique({ where: { code } })) {
      throw new PacRuleError(`Esiste già la regola ${code}`, 409, 'PAC_RULE_EXISTS');
    }
    const data = await cleanContent(tx, content, domain);
    const rule = await tx.pacRule.create({ data: { code, domain, createdBy: actor.userId } });
    const version = await tx.pacRuleVersion.create({
      data: { ...data, ruleId: rule.id, version: 1, createdBy: actor.userId },
    });
    await tx.pacRuleEvent.create({
      data: {
        ruleId: rule.id,
        versionId: version.id,
        fromState: null,
        toState: 'DRAFT',
        changedBy: actor.userId,
      },
    });
    await logPlatform(tx, actor, 'PAC_RULE_CREATED', { name: label(code, version) });
    return { id: rule.id, versionId: version.id };
  });
}

async function versionRow(tx: Tx, id: string) {
  const v = await tx.pacRuleVersion.findUnique({ where: { id }, include: { rule: true } });
  if (!v) throw new PacRuleError('Versione non trovata', 404, 'PAC_RULE_NOT_FOUND');
  return v;
}

function requireDraft(v: { state: PacRuleState }) {
  if (v.state !== 'DRAFT') {
    throw new PacRuleError(
      'Solo una bozza si può cambiare: questa versione è già stata inviata in revisione',
      409,
      'PAC_RULE_LOCKED',
    );
  }
}

export async function updateDraft(
  db: Db,
  versionId: string,
  input: RuleContentInput,
): Promise<{ id: string }> {
  const content = RuleContentInput.parse(input);
  return db.$transaction(async (tx) => {
    const before = await versionRow(tx, versionId);
    await lockRule(tx, before.ruleId);
    const v = await versionRow(tx, versionId);
    requireDraft(v);
    const data = await cleanContent(tx, content, v.rule.domain);
    await tx.pacRuleVersion.update({
      where: { id: versionId },
      data,
    });
    return { id: versionId };
  });
}

export async function deleteDraft(
  db: Db,
  actor: RuleActor,
  versionId: string,
): Promise<{ ruleDeleted: boolean }> {
  return db.$transaction(async (tx) => {
    const before = await versionRow(tx, versionId);
    await lockRule(tx, before.ruleId);
    const v = await versionRow(tx, versionId);
    requireDraft(v);
    await tx.pacRuleVersion.delete({ where: { id: versionId } });
    const left = await tx.pacRuleVersion.count({ where: { ruleId: v.ruleId } });
    if (left === 0) await tx.pacRule.delete({ where: { id: v.ruleId } });
    await logPlatform(tx, actor, 'PAC_RULE_DRAFT_DELETED', { name: label(v.rule.code, v) });
    return { ruleDeleted: left === 0 };
  });
}

/** A new draft, copied from a version of the rule (the latest when none is given). */
export async function newVersion(
  db: Db,
  actor: RuleActor,
  ruleId: string,
  fromVersionId?: string | null,
): Promise<{ id: string; version: number }> {
  return db.$transaction(async (tx) => {
    const code = await lockRule(tx, ruleId);
    const versions = await tx.pacRuleVersion.findMany({
      where: { ruleId },
      orderBy: { version: 'desc' },
    });
    const open = versions.find((v) => v.state === 'DRAFT' || v.state === 'IN_REVIEW');
    if (open) {
      throw new PacRuleError(
        `C’è già la versione ${open.version} in ${open.state === 'DRAFT' ? 'bozza' : 'revisione'}`,
        409,
        'PAC_RULE_OPEN_VERSION',
      );
    }
    const from = fromVersionId ? versions.find((v) => v.id === fromVersionId) : versions[0];
    if (!from) throw new PacRuleError('Versione non trovata', 404, 'PAC_RULE_NOT_FOUND');
    const number = (versions[0]?.version ?? 0) + 1;
    const created = await tx.pacRuleVersion.create({
      data: {
        ruleId,
        version: number,
        title: from.title,
        summary: from.summary,
        sources: from.sources as Prisma.InputJsonValue,
        validFrom: from.validFrom,
        validTo: from.validTo,
        fromYear: from.fromYear,
        toYear: from.toYear,
        territory: from.territory,
        interventionCodes: from.interventionCodes,
        conditions:
          from.conditions === null ? Prisma.DbNull : (from.conditions as Prisma.InputJsonValue),
        exceptions: from.exceptions as Prisma.InputJsonValue,
        evidence: from.evidence,
        criticalEvidence: from.criticalEvidence,
        scope: from.scope,
        reference: from.reference,
        questions: from.questions as Prisma.InputJsonValue,
        reviewEveryMonths: from.reviewEveryMonths,
        deadlineLabel: from.deadlineLabel,
        deadlineDay: from.deadlineDay,
        deadlineMonth: from.deadlineMonth,
        deadlineYearShift: from.deadlineYearShift,
        certainty: from.certainty,
        reviewedOn: from.reviewedOn,
        copiedFromId: from.id,
        createdBy: actor.userId,
      },
    });
    await tx.pacRuleEvent.create({
      data: {
        ruleId,
        versionId: created.id,
        fromState: null,
        toState: 'DRAFT',
        reason: `Copiata dalla versione ${from.version}`,
        changedBy: actor.userId,
      },
    });
    await logPlatform(tx, actor, 'PAC_RULE_VERSION_CREATED', {
      name: label(code, created),
      reason: `Copiata dalla versione ${from.version}`,
    });
    return { id: created.id, version: number };
  });
}

const STATE_ACTIONS: Partial<Record<PacRuleState, string>> = {
  IN_REVIEW: 'PAC_RULE_SUBMITTED',
  DRAFT: 'PAC_RULE_RETURNED',
  REJECTED: 'PAC_RULE_REJECTED',
  PUBLISHED: 'PAC_RULE_PUBLISHED',
  RETIRED: 'PAC_RULE_RETIRED',
};

export type StateChangeInput = {
  to: PacRuleState;
  reason?: string | null;
  /** The date the sample cases are tried on before publishing (today in Rome by default). */
  onDate?: string | null;
};

export async function changeRuleState(
  db: Db,
  actor: RuleActor,
  versionId: string,
  input: StateChangeInput,
): Promise<{ id: string; ruleId: string; state: PacRuleState }> {
  const reason = input.reason?.trim() || null;
  return db.$transaction(async (tx) => {
    const before = await versionRow(tx, versionId);
    const code = await lockRule(tx, before.ruleId);
    const v = await versionRow(tx, versionId);
    const step = (TRANSITIONS[v.state] ?? []).find((t) => t.to === input.to);
    if (!step) {
      throw new PacRuleError(
        `Da «${PAC_RULE_STATE_LABELS[v.state]}» non si passa a «${PAC_RULE_STATE_LABELS[input.to]}»`,
        409,
        'PAC_RULE_TRANSITION',
      );
    }
    if (step.reason && !reason) {
      throw new PacRuleError('Scrivi il motivo', 400, 'PAC_RULE_REASON');
    }
    if (VALIDATOR_ONLY.includes(input.to) && v.createdBy === actor.userId) {
      throw new PacRuleError(
        'Chi ha scritto la versione non può pubblicarla né respingerla: serve un’altra persona',
        409,
        'PAC_RULE_SAME_PERSON',
      );
    }
    if (input.to === 'IN_REVIEW') {
      const sources = (v.sources as Source[] | null) ?? [];
      if (sources.length === 0) {
        throw new PacRuleError(
          'Prima della revisione serve almeno una fonte ufficiale',
          400,
          'PAC_RULE_NO_SOURCE',
        );
      }
    }
    if (input.to === 'PUBLISHED') {
      const sim = await simulateWith(tx, v, input.onDate ?? null);
      const wrong = sim.cases.filter((c) => c.mismatch);
      if (wrong.length > 0 && !reason) {
        throw new PacRuleError(
          `Su ${wrong.length === 1 ? 'un caso' : `${wrong.length} casi`} l’esito non è quello atteso (${wrong
            .map((c) => c.name)
            .join(', ')}): per pubblicare comunque scrivi il motivo`,
          409,
          'PAC_RULE_MISMATCH',
        );
      }
      const current = await tx.pacRuleVersion.findFirst({
        where: { ruleId: v.ruleId, state: 'PUBLISHED' },
      });
      if (current) {
        await tx.pacRuleVersion.update({
          where: { id: current.id },
          data: { state: 'SUPERSEDED' },
        });
        await tx.pacRuleEvent.create({
          data: {
            ruleId: v.ruleId,
            versionId: current.id,
            fromState: 'PUBLISHED',
            toState: 'SUPERSEDED',
            reason: `Sostituita dalla versione ${v.version}`,
            changedBy: actor.userId,
          },
        });
      }
    }
    await tx.pacRuleVersion.update({
      where: { id: v.id },
      data: {
        state: input.to,
        ...(input.to === 'PUBLISHED' ? { publishedBy: actor.userId, publishedAt: new Date() } : {}),
      },
    });
    await tx.pacRuleEvent.create({
      data: {
        ruleId: v.ruleId,
        versionId: v.id,
        fromState: v.state,
        toState: input.to,
        reason,
        changedBy: actor.userId,
      },
    });
    await logPlatform(tx, actor, STATE_ACTIONS[input.to] ?? 'PAC_RULE_STATE_CHANGED', {
      name: label(code, v),
      reason,
    });
    return { id: v.id, ruleId: v.ruleId, state: input.to };
  });
}

// --- sample cases -------------------------------------------------------------------------------

const OUTCOMES = ['APPLIES', 'NOT_APPLICABLE', 'TO_VERIFY'] as const;

export const CaseInput = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000).nullable().optional(),
    facts: z.record(z.string(), z.unknown()).optional(),
    expected: z.record(z.string(), z.enum(OUTCOMES)).optional(),
  })
  .strict();
export type CaseInput = z.infer<typeof CaseInput>;

export type CaseView = {
  id: string;
  domain: RuleDomain;
  name: string;
  description: string | null;
  facts: Facts;
  expected: Record<string, PacOutcome>;
  archivedAt: string | null;
  updatedAt: string;
};

function cleanCase(input: CaseInput, domain: RuleDomain) {
  const facts = parseFacts(input.facts ?? {}, domainFacts(domain));
  const expected: Record<string, PacOutcome> = {};
  for (const [code, outcome] of Object.entries(input.expected ?? {})) {
    expected[code.trim().toUpperCase()] = outcome;
  }
  return {
    name: input.name,
    description: input.description?.trim() || null,
    facts: facts as Prisma.InputJsonValue,
    expected: expected as Prisma.InputJsonValue,
  };
}

function caseView(c: {
  id: string;
  domain: RuleDomain;
  name: string;
  description: string | null;
  facts: Prisma.JsonValue;
  expected: Prisma.JsonValue;
  archivedAt: Date | null;
  updatedAt: Date;
}): CaseView {
  return {
    id: c.id,
    domain: c.domain,
    name: c.name,
    description: c.description,
    facts: (c.facts as Facts | null) ?? {},
    expected: (c.expected as Record<string, PacOutcome> | null) ?? {},
    archivedAt: c.archivedAt?.toISOString() ?? null,
    updatedAt: c.updatedAt.toISOString(),
  };
}

export async function listCases(
  db: Db,
  archived = false,
  domain: RuleDomain = 'PAC',
): Promise<CaseView[]> {
  const rows = await db.pacRuleCase.findMany({
    where: { archivedAt: archived ? { not: null } : null, domain },
    orderBy: { name: 'asc' },
  });
  return rows.map(caseView);
}

export async function createCase(
  db: Db,
  actor: RuleActor,
  input: CaseInput,
  domain: RuleDomain = 'PAC',
): Promise<CaseView> {
  const data = cleanCase(CaseInput.parse(input), domain);
  return db.$transaction(async (tx) => {
    const row = await tx.pacRuleCase.create({
      data: { ...data, domain, createdBy: actor.userId },
    });
    await logPlatform(tx, actor, 'PAC_RULE_CASE_CREATED', { name: row.name });
    return caseView(row);
  });
}

export async function updateCase(
  db: Db,
  actor: RuleActor,
  id: string,
  input: CaseInput,
): Promise<CaseView> {
  const parsed = CaseInput.parse(input);
  return db.$transaction(async (tx) => {
    const before = await tx.pacRuleCase.findUnique({ where: { id } });
    if (!before || before.archivedAt) {
      throw new PacRuleError('Caso non trovato', 404, 'PAC_CASE_NOT_FOUND');
    }
    const data = cleanCase(parsed, before.domain);
    const row = await tx.pacRuleCase.update({ where: { id }, data });
    await logPlatform(tx, actor, 'PAC_RULE_CASE_UPDATED', { name: row.name });
    return caseView(row);
  });
}

export async function archiveCase(db: Db, actor: RuleActor, id: string): Promise<CaseView> {
  return db.$transaction(async (tx) => {
    const before = await tx.pacRuleCase.findUnique({ where: { id } });
    if (!before || before.archivedAt) {
      throw new PacRuleError('Caso non trovato', 404, 'PAC_CASE_NOT_FOUND');
    }
    const row = await tx.pacRuleCase.update({ where: { id }, data: { archivedAt: new Date() } });
    await logPlatform(tx, actor, 'PAC_RULE_CASE_ARCHIVED', { name: row.name });
    return caseView(row);
  });
}

// --- simulation ---------------------------------------------------------------------------------

export type SimulationCase = {
  id: string;
  name: string;
  outcome: PacOutcome;
  reasons: RuleReason[];
  missing: string[];
  /** The outcome of the published version, when there is one and it is another version. */
  publishedOutcome: PacOutcome | null;
  /** The outcome the case expects for this rule, if it says one. */
  expected: PacOutcome | null;
  mismatch: boolean;
  changed: boolean;
  /** Fase 5C: the date the deadline of the rule would have, when the case says the campaign year. */
  dueDate: string | null;
};

export type SimulationView = {
  onDate: string;
  version: { id: string; version: number };
  published: { id: string; version: number } | null;
  cases: SimulationCase[];
};

async function simulateWith(
  tx: Db | Tx,
  v: PacRuleVersion & { rule: { code: string; domain: RuleDomain } },
  onDate: string | null,
): Promise<SimulationView> {
  const day = onDate && parseIsoDate(onDate) ? onDate : todayInRome();
  const published = await tx.pacRuleVersion.findFirst({
    where: { ruleId: v.ruleId, state: 'PUBLISHED', id: { not: v.id } },
  });
  const cases = await tx.pacRuleCase.findMany({
    where: { archivedAt: null, domain: v.rule.domain },
    orderBy: { name: 'asc' },
  });
  const content = contentOf(v, v.rule.domain);
  const deadline = deadlineOf(v);
  const before = published ? contentOf(published, v.rule.domain) : null;
  return {
    onDate: day,
    version: { id: v.id, version: v.version },
    published: published ? { id: published.id, version: published.version } : null,
    cases: cases.map((c) => {
      const facts = (c.facts as Facts | null) ?? {};
      const result = evaluateRule(content, facts, day);
      const old = before ? evaluateRule(before, facts, day).outcome : null;
      const expected =
        ((c.expected as Record<string, PacOutcome> | null) ?? {})[v.rule.code] ?? null;
      return {
        id: c.id,
        name: c.name,
        outcome: result.outcome,
        reasons: result.reasons,
        missing: result.missing,
        publishedOutcome: old,
        expected,
        mismatch: expected !== null && expected !== result.outcome,
        changed: old !== null && old !== result.outcome,
        dueDate:
          deadline && typeof facts['campaign.year'] === 'number'
            ? deadlineIso(deadline, facts['campaign.year'])
            : null,
      };
    }),
  };
}

export async function simulateVersion(
  db: Db,
  versionId: string,
  onDate?: string | null,
): Promise<SimulationView> {
  const v = await db.pacRuleVersion.findUnique({
    where: { id: versionId },
    include: { rule: true },
  });
  if (!v) throw new PacRuleError('Versione non trovata', 404, 'PAC_RULE_NOT_FOUND');
  return simulateWith(db, v, onDate ?? null);
}
