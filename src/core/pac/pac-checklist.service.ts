import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { AGRI_PROFILE } from '../../modules/agri-profile.js';
import { isItalianRegion } from '../../modules/italian-regions.js';
import { todayInRome, toIsoDate } from '../compliance/compliance.dates.js';
import { pacDeadlineInStep, syncPacDeadline } from '../compliance/linked-deadlines.js';
import { documentWhere } from '../land/land-tenure.js';
import { listPlots } from '../land/land.service.js';
import { personLabel } from '../sector/sector-records.service.js';

import { blockersOf, type PacBlocker } from './pac-blockers.js';
import {
  campaignRuleData,
  PAC_EDITABLE,
  PAC_STATE_LABELS,
  type Actor,
  type PacReach,
} from './pac-campaign.service.js';
import { deadlineDate, deadlineOf, describeDeadline } from './pac-deadline.js';
import { PAC_FEATURE, PacError } from './pac-interventions.js';
import { nextReview, reviewApplies, syncReview } from './pac-review.js';
import {
  answerFacts,
  answerText,
  applyAnswers,
  evaluateRule,
  shownQuestions,
  PAC_FACTS,
  PAC_OUTCOME_LABELS,
  type Facts,
  type FactValue,
  type PacAnswers,
  type PacOutcome,
  type PacQuestion,
  type RuleReason,
} from './pac-rule-engine.js';
import { contentOf, PAC_RULE_SCOPE_LABELS, questionsOf } from './pac-rules.service.js';

import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';
import type {
  PacChecklistItem,
  PacChecklistStatus,
  PacCampaignState,
  PacRuleCertainty,
  PacRuleScope,
  PacRuleVersion,
  Prisma,
  PrismaClient,
} from '@prisma/client';

/**
 * Fase 5C (PAC-05, PAC-06, WF-E): the checklist of a CAP campaign, made by the published rules.
 *
 * - Every published rule is evaluated on the real data of the company (campaign, profile, plots):
 *   «si applica», «da verificare» (with the missing data) or «non si applica» (with why). Each item
 *   says its source, the version of the rule and how sure the rule is.
 * - «Da verificare» is closed only by a person, «si applica» or «non si applica», with a reason:
 *   never by the system.
 * - The evidence a rule asks for is given with documents of the archive; it counts only when the
 *   document is verified.
 * - While the campaign is open the checklist follows the rules and the data by itself, and what
 *   changed is marked; once delivered or closed it stays as it was (the photograph of what was
 *   delivered).
 * - A rule with a deadline makes a deadline of the company (category «PAC»), confirmed only when
 *   the rule is confirmed and applies; it closes when the item is done or no longer applies.
 */

export const PAC_CHECKLIST_CHANGED = 'PAC_CHECKLIST_CHANGED';

/** The states in which the checklist no longer follows the rules. */
export const PAC_FROZEN: readonly PacCampaignState[] = ['DELIVERED', 'CLOSED'];

export const PAC_CHECKLIST_STATUS_LABELS: Record<PacChecklistStatus, string> = {
  TO_DO: 'Da fare',
  DONE: 'Fatto',
  NOT_RELEVANT: 'Non pertinente',
};

const CERTAINTY_LABELS: Record<PacRuleCertainty, string> = {
  CONFIRMED: 'Confermata',
  PROBABLE: 'Probabile',
  TO_VERIFY: 'Da verificare',
};

const MAX_REASON = 1000;

export type PacChecklistPayload = { campaignId: string; year: number };

// --- the facts of a company ---------------------------------------------------------------------

function round(n: number, decimals = 4): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

/** The value of a field of the profile, only when it is of the right kind. */
function profileValue(def: (typeof PAC_FACTS)[number], raw: unknown): FactValue | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  if (def.type === 'number')
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
  if (def.type === 'choice') {
    return typeof raw === 'string' && (!def.options || def.options.some((o) => o.value === raw))
      ? raw
      : undefined;
  }
  return undefined;
}

/** The facts of a campaign of a company, as the rules read them. A fact not known is left out. */
export async function companyFacts(
  db: PrismaLike,
  orgId: string,
  campaign: { year: number; codes: string[]; area: number; tenureMissing: boolean | null },
): Promise<Facts> {
  const facts: Facts = {
    'campaign.year': campaign.year,
    'campaign.interventions': campaign.codes,
    'campaign.area': round(campaign.area / 10_000),
  };
  if (campaign.tenureMissing !== null) facts['land.tenureMissing'] = campaign.tenureMissing;
  return { ...facts, ...(await companyBaseFacts(db, orgId)) };
}

/**
 * The facts of a company that do not depend on a campaign: the area of its plots, its activities,
 * its region and the answers of its profile. Fase 7A-1: also what the requirements of a call read.
 */
