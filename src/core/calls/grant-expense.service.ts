import { withTransaction } from '../../data/transactions/transaction.js';
import { toIsoDate } from '../compliance/compliance.dates.js';
import { personLabel } from '../sector/sector-records.service.js';

import { requireGrants } from './call-company.service.js';
import { CallError, type CallExpenseCategory } from './call-content.js';
import {
  amountOf,
  audit,
  categoriesOf,
  centsOf,
  dayOf,
  documentRefs,
  estimateGrant,
  euroOf,
  event,
  italianEuro,
  lockApplication,
  textOf,
  visibleDocument,
  type ApplicationActor,
  type DocumentRef,
} from './grant-application.service.js';

import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';
import type { DocumentReach } from '../land/land-tenure.js';
import type {
  GrantApplicationState,
  GrantExpense,
  GrantPaymentMethod,
  Prisma,
  PrismaClient,
} from '@prisma/client';

/**
 * Fase 7A-2b (AGR-11): the expenses reported on an application, and the checks on each of them.
 * - they are recorded from the submission until the application is reported; never deleted: a
 *   wrong one is cancelled with its reason and stays visible;
 * - every check says «ok», «attenzione» or «da verificare» with its reason, and never blocks:
 *   the period written on the application, the category in the submitted budget, a traceable
 *   payment, the budget of the category, the invoice and the proof of payment, the same invoice
 *   elsewhere. A person may mark an expense as looked at («verificata»), with a note;
 * - the checks are computed when read, and frozen in the reporting dossier.
 */

export const EXPENSE_OPEN: readonly GrantApplicationState[] = [
  'SUBMITTED',
  'ADMITTED',
  'PARTIALLY_ADMITTED',
  'REPORTING',
];

export const PAYMENT_METHOD_LABELS: Record<GrantPaymentMethod, string> = {
  BANK_TRANSFER: 'Bonifico',
  CARD: 'Carta',
  RIBA: 'RiBa',
  SDD: 'Addebito diretto (SDD)',
  CHEQUE: 'Assegno non trasferibile',
  CASH: 'Contanti',
  OTHER: 'Altro',
};

export type CheckResult = 'OK' | 'WARNING' | 'TO_VERIFY';

export const CHECK_RESULT_LABELS: Record<CheckResult, string> = {
  OK: 'ok',
  WARNING: 'attenzione',
  TO_VERIFY: 'da verificare',
};

export type CheckCode =
  'PERIOD' | 'CATEGORY' | 'PAYMENT' | 'PAYMENT_ORDER' | 'BUDGET' | 'DOCUMENTS' | 'DUPLICATE';

export const CHECK_LABELS: Record<CheckCode, string> = {
  PERIOD: 'Periodo',
  CATEGORY: 'Categoria',
  PAYMENT: 'Pagamento',
  PAYMENT_ORDER: 'Data del pagamento',
  BUDGET: 'Budget',
  DOCUMENTS: 'Documenti',
  DUPLICATE: 'Doppioni',
};

export type ExpenseCheck = { code: CheckCode; label: string; result: CheckResult; reason: string };

export type ExpenseView = {
  id: string;
  expenseDate: string;
  supplier: string;
  supplierVat: string | null;
  invoiceNumber: string | null;
  description: string;
  categoryKey: string | null;
  categoryLabel: string | null;
  amount: string;
  vatAmount: string;
  /** The taxable amount, plus the VAT when it is eligible. */
  eligible: string;
  paidOn: string | null;
  paymentMethod: GrantPaymentMethod | null;
  paymentMethodLabel: string | null;
  invoiceDocument: DocumentRef | null;
  paymentDocument: DocumentRef | null;
  odooRef: string | null;
  checks: ExpenseCheck[];
  /** The worst result of its checks; null for a cancelled expense. */
  outcome: CheckResult | null;
  verified: { by: string | null; at: Date; note: string | null } | null;
  cancelled: { by: string | null; at: Date; reason: string } | null;
};

export type CategorySummary = {
  key: string | null;
  label: string;
  /** The submitted budget of the category (eligible amount). */
  budget: string;
  amount: string;
  vat: string;
  eligible: string;
  /** Budget minus eligible spending: negative when it went over. */
  difference: string;
  /** Eligible spending over the budget, in whole percent; null without a budget. */
  percent: number | null;
};

