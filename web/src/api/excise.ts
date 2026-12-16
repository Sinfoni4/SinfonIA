import { ApiError, describeError } from './client';

/** Fase ART-A1-2a (ART-32): the excise refund rates and the fuel suppliers, as the API returns them. */

/** The server explains its excise errors in Italian (four eyes, checks, duplicates): show them. */
export function describeExciseError(err: unknown): string {
  return err instanceof ApiError &&
    (err.code.startsWith('EXCISE') || err.code.startsWith('DELEGATION')) &&
    err.message
    ? err.message
    : describeError(err);
}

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

// --- Fase ART-A1-2b: the vehicles and km of a company --------------------------------------------

export type VehicleKind = 'TRACTOR' | 'TRUCK' | 'SPECIAL_TRAILER' | 'OTHER';

export const VEHICLE_KIND_LABELS: Record<VehicleKind, string> = {
  TRACTOR: 'Trattore stradale',
  TRUCK: 'Motrice',
  SPECIAL_TRAILER: 'Semirimorchio o rimorchio speciale',
  OTHER: 'Altro',
};

export type Vehicle = {
  id: string;
  plate: string;
  kind: VehicleKind;
  kindLabel: string;
  euroClass: number | null;
  maxMassKg: number | null;
  special: boolean;
  unit: 'KM' | 'HOURS';
  eligibility: 'ELIGIBLE' | 'EXCLUDED' | null;
  eligibilityReason: string | null;
  eligibilityText: string;
  eligibilityState: 'OK' | 'EXCLUDED' | 'TO_CHECK';
  status: 'TO_CONFIRM' | 'CONFIRMED';
  statusLabel: string;
  confirmedAt: string | null;
  notes: string | null;
  archived: boolean;
  possession: Array<{ id: string; from: string; to: string | null; basis: string | null }>;
};

export type KmReading = {
  id: string;
  vehicleId: string;
  plate: string;
  quarter: string;
  start: string;
  end: string;
  total: string;
  unit: 'KM' | 'HOURS';
  unitLabel: string;
  source: string | null;
  partial: boolean;
  updatedAt: string;
};

export type ExciseOverview = {
  quarter: string;
  quarterStart: string;
  quarterEnd: string;
  vehicles: Vehicle[];
  readings: KmReading[];
  missingReadings: string[];
  canManage: boolean;
};

/** The quarter before and after «2026-Q3». */
export function shiftQuarter(quarter: string, by: number): string {
  const m = /^(\d{4})-Q([1-4])$/.exec(quarter);
  if (!m) return quarter;
  const index = Number(m[1]) * 4 + Number(m[2]) - 1 + by;
  return `${Math.floor(index / 4)}-Q${(index % 4) + 1}`;
}

/** «12345.5» → «12.345,5». */
export function meterLabel(value: string): string {
  const [int = '0', dec = '0'] = value.split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return dec === '0' ? grouped : `${grouped},${dec}`;
}
