import { ApiError, describeError } from './client';

/** Fase 7C-1 (AGR-07): food safety and self-control (HACCP), the same for farms and crafts. */

export type FoodPlanState = 'DRAFT' | 'APPROVED' | 'SUPERSEDED';
export type FoodPointKind = 'TEMPERATURE' | 'CLEANING' | 'PEST' | 'RECEIPT' | 'OTHER';
export type FoodPointFrequency = 'SHIFT' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'BATCH';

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
};

export type FoodSafetyOverview = {
  establishments: FoodEstablishment[];
  people: Array<{ id: string; label: string }>;
  catalog: {
    activities: ReadonlyArray<{ value: string; label: string }>;
    kinds: Record<FoodPointKind, string>;
    frequencies: Record<FoodPointFrequency, string>;
    examples: ReadonlyArray<{ kind: FoodPointKind; name: string }>;
  };
  limits: string;
};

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
