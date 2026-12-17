/** MF8 (decision D3): delegations given and received. */

import type { CurrentModule } from './modules';
import type { OrganizationType } from './organization';
import type { Attachment, DocumentChecklist, DocumentRequest, Practice } from './practices';

export type GrantOperation = 'READ' | 'CREATE' | 'UPDATE' | 'APPROVE' | 'DELETE' | 'EXPORT';
export type GrantState = 'ACTIVE' | 'EXPIRED' | 'SUSPENDED' | 'REVOKED';
export type BeneficiaryStatus = 'PROPOSED' | 'ACTIVE' | 'REVOKED';

export type Beneficiary = { userId: string; email: string | null; status: BeneficiaryStatus };

/** A register of a sector function a delegation covers besides the practices. */
export type GrantRegister = { id: string; label: string };

export type IssuedGrant = {
  id: string;
  granteeType: 'USER' | 'ORGANIZATION';
  grantee: { orgId?: string; name: string; type?: OrganizationType };
  operations: GrantOperation[];
  /** Missing on older APIs: none. */
  registers?: GrantRegister[];
  /** Fase 1C: the company profile is covered (missing on older APIs: no). */
  profile?: boolean;
  /** Fase 2A: the archive of documents is covered (missing on older APIs: no). */
  documents?: boolean;
  /** Fase 3A: the land (parcels and plots) is covered. */
  land?: boolean;
  /** Fase 5A: the CAP campaigns are covered. */
  pac?: boolean;
  /** Fase 7A-1: the calls for grants (with the indicative compatibility) are covered. */
  calls?: boolean;
  /** Fase 7B-3: waste and RENTRI are covered. */
  waste?: boolean;
  /** Fase 7C-1: food safety (HACCP) is covered. */
  foodSafety?: boolean;
  /** Fase 7D-1: the cellar is covered. */
  winery?: boolean;
  /** Fase ART-A1-2b: the vehicles and km of the excise refund are covered. */
  excise?: boolean;
  /** Fase 6A-2: overdue CAP deadlines are reminded to the delegate too. */
  remindOverdue?: boolean;
  /** Fase 6A-2: for a CAA, whether its informative communications arrive; else null. */
  infoCommunications?: boolean | null;
  validFrom: string;
  validUntil: string;
  state: GrantState;
  revokedAt: string | null;
  beneficiaries: Beneficiary[];
};

export type ReceivedGrant = {
  id: string;
  grantor: { orgId: string; name: string };
  granteeType: 'USER' | 'ORGANIZATION';
  operations: GrantOperation[];
  registers?: GrantRegister[];
  profile?: boolean;
  documents?: boolean;
  land?: boolean;
  pac?: boolean;
  calls?: boolean;
  waste?: boolean;
  foodSafety?: boolean;
  winery?: boolean;
  excise?: boolean;
  validUntil: string;
  state: GrantState;
  usable: boolean;
  beneficiaries: Beneficiary[];
};

