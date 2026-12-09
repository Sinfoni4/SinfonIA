import { createHash } from 'node:crypto';

import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { parseIsoDate, todayInRome, toIsoDate } from '../compliance/compliance.dates.js';
import { documentWhere, type DocumentReach } from '../land/land-tenure.js';
import { personLabel } from '../sector/sector-records.service.js';

import { requireGrants } from './call-company.service.js';
import { CallError, parseAmount, type CallExpenseCategory } from './call-content.js';

import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';
import type { GrantApplicationState, Prisma, PrismaClient } from '@prisma/client';

/**
 * Fase 7A-2a (AGR-11): the application of a company for a call it follows.
 * - states: interest → preparing → submitted → admitted (in full or in part) or rejected →
 *   reporting → reported → closed; a withdrawal («rinuncia») with its reason from any open state;
 * - SinfonIA never sends an application: a person records the date, the protocol and the receipt
 *   the authority gave, as an archive document. The outcome needs the document of the authority;
 * - the budget is a list of lines, exact to the cent, changed until the submission and then frozen
 *   with its SHA-256. Until the outcome the contribution is only an estimate (eligible amount ×
 *   rate, never above the maximum of the call); after it, the amount the authority admitted;
 * - the reporting deadline enters the deadlines «da verificare», until a person confirms it;
 * - who published the call sees nothing of the applications.
 */

export const GRANT_APPLICATION_STATE_NOTICE = 'GRANT_APPLICATION_STATE';

export type GrantApplicationStatePayload = { applicationId: string; to: GrantApplicationState };

export const APPLICATION_STATE_LABELS: Record<GrantApplicationState, string> = {
  INTEREST: 'Interesse',
  PREPARING: 'In preparazione',
  SUBMITTED: 'Presentata',
  ADMITTED: 'Ammessa',
  PARTIALLY_ADMITTED: 'Ammessa in parte',
  REJECTED: 'Respinta',
  REPORTING: 'In rendicontazione',
  REPORTED: 'Rendicontata',
  CLOSED: 'Chiusa',
  WITHDRAWN: 'Rinuncia',
};

/** Where an application may go from each state. */
const NEXT: Record<GrantApplicationState, GrantApplicationState[]> = {
  INTEREST: ['PREPARING', 'WITHDRAWN'],
  PREPARING: ['SUBMITTED', 'WITHDRAWN'],
  SUBMITTED: ['ADMITTED', 'PARTIALLY_ADMITTED', 'REJECTED', 'WITHDRAWN'],
  ADMITTED: ['REPORTING', 'WITHDRAWN'],
  PARTIALLY_ADMITTED: ['REPORTING', 'WITHDRAWN'],
  REJECTED: ['CLOSED'],
  REPORTING: ['REPORTED', 'WITHDRAWN'],
  REPORTED: ['CLOSED'],
  CLOSED: [],
  WITHDRAWN: [],
};

const BUDGET_OPEN: readonly GrantApplicationState[] = ['INTEREST', 'PREPARING'];
const ADMITTED_STATES: readonly GrantApplicationState[] = [
  'ADMITTED',
  'PARTIALLY_ADMITTED',
  'REPORTING',
];
const FINAL: readonly GrantApplicationState[] = ['CLOSED', 'WITHDRAWN'];

const MAX_LINES = 100;
const MAX_TEXT = 2000;
const MAX_AMOUNT = 9_999_999_999.99;

/** Who acts, what they reach, and through which delegation (when they work for the delegate). */
export type ApplicationActor = {
  orgId: string;
  userId: string;
  /** The organization of the delegate, when the person acts through a delegation. */
  actorOrgId?: string;
  documents: DocumentReach;
  practices: boolean;
};

// --- money, exact to the cent ---------------------------------------------------------------------

/** «1234.56» → 123456 cents. */
export function centsOf(value: string): bigint {
  const [whole, decimals = ''] = value.split('.');
  return BigInt(whole ?? '0') * 100n + BigInt((decimals + '00').slice(0, 2));
}

/** 123456 cents → «1.234,56 €», as people read it. */
export function italianEuro(cents: bigint): string {
  const [whole = '0', decimals = '00'] = euroOf(cents).split('.');
  const negative = whole.startsWith('-');
  const digits = negative ? whole.slice(1) : whole;
  return `${negative ? '-' : ''}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${decimals} €`;
}

