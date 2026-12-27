import { ApiError, describeError } from './client';

/**
 * Fase 7C-1 (AGR-07): food safety and self-control (HACCP), the same for farms and crafts.
 * Fase 7C-2: readings, non-conformities and the registers that leave SinfonIA.
 */

export type FoodPlanState = 'DRAFT' | 'APPROVED' | 'SUPERSEDED';
export type FoodPointKind = 'TEMPERATURE' | 'CLEANING' | 'PEST' | 'RECEIPT' | 'OTHER';
export type FoodPointFrequency = 'SHIFT' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'BATCH';
export type FoodNcState = 'OPEN' | 'IN_PROGRESS' | 'CLOSED';
export type FoodLotState = 'ACTIVE' | 'BLOCKED' | 'CLOSED';
export type FoodProductDecision =
  'NONE_INVOLVED' | 'DISCARDED' | 'REWORKED' | 'RELEASED_AFTER_CHECK' | 'OTHER';

export type FoodPlan = {
  id: string;
  version: number;
  state: FoodPlanState;
  document: { id: string; title: string } | null;
  responsibleName: string | null;
  responsibleRole: string | null;
  approvedOn: string | null;
  reviewDueOn: string | null;
  notes: string | null;
  recordedAt: string | null;
  createdAt: string;
};

export type FoodPoint = {
  id: string;
  code: string | null;
  name: string;
  kind: FoodPointKind;
  ccp: boolean;
  hazard: string | null;
  minValue: string | null;
  maxValue: string | null;
  unit: string | null;
  frequency: FoodPointFrequency;
  correctiveAction: string | null;
  assignee: { id: string; label: string } | null;
  notes: string | null;
  version: number;
  archivedAt: string | null;
  updatedAt: string;
  lastReading: { measuredAt: string; conform: boolean; late: boolean } | null;
  /** A reading is still awaited in the current period. */
  due: boolean;
  canRecord: boolean;
};

export type FoodEstablishment = {
  id: string;
  name: string;
  address: string | null;
  municipality: string | null;
  province: string | null;
  registrationNumber: string | null;
  approvalNumber: string | null;
  activities: string[];
  notes: string | null;
  archivedAt: string | null;
  currentPlan: FoodPlan | null;
  draftPlan: FoodPlan | null;
  plans: FoodPlan[];
  points: FoodPoint[];
  warnings: string[];
  openNonConformities: number;
};

export type FoodSafetyOverview = {
  establishments: FoodEstablishment[];
  people: Array<{ id: string; label: string }>;
  catalog: {
    activities: ReadonlyArray<{ value: string; label: string }>;
    kinds: Record<FoodPointKind, string>;
    frequencies: Record<FoodPointFrequency, string>;
    examples: ReadonlyArray<{ kind: FoodPointKind; name: string }>;
    ncStates: Record<FoodNcState, string>;
    productDecisions: Record<FoodProductDecision, string>;
  };
  limits: string;
  access: { canManage: boolean; seesAll: boolean };
};

export type FoodReading = {
  id: string;
  establishmentId: string;
  point: { id: string; code: string | null; name: string };
  pointVersion: number;
  measuredAt: string;
  value: string | null;
  minValue: string | null;
  maxValue: string | null;
  unit: string | null;
  conform: boolean;
  late: boolean;
  notes: string | null;
  by: string | null;
  viaDelegation: boolean;
  mine: boolean;
  createdAt: string;
  voided: { at: string; reason: string | null } | null;
  nonConformity: { id: string; year: number; number: number; state: FoodNcState } | null;
  /** Fase 7C-3a: the lot of a point checked «a ogni lotto». */
  lot: { id: string; code: string } | null;
  /** Fase 7C-3b-2: photos (or PDFs) of the archive, only added. */
  photos: FoodReadingPhoto[];
};

/** A photo of a reading; a null title is a document the person may not see. */
export type FoodReadingPhoto = {
  id: string;
  document: { id: string; title: string | null };
  mimeType: string | null;
  /** When the camera took it, as it wrote it (YYYY-MM-DDTHH:mm:ss). */
  takenAt: string | null;
  notes: string | null;
  createdAt: string;
};

export const MAX_READING_PHOTOS = 5;
export const PHOTO_DAYS = 7;