export async function companyBaseFacts(db: PrismaLike, orgId: string): Promise<Facts> {
  const facts: Facts = {};
  const plots = await listPlots(db, orgId);
  if (plots.length > 0) facts['land.area'] = round(plots.reduce((n, p) => n + p.area, 0) / 10_000);

  const profile = await db.companyProfileVersion.findFirst({
    where: { orgId },
    orderBy: { version: 'desc' },
    select: { activities: true, data: true },
  });
  if (profile) {
    const data = (profile.data ?? {}) as {
      common?: Record<string, unknown>;
      activities?: Record<string, Record<string, unknown>>;
    };
    const known = new Set(AGRI_PROFILE.activities.map((a) => a.id));
    facts['profile.activities'] = profile.activities.filter((a) => known.has(a));
    const region = data.common?.region;
    if (typeof region === 'string' && isItalianRegion(region)) facts['company.region'] = region;
    for (const def of PAC_FACTS) {
      const [head, group, key] = def.id.split('.');
      if (head !== 'profile' || !key) continue;
      const source =
        group === 'common'
          ? data.common
          : profile.activities.includes(group)
            ? data.activities?.[group]
            : undefined;
      const value = profileValue(def, source?.[key]);
      if (value !== undefined) facts[def.id] = value;
    }
  }
  return facts;
}

// --- keeping the checklist in step -----------------------------------------------------------------

type Published = PacRuleVersion & { rule: { code: string } };

function effectiveOf(i: { outcome: PacOutcome; decision: PacOutcome | null }): PacOutcome {
  return i.decision ?? i.outcome;
}

/** The deadline an item wants, or none. */
function wantedDeadline(
  item: Pick<PacChecklistItem, 'outcome' | 'decision' | 'status' | 'dueDate' | 'removedAt'>,
  version: Pick<PacRuleVersion, 'deadlineLabel' | 'certainty'>,
  code: string,
  campaign: { year: number; state: PacCampaignState },
): { title: string; dueDate: Date; certainty: 'CONFIRMED' | 'TO_VERIFY' } | null {
  const effective = effectiveOf(item);
  if (
    item.removedAt ||
    !item.dueDate ||
    !version.deadlineLabel ||
    item.status !== 'TO_DO' ||
    effective === 'NOT_APPLICABLE' ||
    campaign.state === 'CLOSED'
  ) {
    return null;
  }
  return {
    title: `PAC ${campaign.year} – ${version.deadlineLabel} (${code})`,
    dueDate: item.dueDate,
    // Rule 4 of the specification: a deadline not confirmed is «da verificare», never certain.
    certainty:
      version.certainty === 'CONFIRMED' && effective === 'APPLIES' ? 'CONFIRMED' : 'TO_VERIFY',
  };
}

async function syncItemDeadline(
  tx: PrismaTx,
  orgId: string,
  itemId: string,
  campaign: { year: number; state: PacCampaignState },
  actorUserId: string | null,
  reopen = false,
) {
  const item = await tx.pacChecklistItem.findUniqueOrThrow({
    where: { id: itemId },
    include: { ruleVersion: true, rule: { select: { code: true } } },
  });
  await syncPacDeadline(tx, {
    orgId,
    itemId,
    desired: wantedDeadline(item, item.ruleVersion, item.rule.code, campaign),
    actorUserId,
    reopen,
  });
  // Fase 5D-2A: the next periodic verification follows the item too.
  await syncReview(tx, orgId, itemId, campaign, actorUserId, new Date(), reopen);
}

/** The campaign of a company, locked for the change: its state and year. */
export async function lockCampaign(tx: PrismaTx, orgId: string, campaignId: string) {
  const rows = await tx.$queryRaw<Array<{ state: PacCampaignState; year: number }>>`
    SELECT "state", "year" FROM "pac_campaign"
    WHERE "id" = ${campaignId}::uuid AND "org_id" = ${orgId}::uuid FOR UPDATE`;
  if (rows.length === 0) throw new NotFoundError('Campaign not found');
  return rows[0];
}

type SyncedItem = PacChecklistItem & { ruleVersion: PacRuleVersion; rule: { code: string } };

/**
 * The items whose deadlines need nothing if the item itself does not change, in one reading: each
 * one would take six, for every item of every campaign at every change of the rules (V4).
 */
async function itemsInStep(
  tx: PrismaTx,
  orgId: string,
  items: SyncedItem[],
  campaign: { year: number; state: PacCampaignState },
): Promise<Set<string>> {
  if (items.length === 0) return new Set();
  const ids = items.map((i) => i.id);
  const deadlines = await tx.complianceDeadline.findMany({
    where: { OR: [{ pacChecklistItemId: { in: ids } }, { pacReviewItemId: { in: ids } }] },
  });
  const own = new Map(deadlines.map((d) => [d.pacChecklistItemId, d]));
  const reviews = new Set(deadlines.map((d) => d.pacReviewItemId));
  return new Set(
    items
      .filter(
        (i) =>
          // Without periodic verifications, past ones included: those look at the checks too.
          i.ruleVersion.reviewEveryMonths === null &&
          !reviews.has(i.id) &&
          reviewApplies(i) === (i.appliesSince !== null) &&
          pacDeadlineInStep(
            own.get(i.id),
            orgId,
            wantedDeadline(i, i.ruleVersion, i.rule.code, campaign),
          ),
      )
      .map((i) => i.id),
  );
}

const sameReasons = (a: Prisma.JsonValue, b: RuleReason[]) =>
  JSON.stringify(a) === JSON.stringify(b);
