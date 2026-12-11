import { ApiError, describeError } from './client';

/**
 * Fase 7D-1 (AGR-04): the cellar. An internal register that prepares the data for the official
 * telematic registers (SIAN): SinfonIA sends nothing there.
 */

export type WineVesselKind = 'TANK' | 'BARREL' | 'BARRIQUE' | 'AUTOCLAVE' | 'AMPHORA' | 'OTHER';
export type WineProductCategory = 'GRAPES' | 'MUST' | 'WINE' | 'WINE_PDO' | 'WINE_PGI' | 'OTHER';
export type WineColor = 'RED' | 'WHITE' | 'ROSE';

export type OpeningStock = {
  id: string;
  wineryId: string;
  vesselId: string | null;
  productId: string;
  productName: string;
  liters: string;
  onDate: string;
  notes: string | null;
  viaDelegation: boolean;
  createdAt: string;
  voidedAt: string | null;
  voidReason: string | null;
};

export type WineVessel = {
  id: string;
  wineryId: string;
  code: string;
  kind: WineVesselKind;
  material: string | null;
  capacityLiters: string;
  notes: string | null;
  retiredAt: string | null;
  retiredReason: string | null;
  opening: OpeningStock | null;
  warnings: string[];
};

export type Winery = {
  id: string;
  name: string;
  address: string | null;
  municipality: string | null;
  province: string | null;
  icqrfCode: string | null;
  sianCode: string | null;
  registerStartOn: string | null;
  notes: string | null;
  archivedAt: string | null;
  vessels: WineVessel[];
  packaged: OpeningStock[];
  voided: OpeningStock[];
  warnings: string[];
};

export type WineProduct = {
  id: string;
  name: string;
  category: WineProductCategory;
  denomination: string | null;
  vintage: number | null;
  varieties: string[];
  color: WineColor | null;
  organic: boolean;
  notes: string | null;
  archivedAt: string | null;
};

type Option<T extends string> = { value: T; label: string };

export type WineryOverview = {
  limits: string;
  catalog: {
    vesselKinds: Option<WineVesselKind>[];
    categories: Option<WineProductCategory>[];
    colors: Option<WineColor>[];
  };
  access: { canManage: boolean };
  wineries: Winery[];
  products: WineProduct[];
};

export const WITH_DENOMINATION: readonly WineProductCategory[] = ['WINE_PDO', 'WINE_PGI'];

export function describeWineryError(err: unknown): string {
  return err instanceof ApiError &&
    (err.code.startsWith('WINERY') || err.code.startsWith('DELEGATION')) &&
    err.message
    ? err.message
    : describeError(err);
}

/** «1.250,50 L» from «1250.50». */
export function litersText(value: string): string {
  const [int = '0', dec = '00'] = value.split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${grouped}${dec === '00' ? '' : `,${dec}`} L`;
}

// --- Fase 7D-2a: operations and balances -------------------------------------------------------------

export type WineOperationKind = 'PURCHASE_IN' | 'TRANSFER' | 'BLEND' | 'PRACTICE' | 'EXIT' | 'LOSS';
export type WineDocumentType = 'MVV_E' | 'DDT' | 'INVOICE' | 'DIRECT_SALE' | 'OTHER';
export type WineDirection = 'IN' | 'OUT';

export const OPERATION_KIND_LABELS: Record<WineOperationKind, string> = {
  PURCHASE_IN: 'Entrata di mosto o vino da terzi',
  TRANSFER: 'Travaso',
  BLEND: 'Taglio o assemblaggio',
  PRACTICE: 'Pratica enologica',
  EXIT: 'Uscita',
  LOSS: 'Calo o perdita',
};

export const DOCUMENT_TYPE_LABELS: Record<WineDocumentType, string> = {
  MVV_E: 'MVV-E',
  DDT: 'DDT',
  INVOICE: 'Fattura',
  DIRECT_SALE: 'Vendita diretta (riga del giorno)',
  OTHER: 'Altro documento',
};

export type WineMovement = {
  direction: WineDirection;
  vesselId: string | null;
  vesselCode: string | null;
  productId: string;
  productName: string;
  liters: string;
};

export type WineOperation = {
  id: string;
  number: number;
  year: number;
  kind: WineOperationKind;
  occurredOn: string;
  counterpartyName: string | null;
  counterpartyVat: string | null;
  documentType: WineDocumentType | null;
  documentNumber: string | null;
  documentId: string | null;
  practiceVesselId: string | null;
  practiceSubstance: string | null;
  practiceQuantity: string | null;
  reason: string | null;
  notes: string | null;
  acceptedWarnings: string[];
  warnings: string[];
  movements: WineMovement[];
  viaDelegation: boolean;
  createdAt: string;
  recordedOn: string | null;
  voidedAt: string | null;
  voidReason: string | null;
};

export type VesselBalance = {
  vesselId: string;
  code: string;
  capacityLiters: string;
  retired: boolean;
  productId: string | null;
  productName: string | null;
  liters: string;
};

export type WineryLedger = {
  winery: { id: string; name: string; registerStartOn: string | null };
  balances: {
    vessels: VesselBalance[];
    packaged: { productId: string; productName: string; liters: string }[];
  };
  operations: WineOperation[];
  truncated: boolean;
};
