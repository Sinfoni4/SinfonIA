/**
 * Fase 1D: the catalog of the agricultural modules as it stands for a company — the real state of
 * each module, the functions that cover it and the suggestions of its profile. Reading only:
 * nothing is switched on or charged from here.
 */
import type { ProfileChannel } from './profile';

export type TechnicalState =
  'NOT_AVAILABLE' | 'DESIGNED' | 'IN_DEVELOPMENT' | 'IN_TESTING' | 'AVAILABLE';
export type ComplianceState = 'NOT_VERIFIED' | 'IN_REVIEW' | 'VALIDATED' | 'TO_UPDATE';

export type CatalogFeature = {
  id: string;
  label: string;
  ready: boolean;
  inSector: boolean;
  on: boolean;
};

export type CatalogModule = {
  code: string;
  title: string;
  description: string;
  limits: string;
  technical: TechnicalState;
  compliance: ComplianceState;
  features: CatalogFeature[];
  on: boolean;
  suggested: boolean;
  becauseOf: Array<{ id: string; label: string }>;
};

export type ModuleCatalog = {
  edition: string;
  profiled: boolean;
  activities: Array<{ id: string; label: string }>;
  modules: CatalogModule[];
  extraFeatures: CatalogFeature[];
  delegation?: { grantorName: string; operations: string[]; validUntil: string };
};

export function modulesPath(channel: ProfileChannel): string {
  return channel === 'own'
    ? '/organization/modules'
    : `/grants/${encodeURIComponent(channel.grantId)}/modules`;
}

export const TECHNICAL_LABELS: Record<TechnicalState, string> = {
  NOT_AVAILABLE: 'non disponibile',
  DESIGNED: 'progettato',
  IN_DEVELOPMENT: 'in sviluppo',
  IN_TESTING: 'in collaudo',
  AVAILABLE: 'disponibile',
};

export const COMPLIANCE_LABELS: Record<ComplianceState, string> = {
  NOT_VERIFIED: 'conformità non verificata',
  IN_REVIEW: 'conformità in revisione',
  VALIDATED: 'conformità validata',
  TO_UPDATE: 'conformità da aggiornare',
};

/** Why a module is suggested, as people read it. */
export function suggestionReason(m: Pick<CatalogModule, 'suggested' | 'becauseOf'>): string {
  if (!m.suggested) return '';
  if (m.becauseOf.length === 0) return 'Da valutare per ogni azienda';
  return `Perché hai dichiarato: ${m.becauseOf.map((a) => a.label).join(', ')}`;
}

export type CatalogFilter = 'all' | 'suggested' | 'on';

export function filterModules(modules: CatalogModule[], filter: CatalogFilter): CatalogModule[] {
  if (filter === 'suggested') return modules.filter((m) => m.suggested);
  if (filter === 'on') return modules.filter((m) => m.on);
  return modules;
}