const sameDay = (a: Date | null, b: Date | null) =>
  (a?.getTime() ?? null) === (b?.getTime() ?? null);

export type SyncResult = {
  /** Items added, changed or removed in a way that matters to the company (not «non si applica» before and after). */
  relevant: number;
  frozen: boolean;
};

/**
 * Brings the checklist of a campaign in step with the published rules and the data of the
 * company. Nothing is written when nothing changed. A frozen campaign is not evaluated again; a
 * closed one closes its deadlines.
 */
export async function syncCampaignChecklist(
  prisma: PrismaClient,
  orgId: string,
  campaignId: string,
  options: { now?: Date; quiet?: string } = {},
): Promise<SyncResult> {
  const now = options.now ?? new Date();
  const day = todayInRome(now);
  return withTransaction(prisma, async (tx) => {
    const campaign = await lockCampaign(tx, orgId, campaignId);
    const existing = await tx.pacChecklistItem.findMany({
      where: { campaignId, orgId },
      include: { ruleVersion: true, rule: { select: { code: true } } },
    });
    if (PAC_FROZEN.includes(campaign.state)) {
      if (campaign.state === 'CLOSED') {
        for (const item of existing) {
          await syncPacDeadline(tx, { orgId, itemId: item.id, desired: null, now });
          await syncReview(tx, orgId, item.id, campaign, null, now);
        }
      }
      return { relevant: 0, frozen: true };
    }

    const data = await campaignRuleData(tx, orgId, campaignId);
    const companyData = await companyFacts(tx, orgId, data);
    const published: Published[] = await tx.pacRuleVersion.findMany({
      // Fase 7B-1: the rules on waste are not part of the CAP.
      where: { state: 'PUBLISHED', rule: { domain: 'PAC' } },
      include: { rule: { select: { code: true } } },
    });
    const byRule = new Map(existing.map((i) => [i.ruleId, i]));
    const inStep = await itemsInStep(tx, orgId, existing, campaign);
    // The first evaluation of a campaign is not a change.
    const first = existing.length === 0;
    let relevant = 0;
    const touched: string[] = [];

    for (const v of published) {
      const item = byRule.get(v.ruleId);
      // Fase 5D-1: the answers of the company to the questions of the rule are facts too.
      const facts: Facts = { ...companyData, ...answerFacts(questionsOf(v), item?.answers) };
      const result = evaluateRule(contentOf(v), facts, day);
      const deadline = deadlineOf(v);
      const dueDate = deadline ? deadlineDate(deadline, campaign.year) : null;
      if (!item) {
        const created = await tx.pacChecklistItem.create({
          data: {
            orgId,
            campaignId,
            ruleId: v.ruleId,
            ruleVersionId: v.id,
            outcome: result.outcome,
            reasons: result.reasons,
            missing: result.missing,
            dueDate,
            evaluatedAt: now,
            ...(first ? {} : { changeKind: 'RULE', changedAt: now }),
          },
        });
        await tx.pacChecklistEvent.create({
          data: {
            orgId,
            campaignId,
            itemId: created.id,
            kind: 'ADDED',
            ruleCode: v.rule.code,
            ruleVersion: v.version,
            toValue: result.outcome,
          },
        });
        if (!first && result.outcome !== 'NOT_APPLICABLE') relevant++;
        touched.push(created.id);
        continue;
      }
      const versionChanged = item.ruleVersionId !== v.id;
      const outcomeChanged = item.outcome !== result.outcome;
      const dueChanged = !sameDay(item.dueDate, dueDate);
      const restored = item.removedAt !== null;
      const reasonsChanged =
        !sameReasons(item.reasons, result.reasons) ||
        item.missing.join('\u0000') !== result.missing.join('\u0000');
      if (!versionChanged && !outcomeChanged && !dueChanged && !restored && !reasonsChanged) {
        if (!inStep.has(item.id)) touched.push(item.id);
        continue;
      }
      const marked = versionChanged || outcomeChanged || dueChanged || restored;
      // A change made by the answers of a person is not «changed by itself».
      const byPerson = options.quiet === item.id && !versionChanged && !restored;
      // A decision was taken on a version and an outcome: either changing, it is to be taken again.
      const dropDecision =
        item.decision !== null &&
        (versionChanged || outcomeChanged || result.outcome !== 'TO_VERIFY');
      const before = effectiveOf(item);
      await tx.pacChecklistItem.update({
        where: { id: item.id },
        data: {
          ruleVersionId: v.id,
          outcome: result.outcome,
          reasons: result.reasons,
          missing: result.missing,
          dueDate,
          evaluatedAt: now,
          removedAt: null,
          ...(dropDecision
            ? { decision: null, decisionReason: null, decidedBy: null, decidedAt: null }
            : {}),
          ...(marked && !byPerson
            ? { changeKind: versionChanged || restored ? 'RULE' : 'DATA', changedAt: now }
            : {}),
        },
      });
      if (marked) {
        await tx.pacChecklistEvent.create({
          data: {
            orgId,
            campaignId,
            itemId: item.id,
            kind: 'CHANGED',
            ruleCode: v.rule.code,
            ruleVersion: v.version,
            fromValue: item.outcome,
            toValue: result.outcome,
            reason: [
              versionChanged ? `nuova versione della regola (v${v.version})` : '',
              restored ? 'la regola è di nuovo pubblicata' : '',
              !versionChanged && outcomeChanged
                ? byPerson
                  ? 'sono cambiate le risposte'
                  : 'sono cambiati i dati'
                : '',
              dueChanged ? 'è cambiata la scadenza' : '',
              dropDecision ? 'la decisione presa va rivista' : '',
            ]
              .filter(Boolean)
              .join('; '),
          },
        });
        const after = dropDecision ? result.outcome : (item.decision ?? result.outcome);
        if (before !== 'NOT_APPLICABLE' || after !== 'NOT_APPLICABLE') relevant++;
      }
      touched.push(item.id);
    }

    // A rule no longer published (retired) leaves the checklist; the item stays for the history.
    const live = new Set(published.map((v) => v.ruleId));
    for (const item of existing) {
      if (live.has(item.ruleId) || item.removedAt) continue;
      await tx.pacChecklistItem.update({
        where: { id: item.id },
        data: { removedAt: now, changeKind: 'RULE', changedAt: now },
      });
      await tx.pacChecklistEvent.create({
        data: {
          orgId,
          campaignId,
          itemId: item.id,
          kind: 'REMOVED',
          ruleCode: item.rule.code,
          ruleVersion: item.ruleVersion.version,
          fromValue: item.outcome,
          reason: 'la regola non è più pubblicata',
        },
      });
      if (effectiveOf(item) !== 'NOT_APPLICABLE') relevant++;
      touched.push(item.id);
    }

    for (const id of touched) await syncItemDeadline(tx, orgId, id, campaign, null);
    return { relevant, frozen: false };
  });
}

