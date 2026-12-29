/** MF9: networks, memberships and aggregate statistics (decision D4). */

import type { OrganizationType } from './organization';
import type { PacCampaignState } from './pac';
import type { PracticeState } from './practices';
import type { UsageKind } from './usage';

export type MembershipStatus = 'PENDING' | 'ACTIVE' | 'ENDED';

export type MemberOrganization = {
  relationId: string;
  orgId: string;
  name: string;
  type: OrganizationType;
  municipality: string | null;
  sector: string | null;
  status: MembershipStatus;
  invitedAt: string;
  startedAt: string | null;
};

export type MyNetwork = {
  relationId: string;
  networkId: string;
  name: string;
  type: OrganizationType;
  status: MembershipStatus;
  invitedAt: string;
  startedAt: string | null;
  /** Fase 2D: the company receives this network's informative communications; missing on older APIs. */
  infoCommunications?: boolean;
};

/** A protected value: a number, «meno di 3» (`lt3`), or not available (`null`). */
export type Protected = number | 'lt3' | null;

export type StatsPeriodKind = 'month' | 'quarter' | 'year';

export type NetworkStats = {
  period: { kind: StatsPeriodKind; previous: boolean; from: string; to: string };
  members: { inPeriod: number; activeNow: number; threshold: number; sufficient: boolean };
  practicesByStatus: Array<{ status: PracticeState; value: Protected }>;
  practicesByKind: Array<{ kind: string; value: Protected }>;
  completionDays: Array<{ kind: string; value: Protected }>;
  deadlines: Array<{ category: string; overdue: Protected; dueSoon: Protected }>;
  organic: { valid: Protected; total: number | null };
  documents: { uploaded: Protected; readWithoutCheckPercent: Protected };
  channels: { chatRequests: Protected; dashboardLogins: Protected };
  /** AGX-07: usage of the companies, under the same threshold, and the network's own work. */
  usage: Array<{ kind: UsageKind; value: Protected }>;
  delegatedWork: Array<{ kind: UsageKind; quantity: number }>;
  /** I8 (Fase 6C-2): member companies by the state of their CAP campaign of the year. */
  pacCampaigns: {
    year: number;
    states: Array<{ state: PacCampaignState; value: Protected }>;
    none: Protected;
  };
};

export const PERIODS: Array<{ kind: StatsPeriodKind; previous: boolean; label: string }> = [
  { kind: 'month', previous: false, label: 'Mese in corso' },
  { kind: 'month', previous: true, label: 'Mese scorso' },
  { kind: 'quarter', previous: false, label: 'Trimestre in corso' },
  { kind: 'quarter', previous: true, label: 'Trimestre scorso' },
  { kind: 'year', previous: false, label: 'Anno in corso' },
  { kind: 'year', previous: true, label: 'Anno scorso' },
];

export function statsQuery(kind: StatsPeriodKind, previous: boolean): string {
  return `/network/stats?period=${kind}&previous=${String(previous)}`;
}

/** How a protected value is written: «meno di 3», «non disponibile» or the number. */
export function showProtected(value: Protected, suffix = ''): string {
  if (value === null) return 'non disponibile';
  if (value === 'lt3') return 'meno di 3';
  return `${value.toLocaleString('it-IT')}${suffix}`;
}

export const KIND_NAMES: Record<string, string> = {
  generic: 'Generiche',
  music: 'Musicali',
  artist: 'Artisti',
  agri: 'Agricole',
  artisan: 'Artigiane',
};

export const MEMBERSHIP_STATUS_LABELS: Record<MembershipStatus, string> = {
  PENDING: 'in attesa di conferma',
  ACTIVE: 'aderente',
  ENDED: 'chiusa',
};

// --- Fase IMP-1: import of member companies from a file --------------------------------------

export type MemberImportStatus = 'INVITE' | 'MEMBER' | 'PENDING' | 'REPEATED' | 'CHECK' | 'ERROR';

