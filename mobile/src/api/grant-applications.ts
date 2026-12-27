/**
 * Fase 7A-2a (AGR-11): the applications of a company for the calls it follows, with the budget and
 * the contribution (an estimate until the outcome of the authority).
 */

export type ApplicationState =
  | 'INTEREST'
  | 'PREPARING'
  | 'SUBMITTED'
  | 'ADMITTED'
  | 'PARTIALLY_ADMITTED'
  | 'REJECTED'
  | 'REPORTING'
  | 'REPORTED'
  | 'CLOSED'
  | 'WITHDRAWN';

export type Contribution =
  | { kind: 'ESTIMATE'; amount: string; capped: boolean }
  | { kind: 'ADMITTED'; amount: string }
  | { kind: 'NONE'; reason: string };

export type ApplicationSummary = {
  id: string;
  callId: string;
  title: string;
  state: ApplicationState;
  stateLabel: string;
  submittedOn: string | null;
  protocolNumber: string | null;
  reportingDueOn: string | null;
  contribution: Contribution;
  updatedAt: string;
};

export type DocumentRef = { id: string | null; title: string };

export type BudgetLine = {
  categoryKey: string | null;
  categoryLabel: string | null;
  description: string;
  amount: string;
  vatAmount: string;
};

export type Application = ApplicationSummary & {
  version: number;
  newerVersion: number | null;
  closesOn: string | null;
  ratePercent: string | null;
  maxGrant: string | null;
  categories: Array<{ key: string; label: string }>;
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
  budget: {
    lines: BudgetLine[];
    totalAmount: string;
    totalVat: string;
    eligibleTotal: string;
    frozen: { at: string; sha256: string } | null;
  };
  budgetEditable: boolean;
  next: Array<{ state: ApplicationState; label: string }>;
  events: Array<{
    kind: string;
    from: string | null;
    to: string | null;
    note: string | null;
    document: DocumentRef | null;
    by: string | null;
    byDelegation: boolean;
    at: string;
  }>;
  createdAt: string;
};

export const STATE_LABELS: Record<ApplicationState, string> = {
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

/** The applications still in progress: one per call at most. */
export const inProgress = (a: ApplicationSummary) => a.state !== 'WITHDRAWN';

/** «1234.5» → «1.234,50 €»: the amount stays text, never a float. */
export function money(amount: string): string {
  const [whole = '0', decimals = ''] = amount.split('.');
  const negative = whole.startsWith('-');
  const digits = negative ? whole.slice(1) : whole;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${negative ? '-' : ''}${grouped},${(decimals + '00').slice(0, 2)} €`;
}

export function contributionText(c: Contribution): string {
  if (c.kind === 'ADMITTED') return `Contributo ammesso: ${money(c.amount)}`;
  if (c.kind === 'ESTIMATE') {
    return `Contributo stimato: ${money(c.amount)}${c.capped ? ' (al massimo del bando)' : ''}`;
  }
  return c.reason;
}

// --- Fase 7A-2b: the expenses, their checks and the reporting dossier ------------------------------

export type PaymentMethod = 'BANK_TRANSFER' | 'CARD' | 'RIBA' | 'SDD' | 'CHEQUE' | 'CASH' | 'OTHER';

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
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

export type ExpenseCheck = { code: string; label: string; result: CheckResult; reason: string };

export type Expense = {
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
  eligible: string;
  paidOn: string | null;
  paymentMethod: PaymentMethod | null;
  paymentMethodLabel: string | null;
  invoiceDocument: DocumentRef | null;
  paymentDocument: DocumentRef | null;
  odooRef: string | null;
  checks: ExpenseCheck[];
  outcome: CheckResult | null;
  verified: { by: string | null; at: string; note: string | null } | null;
  cancelled: { by: string | null; at: string; reason: string } | null;
};

export type CategorySummary = {
  key: string | null;
  label: string;
  budget: string;
  amount: string;
  vat: string;
  eligible: string;
  difference: string;
  percent: number | null;
};

export type Expenses = {
  editable: boolean;
  eligibleFrom: string | null;
  eligibleTo: string | null;
  vatEligible: boolean;
  categories: Array<{ key: string; label: string }>;
  expenses: Expense[];
  summary: {
    categories: CategorySummary[];
    budget: string;
    amount: string;
    vat: string;
    eligible: string;
    percent: number | null;
    estimatedGrant: string | null;
    counts: Record<CheckResult, number>;
  };
};

export type ReportExport = {
  id: string;
  fileName: string;
  format: string;
  sha256: string;
  draft: boolean;
  createdAt: string;
  by: string | null;
};

export type ReportCheck = {
  sha256: string;
  match: { fileName: string; createdAt: string } | null;
};