/** Whether «Campagne PAC» is on for the company. */
async function pacOn(db: PrismaLike, orgId: string): Promise<boolean> {
  const org = await db.tenant.findUnique({
    where: { id: orgId },
    select: { enabledFeatures: true },
  });
  return Boolean(org?.enabledFeatures.includes(PAC_FEATURE));
}

/** Campaigns evaluated together after a change of the rules: the others keep the database free. */
const SYNC_TOGETHER = 4;

/**
 * After a rule is published or retired (WF-E, step 4): every open campaign is evaluated again and
 * the administrators of a company whose checklist changed hear it once (at most once a day for a
 * campaign), with no detail of the rule or of the company.
 */
export async function syncAllChecklists(
  prisma: PrismaClient,
  options: { now?: Date; notify?: boolean } = {},
): Promise<{ campaigns: number; notified: number }> {
  const now = options.now ?? new Date();
  const campaigns = await prisma.pacCampaign.findMany({
    where: { state: { notIn: [...PAC_FROZEN] } },
    select: { id: true, orgId: true, year: true },
  });
  let notified = 0;
  // Each campaign has its own lock and transaction: a few go together, one after the other each.
  const waiting = campaigns.values();
  const work = async () => {
    for (const c of waiting) {
      if (!(await pacOn(prisma, c.orgId))) continue;
      const result = await syncCampaignChecklist(prisma, c.orgId, c.id, { now });
      if (options.notify && result.relevant > 0 && (await notifyChange(prisma, c, now))) notified++;
    }
  };
  await Promise.all(Array.from({ length: SYNC_TOGETHER }, work));
  return { campaigns: campaigns.length, notified };
}

/** The open campaigns of a company, kept in step by the daily check (the data may change anywhere). */
export async function syncOrganizationChecklists(
  prisma: PrismaClient,
  orgId: string,
  now = new Date(),
): Promise<number> {
  if (!(await pacOn(prisma, orgId))) return 0;
  const campaigns = await prisma.pacCampaign.findMany({
    where: { orgId, state: { notIn: [...PAC_FROZEN] } },
    select: { id: true },
  });
  for (const c of campaigns) await syncCampaignChecklist(prisma, orgId, c.id, { now });
  return campaigns.length;
}

async function notifyChange(
  prisma: PrismaClient,
  c: { id: string; orgId: string; year: number },
  now: Date,
): Promise<boolean> {
  return withTransaction(prisma, async (tx) => {
    await lockCampaign(tx, c.orgId, c.id);
    const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const recent = await tx.pacChecklistEvent.findFirst({
      where: { campaignId: c.id, kind: 'NOTIFIED', createdAt: { gt: since } },
      select: { id: true },
    });
    if (recent) return false;
    const payload: PacChecklistPayload = { campaignId: c.id, year: c.year };
    await tx.outboxMessage.create({
      data: { tenantId: c.orgId, eventType: PAC_CHECKLIST_CHANGED, payload },
    });
    await tx.pacChecklistEvent.create({
      data: { orgId: c.orgId, campaignId: c.id, kind: 'NOTIFIED', reason: 'regole cambiate' },
    });
    return true;
  });
}

/** The short notice to the administrators: no rule, no data, only where to look. */
export function formatChecklistNotice(payload: PacChecklistPayload, url?: string): string {
  return [
    `📋 La checklist della campagna PAC ${payload.year} è cambiata per un aggiornamento delle regole.`,
    url ? `Aprila in SinfonIA: ${url}` : 'Aprila in SinfonIA, alla pagina «Campagne PAC».',
  ].join('\n');
}