/** 123456 cents → «1234.56». */
export function euroOf(cents: bigint): string {
  const sign = cents < 0n ? '-' : '';
  const abs = cents < 0n ? -cents : cents;
  return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

/**
 * The estimated contribution: the eligible amount × the rate of the call, rounded half up to the
 * cent, never above its maximum. Null when the call does not say its rate.
 */
export function estimateGrant(
  eligibleCents: bigint,
  ratePercent: string | null,
  maxGrant: string | null,
): bigint | null {
  if (ratePercent === null) return null;
  // The rate in hundredths of a percent: «40.00» → 4000.
  const rate = centsOf(ratePercent);
  const estimate = (eligibleCents * rate + 5000n) / 10000n;
  if (maxGrant === null) return estimate;
  const max = centsOf(maxGrant);
  return estimate > max ? max : estimate;
}

const decimal = (d: Prisma.Decimal | null | undefined): string | null =>
  d === null || d === undefined ? null : d.toFixed(2);

// --- small checks -----------------------------------------------------------------------------------

export function textOf(
  value: string | null | undefined,
  label: string,
  max = MAX_TEXT,
): string | null {
  const clean = (value ?? '').trim();
  if (clean.length > max) throw new CallError(`${label}: al massimo ${max} caratteri`);
  return clean || null;
}

function required(
  value: string | null | undefined,
  message: string,
  max = MAX_TEXT,
  min = 3,
): string {
  const clean = textOf(value, message, max);
  if (!clean || clean.length < min) throw new CallError(message);
  return clean;
}

export function dayOf(value: string | null | undefined, label: string): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const day = parseIsoDate(value);
  if (!day) throw new CallError(`${label}: data non valida`);
  return day;
}

/** A date that has already come: a receipt or an outcome is not written ahead of time. */
function pastDay(value: string | null | undefined, label: string, now: Date): Date {
  const day = dayOf(value, label);
  if (!day) throw new CallError(`${label}: obbligatoria`);
  if (toIsoDate(day) > todayInRome(now)) throw new CallError(`${label}: non può essere futura`);
  return day;
}

export function amountOf(value: string | number | null | undefined, label: string): string | null {
  return parseAmount(value, label, MAX_AMOUNT);
}