/** «scattata il 12/03/2026, 08:15» from the camera's own local time. */
export function takenText(takenAt: string): string {
  const [day, time] = takenAt.split('T');
  const [y, m, d] = day.split('-');
  return `scattata il ${d}/${m}/${y}${time ? `, ${time.slice(0, 5)}` : ''}`;
}

/** Whether photos can still be added to a reading (the server checks again). */
export function canAddPhotos(r: FoodReading, canManage: boolean, now = Date.now()): boolean {
  return (
    !r.voided &&
    (canManage || r.mine) &&
    r.photos.length < MAX_READING_PHOTOS &&
    now - Date.parse(r.measuredAt) <= PHOTO_DAYS * 86_400_000
  );
}

export type FoodReadingResult = {
  id: string;
  conform: boolean;
  late: boolean;
  nonConformity: { id: string; year: number; number: number } | null;
  lot: { id: string; code: string; state: FoodLotState } | null;
  /** A non-conformity opened on an active lot: ask whether to block it. */
  proposeBlock: boolean;
};

export type FoodNonConformity = {
  id: string;
  year: number;
  number: number;
  establishmentId: string;
  point: {
    id: string;
    code: string | null;
    name: string;
    correctiveAction: string | null;
    ccp: boolean;
  } | null;
  reading: { id: string; measuredAt: string; voided: boolean } | null;
  lot: { id: string; code: string; state: FoodLotState } | null;
  description: string;
  state: FoodNcState;
  actionTaken: string | null;
  productDecision: FoodProductDecision | null;
  productNotes: string | null;
  openedAt: string;
  closedAt: string | null;
  viaDelegation: boolean;
  events: Array<{
    eventType: string;
    state: FoodNcState;
    note: string | null;
    by: string | null;
    viaDelegation: boolean;
    createdAt: string;
  }>;
};

export type FoodExport = {
  id: string;
  kind: 'readings' | 'nc' | 'dossier' | 'package';
  fileName: string;
  format: string;
  sha256: string;
  createdAt: string;
  by: string | null;
};

export type FoodFileCheck = {
  sha256: string;
  match: { fileName: string; createdAt: string } | null;
};

export const FOOD_EXPORT_KIND_LABELS: Record<FoodExport['kind'], string> = {
  readings: 'Registro delle rilevazioni',
  nc: 'Registro delle non conformità',
  dossier: 'Dossier per l’audit (PDF)',
  package: 'Dossier per l’audit (pacchetto ZIP)',
};

/** «12/12/2026 08:30» in Rome. */
export function dateTimeText(iso: string): string {
  return new Date(iso).toLocaleString('it-IT', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Europe/Rome',
  });
}

/** The value of a reading with its unit, «conforme» or «non conforme» without limits. */
export function readingText(r: Pick<FoodReading, 'value' | 'unit' | 'conform'>): string {
  if (r.value !== null) return `${r.value.replace('.', ',')}${r.unit ? ` ${r.unit}` : ''}`;
  return r.conform ? 'conforme' : 'non conforme';
}

export type FoodPointEvent = {
  version: number;
  eventType: 'CREATED' | 'UPDATED' | 'ARCHIVED';
  snapshot: Record<string, unknown>;
  reason: string | null;
  by: string | null;
  viaDelegation: boolean;
  createdAt: string;
};

export const PLAN_STATE_LABELS: Record<FoodPlanState, string> = {
  DRAFT: 'Bozza',
  APPROVED: 'In vigore',
  SUPERSEDED: 'Sostituito',
};

export function describeFoodSafetyError(err: unknown): string {
  return err instanceof ApiError &&
    (err.code.startsWith('FOOD_') || err.code.startsWith('DELEGATION')) &&
    err.message
    ? err.message
    : describeError(err);
}

/** «da 0 a 4 °C», «≤ 4 °C», «≥ 72 °C», or null without limits. */
export function limitText(p: Pick<FoodPoint, 'minValue' | 'maxValue' | 'unit'>): string | null {
  const unit = p.unit ? ` ${p.unit}` : '';
  const n = (v: string) => v.replace('.', ',');
  if (p.minValue !== null && p.maxValue !== null) {
    return `da ${n(p.minValue)} a ${n(p.maxValue)}${unit}`;
  }
  if (p.maxValue !== null) return `≤ ${n(p.maxValue)}${unit}`;
  if (p.minValue !== null) return `≥ ${n(p.minValue)}${unit}`;
  return null;
}