// --- reading -------------------------------------------------------------------------------------

export type EvidenceView = {
  label: string;
  /** Fase 5D-1: without it (verified) the campaign cannot be «pronta». */
  critical: boolean;
  /** Asked by the version of the rule now; false for documents linked to an evidence no longer asked. */
  required: boolean;
  state: 'MISSING' | 'TO_VERIFY' | 'PRESENT';
  documents: Array<{
    linkId: string;
    documentId: string;
    /** null when the person may not see the document. */
    title: string | null;
    verification: 'TO_REVIEW' | 'VERIFIED' | 'REJECTED';
    archived: boolean;
  }>;
};

export type QuestionView = PacQuestion & {
  /** Asked now (a question «only if» may not be). */
  shown: boolean;
  answer: boolean | number | string | null;
  answerText: string | null;
};

export type ChecklistItemView = {
  id: string;
  ruleCode: string;
  ruleVersion: number;
  title: string;
  /** Fase 5D-1: what it is about, and whether it is a requirement of the CAP. */
  scope: PacRuleScope;
  scopeLabel: string;
  reference: string | null;
  /** Fase 5D-1: the questions, with the answers of the company (a declaration, not a proof). */
  questions: QuestionView[];
  summary: string | null;
  sources: Array<{ url: string | null; reference: string | null; publishedOn: string | null }>;
  certainty: PacRuleCertainty;
  certaintyLabel: string;
  outcome: PacOutcome;
  outcomeLabel: string;
  /** The outcome with the decision of a person, when there is one. */
  effective: PacOutcome;
  effectiveLabel: string;
  reasons: RuleReason[];
  missing: string[];
  decision: { outcome: PacOutcome; reason: string | null; by: string | null; at: string } | null;
  status: PacChecklistStatus;
  statusLabel: string;
  statusReason: string | null;
  statusBy: string | null;
  statusAt: string | null;
  deadline: { text: string; date: string; certainty: 'CONFIRMED' | 'TO_VERIFY' } | null;
  /**
   * Fase 5D-2A: the periodic verification the rule asks for: every how many months, the last one
   * (not cancelled) and when the next is due (null when none is asked now).
   */
  review: {
    everyMonths: number;
    last: { date: string; outcome: string } | null;
    next: string | null;
  } | null;
  evidence: EvidenceView[];
  change: { kind: 'RULE' | 'DATA'; at: string } | null;
  removed: boolean;
};

export type ChecklistEventView = {
  id: string;
  kind: string;
  ruleCode: string | null;
  ruleVersion: number | null;
  fromValue: string | null;
  toValue: string | null;
  reason: string | null;
  changedBy: string | null;
  byDelegation: boolean;
  createdAt: string;
};

export type ChecklistView = {
  campaignId: string;
  year: number;
  state: PacCampaignState;
  /** Delivered or closed: what it was then. */
  frozen: boolean;
  /** Whether a person may work on it now (the campaign is being prepared). */
  editable: boolean;
  /** The day the rules were evaluated on. */
  evaluatedOn: string;
  items: ChecklistItemView[];
  counts: { applies: number; toVerify: number; notApplicable: number; open: number };
  /** Fase 5D-1: what keeps the campaign from being «pronta». */
  blocking: PacBlocker[];
  events: ChecklistEventView[];
};

const ORDER: Record<PacOutcome, number> = { APPLIES: 0, TO_VERIFY: 1, NOT_APPLICABLE: 2 };