export type MemberImportPreview = {
  network: string;
  /** Fase IMP-CAA: an association (members) or a CAA (companies that delegate it). */
  kind: 'network' | 'caa';
  rows: Array<{
    line: number;
    name: string | null;
    vatNumber: string | null;
    status: MemberImportStatus;
    errors: string[];
    /** Console only: the company is already on the platform. */
    existing?: boolean;
  }>;
  counts: Record<MemberImportStatus, number>;
  /** Console only: of the companies to invite, how many would be created. */
  newCompanies?: number;
};

export const MEMBER_IMPORT_STATUS_LABELS: Record<MemberImportStatus, string> = {
  INVITE: 'invito di adesione',
  MEMBER: 'già aderente',
  PENDING: 'già invitata, in attesa',
  REPEATED: 'ripetuta nel file',
  CHECK: 'da verificare',
  ERROR: 'da correggere',
};

/** Fase IMP-2: the sectors a company created by an import can get. */
export type ImportModule = 'generic' | 'agri' | 'artisan';

export const IMPORT_MODULE_LABELS: Record<ImportModule, string> = {
  agri: 'Agricoltura',
  artisan: 'Artigianato',
  generic: 'Generico',
};

/** The sector proposed for the companies created: the one of the network or CAA, if it has one. */
export function proposedImportModule(module: string | undefined): ImportModule {
  return module === 'agri' || module === 'artisan' ? module : 'generic';
}

/**
 * Fase IMP-2: what the import did. Fase IMP-3: one count of the companies invited, without
 * telling which ones were already on SinfonIA.
 */
export type MemberImportResult = {
  importId: string;
  invited: number;
  skipped: number;
};

// --- Fase IMP-3: the companies imported, and their invitations ---------------------------------

export type ImportedCompanyStatus =
  | 'CONFIRMED'
  | 'PENDING'
  | 'QUEUED'
  | 'EXPIRED'
  | 'EMAIL_FAILED'
  | 'REFUSED'
  | 'ENDED'
  | 'WITHDRAWN';

export type ImportedCompany = {
  orgId: string;
  name: string;
  vatNumber: string | null;
  status: ImportedCompanyStatus;
  importedAt: string;
  fileName: string;
  canResend: boolean;
  canWithdraw: boolean;
};

export type ImportedCompanies = { kind: 'network' | 'caa'; companies: ImportedCompany[] };

export const IMPORTED_STATUS_LABELS: Record<ImportedCompanyStatus, string> = {
  CONFIRMED: 'adesione confermata',
  PENDING: 'in attesa',
  QUEUED: 'invito in partenza',
  EXPIRED: 'invito scaduto',
  EMAIL_FAILED: 'email non partita',
  REFUSED: 'adesione rifiutata',
  ENDED: 'adesione chiusa',
  WITHDRAWN: 'invito ritirato',
};

/** The same states, as a CAA reads them. */
export const CAA_IMPORTED_STATUS_LABELS: Record<ImportedCompanyStatus, string> = {
  ...IMPORTED_STATUS_LABELS,
  CONFIRMED: 'delega attiva',
};

/** The list as a CSV file (semicolon, for Italian spreadsheets). */
export function importedCompaniesCsv(list: ImportedCompanies): string {
  const labels = list.kind === 'caa' ? CAA_IMPORTED_STATUS_LABELS : IMPORTED_STATUS_LABELS;
  const cell = (value: string) => {
    // Never read as a formula by a spreadsheet, as the files of the server.
    const v = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[;"\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const lines = [
    ['Azienda', 'Partita IVA', 'Stato', 'Importata il', 'File'],
    ...list.companies.map((c) => [
      c.name,
      c.vatNumber ?? '',
      labels[c.status],
      new Date(c.importedAt).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' }),
      c.fileName,
    ]),
  ];
  return (
    String.fromCharCode(0xfeff) + lines.map((l) => l.map(cell).join(';')).join('\r\n') + '\r\n'
  );
}

/** Fase IMP-CAA: the same outcomes, as a CAA reads them (delegations, not memberships). */
export const CAA_IMPORT_STATUS_LABELS: Record<MemberImportStatus, string> = {
  ...MEMBER_IMPORT_STATUS_LABELS,
  INVITE: 'invito alla delega',
  MEMBER: 'delega già attiva',
};
