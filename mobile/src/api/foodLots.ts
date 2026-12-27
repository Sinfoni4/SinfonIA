import type { FoodLotState } from './foodSafety';

/**
 * Fase 7C-3a (AGR-07): lots, what went into them, where they went, and their traceability
 * («un passo indietro, un passo avanti», Reg. CE 178/2002 art. 18).
 */

export type FoodLotUnit = 'KG' | 'L' | 'PIECES' | 'PACKS';
export type FoodLotDateKind = 'EXPIRY' | 'TMC';

export const LOT_STATE_LABELS: Record<FoodLotState, string> = {
  ACTIVE: 'Attivo',
  BLOCKED: 'Bloccato',
  CLOSED: 'Chiuso',
};

export const LOT_UNIT_LABELS: Record<FoodLotUnit, string> = {
  KG: 'kg',
  L: 'L',
  PIECES: 'pezzi',
  PACKS: 'confezioni',
};

export const LOT_DATE_KIND_LABELS: Record<FoodLotDateKind, string> = {
  EXPIRY: 'Scadenza',
  TMC: 'TMC',
};

export type FoodLot = {
  id: string;
  establishmentId: string;
  code: string;
  product: string;
  producedOn: string;
  quantity: string;
  unit: FoodLotUnit;
  bestBefore: string | null;
  bestBeforeKind: FoodLotDateKind | null;
  state: FoodLotState;
  /** Left of the lot; null for whom does not see the whole HACCP. */
  left: string | null;
  warnings: string[];
};

type Who = { by: string | null; viaDelegation: boolean };
type Voided = { at: string; reason: string | null } | null;
type Doc = { id: string; title: string } | null;

export type FoodLotInput = Who & {
  id: string;
  kind: 'SUPPLIER' | 'LOT';
  supplierName: string | null;
  supplierVat: string | null;
  supplierLot: string | null;
  sourceLot: { id: string; code: string; product: string } | null;
  receivedOn: string;
  quantity: string | null;
  unit: FoodLotUnit | null;
  document: Doc;
  notes: string | null;
  createdAt: string;
  voided: Voided;
};

export type FoodLotOutput = Who & {
  id: string;
  kind: 'CUSTOMER' | 'DIRECT_SALE';
  customerName: string | null;
  customerVat: string | null;
  shippedOn: string;
  quantity: string;
  document: Doc;
  notes: string | null;
  createdAt: string;
  voided: Voided;
};

export type FoodLotDetail = FoodLot & {
  notes: string | null;
  establishment: { id: string; name: string };
  produced: string;
  shipped: string;
  usedInLots: string;
  inputs: FoodLotInput[];
  outputs: FoodLotOutput[];
  usedIn: Array<{
    inputId: string;
    lot: { id: string; code: string; product: string };
    quantity: string | null;
    receivedOn: string;
  }>;
  readings: Array<{
    id: string;
    point: string;
    measuredAt: string;
    value: string | null;
    unit: string | null;
    conform: boolean;
    voided: boolean;
  }>;
  nonConformities: Array<{ id: string; year: number; number: number; state: string }>;
  events: Array<
    Who & { eventType: string; state: FoodLotState; reason: string | null; createdAt: string }
  >;
};

export type FoodTraceNode = {
  lot: {
    id: string;
    code: string;
    product: string;
    state: FoodLotState;
    producedOn: string;
    unit: FoodLotUnit;
  };
  from: Array<
    | {
        kind: 'SUPPLIER';
        supplierName: string | null;
        supplierVat: string | null;
        supplierLot: string | null;
        receivedOn: string;
        quantity: string | null;
        unit: FoodLotUnit | null;
      }
    | { kind: 'LOT'; quantity: string | null; node: FoodTraceNode }
  >;
  to: Array<
    | {
        kind: 'CUSTOMER' | 'DIRECT_SALE';
        customerName: string | null;
        customerVat: string | null;
        shippedOn: string;
        quantity: string;
      }
    | { kind: 'LOT'; quantity: string | null; node: FoodTraceNode }
  >;
  truncated?: boolean;
};

export type FoodSupplierTrace = {
  supplierLot: string;
  matches: Array<{
    supplierName: string | null;
    supplierVat: string | null;
    supplierLot: string | null;
    receivedOn: string;
    node: FoodTraceNode;
  }>;
};

export type FoodLotPartners = {
  suppliers: Array<{ name: string; vat: string | null }>;
  customers: Array<{ name: string; vat: string | null }>;
};

/** 2026-12-10 → 10/12/2026. */
export const dayText = (iso: string) => iso.split('-').reverse().join('/');
/** 12.5 → 12,5. */
export const qtyText = (q: string) => q.replace('.', ',');

export const EVENT_LABELS: Record<string, string> = {
  CREATED: 'Creato',
  UPDATED: 'Corretto',
  BLOCKED: 'Bloccato',
  RELEASED: 'Sbloccato',
  CLOSED: 'Chiuso',
};