export async function getChecklist(
  db: PrismaLike,
  orgId: string,
  campaignId: string,
  reach: PacReach,
): Promise<ChecklistView> {
  const campaign = await db.pacCampaign.findFirst({
    where: { id: campaignId, orgId },
    select: { id: true, year: true, state: true },
  });
  if (!campaign) throw new NotFoundError('Campaign not found');
  const [items, events, checks] = await Promise.all([
    db.pacChecklistItem.findMany({
      where: { campaignId, orgId },
      include: {
        rule: { select: { code: true } },
        ruleVersion: true,
        evidence: {
          orderBy: { createdAt: 'asc' },
          include: {
            document: {
              select: {
                id: true,
                title: true,
                visibility: true,
                verification: true,
                archivedAt: true,
              },
            },
          },
        },
      },
    }),
    db.pacChecklistEvent.findMany({
      where: { campaignId, orgId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    db.pacCheck.findMany({
      where: { campaignId, orgId, cancelledAt: null },
      orderBy: [{ checkedOn: 'desc' }, { createdAt: 'desc' }],
      select: { itemId: true, checkedOn: true, outcome: true },
    }),
  ]);
  const lastCheck = new Map<string, { checkedOn: Date; outcome: string }>();
  for (const c of checks) if (!lastCheck.has(c.itemId)) lastCheck.set(c.itemId, c);
  const ids = [
    ...items.flatMap((i) => [i.decidedBy, i.statusBy]),
    ...events.map((e) => e.changedBy),
  ].filter((x): x is string => Boolean(x));
  const users = ids.length
    ? await db.user.findMany({
        where: { id: { in: [...new Set(ids)] } },
        select: { id: true, email: true },
      })
    : [];
  const people = new Map(users.map((u) => [u.id, personLabel(u)]));
  const who = (id: string | null) => (id ? (people.get(id) ?? null) : null);
  const seen = documentWhere(reach.documents);
  const visible = (visibility: string) =>
    seen !== null && (reach.documents === 'all' || visibility === 'ORGANIZATION');

  const views: ChecklistItemView[] = items.map((i) => {
    const v = i.ruleVersion;
    const deadline = deadlineOf(v);
    const labels = [
      ...v.evidence,
      ...i.evidence.map((e) => e.evidence).filter((e) => !v.evidence.includes(e)),
    ];
    const evidence: EvidenceView[] = [...new Set(labels)].map((label) => {
      const docs = i.evidence.filter((e) => e.evidence === label);
      const live = docs.filter(
        (d) => !d.document.archivedAt && d.document.verification !== 'REJECTED',
      );
      return {
        label,
        critical: v.criticalEvidence.includes(label),
        required: v.evidence.includes(label),
        state: live.some((d) => d.document.verification === 'VERIFIED')
          ? 'PRESENT'
          : live.length > 0
            ? 'TO_VERIFY'
            : 'MISSING',
        documents: docs.map((d) => ({
          linkId: d.id,
          documentId: d.documentId,
          title: visible(d.document.visibility) ? d.document.title : null,
          verification: d.document.verification,
          archived: d.document.archivedAt !== null,
        })),
      };
    });
    const effective = effectiveOf(i);
    const questions = questionsOf(v);
    const answers = (i.answers ?? {}) as PacAnswers;
    const shown = shownQuestions(questions, answers);
    return {
      id: i.id,
      ruleCode: i.rule.code,
      ruleVersion: v.version,
      title: v.title,
      scope: v.scope,
      scopeLabel: PAC_RULE_SCOPE_LABELS[v.scope],
      reference: v.reference,
      questions: questions.map((q) => {
        const value = answers[q.id] ?? null;
        return {
          ...q,
          shown: shown.has(q.id),
          answer: value,
          answerText: value === null ? null : answerText(q, value),
        };
      }),
      summary: v.summary,
      sources: (v.sources as ChecklistItemView['sources'] | null) ?? [],
      certainty: v.certainty,
      certaintyLabel: CERTAINTY_LABELS[v.certainty],
      outcome: i.outcome,
      outcomeLabel: PAC_OUTCOME_LABELS[i.outcome],
      effective,
      effectiveLabel: PAC_OUTCOME_LABELS[effective],
      reasons: (i.reasons as RuleReason[] | null) ?? [],
      missing: i.missing,
      decision: i.decision
        ? {
            outcome: i.decision,
            reason: i.decisionReason,
            by: who(i.decidedBy),
            at: i.decidedAt?.toISOString() ?? '',
          }
        : null,
      status: i.status,
      statusLabel: PAC_CHECKLIST_STATUS_LABELS[i.status],
      statusReason: i.statusReason,
      statusBy: who(i.statusBy),
      statusAt: i.statusAt?.toISOString() ?? null,
      deadline:
        deadline && i.dueDate
          ? {
              text: describeDeadline(deadline),
              date: toIsoDate(i.dueDate),
              certainty:
                v.certainty === 'CONFIRMED' && effective === 'APPLIES' ? 'CONFIRMED' : 'TO_VERIFY',
            }
          : null,
      review: v.reviewEveryMonths
        ? (() => {
            const last = lastCheck.get(i.id) ?? null;
            const next = nextReview(
              i,
              v.reviewEveryMonths,
              campaign.state,
              last?.checkedOn ?? null,
            );
            return {
              everyMonths: v.reviewEveryMonths,
              last: last ? { date: toIsoDate(last.checkedOn), outcome: last.outcome } : null,
              next: next ? toIsoDate(next) : null,
            };
          })()
        : null,
      evidence,
      change:
        i.changeKind === 'RULE' || i.changeKind === 'DATA'
          ? { kind: i.changeKind, at: i.changedAt?.toISOString() ?? '' }
          : null,
      removed: i.removedAt !== null,
    };
  });
  views.sort(
    (a, b) =>
      Number(a.removed) - Number(b.removed) ||
      ORDER[a.effective] - ORDER[b.effective] ||
      a.ruleCode.localeCompare(b.ruleCode),
  );
  const live = views.filter((v) => !v.removed);
  return {
    campaignId,
    year: campaign.year,
    state: campaign.state,
    frozen: PAC_FROZEN.includes(campaign.state),
    editable: PAC_EDITABLE.includes(campaign.state),
    evaluatedOn: todayInRome(),
    items: views,
    counts: {
      applies: live.filter((v) => v.effective === 'APPLIES').length,
      toVerify: live.filter((v) => v.effective === 'TO_VERIFY').length,
      notApplicable: live.filter((v) => v.effective === 'NOT_APPLICABLE').length,
      open: live.filter((v) => v.effective !== 'NOT_APPLICABLE' && v.status === 'TO_DO').length,
    },
    blocking: blockersOf(items),
    events: events.map((e) => ({
      id: e.id,
      kind: e.kind,
      ruleCode: e.ruleCode,
      ruleVersion: e.ruleVersion,
      fromValue: e.fromValue,
      toValue: e.toValue,
      reason: e.reason,
      changedBy: who(e.changedBy),
      byDelegation: e.byDelegation,
      createdAt: e.createdAt.toISOString(),
    })),
  };
}

// --- the work of a person ------------------------------------------------------------------------

function reasonOf(value: string | null | undefined): string | null {
  const clean = (value ?? '').trim();
  if (clean.length > MAX_REASON) throw new PacError(`Motivo: al massimo ${MAX_REASON} caratteri`);
  return clean || null;
}

/** An item of the company, with its campaign locked and being prepared. */
async function workableItem(tx: PrismaTx, orgId: string, itemId: string) {
  const found = await tx.pacChecklistItem.findFirst({
    where: { id: itemId, orgId },
    select: { campaignId: true },
  });
  if (!found) throw new NotFoundError('Checklist item not found');
  const campaign = await lockCampaign(tx, orgId, found.campaignId);
  if (!PAC_EDITABLE.includes(campaign.state)) {
    throw new PacError(
      `La campagna è «${PAC_STATE_LABELS[campaign.state]}»: la checklist non si cambia`,
      409,
      'PAC_LOCKED',
    );
  }
  const item = await tx.pacChecklistItem.findUniqueOrThrow({
    where: { id: itemId },
    include: { rule: { select: { code: true } }, ruleVersion: true },
  });
  if (item.removedAt) {
    throw new PacError(
      'La regola non è più pubblicata: la voce resta solo nello storico',
      409,
      'PAC_ITEM_REMOVED',
    );
  }
  return { item, campaign };
}

async function logItem(
  tx: PrismaTx,
  actor: Actor,
  item: {
    id: string;
    campaignId: string;
    rule: { code: string };
    ruleVersion: { version: number };
  },
  kind: string,
  values: { fromValue?: string | null; toValue?: string | null; reason?: string | null },
  auditType: string,
) {
  await tx.pacChecklistEvent.create({
    data: {
      orgId: actor.orgId,
      campaignId: item.campaignId,
      itemId: item.id,
      kind,
      ruleCode: item.rule.code,
      ruleVersion: item.ruleVersion.version,
      fromValue: values.fromValue ?? null,
      toValue: values.toValue ?? null,
      reason: values.reason ?? null,
      changedBy: actor.userId,
      byDelegation: Boolean(actor.actorOrgId),
    },
  });
  await new AuditService(tx).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType: auditType,
    payload: {
      campaignId: item.campaignId,
      itemId: item.id,
      rule: item.rule.code,
      ...(values.toValue ? { to: values.toValue } : {}),
      ...(actor.actorOrgId ? { byDelegation: true } : {}),
    },
  });
}

/** A person closes an item «da verificare»: «si applica» or «non si applica», with the reason; null takes it back. */
export async function decideItem(
  prisma: PrismaClient,
  actor: Actor,
  itemId: string,
  input: { decision: 'APPLIES' | 'NOT_APPLICABLE' | null; reason?: string | null },
): Promise<{ id: string }> {
  const reason = reasonOf(input.reason);
  return withTransaction(prisma, async (tx) => {
    const { item, campaign } = await workableItem(tx, actor.orgId, itemId);
    if (item.outcome !== 'TO_VERIFY') {
      throw new PacError(
        'Si decide solo su una voce «da verificare»',
        409,
        'PAC_ITEM_NOT_TO_VERIFY',
      );
    }
    if (input.decision && !reason) throw new PacError('Scrivi il motivo della decisione');
    if (input.decision === null && item.decision === null) return { id: itemId };
    await tx.pacChecklistItem.update({
      where: { id: itemId },
      data: input.decision
        ? {
            decision: input.decision,
            decisionReason: reason,
            decidedBy: actor.userId,
            decidedAt: new Date(),
            changeKind: null,
            changedAt: null,
          }
        : { decision: null, decisionReason: null, decidedBy: null, decidedAt: null },
    });
    await logItem(
      tx,
      actor,
      item,
      'DECIDED',
      { fromValue: item.decision ?? item.outcome, toValue: input.decision ?? item.outcome, reason },
      'PAC_CHECKLIST_DECIDED',
    );
    await syncItemDeadline(tx, actor.orgId, itemId, campaign, actor.userId);
    return { id: itemId };
  });
}

export const PAC_CHECKLIST_STATUSES = Object.keys(
  PAC_CHECKLIST_STATUS_LABELS,
) as PacChecklistStatus[];

export async function setItemStatus(
  prisma: PrismaClient,
  actor: Actor,
  itemId: string,
  input: { status: PacChecklistStatus; reason?: string | null },
): Promise<{ id: string }> {
  if (!PAC_CHECKLIST_STATUSES.includes(input.status)) throw new PacError('Stato non valido');
  const reason = reasonOf(input.reason);
  if (input.status === 'NOT_RELEVANT' && !reason) {
    throw new PacError('Scrivi perché la voce non è pertinente');
  }
  return withTransaction(prisma, async (tx) => {
    const { item, campaign } = await workableItem(tx, actor.orgId, itemId);
    if (item.status === input.status) return { id: itemId };
    await tx.pacChecklistItem.update({
      where: { id: itemId },
      data: {
        status: input.status,
        statusReason: reason,
        statusBy: actor.userId,
        statusAt: new Date(),
        changeKind: null,
        changedAt: null,
      },
    });
    await logItem(
      tx,
      actor,
      item,
      'STATUS',
      { fromValue: item.status, toValue: input.status, reason },
      'PAC_CHECKLIST_STATUS_CHANGED',
    );
    await syncItemDeadline(
      tx,
      actor.orgId,
      itemId,
      campaign,
      actor.userId,
      input.status === 'TO_DO',
    );
    return { id: itemId };
  });
}

/** What changed by itself has been seen. */
export async function markItemSeen(
  prisma: PrismaClient,
  actor: Actor,
  itemId: string,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const item = await tx.pacChecklistItem.findFirst({
      where: { id: itemId, orgId: actor.orgId },
      select: { id: true },
    });
    if (!item) throw new NotFoundError('Checklist item not found');
    await tx.pacChecklistItem.update({
      where: { id: itemId },
      data: { changeKind: null, changedAt: null },
    });
    return { id: itemId };
  });
}

