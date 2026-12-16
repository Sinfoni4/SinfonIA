/** AGX-07: usage events of an organization, of a network's companies and of the platform. */

import type { StatsPeriodKind } from './network';

export type UsageKind =
  | 'DOCUMENT_RECEIVED'
  | 'OCR_PAGES'
  | 'AI_CALL'
  | 'AI_TOKENS'
  | 'PRACTICE_OPENED'
  | 'PRACTICE_COMPLETED'
  | 'DOCUMENT_REQUESTED'
  | 'ASSISTANCE_CLOSED'
  // Fase 2E-2.
  | 'NOTIFICATION_SENT'
  | 'COMMUNICATION_SENT'
  | 'MODULE_ACTIVATED'
  // Fase c.
  | 'AUDIO_SECONDS';

export const USAGE_LABELS: Record<UsageKind, string> = {
  DOCUMENT_RECEIVED: 'Documenti ricevuti',
  OCR_PAGES: 'Pagine lette con OCR',
  AI_CALL: "Richieste all'assistente",
  AI_TOKENS: "Token dell'assistente",
  PRACTICE_OPENED: 'Pratiche aperte',
  PRACTICE_COMPLETED: 'Pratiche completate',
  DOCUMENT_REQUESTED: 'Documenti richiesti',
  ASSISTANCE_CLOSED: 'Richieste di assistenza chiuse',
  NOTIFICATION_SENT: 'Avvisi inviati',
  COMMUNICATION_SENT: 'Comunicazioni inviate (aziende raggiunte)',
  MODULE_ACTIVATED: 'Moduli e funzioni attivati',
  AUDIO_SECONDS: 'Secondi di messaggi vocali trascritti',
};

/** Fase 2E-2: the space taken by the files, in bytes. */
export type StorageUsage = { practices: number; archive: number; registers: number; total: number };

/** Fase 2E-2: a monthly quota and what was used this month. */
export type QuotaStatus = { kind: UsageKind; monthlyLimit: number; used: number; percent: number };

/** «1,2 MB», «850 kB», «0 B». */
export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const units = ['kB', 'MB', 'GB', 'TB'];
  let value = bytes / 1000;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${value.toLocaleString('it-IT', { maximumFractionDigits: value < 10 ? 1 : 0 })} ${units[unit]}`;
}

/** The usage events of a period as a CSV file (one row each). */
export type UsageExport = {
  title: string;
  fileName: string;
  csv: string;
  rows: number;
  truncated: boolean;
};

export type UsagePeriod = { kind: StatsPeriodKind; previous: boolean; from: string; to: string };

export type OrganizationUsage = {
  period: UsagePeriod;
  totals: Array<{ kind: UsageKind; unit: string; quantity: number }>;
  /** Fase 2E-2: missing on older APIs. */
  storage?: StorageUsage;
  quotas?: QuotaStatus[];
  byOthers: Array<{
    orgId: string;
    orgName: string;
    items: Array<{ kind: UsageKind; quantity: number }>;
  }>;
};

export type PlatformUsage = {
  period: UsagePeriod;
  ratesConfigured: boolean;
  rates: Partial<Record<UsageKind, number>>;
  organizations: Array<{
    orgId: string;
    orgName: string;
    items: Array<{ kind: UsageKind; quantity: number; cost: number | null }>;
    cost: number | null;
  }>;
  totals: Array<{ kind: UsageKind; unit: string; quantity: number; cost: number | null }>;
  cost: number | null;
  recent: Array<{
    id: string;
    orgId: string;
    orgName: string;
    actorOrgName: string | null;
    kind: UsageKind;
    quantity: number;
    unit: string;
    occurredAt: string;
    correctionOf: string | null;
    reversed: boolean;
    reason: string | null;
  }>;
};

export function usageQuery(
  base: '/usage' | '/platform/usage' | '/usage/export' | '/platform/usage/export',
  kind: StatsPeriodKind,
  previous: boolean,
): string {
  return `${base}?period=${kind}&previous=${String(previous)}`;
}

export function usageLabel(kind: string): string {
  return (USAGE_LABELS as Record<string, string>)[kind] ?? kind;
}

export function formatQuantity(quantity: number): string {
  return quantity.toLocaleString('it-IT');
}

/** An internal cost in euro; `null` (no rate) is «—». */
export function formatCost(cost: number | null): string {
  if (cost === null) return '—';
  return cost.toLocaleString('it-IT', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
}