/** The application of the company, locked: one change at a time. */
export async function lockApplication(tx: PrismaTx, orgId: string, id: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "grant_application"
    WHERE "id" = ${id}::uuid AND "org_id" = ${orgId}::uuid FOR UPDATE`;
  if (rows.length === 0) throw new CallError('Domanda non trovata', 404, 'APPLICATION_NOT_FOUND');
  return tx.grantApplication.findUniqueOrThrow({
    where: { id },
    include: {
      version: {
        select: { title: true, expenseCategories: true, ratePercent: true, maxGrant: true },
      },
    },
  });
}

function notFinal(state: GrantApplicationState) {
  if (FINAL.includes(state)) {
    throw new CallError('La domanda è chiusa: non si cambia più', 409, 'APPLICATION_CLOSED');
  }
}

/** A document of the company the person sees, not archived. */
export async function visibleDocument(
  tx: PrismaTx,
  actor: ApplicationActor,
  id: string | null | undefined,
  label: string,
): Promise<string> {
  if (!id) throw new CallError(`Manca ${label}`);
  const where = documentWhere(actor.documents);
  const found = where
    ? await tx.companyDocument.findFirst({
        where: { ...where, id, orgId: actor.orgId, archivedAt: null },
        select: { id: true },
      })
    : null;
  if (!found) throw new CallError('Documento non trovato nell’archivio');
  return found.id;
}

async function practiceOf(tx: PrismaTx, actor: ApplicationActor, id: string | null) {
  if (id === null) return null;
  if (!actor.practices)
    throw new CallError('Non puoi collegare pratiche', 403, 'APPLICATION_NO_PRACTICES');
  const found = await tx.practice.findFirst({
    where: { id, tenantId: actor.orgId, cancelledAt: null },
    select: { id: true },
  });
  if (!found) throw new CallError('Pratica non trovata');
  return found.id;
}

export async function audit(
  tx: PrismaTx,
  actor: ApplicationActor,
  eventType: string,
  payload: object,
) {
  await new AuditService(tx).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType,
    payload: { ...payload, ...(actor.actorOrgId ? { byDelegation: true } : {}) },
  });
}

export async function event(
  tx: PrismaTx,
  actor: ApplicationActor,
  applicationId: string,
  kind:
    | 'CREATED'
    | 'STATE'
    | 'CHANGED'
    | 'BUDGET'
    | 'DEADLINE'
    | 'EXPENSE'
    | 'EXPENSE_CHANGED'
    | 'EXPENSE_CANCELLED'
    | 'EXPENSE_VERIFIED'
    | 'REPORT',
  values: {
    from?: string | null;
    to?: string | null;
    note?: string | null;
    documentId?: string | null;
  } = {},
) {
  await tx.grantApplicationEvent.create({
    data: {
      orgId: actor.orgId,
      applicationId,
      kind,
      fromValue: values.from ?? null,
      toValue: values.to ?? null,
      note: values.note ?? null,
      documentId: values.documentId ?? null,
      changedBy: actor.userId,
      byDelegation: Boolean(actor.actorOrgId),
    },
  });
}

export function categoriesOf(json: Prisma.JsonValue): CallExpenseCategory[] {
  return Array.isArray(json) ? (json as unknown as CallExpenseCategory[]) : [];
}

export const reportingTitle = (title: string) =>
  `Rendicontazione del bando: ${title}`.slice(0, 200);

/**
 * The reporting deadline follows the date written on the application: «da verificare» every time
 * the date changes, until a person confirms it in the deadlines; closed with the application.
 */
async function syncReportingDeadline(
  tx: PrismaTx,
  actor: ApplicationActor,
  application: { id: string; reportingDueOn: Date | null; state: GrantApplicationState },
  title: string,
  now: Date,
) {
  const existing = await tx.complianceDeadline.findUnique({
    where: { grantApplicationId: application.id },
    select: { id: true, dueDate: true, status: true },
  });
  const open = ADMITTED_STATES.includes(application.state);
  if (!application.reportingDueOn || !open) {
    if (existing && existing.status === 'OPEN') {
      await tx.complianceDeadline.update({
        where: { id: existing.id },
        data: {
          status: 'CLOSED',
          closedAt: now,
          notes: application.reportingDueOn
            ? `Domanda ${APPLICATION_STATE_LABELS[application.state].toLowerCase()}`
            : 'Data di rendicontazione tolta dalla domanda',
        },
      });
    }
    return;
  }
  const notes =
    'Data scritta dal documento dell’ente: confermala nelle scadenze dopo averla verificata.';
  if (!existing) {
    await tx.complianceDeadline.create({
      data: {
        tenantId: actor.orgId,
        createdBy: actor.userId,
        category: 'BANDO',
        title: reportingTitle(title),
        dueDate: application.reportingDueOn,
        certainty: 'TO_VERIFY',
        notes,
        grantApplicationId: application.id,
      },
    });
    return;
  }
  const sameDay = existing.dueDate.getTime() === application.reportingDueOn.getTime();
  if (sameDay && existing.status === 'OPEN') return;
  await tx.complianceDeadline.update({
    where: { id: existing.id },
    data: {
      dueDate: application.reportingDueOn,
      title: reportingTitle(title),
      status: 'OPEN',
      closedAt: null,
      ...(sameDay ? {} : { certainty: 'TO_VERIFY', notes }),
    },
  });
}

/** The administrators hear a change of state made by someone else than one of them. */
async function noticeState(
  tx: PrismaTx,
  actor: ApplicationActor,
  applicationId: string,
  to: GrantApplicationState,
) {
  if (!actor.actorOrgId) {
    const admin = await tx.membership.findFirst({
      where: { orgId: actor.orgId, userId: actor.userId, role: 'ADMIN', status: 'ACTIVE' },
      select: { id: true },
    });
    if (admin) return;
  }
  await tx.outboxMessage.create({
    data: {
      tenantId: actor.orgId,
      eventType: GRANT_APPLICATION_STATE_NOTICE,
      payload: { applicationId, to } satisfies GrantApplicationStatePayload,
    },
  });
}

// --- views ------------------------------------------------------------------------------------------

export type DocumentRef = { id: string | null; title: string };

export type BudgetLineView = {
  categoryKey: string | null;
  categoryLabel: string | null;
  description: string;
  amount: string;
  vatAmount: string;
};

export type BudgetView = {
  lines: BudgetLineView[];
  totalAmount: string;
  totalVat: string;
  /** The taxable amounts, plus the VAT when it is declared eligible. */
  eligibleTotal: string;
  /** The budget as submitted, frozen: from then on it is what is shown. */
  frozen: { at: Date; sha256: string } | null;
};

export type ContributionView =
  | { kind: 'ESTIMATE'; amount: string; capped: boolean }
  | { kind: 'ADMITTED'; amount: string }
  | { kind: 'NONE'; reason: string };

export type ApplicationEventView = {
  kind: string;
  from: string | null;
  to: string | null;
  note: string | null;
  document: DocumentRef | null;
  by: string | null;
  byDelegation: boolean;
  at: Date;
};

export type ApplicationSummary = {
  id: string;
  callId: string;
  title: string;
  state: GrantApplicationState;
  stateLabel: string;
  submittedOn: string | null;
  protocolNumber: string | null;
  reportingDueOn: string | null;
  contribution: ContributionView;
  updatedAt: Date;
};

export type ApplicationView = ApplicationSummary & {
  version: number;
  /** The version of the call published now, when it is not the one of the application. */
  newerVersion: number | null;
  closesOn: string | null;
  ratePercent: string | null;
  maxGrant: string | null;
  categories: CallExpenseCategory[];
  practice: { id: string; name: string } | null;
  practiceChoices: Array<{ id: string; name: string }> | null;
  vatEligible: boolean;
  vatNote: string | null;
  odooRef: string | null;
  receiptDocument: DocumentRef | null;
  outcomeOn: string | null;
  outcomeDocument: DocumentRef | null;
  admittedAmount: string | null;
  reportedOn: string | null;
  reportDocument: DocumentRef | null;
  withdrawReason: string | null;
  eligibleFrom: string | null;
  eligibleTo: string | null;
  deadline: { id: string; certainty: string; status: string } | null;
  budget: BudgetView;
  budgetEditable: boolean;
  next: Array<{ state: GrantApplicationState; label: string }>;
  events: ApplicationEventView[];
  createdAt: Date;
};

type SnapshotLine = BudgetLineView;

function budgetOf(
  lines: Array<{
    categoryKey: string | null;
    description: string;
    amount: Prisma.Decimal;
    vatAmount: Prisma.Decimal;
  }>,
  categories: CallExpenseCategory[],
  vatEligible: boolean,
) {
  const labels = new Map(categories.map((c) => [c.key, c.label]));
  let amount = 0n;
  let vat = 0n;
  const views = lines.map((l) => {
    const a = l.amount.toFixed(2);
    const v = l.vatAmount.toFixed(2);
    amount += centsOf(a);
    vat += centsOf(v);
    return {
      categoryKey: l.categoryKey,
      categoryLabel: l.categoryKey ? (labels.get(l.categoryKey) ?? l.categoryKey) : null,
      description: l.description,
      amount: a,
      vatAmount: v,
    };
  });
  return { lines: views, amount, vat, eligible: vatEligible ? amount + vat : amount };
}

const applicationInclude = {
  call: {
    select: {
      versions: {
        where: { state: 'PUBLISHED' },
        select: { id: true, version: true },
      },
    },
  },
  version: {
    select: {
      id: true,
      version: true,
      title: true,
      closesOn: true,
      ratePercent: true,
      maxGrant: true,
      expenseCategories: true,
    },
  },
  budgetLines: { orderBy: { position: 'asc' } },
  snapshot: true,
  deadline: { select: { id: true, certainty: true, status: true } },
} satisfies Prisma.GrantApplicationInclude;

type LoadedApplication = Prisma.GrantApplicationGetPayload<{ include: typeof applicationInclude }>;

function contributionOf(a: LoadedApplication, eligible: bigint): ContributionView {
  if (
    a.admittedAmount !== null &&
    ['ADMITTED', 'PARTIALLY_ADMITTED', 'REPORTING', 'REPORTED', 'CLOSED'].includes(a.state)
  ) {
    return { kind: 'ADMITTED', amount: a.admittedAmount.toFixed(2) };
  }
  if (a.state === 'REJECTED' || (a.state === 'CLOSED' && a.admittedAmount === null)) {
    return { kind: 'NONE', reason: 'Domanda respinta' };
  }
  if (a.state === 'WITHDRAWN') return { kind: 'NONE', reason: 'Rinuncia alla domanda' };
  const rate = a.snapshot ? decimal(a.snapshot.ratePercent) : decimal(a.version.ratePercent);
  const max = a.snapshot ? decimal(a.snapshot.maxGrant) : decimal(a.version.maxGrant);
  const estimate = estimateGrant(eligible, rate, max);
  if (estimate === null) {
    return { kind: 'NONE', reason: 'Il bando non indica la percentuale del contributo' };
  }
  const uncapped = estimateGrant(eligible, rate, null) ?? estimate;
  return { kind: 'ESTIMATE', amount: euroOf(estimate), capped: uncapped > estimate };
}

function budgetView(a: LoadedApplication) {
  const categories = categoriesOf(a.version.expenseCategories);
  if (a.snapshot) {
    return {
      view: {
        lines: (a.snapshot.lines as unknown as SnapshotLine[]) ?? [],
        totalAmount: a.snapshot.totalAmount.toFixed(2),
        totalVat: a.snapshot.totalVat.toFixed(2),
        eligibleTotal: a.snapshot.eligibleTotal.toFixed(2),
        frozen: { at: a.snapshot.createdAt, sha256: a.snapshot.sha256 },
      } satisfies BudgetView,
      eligible: centsOf(a.snapshot.eligibleTotal.toFixed(2)),
    };
  }
  const b = budgetOf(a.budgetLines, categories, a.vatEligible);
  return {
    view: {
      lines: b.lines,
      totalAmount: euroOf(b.amount),
      totalVat: euroOf(b.vat),
      eligibleTotal: euroOf(b.eligible),
      frozen: null,
    } satisfies BudgetView,
    eligible: b.eligible,
  };
}

const day = (d: Date | null) => (d ? toIsoDate(d) : null);

function summaryOf(a: LoadedApplication): ApplicationSummary {
  const { eligible } = budgetView(a);
  return {
    id: a.id,
    callId: a.callId,
    title: a.version.title,
    state: a.state,
    stateLabel: APPLICATION_STATE_LABELS[a.state],
    submittedOn: day(a.submittedOn),
    protocolNumber: a.protocolNumber,
    reportingDueOn: day(a.reportingDueOn),
    contribution: contributionOf(a, eligible),
    updatedAt: a.updatedAt,
  };
}

export async function documentRefs(
  db: PrismaLike,
  orgId: string,
  reach: DocumentReach,
  ids: Array<string | null>,
): Promise<Map<string, DocumentRef>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  const where = documentWhere(reach);
  const seen =
    wanted.length > 0 && where
      ? await db.companyDocument.findMany({
          where: { ...where, orgId, id: { in: wanted } },
          select: { id: true, title: true },
        })
      : [];
  const map = new Map<string, DocumentRef>(
    wanted.map((id) => [id, { id: null, title: 'Documento riservato' }]),
  );
  for (const d of seen) map.set(d.id, { id: d.id, title: d.title });
  return map;
}

function practiceName(payload: Prisma.JsonValue): string {
  const p = payload as { name?: unknown } | null;
  return typeof p?.name === 'string' && p.name.trim() ? p.name : 'Pratica';
}

async function viewOf(
  db: PrismaLike,
  a: LoadedApplication,
  reach: { documents: DocumentReach; practices: boolean },
): Promise<ApplicationView> {
  const events = await db.grantApplicationEvent.findMany({
    where: { applicationId: a.id },
    orderBy: { createdAt: 'asc' },
  });
  const [docs, users, practice, practiceChoices] = await Promise.all([
    documentRefs(db, a.orgId, reach.documents, [
      a.receiptDocumentId,
      a.outcomeDocumentId,
      a.reportDocumentId,
      ...events.map((e) => e.documentId),
    ]),
    db.user.findMany({
      where: {
        id: {
          in: [
            ...new Set(events.map((e) => e.changedBy).filter((id): id is string => id !== null)),
          ],
        },
      },
      select: { id: true, email: true },
    }),
    a.practiceId && reach.practices
      ? db.practice.findUnique({ where: { id: a.practiceId }, select: { id: true, payload: true } })
      : null,
    reach.practices
      ? db.practice.findMany({
          where: { tenantId: a.orgId, cancelledAt: null },
          orderBy: { createdAt: 'desc' },
          take: 50,
          select: { id: true, payload: true },
        })
      : null,
  ]);
  const names = new Map(users.map((u) => [u.id, personLabel(u)]));
  const ref = (id: string | null) => (id ? (docs.get(id) ?? null) : null);
  const { view: budget } = budgetView(a);
  const published = a.call.versions[0];
  return {
    ...summaryOf(a),
    version: a.version.version,
    newerVersion: published && published.id !== a.versionId ? published.version : null,
    closesOn: day(a.version.closesOn),
    ratePercent: decimal(a.snapshot ? a.snapshot.ratePercent : a.version.ratePercent),
    maxGrant: decimal(a.snapshot ? a.snapshot.maxGrant : a.version.maxGrant),
    categories: categoriesOf(a.version.expenseCategories),
    practice: practice ? { id: practice.id, name: practiceName(practice.payload) } : null,
    practiceChoices: practiceChoices
      ? practiceChoices.map((p) => ({ id: p.id, name: practiceName(p.payload) }))
      : null,
    vatEligible: a.snapshot ? a.snapshot.vatEligible : a.vatEligible,
    vatNote: a.vatNote,
    odooRef: a.odooRef,
    receiptDocument: ref(a.receiptDocumentId),
    outcomeOn: day(a.outcomeOn),
    outcomeDocument: ref(a.outcomeDocumentId),
    admittedAmount: decimal(a.admittedAmount),
    reportedOn: day(a.reportedOn),
    reportDocument: ref(a.reportDocumentId),
    withdrawReason: a.withdrawReason,
    eligibleFrom: day(a.eligibleFrom),
    eligibleTo: day(a.eligibleTo),
    deadline: a.deadline,
    budget,
    budgetEditable: BUDGET_OPEN.includes(a.state),
    next: NEXT[a.state].map((s) => ({ state: s, label: APPLICATION_STATE_LABELS[s] })),
    events: events.map((e) => ({
      kind: e.kind,
      from: e.fromValue,
      to: e.toValue,
      note: e.note,
      document: ref(e.documentId),
      by: e.changedBy ? (names.get(e.changedBy) ?? null) : null,
      byDelegation: e.byDelegation,
      at: e.createdAt,
    })),
    createdAt: a.createdAt,
  };
}

// --- reading ---------------------------------------------------------------------------------------

export async function listApplications(
  db: PrismaLike,
  orgId: string,
): Promise<ApplicationSummary[]> {
  await requireGrants(db, orgId);
  const rows = await db.grantApplication.findMany({
    where: { orgId },
    include: applicationInclude,
    orderBy: { updatedAt: 'desc' },
    take: 200,
  });
  // Open applications first, then the closed ones; the latest change first in each group.
  return rows
    .map(summaryOf)
    .sort((a, b) => Number(FINAL.includes(a.state)) - Number(FINAL.includes(b.state)));
}

export async function getApplication(
  db: PrismaLike,
  orgId: string,
  id: string,
  reach: { documents: DocumentReach; practices: boolean },
): Promise<ApplicationView> {
  await requireGrants(db, orgId);
  const a = await db.grantApplication.findFirst({
    where: { id, orgId },
    include: applicationInclude,
  });
  if (!a) throw new CallError('Domanda non trovata', 404, 'APPLICATION_NOT_FOUND');
  return viewOf(db, a, reach);
}

// --- writing ---------------------------------------------------------------------------------------

/** A new application for a call the company follows, on the version published now. */
export async function createApplication(
  db: PrismaClient,
  actor: ApplicationActor,
  input: { callId: string; practiceId?: string | null },
): Promise<ApplicationView> {
  await requireGrants(db, actor.orgId);
  const id = await withTransaction(db, async (tx) => {
    const interest = await tx.grantInterest.findUnique({
      where: { orgId_callId: { orgId: actor.orgId, callId: input.callId } },
      select: { versionId: true },
    });
    if (!interest) {
      throw new CallError('Prima segui il bando con «Mi interessa»', 409, 'CALL_NOT_FOLLOWED');
    }
    const open = await tx.grantApplication.findFirst({
      where: { orgId: actor.orgId, callId: input.callId, state: { not: 'WITHDRAWN' } },
      select: { id: true },
    });
    if (open) {
      throw new CallError('C’è già una domanda per questo bando', 409, 'APPLICATION_EXISTS');
    }
    const published = await tx.grantCallVersion.findFirst({
      where: { callId: input.callId, state: 'PUBLISHED' },
      select: { id: true, version: true, title: true },
    });
    const versionId = published?.id ?? interest.versionId;
    const practiceId = await practiceOf(tx, actor, input.practiceId ?? null);
    const created = await tx.grantApplication.create({
      data: {
        orgId: actor.orgId,
        callId: input.callId,
        versionId,
        practiceId,
        createdBy: actor.userId,
      },
      select: { id: true },
    });
    await event(tx, actor, created.id, 'CREATED', { to: 'INTEREST' });
    await audit(tx, actor, 'GRANT_APPLICATION_CREATED', {
      applicationId: created.id,
      callId: input.callId,
    });
    return created.id;
  });
  return getApplication(db, actor.orgId, id, actor);
}

export type ApplicationPatch = {
  practiceId?: string | null;
  vatEligible?: boolean;
  vatNote?: string | null;
  odooRef?: string | null;
  reportingDueOn?: string | null;
  /** Fase 7A-2b: the period of the eligible expenses, from the admission document. */
  eligibleFrom?: string | null;
  eligibleTo?: string | null;
};

export async function updateApplication(
  db: PrismaClient,
  actor: ApplicationActor,
  id: string,
  patch: ApplicationPatch,
  now = new Date(),
): Promise<ApplicationView> {
  await requireGrants(db, actor.orgId);
  await withTransaction(db, async (tx) => {
    const a = await lockApplication(tx, actor.orgId, id);
    notFinal(a.state);
    const data: Prisma.GrantApplicationUncheckedUpdateInput = {};
    const changes: Array<{ field: string; from: string | null; to: string | null }> = [];
    if (patch.practiceId !== undefined && patch.practiceId !== a.practiceId) {
      data.practiceId = await practiceOf(tx, actor, patch.practiceId);
      changes.push({ field: 'Pratica collegata', from: a.practiceId, to: patch.practiceId });
    }
    if (patch.vatEligible !== undefined || patch.vatNote !== undefined) {
      if (!BUDGET_OPEN.includes(a.state)) {
        throw new CallError(
          'L’IVA si decide fino alla presentazione della domanda',
          409,
          'APPLICATION_BUDGET_FROZEN',
        );
      }
      const eligible = patch.vatEligible ?? a.vatEligible;
      const note = patch.vatNote !== undefined ? textOf(patch.vatNote, 'Nota sull’IVA') : a.vatNote;
      if (eligible && (!note || note.length < 3)) {
        throw new CallError('Scrivi perché l’IVA è ammessa (per esempio la regola del bando)');
      }
      if (eligible !== a.vatEligible) {
        changes.push({
          field: 'IVA ammessa',
          from: a.vatEligible ? 'sì' : 'no',
          to: eligible ? 'sì' : 'no',
        });
      }
      data.vatEligible = eligible;
      data.vatNote = note;
    }
    if (patch.odooRef !== undefined) {
      const ref = textOf(patch.odooRef, 'Riferimento Odoo', 100);
      if (ref !== a.odooRef) {
        data.odooRef = ref;
        changes.push({ field: 'Riferimento Odoo', from: a.odooRef, to: ref });
      }
    }
    let reportingChanged = false;
    if (patch.reportingDueOn !== undefined) {
      const due = dayOf(patch.reportingDueOn, 'Scadenza della rendicontazione');
      if (due && !ADMITTED_STATES.includes(a.state)) {
        throw new CallError(
          'La scadenza della rendicontazione si scrive quando la domanda è ammessa',
          409,
          'APPLICATION_NOT_ADMITTED',
        );
      }
      if (day(due) !== day(a.reportingDueOn)) {
        data.reportingDueOn = due;
        reportingChanged = true;
      }
    }
    if (patch.eligibleFrom !== undefined || patch.eligibleTo !== undefined) {
      const from =
        patch.eligibleFrom !== undefined
          ? dayOf(patch.eligibleFrom, 'Spese ammissibili dal')
          : a.eligibleFrom;
      const to =
        patch.eligibleTo !== undefined
          ? dayOf(patch.eligibleTo, 'Spese ammissibili al')
          : a.eligibleTo;
      if (from && to && to < from) {
        throw new CallError('La fine del periodo ammissibile non può precedere l’inizio');
      }
      const before = `${day(a.eligibleFrom) ?? '…'} → ${day(a.eligibleTo) ?? '…'}`;
      const after = `${day(from) ?? '…'} → ${day(to) ?? '…'}`;
      if (before !== after) {
        data.eligibleFrom = from;
        data.eligibleTo = to;
        changes.push({ field: 'Periodo delle spese ammissibili', from: before, to: after });
      }
    }
    if (Object.keys(data).length === 0) return;
    const saved = await tx.grantApplication.update({ where: { id }, data });
    for (const c of changes) {
      await event(tx, actor, id, 'CHANGED', { from: c.from, to: c.to, note: c.field });
    }
    if (reportingChanged) {
      await event(tx, actor, id, 'DEADLINE', {
        from: day(a.reportingDueOn),
        to: day(saved.reportingDueOn),
      });
      await syncReportingDeadline(tx, actor, saved, a.version.title, now);
    }
    await audit(tx, actor, 'GRANT_APPLICATION_UPDATED', {
      applicationId: id,
      fields: [...changes.map((c) => c.field), ...(reportingChanged ? ['reportingDueOn'] : [])],
    });
  });
  return getApplication(db, actor.orgId, id, actor);
}

export type BudgetLineInput = {
  categoryKey?: string | null;
  description: string;
  amount: string | number;
  vatAmount?: string | number | null;
};

/** The whole budget, written again: only until the submission. */
export async function setBudget(
  db: PrismaClient,
  actor: ApplicationActor,
  id: string,
  lines: BudgetLineInput[],
): Promise<ApplicationView> {
  await requireGrants(db, actor.orgId);
  if (lines.length > MAX_LINES) throw new CallError(`Al massimo ${MAX_LINES} voci di budget`);
  await withTransaction(db, async (tx) => {
    const a = await lockApplication(tx, actor.orgId, id);
    if (!BUDGET_OPEN.includes(a.state)) {
      throw new CallError(
        'Il budget si cambia fino alla presentazione della domanda',
        409,
        'APPLICATION_BUDGET_FROZEN',
      );
    }
    const categories = categoriesOf(a.version.expenseCategories);
    const keys = new Set(categories.map((c) => c.key));
    const clean = lines.map((l, i) => {
      const n = i + 1;
      const description = textOf(l.description, `Voce ${n}: descrizione`, 300);
      if (!description) throw new CallError(`Voce ${n}: manca la descrizione`);
      const amount = amountOf(l.amount, `Voce ${n}: importo`);
      if (amount === null || centsOf(amount) === 0n) {
        throw new CallError(`Voce ${n}: manca l’importo`);
      }
      const vat = amountOf(l.vatAmount ?? null, `Voce ${n}: IVA`) ?? '0.00';
      const categoryKey = l.categoryKey ?? null;
      if (categories.length > 0 && (categoryKey === null || !keys.has(categoryKey))) {
        throw new CallError(`Voce ${n}: scegli una delle spese ammissibili del bando`);
      }
      if (categories.length === 0 && categoryKey !== null) {
        throw new CallError(`Voce ${n}: il bando non elenca categorie di spesa`);
      }
      return { categoryKey, description, amount, vatAmount: vat, position: n };
    });
    await tx.grantBudgetLine.deleteMany({ where: { applicationId: id } });
    if (clean.length > 0) {
      await tx.grantBudgetLine.createMany({
        data: clean.map((l) => ({ ...l, orgId: actor.orgId, applicationId: id })),
      });
    }
    const total = clean.reduce((sum, l) => sum + centsOf(l.amount), 0n);
    const vat = clean.reduce((sum, l) => sum + centsOf(l.vatAmount), 0n);
    await tx.grantApplication.update({ where: { id }, data: { updatedAt: new Date() } });
    await event(tx, actor, id, 'BUDGET', {
      note: `${clean.length} ${clean.length === 1 ? 'voce' : 'voci'}, imponibile ${italianEuro(total)}, IVA ${italianEuro(vat)}`,
    });
    await audit(tx, actor, 'GRANT_APPLICATION_BUDGET', {
      applicationId: id,
      lines: clean.length,
      total: euroOf(total),
    });
  });
  return getApplication(db, actor.orgId, id, actor);
}

/** The budget as submitted, frozen with the fingerprint of its content. */
async function freezeBudget(
  tx: PrismaTx,
  actor: ApplicationActor,
  a: Awaited<ReturnType<typeof lockApplication>>,
) {
  const lines = await tx.grantBudgetLine.findMany({
    where: { applicationId: a.id },
    orderBy: { position: 'asc' },
  });
  if (lines.length === 0) {
    throw new CallError(
      'Prima di presentarla scrivi il budget della domanda',
      409,
      'APPLICATION_NO_BUDGET',
    );
  }
  const categories = categoriesOf(a.version.expenseCategories);
  const b = budgetOf(lines, categories, a.vatEligible);
  const rate = decimal(a.version.ratePercent);
  const max = decimal(a.version.maxGrant);
  const estimate = estimateGrant(b.eligible, rate, max);
  const content = {
    lines: b.lines,
    totalAmount: euroOf(b.amount),
    totalVat: euroOf(b.vat),
    eligibleTotal: euroOf(b.eligible),
    vatEligible: a.vatEligible,
    ratePercent: rate,
    maxGrant: max,
    estimatedGrant: estimate === null ? null : euroOf(estimate),
  };
  await tx.grantBudgetSnapshot.create({
    data: {
      orgId: actor.orgId,
      applicationId: a.id,
      lines: b.lines,
      totalAmount: content.totalAmount,
      totalVat: content.totalVat,
      eligibleTotal: content.eligibleTotal,
      vatEligible: a.vatEligible,
      ratePercent: rate,
      maxGrant: max,
      estimatedGrant: content.estimatedGrant,
      sha256: createHash('sha256').update(JSON.stringify(content)).digest('hex'),
      createdBy: actor.userId,
    },
  });
}

export type MoveInput = {
  to: GrantApplicationState;
  /** The date of the receipt, of the outcome or of the reporting. */
  date?: string | null;
  protocolNumber?: string | null;
  /** The archive document: receipt, outcome of the authority, proof of the reporting. */
  documentId?: string | null;
  /** The amount the authority admitted. */
  admittedAmount?: string | number | null;
  reportingDueOn?: string | null;
  /** Why: required for a withdrawal, a note otherwise. */
  reason?: string | null;
};

export async function moveApplication(
  db: PrismaClient,
  actor: ApplicationActor,
  id: string,
  input: MoveInput,
  now = new Date(),
): Promise<ApplicationView> {
  await requireGrants(db, actor.orgId);
  await withTransaction(db, async (tx) => {
    const a = await lockApplication(tx, actor.orgId, id);
    const to = input.to;
    if (!NEXT[a.state].includes(to)) {
      throw new CallError(
        `Da «${APPLICATION_STATE_LABELS[a.state]}» non si passa a «${APPLICATION_STATE_LABELS[to]}»`,
        409,
        'APPLICATION_BAD_STATE',
      );
    }
    const data: Prisma.GrantApplicationUncheckedUpdateInput = { state: to };
    let documentId: string | null = null;
    let note = textOf(input.reason, 'Nota');
    if (to === 'SUBMITTED') {
      data.submittedOn = pastDay(input.date, 'Data di presentazione', now);
      data.protocolNumber = required(
        input.protocolNumber,
        'Scrivi il numero di protocollo che ha dato l’ente',
        100,
        1,
      );
      documentId = await visibleDocument(
        tx,
        actor,
        input.documentId,
        'la ricevuta di presentazione',
      );
      data.receiptDocumentId = documentId;
      await freezeBudget(tx, actor, a);
    } else if (to === 'ADMITTED' || to === 'PARTIALLY_ADMITTED' || to === 'REJECTED') {
      data.outcomeOn = pastDay(input.date, 'Data dell’esito', now);
      documentId = await visibleDocument(
        tx,
        actor,
        input.documentId,
        'il documento dell’ente con l’esito',
      );
      data.outcomeDocumentId = documentId;
      if (to !== 'REJECTED') {
        const admitted = amountOf(input.admittedAmount ?? null, 'Importo ammesso');
        if (admitted === null || centsOf(admitted) === 0n) {
          throw new CallError('Scrivi l’importo ammesso dal documento dell’ente');
        }
        data.admittedAmount = admitted;
        const due = dayOf(input.reportingDueOn, 'Scadenza della rendicontazione');
        if (due) data.reportingDueOn = due;
      }
    } else if (to === 'REPORTED') {
      data.reportedOn = pastDay(input.date, 'Data della rendicontazione', now);
      if (input.documentId) {
        documentId = await visibleDocument(
          tx,
          actor,
          input.documentId,
          'la ricevuta della rendicontazione',
        );
        data.reportDocumentId = documentId;
      }
    } else if (to === 'WITHDRAWN') {
      note = required(input.reason, 'Scrivi il motivo della rinuncia (almeno 3 caratteri)', 500);
      data.withdrawReason = note;
    }
    const saved = await tx.grantApplication.update({ where: { id }, data });
    await event(tx, actor, id, 'STATE', { from: a.state, to, note, documentId });
    if (saved.reportingDueOn || a.reportingDueOn) {
      await syncReportingDeadline(tx, actor, saved, a.version.title, now);
    }
    await audit(tx, actor, 'GRANT_APPLICATION_STATE', { applicationId: id, from: a.state, to });
    await noticeState(tx, actor, id, to);
  });
  return getApplication(db, actor.orgId, id, actor);
}

/** The short notice: the call and the new state; never amounts nor documents. */
export function formatApplicationNotice(input: {
  title: string;
  to: GrantApplicationState;
  by: string | null;
  url?: string;
}): string {
  return [
    `📋 ${input.by ? `${input.by} ha aggiornato` : 'Aggiornata'} la domanda per il bando «${input.title}»: ora è «${APPLICATION_STATE_LABELS[input.to]}».`,
    input.url
      ? `Aprila in SinfonIA: ${input.url}`
      : 'Aprila in SinfonIA, alla pagina «Bandi e contributi».',
  ].join('\n');
}
