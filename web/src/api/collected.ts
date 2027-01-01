import {
  allows,
  dashboardSectorFeatures,
  sectorPath,
  type Me,
  allowsAll,
  isCollaborator,
} from './client';

/** M10e-1: «Dati raccolti», what is still to complete and what has arrived in the organization. */

export type PendingKey =
  | 'IN_REVIEW'
  | 'CORRECTED'
  | 'INCOMPLETE'
  | 'DRAFT'
  | 'HACCP_DUE'
  | 'HACCP_NC'
  | 'WASTE_FORMS'
  | 'WASTE_STORAGE'
  | 'EXCISE_INVOICES'
  | 'EXCISE_VEHICLES'
  | 'EXCISE_KM'
  | 'PAC_REQUESTS'
  | 'PAC_ANOMALIES'
  | 'ARCHIVE_REVIEW'
  | 'PRACTICE_DOCUMENTS';

export type CollectedPending = {
  total: number;
  modules: Array<{
    id: string;
    label: string;
    items: Array<{ key: PendingKey; label: string; count: number; detail: string | null }>;
    failed: boolean;
  }>;
  /** Registers on only for the phone: their entries are not in the dashboard. */
  phoneOnly: string[];
};

export type Arrival = {
  id: string;
  at: string;
  day: string | null;
  module: string;
  moduleLabel: string;
  title: string;
  by: string;
  state: { label: string; tone: 'todo' | 'ok' | 'off' } | null;
  voided: boolean;
  channel: string | null;
  documentId: string | null;
};

export type ArrivalsPage = {
  items: Arrival[];
  next: string | null;
  modules: Array<{ id: string; label: string }>;
  people: Array<{ id: string; label: string }>;
  failed: string[];
};

export const ARRIVAL_DAYS = ['7', '30', '90'] as const;

export type ArrivalFilters = { days: string; module: string; person: string };

export function arrivalsQuery(f: ArrivalFilters, before: string | null): string {
  const q = new URLSearchParams({ days: f.days });
  if (f.module) q.set('module', f.module);
  if (f.person) q.set('person', f.person);
  if (before) q.set('before', before);
  return `/dashboard/arrivals?${q.toString()}`;
}

/** The archive is not a function of the sector: it has its own page. */
export const ARCHIVE_ID = 'documents';

/** Where a module is in the dashboard. */
export function collectedPath(module: string): string {
  return module === ARCHIVE_ID ? '/archivio' : sectorPath(module);
}

/** The states of the review are filters of the register: the link opens it already filtered. */
const REVIEW_KEYS: readonly PendingKey[] = ['IN_REVIEW', 'CORRECTED', 'INCOMPLETE', 'DRAFT'];

/** Where what is missing is completed. */
export function pendingPath(module: string, key: PendingKey): string {
  if (key === 'PRACTICE_DOCUMENTS') return '/verifica';
  const path = collectedPath(module);
  return REVIEW_KEYS.includes(key) ? `${path}?revisione=${key}` : path;
}

/** Whether the page is offered: who reads all of at least a module (the server decides anyway). */
export function seesCollected(me: Me): boolean {
  const documents = !(me.current.disabledFeatures ?? []).includes('documents');
  return (
    (documents && allowsAll(me, 'document.read')) ||
    dashboardSectorFeatures(me).some((f) => allowsAll(me, `${f.id}.read`))
  );
}

/** Where an entry came from, only where it is recorded: the registers and the archive. */
export const ARRIVAL_CHANNELS: Record<string, string> = {
  dashboard: 'dalla dashboard',
  miniapp: 'dalla Mini App',
  mobile: 'dal telefono',
  app: 'dall’assistente',
  telegram: 'da Telegram',
  whatsapp: 'da WhatsApp',
  email: 'per email',
  link: 'da un link esterno',
  delegate: 'tramite delega',
};

/** M10e-2: a company followed through its delegations: only what they cover, never the entries. */
export type FollowedCompany = {
  orgId: string;
  name: string;
  /** The first of its delegations to end. */
  validUntil: string;
  daysLeft: number;
  total: number;
  modules: Array<CollectedPending['modules'][number] & { grantId: string }>;
  /** Delegated, but not on in the dashboard of the company. */
  off: string[];
  lastArrival: { at: string; moduleLabel: string } | null;
  arrivalFailed: boolean;
};

/** Whether the companies followed are offered: staff who may use the delegations received. */
export function followsCompanies(me: Me): boolean {
  if (isCollaborator(me)) return false;
  return !(me.current.disabledFeatures ?? []).includes('delegations') && allows(me, 'grant.use');
}

/** The pages of a module opened through a delegation; the others are registers. */
const DELEGATED_PAGES: Record<string, string> = {
  [ARCHIVE_ID]: 'archivio',
  food_safety: 'haccp',
  waste_records: 'rifiuti',
  excise_refund: 'rimborso-accise',
  winery: 'cantina',
  pac_campaign: 'campagne-pac',
};

/** Where a module of a followed company opens, on what is missing when the page can do it. */
export function delegatedPath(grantId: string, module: string, key?: PendingKey): string {
  const path = `/deleghe/${grantId}/${DELEGATED_PAGES[module] ?? `registri/${module}`}`;
  return key && REVIEW_KEYS.includes(key) ? `${path}?revisione=${key}` : path;
}
