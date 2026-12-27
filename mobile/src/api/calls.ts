/** Fase 7A-1 (AGR-11): the calls for grants, as the API returns them. */

import { ApiError, describeError } from './client';

import type { ConditionNode, FactCatalog } from './pacRules';

export type CallState = 'DRAFT' | 'PUBLISHED' | 'SUPERSEDED' | 'WITHDRAWN';
export type CallSector = 'agri' | 'artisan';

export type CallRequirement = {
  id: string;
  text: string;
  condition: ConditionNode | null;
  conditionText: string | null;
};

export type CallVersion = {
  id: string;
  callId: string;
  version: number;
  state: CallState;
  stateLabel: string;
  title: string;
  funder: string;
  summary: string;
  region: string | null;
  regionLabel: string;
  sectors: CallSector[];
  sectorLabels: string[];
  opensOn: string | null;
  closesOn: string | null;
  totalBudget: string | null;
  ratePercent: string | null;
  maxGrant: string | null;
  expenseCategories: Array<{ key: string; label: string }>;
  documents: Array<{ key: string; label: string; required: boolean }>;
  requirements: CallRequirement[];
  sourceUrl: string;
  source: { fileName: string; size: number; sha256: string } | null;
  publishedAt: string | null;
  withdrawnAt: string | null;
  withdrawReason: string | null;
  missing: string[];
};

export type Compatibility = 'COMPATIBLE' | 'TO_VERIFY' | 'NOT_COMPATIBLE';
export type RequirementResult = 'MET' | 'NOT_MET' | 'TO_VERIFY';

export const REQUIREMENT_LABELS: Record<RequirementResult, string> = {
  MET: 'Soddisfatto',
  NOT_MET: 'Non soddisfatto',
  TO_VERIFY: 'Da verificare',
};

export type CompanyCall = {
  callId: string;
  publisher: string;
  version: CallVersion;
  compatibility: {
    outcome: Compatibility;
    label: string;
    requirements: Array<{ id: string; text: string; result: RequirementResult; reason: string }>;
  };
  followed: { since: string; version: number } | null;
  closed: boolean;
  daysLeft: number | null;
};

export type OwnedCallSummary = {
  id: string;
  current: CallVersion;
  draft: boolean;
  followers: number;
  createdAt: string;
};

export type OwnedCall = {
  id: string;
  versions: CallVersion[];
  followers: number;
  /** Null for the platform: it sees how many companies follow a call, never which. */
  companies: Array<{ orgId: string; name: string; since: string; version: number }> | null;
};

export type CallFacts = FactCatalog & { sectors: Record<CallSector, string> };

/** What a person writes in a draft; the amounts stay text, exact to the cent. */
export type CallDraftInput = {
  title: string;
  funder: string;
  summary: string;
  region: string | null;
  sectors: CallSector[];
  opensOn: string | null;
  closesOn: string | null;
  totalBudget: string | null;
  ratePercent: string | null;
  maxGrant: string | null;
  expenseCategories: Array<{ label: string }>;
  documents: Array<{ label: string; required: boolean }>;
  requirements: Array<{ text: string; condition: ConditionNode | null }>;
  sourceUrl: string;
};

export function draftInputOf(v: CallVersion): CallDraftInput {
  return {
    title: v.title,
    funder: v.funder,
    summary: v.summary,
    region: v.region,
    sectors: v.sectors,
    opensOn: v.opensOn,
    closesOn: v.closesOn,
    totalBudget: v.totalBudget,
    ratePercent: v.ratePercent,
    maxGrant: v.maxGrant,
    expenseCategories: v.expenseCategories.map((c) => ({ label: c.label })),
    documents: v.documents.map((d) => ({ label: d.label, required: d.required })),
    requirements: v.requirements.map((r) => ({ text: r.text, condition: r.condition })),
    sourceUrl: v.sourceUrl,
  };
}

/** «1.250,50 €» from «1250.50». */
export function euro(amount: string | null): string {
  if (amount === null) return '—';
  const [int = '0', dec = '00'] = amount.split('.');
  return `${int.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${dec} €`;
}

/** The backend explains in Italian why a call was refused (also a condition of a requirement). */
export function describeCallError(err: unknown): string {
  return err instanceof ApiError &&
    (err.code.startsWith('CALL') || err.code.startsWith('PAC_')) &&
    err.message
    ? err.message
    : describeError(err);
}