export async function linkEvidence(
  prisma: PrismaClient,
  actor: Actor,
  itemId: string,
  input: { evidence: string; documentId: string },
  reach: PacReach,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const { item } = await workableItem(tx, actor.orgId, itemId);
    const evidence = input.evidence.trim();
    if (!item.ruleVersion.evidence.includes(evidence)) {
      throw new PacError('La regola non chiede questa evidenza');
    }
    const where = documentWhere(reach.documents);
    const doc = where
      ? await tx.companyDocument.findFirst({
          where: { ...where, id: input.documentId, orgId: actor.orgId, archivedAt: null },
          select: { id: true },
        })
      : null;
    if (!doc) throw new PacError('Documento non trovato nell’archivio');
    const twice = await tx.pacChecklistEvidence.findFirst({
      where: { itemId, evidence, documentId: doc.id },
      select: { id: true },
    });
    if (twice)
      throw new PacError('Il documento è già collegato a questa evidenza', 409, 'PAC_DUPLICATE');
    const row = await tx.pacChecklistEvidence.create({
      data: { orgId: actor.orgId, itemId, evidence, documentId: doc.id, linkedBy: actor.userId },
    });
    await logItem(
      tx,
      actor,
      item,
      'EVIDENCE_LINKED',
      { toValue: evidence },
      'PAC_CHECKLIST_EVIDENCE_LINKED',
    );
    return { id: row.id };
  });
}

