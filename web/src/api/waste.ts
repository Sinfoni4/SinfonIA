import { ApiError, describeError } from './client';

import type { FactDefinition, Facts, PacOutcome } from './pacRules';

export type RuleReason = { text: string; value: boolean | null };

/** Fase 7B-1 (AGR-09): waste and RENTRI, the same for farms and artisans. */

export type WasteRegime = 'RENTRI_REGISTERED' | 'NOT_REGISTERED' | 'EXCLUDED' | 'TO_VERIFY';
export type WastePhysicalState = 'POWDER' | 'SOLID' | 'SLUDGE' | 'LIQUID';
export type WastePartnerKind =
  'TRANSPORTER' | 'PLANT' | 'INTERMEDIARY' | 'CIRCUIT' | 'COLLECTION_CENTER';

export const WASTE_REGIME_LABELS: Record<WasteRegime, string> = {
  RENTRI_REGISTERED: 'Iscritta al RENTRI',
  NOT_REGISTERED: 'Non iscritta: FIR dall’area dei produttori non iscritti',
  EXCLUDED: 'Esclusa: conservazione dei FIR per 3 anni',
  TO_VERIFY: 'Da verificare',
};

export const WASTE_PHYSICAL_STATE_LABELS: Record<WastePhysicalState, string> = {
  POWDER: 'Solido pulverulento',
  SOLID: 'Solido non pulverulento',
  SLUDGE: 'Fangoso palabile',
  LIQUID: 'Liquido',
};

export const WASTE_PARTNER_KIND_LABELS: Record<WastePartnerKind, string> = {
  TRANSPORTER: 'Trasportatore',
  PLANT: 'Impianto di destinazione',
  INTERMEDIARY: 'Intermediario',
  CIRCUIT: 'Circuito organizzato di raccolta',
  COLLECTION_CENTER: 'Centro di raccolta',
};

export type DocRef = { id: string; title: string } | null;

export type ScreeningResult = {
  code: string;
  versionId: string;
  version: number;
  title: string;
  scope: string;
  scopeLabel: string;
  outcome: PacOutcome;
  outcomeLabel: string;
  reasons: RuleReason[];
  missing: string[];
  sources: Array<{ url: string | null; reference: string | null }>;
};

export type Screening = {
  id: string;
  siteId: string;
  facts: Facts;
  results: ScreeningResult[];
  suggested: WasteRegime;
  suggestedLabel: string;
  suggestedReason: string;
  confirmed: WasteRegime | null;
  confirmedLabel: string | null;
  confirmNote: string | null;
  confirmDocument: DocRef;
  confirmedBy: string | null;
  confirmedAt: string | null;
  createdBy: string | null;
  createdAt: string;
};

export type WasteSite = {
  id: string;
  name: string;
  address: string | null;
  municipality: string | null;
  province: string | null;
  region: string | null;
  registeredOffice: boolean;
  storage: string | null;
  storageCriterion: string | null;
  employees: number | null;
  regime: WasteRegime | null;
  regimeLabel: string | null;
  regimeConfirmedAt: string | null;
  notes: string | null;
  archivedAt: string | null;
  types: number;
  lastScreening: Screening | null;
};

export type WasteCatalogEntry = {
  id: string;
  label: string;
  eer: string;
  physicalState: WastePhysicalState;
  modules: string[];
  note?: string;
  hazardous: boolean;
};

export type WasteProfile = {
  answers: Facts;
  rentriNumber: string | null;
  rentriRegisteredOn: string | null;
  rentriCancelledOn: string | null;
  managedBy: string | null;
  annualFee: string | null;
  feePaidOn: string | null;
  registrationDocument: DocRef;
  notes: string | null;
  updatedAt: string | null;
};

export type WasteOverview = {
  module: string;
  profile: WasteProfile;
  questions: FactDefinition[];
  sites: WasteSite[];
  catalog: WasteCatalogEntry[];
  counts: { types: number; toConfirm: number; partners: number; partnerWarnings: number };
  rules: number;
  regions: Array<{ value: string; label: string }>;
};

export type WasteType = {
  id: string;
  siteId: string | null;
  siteName: string | null;
  description: string;
  origin: string | null;
  catalogId: string | null;
  catalogNote: string | null;
  physicalState: WastePhysicalState | null;
  physicalStateLabel: string | null;
  proposedEer: string | null;
  eerCode: string | null;
  hazardous: boolean | null;
  hazardClasses: string[];
  destinationOp: string | null;
  analysisDocument: DocRef;
  analysisOn: string | null;
  confirmed: boolean;
  confirmedBy: string | null;
  confirmedAt: string | null;
  confirmNote: string | null;
  warnings: string[];
  archivedAt: string | null;
};

export type WastePartner = {
  id: string;
  kind: WastePartnerKind;
  kindLabel: string;
  name: string;
  vatNumber: string | null;
  address: string | null;
  alboNumber: string | null;
  alboCategories: string[];
  alboExpiresOn: string | null;
  authorizationNumber: string | null;
  authorizationAuthority: string | null;
  authorizationExpiresOn: string | null;
  operations: string[];
  acceptedEer: string[];
  agreementNumber: string | null;
  agreementExpiresOn: string | null;
  document: DocRef;
  notes: string | null;
  warnings: string[];
  archivedAt: string | null;
};

/** The backend explains its own refusals in Italian. */
export function describeWasteError(err: unknown): string {
  return err instanceof ApiError &&
    (err.code.startsWith('WASTE') || err.code.startsWith('PAC_')) &&
    err.message
    ? err.message
    : describeError(err);
}