export type DelegatedPage = {
  items: Practice[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  delegation: DelegationInUse;
  /** AGX-04: the module of the organization that gave the delegation (missing on older APIs). */
  module?: CurrentModule;
};

export type DelegationInUse = {
  grantorName: string;
  operations: GrantOperation[];
  validUntil: string;
};

/** AGX-04: a practice of the grantor, with its documents, read through a delegation. */
export type DelegatedPracticeDetail = Practice & {
  attachments: Attachment[];
  /** AGX-05: the documents the practice's type expects, with their state (older APIs: none). */
  checklist?: DocumentChecklist;
  /** AGX-06: the document requests of the practice (older APIs: none). */
  documentRequests?: DocumentRequest[];
  delegation: DelegationInUse;
  module: CurrentModule;
};

/**
 * Operations offered in this version (the backend refuses the others). DELETE only voids entries
 * of the registers the delegation covers, so it is offered only with a register; APPROVE only
 * approves the excise declaration, so it is offered only with the excise refund.
 */
export const OFFERED_OPERATIONS: GrantOperation[] = [
  'READ',
  'CREATE',
  'UPDATE',
  'APPROVE',
  'DELETE',
  'EXPORT',
];

export const OPERATION_LABELS: Record<GrantOperation, string> = {
  READ: 'vedere le pratiche e scaricare i documenti',
  CREATE: 'aprire nuove pratiche',
  UPDATE: 'aggiornare le pratiche (stato, fase, documenti e verifica dei dati)',
  APPROVE:
    'approvare la dichiarazione del rimborso accise (e, se compresi, verificare i documenti e i registri)',
  DELETE: 'annullare voci dei registri, con il motivo (nulla viene cancellato)',
  EXPORT: 'esportare le pratiche',
};

export const STATE_NAMES: Record<GrantState, string> = {
  ACTIVE: 'attiva',
  EXPIRED: 'scaduta',
  SUSPENDED: 'sospesa',
  REVOKED: 'revocata',
};

export const BENEFICIARY_NAMES: Record<BeneficiaryStatus, string> = {
  PROPOSED: 'da approvare',
  ACTIVE: 'approvato',
  REVOKED: 'rimosso',
};

/**
 * The day, in Rome, of an end of a delegation (YYYY-MM-DD): it ends at midnight in Italy, which is
 * still the day before in UTC, so the ISO text must not be cut.
 */
export function romeDay(iso: string): string {
  return new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
}

/** D3: 12 months at most, 3 with export. */
export function maxMonths(operations: GrantOperation[]): number {
  return operations.includes('EXPORT') || operations.includes('DELETE') ? 3 : 12;
}

/** The end date `months` from today, as YYYY-MM-DD. */
export function endDateIn(months: number, today = new Date()): string {
  const d = new Date(Date.UTC(today.getFullYear(), today.getMonth() + months, today.getDate()));
  return d.toISOString().slice(0, 10);
}

export const DURATIONS = [1, 3, 6, 12] as const;

/** Fase 6A-1: the organization behind a code, before delegating it. */
export type GranteeOrganization = { orgId: string; name: string; type: OrganizationType };

/** Fase 6A-1: a company the organization assists, with its CAP campaign of the year. */
export type AssistedCompany = {
  grantId: string;
  orgId: string;
  name: string;
  validUntil: string;
  daysLeft: number;
  operations: GrantOperation[];
  pac: boolean;
  documents: boolean;
  land: boolean;
  profile: boolean;
  registers: GrantRegister[];
  /** The delegation covers the campaigns but the company has not turned them on. */
  pacOff: boolean;
  campaign: {
    id: string;
    year: number;
    state: string;
    stateLabel: string;
    interventions: number;
    area: number;
    blockers: number;
  } | null;
};

/** Fase 6C-1: a CAP deadline of an assisted company, overdue or due soon. */
export type DashboardDeadline = {
  orgId: string;
  company: string;
  grantId: string;
  title: string;
  dueDate: string;
  overdue: boolean;
  certainty: 'CONFIRMED' | 'TO_VERIFY' | 'INFORMATIONAL';
};

/** Fase 6C-1: the dashboard of the work on the assisted companies (GET /grants/work-dashboard). */
export type WorkDashboard = {
  summary: {
    companies: number;
    withPac: number;
    campaigns: Array<{ state: string; label: string; count: number }>;
    blocked: number;
    requestsWaiting: number;
    packagesToApprove: number;
    packagesToDownload: number;
    anomaliesOpen: number;
    anomaliesOverdue: number;
    deadlinesOverdue: number;
    deadlinesNext: number;
  };
  companies: Array<{
    grantId: string;
    orgId: string;
    name: string;
    validUntil: string;
    pac: boolean;
    pacOff: boolean;
    campaign: {
      id: string;
      year: number;
      state: string;
      stateLabel: string;
      blockers: number;
    } | null;
    requests: { waiting: number; oldestWaitingDays: number | null };
    packages: { toApprove: number; toDownload: number };
    anomalies: { open: number; overdue: number };
    nextDeadline: DashboardDeadline | null;
    /** Fase 6C-2: the delegation allows exporting, so the company can be in the CSV. */
    canExport: boolean;
  }>;
  queues: {
    requests: Array<{
      id: string;
      company: string;
      grantId: string;
      campaignId: string;
      year: number;
      message: string;
      ageDays: number;
      dueDate: string | null;
      overdue: boolean;
    }>;
    packages: Array<{
      id: string;
      company: string;
      grantId: string;
      campaignId: string;
      year: number;
      state: 'PREPARED' | 'APPROVED';
      stateLabel: string;
      createdAt: string;
    }>;
    anomalies: Array<{
      id: string;
      company: string;
      grantId: string;
      campaignId: string;
      year: number;
      kindLabel: string;
      source: string;
      dueDate: string | null;
      overdue: boolean;
    }>;
  };
  deadlines: DashboardDeadline[];
  horizonDays: number;
};

/** Fase 6C-2: a processing time in days; null when fewer than `threshold` companies contribute. */
export type TimeStat = {
  median: number | null;
  p90: number | null;
  items: number;
  companies: number;
};

/** Fase 6C-2: GET /grants/work-dashboard/times. */
export type DashboardTimes = {
  period: { kind: 'month' | 'quarter' | 'year'; previous: boolean; from: string; to: string };
  threshold: number;
  firstAnswer: TimeStat;
  packageReceived: TimeStat;
};

/** Fase 6C-2: GET /grants/work-dashboard/workloads, for who manages the people. */
export type TeamWorkloads = {
  delegations: number;
  people: Array<{
    userId: string;
    email: string;
    role: 'ADMIN' | 'OPERATOR' | 'MEMBER';
    delegations: number;
    requestsWaiting: number;
    packagesWaiting: number;
    anomaliesOpen: number;
  }>;
};

/** Fase 6C-2: GET /grants/work-dashboard/export. */
export type DashboardExport = {
  fileName: string;
  csv: string;
  sha256: string;
  companies: number;
  excluded: number;
};

/** The register of the field book, proposed in a delegation to a CAA. */
export const FIELD_BOOK = 'field_book';