export async function unlinkEvidence(
  prisma: PrismaClient,
  actor: Actor,
  linkId: string,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const link = await tx.pacChecklistEvidence.findFirst({
      where: { id: linkId, orgId: actor.orgId },
      select: { id: true, itemId: true, evidence: true },
    });
    if (!link) throw new NotFoundError('Evidence not found');
    const { item } = await workableItem(tx, actor.orgId, link.itemId);
    await tx.pacChecklistEvidence.delete({ where: { id: linkId } });
    await logItem(
      tx,
      actor,
      item,
      'EVIDENCE_UNLINKED',
      { fromValue: link.evidence },
      'PAC_CHECKLIST_EVIDENCE_UNLINKED',
    );
    return { id: linkId };
  });
}

/**
 * Fase 5D-1: the company answers the questions of the rule (null takes an answer back). The
 * answers are a declaration of the company: they say whether the rule applies, never that the
 * company complies. The item is evaluated again at once, without the mark «changed by itself».
 */
export async function answerItem(
  prisma: PrismaClient,
  actor: Actor,
  itemId: string,
  input: Record<string, unknown>,
): Promise<{ id: string }> {
  const campaignId = await withTransaction(prisma, async (tx) => {
    const { item } = await workableItem(tx, actor.orgId, itemId);
    const questions = questionsOf(item.ruleVersion);
    if (questions.length === 0) {
      throw new PacError('La regola non fa domande', 409, 'PAC_NO_QUESTIONS');
    }
    const before = (item.answers ?? {}) as PacAnswers;
    const after = applyAnswers(questions, before, input);
    const changed = questions.filter((q) => before[q.id] !== after[q.id]);
    if (changed.length === 0) return item.campaignId;
    await tx.pacChecklistItem.update({
      where: { id: itemId },
      data: { answers: after },
    });
    for (const q of changed) {
      const text = (v: boolean | number | string | undefined) =>
        v === undefined ? null : answerText(q, v);
      await logItem(
        tx,
        actor,
        item,
        'ANSWERED',
        { fromValue: text(before[q.id]), toValue: text(after[q.id]), reason: q.text },
        'PAC_CHECKLIST_ANSWERED',
      );
    }
    return item.campaignId;
  });
  await syncCampaignChecklist(prisma, actor.orgId, campaignId, { quiet: itemId });
  return { id: itemId };
}