export type ExpensesView = {
  editable: boolean;
  eligibleFrom: string | null;
  eligibleTo: string | null;
  vatEligible: boolean;
  categories: CallExpenseCategory[];
  expenses: ExpenseView[];
  summary: {
    categories: CategorySummary[];
    budget: string;
    amount: string;
    vat: string;
    eligible: string;
    percent: number | null;
    /** Eligible spending × rate, never above the admitted amount nor the maximum: an estimate. */
    estimatedGrant: string | null;
    counts: Record<CheckResult, number>;
  };
};

const MAX_EXPENSES = 500;
const day = (d: Date | null) => (d ? toIsoDate(d) : null);
const percentOf = (part: bigint, whole: bigint) =>
  whole > 0n ? Number((part * 100n + whole / 2n) / whole) : null;
const normalized = (value: string | null) => (value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

const worst = (checks: ExpenseCheck[]): CheckResult =>
  checks.some((c) => c.result === 'WARNING')
    ? 'WARNING'
    : checks.some((c) => c.result === 'TO_VERIFY')
      ? 'TO_VERIFY'
      : 'OK';

type Loaded = Awaited<ReturnType<typeof loadApplication>>;

async function loadApplication(db: PrismaLike, orgId: string, id: string) {
  const a = await db.grantApplication.findFirst({
    where: { id, orgId },
    include: {
      version: {
        select: { title: true, expenseCategories: true, ratePercent: true, maxGrant: true },
      },
      snapshot: true,
      expenses: { orderBy: [{ expenseDate: 'asc' }, { createdAt: 'asc' }] },
    },
  });
  if (!a) throw new CallError('Domanda non trovata', 404, 'APPLICATION_NOT_FOUND');
  return a;
}

type SnapshotLine = { categoryKey: string | null; amount: string; vatAmount: string };

/** The submitted budget by category (eligible amounts, VAT only when eligible). */
function budgetByCategory(a: Loaded): Map<string | null, bigint> {
  const map = new Map<string | null, bigint>();
  const lines = (a.snapshot?.lines ?? []) as unknown as SnapshotLine[];
  const vatEligible = a.snapshot?.vatEligible ?? a.vatEligible;
  for (const l of lines) {
    const value = centsOf(l.amount) + (vatEligible ? centsOf(l.vatAmount) : 0n);
    map.set(l.categoryKey, (map.get(l.categoryKey) ?? 0n) + value);
  }
  return map;
}

const eligibleOf = (e: GrantExpense, vatEligible: boolean) =>
  centsOf(e.amount.toFixed(2)) + (vatEligible ? centsOf(e.vatAmount.toFixed(2)) : 0n);

/** The other expenses of the company with the same invoice, outside this application too. */
async function duplicatesOf(db: PrismaLike, a: Loaded) {
  const live = a.expenses.filter((e) => !e.cancelledAt);
  const documentIds = live.map((e) => e.invoiceDocumentId).filter((x): x is string => !!x);
  const numbered = live.some((e) => e.invoiceNumber);
  if (documentIds.length === 0 && !numbered) return [];
  // The numbers are compared without case, spaces nor signs («FT 12/2026» = «ft 12-2026»): the
  // expenses of the company with a number are read, and compared here.
  return db.grantExpense.findMany({
    where: {
      orgId: a.orgId,
      cancelledAt: null,
      application: { state: { not: 'WITHDRAWN' } },
      OR: [
        ...(documentIds.length > 0 ? [{ invoiceDocumentId: { in: documentIds } }] : []),
        ...(numbered ? [{ invoiceNumber: { not: null } }] : []),
      ],
    },
    select: {
      id: true,
      applicationId: true,
      supplier: true,
      invoiceNumber: true,
      invoiceDocumentId: true,
      application: { select: { version: { select: { title: true } } } },
    },
  });
}

/** The checks of every live expense, in date order (the budget is consumed in that order). */
async function checksOf(db: PrismaLike, a: Loaded): Promise<Map<string, ExpenseCheck[]>> {
  const vatEligible = a.snapshot?.vatEligible ?? a.vatEligible;
  const categories = categoriesOf(a.version.expenseCategories);
  const labels = new Map(categories.map((c) => [c.key, c.label]));
  const budget = budgetByCategory(a);
  const budgetTotal = [...budget.values()].reduce((s, v) => s + v, 0n);
  const live = a.expenses.filter((e) => !e.cancelledAt);
  const documentIds = [
    ...new Set(
      live
        .flatMap((e) => [e.invoiceDocumentId, e.paymentDocumentId])
        .filter((x): x is string => !!x),
    ),
  ];
  const [archived, others] = await Promise.all([
    documentIds.length > 0
      ? db.companyDocument.findMany({
          where: { orgId: a.orgId, id: { in: documentIds }, archivedAt: { not: null } },
          select: { id: true },
        })
      : [],
    duplicatesOf(db, a),
  ]);
  const archivedIds = new Set(archived.map((d) => d.id));
  const spent = new Map<string | null, bigint>();
  let spentTotal = 0n;
  const out = new Map<string, ExpenseCheck[]>();
  const check = (code: CheckCode, result: CheckResult, reason: string): ExpenseCheck => ({
    code,
    label: CHECK_LABELS[code],
    result,
    reason,
  });

  for (const e of live) {
    const checks: ExpenseCheck[] = [];
    const date = toIsoDate(e.expenseDate);
    const paid = day(e.paidOn);
    const from = day(a.eligibleFrom);
    const to = day(a.eligibleTo);

    // The period written on the application, from the admission document.
    if (!from && !to) {
      checks.push(
        check(
          'PERIOD',
          'TO_VERIFY',
          'Il periodo delle spese ammissibili non è scritto sulla domanda',
        ),
      );
    } else {
      const outside = (d: string | null) => d !== null && ((from && d < from) || (to && d > to));
      const parts = [
        outside(date) ? 'la data della fattura' : null,
        outside(paid) ? 'il pagamento' : null,
      ].filter(Boolean);
      checks.push(
        parts.length > 0
          ? check('PERIOD', 'WARNING', `Fuori dal periodo ammissibile: ${parts.join(' e ')}`)
          : check('PERIOD', 'OK', 'Nel periodo ammissibile'),
      );
    }

    // The category in the submitted budget.
    if (categories.length > 0) {
      checks.push(
        e.categoryKey && budget.has(e.categoryKey)
          ? check('CATEGORY', 'OK', 'Voce del budget presentato')
          : check(
              'CATEGORY',
              'WARNING',
              `${labels.get(e.categoryKey ?? '') ?? 'Questa spesa'} non è nel budget presentato`,
            ),
      );
    }

    // A traceable payment.
    if (!paid || !e.paymentMethod) {
      checks.push(check('PAYMENT', 'TO_VERIFY', 'Il pagamento non è registrato'));
    } else if (e.paymentMethod === 'CASH') {
      checks.push(check('PAYMENT', 'WARNING', 'Pagata in contanti: pagamento non tracciabile'));
    } else if (e.paymentMethod === 'OTHER') {
      checks.push(check('PAYMENT', 'TO_VERIFY', 'Modo di pagamento da verificare'));
    } else {
      checks.push(check('PAYMENT', 'OK', PAYMENT_METHOD_LABELS[e.paymentMethod]));
    }
    if (paid && paid < date) {
      checks.push(
        check('PAYMENT_ORDER', 'TO_VERIFY', 'Pagata prima della data della fattura (un anticipo?)'),
      );
    }

    // The budget of the category (or the whole budget when the call lists no category).
    const value = eligibleOf(e, vatEligible);
    spentTotal += value;
    if (!a.snapshot) {
      checks.push(check('BUDGET', 'TO_VERIFY', 'Manca il budget presentato'));
    } else if (categories.length > 0) {
      const key = e.categoryKey;
      const used = (spent.get(key) ?? 0n) + value;
      spent.set(key, used);
      const limit = budget.get(key) ?? 0n;
      checks.push(
        used > limit
          ? check(
              'BUDGET',
              'WARNING',
              `Con questa spesa ${labels.get(key ?? '') ?? 'la voce'} supera il budget presentato: ${italianEuro(used)} su ${italianEuro(limit)}`,
            )
          : check('BUDGET', 'OK', `${italianEuro(used)} su ${italianEuro(limit)}`),
      );
    } else {
      checks.push(
        spentTotal > budgetTotal
          ? check(
              'BUDGET',
              'WARNING',
              `Con questa spesa si supera il budget presentato: ${italianEuro(spentTotal)} su ${italianEuro(budgetTotal)}`,
            )
          : check('BUDGET', 'OK', `${italianEuro(spentTotal)} su ${italianEuro(budgetTotal)}`),
      );
    }

    // The invoice and the proof of payment.
    const missing = [
      e.invoiceDocumentId ? null : 'la fattura',
      e.paymentDocumentId ? null : 'la prova del pagamento',
    ].filter(Boolean);
    const archivedDocs = [e.invoiceDocumentId, e.paymentDocumentId].filter(
      (id) => id && archivedIds.has(id),
    );
    checks.push(
      archivedDocs.length > 0
        ? check('DOCUMENTS', 'WARNING', 'Un documento della spesa è archiviato')
        : missing.length > 0
          ? check('DOCUMENTS', 'TO_VERIFY', `Manca ${missing.join(' e ')}`)
          : check('DOCUMENTS', 'OK', 'Fattura e prova del pagamento nell’archivio'),
    );

    // The same invoice elsewhere: the same document, or the same supplier and number.
    const same = others.filter(
      (o) =>
        o.id !== e.id &&
        ((e.invoiceDocumentId && o.invoiceDocumentId === e.invoiceDocumentId) ||
          (e.invoiceNumber &&
            normalized(o.invoiceNumber) === normalized(e.invoiceNumber) &&
            normalized(o.supplier) === normalized(e.supplier))),
    );
    if (same.length > 0) {
      const here = same.some((o) => o.applicationId === a.id);
      const elsewhere = same.find((o) => o.applicationId !== a.id);
      checks.push(
        check(
          'DUPLICATE',
          'WARNING',
          elsewhere
            ? `La stessa fattura è anche nella domanda per «${elsewhere.application.version.title}»`
            : here
              ? 'La stessa fattura è registrata due volte in questa domanda'
              : 'La stessa fattura è registrata altrove',
        ),
      );
    } else {
      checks.push(check('DUPLICATE', 'OK', 'Nessun’altra spesa con la stessa fattura'));
    }
    out.set(e.id, checks);
  }
  return out;
}

/** The expenses of an application with their checks, and the summary by category. */
export async function getExpenses(
  db: PrismaLike,
  orgId: string,
  applicationId: string,
  reach: { documents: DocumentReach },
): Promise<ExpensesView> {
  await requireGrants(db, orgId);
  const a = await loadApplication(db, orgId, applicationId);
  const vatEligible = a.snapshot?.vatEligible ?? a.vatEligible;
  const categories = categoriesOf(a.version.expenseCategories);
  const labels = new Map(categories.map((c) => [c.key, c.label]));
  const [checks, docs, users] = await Promise.all([
    checksOf(db, a),
    documentRefs(
      db,
      orgId,
      reach.documents,
      a.expenses.flatMap((e) => [e.invoiceDocumentId, e.paymentDocumentId]),
    ),
    db.user.findMany({
      where: {
        id: {
          in: [
            ...new Set(
              a.expenses
                .flatMap((e) => [e.verifiedBy, e.cancelledBy])
                .filter((x): x is string => !!x),
            ),
          ],
        },
      },
      select: { id: true, email: true },
    }),
  ]);
  const names = new Map(users.map((u) => [u.id, personLabel(u)]));
  const ref = (id: string | null) => (id ? (docs.get(id) ?? null) : null);

  const expenses: ExpenseView[] = a.expenses.map((e) => {
    const c = e.cancelledAt ? [] : (checks.get(e.id) ?? []);
    return {
      id: e.id,
      expenseDate: toIsoDate(e.expenseDate),
      supplier: e.supplier,
      supplierVat: e.supplierVat,
      invoiceNumber: e.invoiceNumber,
      description: e.description,
      categoryKey: e.categoryKey,
      categoryLabel: e.categoryKey ? (labels.get(e.categoryKey) ?? e.categoryKey) : null,
      amount: e.amount.toFixed(2),
      vatAmount: e.vatAmount.toFixed(2),
      eligible: euroOf(eligibleOf(e, vatEligible)),
      paidOn: day(e.paidOn),
      paymentMethod: e.paymentMethod,
      paymentMethodLabel: e.paymentMethod ? PAYMENT_METHOD_LABELS[e.paymentMethod] : null,
      invoiceDocument: ref(e.invoiceDocumentId),
      paymentDocument: ref(e.paymentDocumentId),
      odooRef: e.odooRef,
      checks: c,
      outcome: e.cancelledAt ? null : worst(c),
      verified: e.verifiedAt
        ? {
            by: e.verifiedBy ? (names.get(e.verifiedBy) ?? null) : null,
            at: e.verifiedAt,
            note: e.verifiedNote,
          }
        : null,
      cancelled: e.cancelledAt
        ? {
            by: e.cancelledBy ? (names.get(e.cancelledBy) ?? null) : null,
            at: e.cancelledAt,
            reason: e.cancelReason ?? '',
          }
        : null,
    };
  });

  // The summary by category: the categories of the budget first, then those spent outside it.
  const budget = budgetByCategory(a);
  const live = a.expenses.filter((e) => !e.cancelledAt);
  const keys = [...new Set<string | null>([...budget.keys(), ...live.map((e) => e.categoryKey)])];
  const rows: CategorySummary[] = keys.map((key) => {
    const mine = live.filter((e) => e.categoryKey === key);
    const amount = mine.reduce((s, e) => s + centsOf(e.amount.toFixed(2)), 0n);
    const vat = mine.reduce((s, e) => s + centsOf(e.vatAmount.toFixed(2)), 0n);
    const eligible = mine.reduce((s, e) => s + eligibleOf(e, vatEligible), 0n);
    const limit = budget.get(key) ?? 0n;
    return {
      key,
      label: key ? (labels.get(key) ?? key) : 'Spese',
      budget: euroOf(limit),
      amount: euroOf(amount),
      vat: euroOf(vat),
      eligible: euroOf(eligible),
      difference: euroOf(limit - eligible),
      percent: percentOf(eligible, limit),
    };
  });
  const budgetTotal = [...budget.values()].reduce((s, v) => s + v, 0n);
  const amount = live.reduce((s, e) => s + centsOf(e.amount.toFixed(2)), 0n);
  const vat = live.reduce((s, e) => s + centsOf(e.vatAmount.toFixed(2)), 0n);
  const eligible = live.reduce((s, e) => s + eligibleOf(e, vatEligible), 0n);
  const rate = a.snapshot?.ratePercent?.toFixed(2) ?? a.version.ratePercent?.toFixed(2) ?? null;
  const max = a.snapshot?.maxGrant?.toFixed(2) ?? a.version.maxGrant?.toFixed(2) ?? null;
  let estimate = estimateGrant(eligible, rate, max);
  if (estimate !== null && a.admittedAmount !== null) {
    const admitted = centsOf(a.admittedAmount.toFixed(2));
    if (estimate > admitted) estimate = admitted;
  }
  const counts: Record<CheckResult, number> = { OK: 0, WARNING: 0, TO_VERIFY: 0 };
  for (const e of expenses) if (e.outcome) counts[e.outcome] += 1;
  return {
    editable: EXPENSE_OPEN.includes(a.state),
    eligibleFrom: day(a.eligibleFrom),
    eligibleTo: day(a.eligibleTo),
    vatEligible,
    categories,
    expenses,
    summary: {
      categories: rows,
      budget: euroOf(budgetTotal),
      amount: euroOf(amount),
      vat: euroOf(vat),
      eligible: euroOf(eligible),
      percent: percentOf(eligible, budgetTotal),
      estimatedGrant: estimate === null ? null : euroOf(estimate),
      counts,
    },
  };
}

// --- writing ---------------------------------------------------------------------------------------

export type ExpenseInput = {
  expenseDate: string;
  supplier: string;
  supplierVat?: string | null;
  invoiceNumber?: string | null;
  description: string;
  categoryKey?: string | null;
  amount: string | number;
  vatAmount?: string | number | null;
  paidOn?: string | null;
  paymentMethod?: GrantPaymentMethod | null;
  invoiceDocumentId?: string | null;
  paymentDocumentId?: string | null;
  odooRef?: string | null;
};

function expensesOpen(state: GrantApplicationState) {
  if (!EXPENSE_OPEN.includes(state)) {
    throw new CallError(
      state === 'INTEREST' || state === 'PREPARING'
        ? 'Le spese si registrano dopo la presentazione della domanda'
        : 'Le spese di questa domanda non si cambiano più',
      409,
      'APPLICATION_EXPENSES_CLOSED',
    );
  }
}

/** The values of an expense as stored, checked; a document only among those the person sees. */
async function cleanExpense(
  tx: PrismaTx,
  actor: ApplicationActor,
  categories: CallExpenseCategory[],
  input: ExpenseInput,
  current: GrantExpense | null,
) {
  const expenseDate = dayOf(input.expenseDate, 'Data della fattura');
  if (!expenseDate) throw new CallError('Manca la data della fattura');
  const supplier = textOf(input.supplier, 'Fornitore', 200);
  if (!supplier) throw new CallError('Manca il fornitore');
  const description = textOf(input.description, 'Descrizione', 500);
  if (!description) throw new CallError('Manca la descrizione');
  const amount = amountOf(input.amount, 'Imponibile');
  if (amount === null || centsOf(amount) === 0n) throw new CallError('Manca l’imponibile');
  const vatAmount = amountOf(input.vatAmount ?? null, 'IVA') ?? '0.00';
  const categoryKey = input.categoryKey ?? null;
  const keys = new Set(categories.map((c) => c.key));
  if (categories.length > 0 && (categoryKey === null || !keys.has(categoryKey))) {
    throw new CallError('Scegli una delle spese ammissibili del bando');
  }
  if (categories.length === 0 && categoryKey !== null) {
    throw new CallError('Il bando non elenca categorie di spesa');
  }
  const paidOn = dayOf(input.paidOn, 'Data del pagamento');
  const document = async (id: string | null | undefined, kept: string | null, label: string) => {
    if (id === undefined) return kept;
    if (id === null) return null;
    if (id === kept) return kept;
    return visibleDocument(tx, actor, id, label);
  };
  return {
    expenseDate,
    supplier,
    supplierVat: textOf(input.supplierVat, 'Partita IVA del fornitore', 30),
    invoiceNumber: textOf(input.invoiceNumber, 'Numero di fattura', 60),
    description,
    categoryKey,
    amount,
    vatAmount,
    paidOn,
    paymentMethod: input.paymentMethod ?? null,
    invoiceDocumentId: await document(
      input.invoiceDocumentId,
      current?.invoiceDocumentId ?? null,
      'la fattura',
    ),
    paymentDocumentId: await document(
      input.paymentDocumentId,
      current?.paymentDocumentId ?? null,
      'la prova del pagamento',
    ),
    odooRef: textOf(input.odooRef, 'Riferimento Odoo', 100),
  };
}

const expenseNote = (e: { supplier: string; expenseDate: Date; amount: string | Prisma.Decimal }) =>
  `${e.supplier}, ${toIsoDate(e.expenseDate).split('-').reverse().join('/')}, imponibile ${italianEuro(
    centsOf(typeof e.amount === 'string' ? e.amount : e.amount.toFixed(2)),
  )}`;

export async function addExpense(
  db: PrismaClient,
  actor: ApplicationActor,
  applicationId: string,
  input: ExpenseInput,
): Promise<ExpensesView> {
  await requireGrants(db, actor.orgId);
  await withTransaction(db, async (tx) => {
    const a = await lockApplication(tx, actor.orgId, applicationId);
    expensesOpen(a.state);
    const count = await tx.grantExpense.count({ where: { applicationId } });
    if (count >= MAX_EXPENSES) throw new CallError(`Al massimo ${MAX_EXPENSES} spese per domanda`);
    const data = await cleanExpense(
      tx,
      actor,
      categoriesOf(a.version.expenseCategories),
      input,
      null,
    );
    const created = await tx.grantExpense.create({
      data: { ...data, orgId: actor.orgId, applicationId, createdBy: actor.userId },
      select: { id: true },
    });
    await event(tx, actor, applicationId, 'EXPENSE', {
      note: expenseNote(data),
      documentId: data.invoiceDocumentId,
    });
    await audit(tx, actor, 'GRANT_EXPENSE_ADDED', { applicationId, expenseId: created.id });
  });
  return getExpenses(db, actor.orgId, applicationId, actor);
}

async function expenseOf(tx: PrismaTx, applicationId: string, id: string) {
  const e = await tx.grantExpense.findFirst({ where: { id, applicationId } });
  if (!e) throw new CallError('Spesa non trovata', 404, 'EXPENSE_NOT_FOUND');
  if (e.cancelledAt) {
    throw new CallError('La spesa è annullata: non si cambia più', 409, 'EXPENSE_CANCELLED');
  }
  return e;
}

export async function updateExpense(
  db: PrismaClient,
  actor: ApplicationActor,
  applicationId: string,
  id: string,
  input: ExpenseInput,
): Promise<ExpensesView> {
  await requireGrants(db, actor.orgId);
  await withTransaction(db, async (tx) => {
    const a = await lockApplication(tx, actor.orgId, applicationId);
    expensesOpen(a.state);
    const current = await expenseOf(tx, applicationId, id);
    const data = await cleanExpense(
      tx,
      actor,
      categoriesOf(a.version.expenseCategories),
      input,
      current,
    );
    // A change makes a person look at it again.
    await tx.grantExpense.update({
      where: { id },
      data: { ...data, verifiedAt: null, verifiedBy: null, verifiedNote: null },
    });
    await event(tx, actor, applicationId, 'EXPENSE_CHANGED', { note: expenseNote(data) });
    await audit(tx, actor, 'GRANT_EXPENSE_CHANGED', { applicationId, expenseId: id });
  });
  return getExpenses(db, actor.orgId, applicationId, actor);
}

export async function cancelExpense(
  db: PrismaClient,
  actor: ApplicationActor,
  applicationId: string,
  id: string,
  reason: string,
): Promise<ExpensesView> {
  await requireGrants(db, actor.orgId);
  await withTransaction(db, async (tx) => {
    const a = await lockApplication(tx, actor.orgId, applicationId);
    expensesOpen(a.state);
    const current = await expenseOf(tx, applicationId, id);
    const why = textOf(reason, 'Motivo', 500);
    if (!why || why.length < 3) {
      throw new CallError('Scrivi perché annulli la spesa (almeno 3 caratteri)');
    }
    await tx.grantExpense.update({
      where: { id },
      data: { cancelledAt: new Date(), cancelledBy: actor.userId, cancelReason: why },
    });
    await event(tx, actor, applicationId, 'EXPENSE_CANCELLED', {
      note: `${expenseNote(current)}: ${why}`,
    });
    await audit(tx, actor, 'GRANT_EXPENSE_CANCELLED', { applicationId, expenseId: id });
  });
  return getExpenses(db, actor.orgId, applicationId, actor);
}

/** «Verificata»: a person looked at the expense and its documents; it does not change the checks. */
export async function verifyExpense(
  db: PrismaClient,
  actor: ApplicationActor,
  applicationId: string,
  id: string,
  input: { verified: boolean; note?: string | null },
): Promise<ExpensesView> {
  await requireGrants(db, actor.orgId);
  await withTransaction(db, async (tx) => {
    const a = await lockApplication(tx, actor.orgId, applicationId);
    expensesOpen(a.state);
    const current = await expenseOf(tx, applicationId, id);
    const note = textOf(input.note, 'Nota', 1000);
    await tx.grantExpense.update({
      where: { id },
      data: input.verified
        ? { verifiedAt: new Date(), verifiedBy: actor.userId, verifiedNote: note }
        : { verifiedAt: null, verifiedBy: null, verifiedNote: null },
    });
    await event(tx, actor, applicationId, 'EXPENSE_VERIFIED', {
      from: current.verifiedAt ? 'sì' : 'no',
      to: input.verified ? 'sì' : 'no',
      note: `${expenseNote(current)}${note ? `: ${note}` : ''}`,
    });
    await audit(tx, actor, 'GRANT_EXPENSE_VERIFIED', {
      applicationId,
      expenseId: id,
      verified: input.verified,
    });
  });
  return getExpenses(db, actor.orgId, applicationId, actor);
}
