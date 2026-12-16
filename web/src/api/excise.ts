/** Fase ART-A1-2a (ART-32): the excise refund rates and the fuel suppliers, as the API returns them. */

export type ExciseRateState = 'DRAFT' | 'IN_REVIEW' | 'PUBLISHED' | 'SUPERSEDED' | 'REJECTED';

export const RATE_STATE_LABELS: Record<ExciseRateState, string> = {
  DRAFT: 'Bozza',
  IN_REVIEW: 'In revisione',
  PUBLISHED: 'Pubblicata',
  SUPERSEDED: 'Sostituita',
  REJECTED: 'Respinta',
};

/** The words of the buttons that move a version. */
export const RATE_STEP_LABELS: Record<ExciseRateState, string> = {
  IN_REVIEW: 'Invia in revisione',
  PUBLISHED: 'Pubblica',
  DRAFT: 'Rimanda in bozza',
  REJECTED: 'Respingi',
  SUPERSEDED: 'Sostituisci',
};

export type RateTableSummary = {
  id: string;
  quarter: string;
  version: number;
  state: ExciseRateState;
  verified: boolean;
  source: string;
  createdBy: string | null;
  publishedBy: string | null;
  publishedAt: string | null;
  createdAt: string;
};

export type RateRow = {
  productClass: string;
  productLabel: string;
  quadro: string;
  from: string;
  to: string;
  normalRatePer1000L: string;
  refundPer1000L: string;
};

export type RateTableDetail = RateTableSummary & {
  reducedRatePer1000L: string;
  sourceUrl: string | null;
  notes: string | null;
  rows: RateRow[];
  problems: string[];
  isAuthor: boolean;
  next: Array<{ to: ExciseRateState; reason: boolean }>;
  events: Array<{
    fromState: ExciseRateState | null;
    toState: ExciseRateState;
    reason: string | null;
    changedBy: string | null;
    at: string;
  }>;
};

export type PlantType = 'ROAD' | 'PRIVATE';
export type DateRule = 'REFUEL' | 'EDAS';

export const PLANT_TYPE_LABELS: Record<PlantType, string> = {
  ROAD: 'Impianto stradale',
  PRIVATE: 'Impianto privato (distribuzione automatica)',
};

export const DATE_RULE_LABELS: Record<DateRule, string> = {
  REFUEL: 'Giorno del rifornimento',
  EDAS: 'Giorno di arrivo del gasolio (e-DAS)',
};

export type Supplier = {
  id: string;
  name: string;
  vatNumber: string;
  plantType: PlantType;
  plantLabel: string;
  dateRule: DateRule;
  dateRuleLabel: string;
  notes: string | null;
  archived: boolean;
  updatedAt: string;
};

/** «2026-Q3» → «3° trimestre 2026». */
export function quarterLabel(quarter: string): string {
  const m = /^(\d{4})-Q([1-4])$/.exec(quarter);
  return m ? `${m[2]}° trimestre ${m[1]}` : quarter;
}

/** «2026-07-04» → «04/07/2026». */
export function dayLabel(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : day;
}

/** «269.68» → «269,68». */
export function euroLabel(amount: string): string {
  return amount.replace('.', ',');
}
