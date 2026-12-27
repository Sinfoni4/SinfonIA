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
  /** Fase 7D-2b: liters per quintal of grapes the person wrote. */
  yieldThreshold: string | null;
  archivedAt: string | null;
};

type Option<T extends string> = { value: T; label: string };

export type WineryOverview = {
  /** Fase 7D-3b: the open deadlines of the rules on the cellar. */
  deadlines?: WineDeadline[];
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

/** «1.200 kg», «500,50 kg». */
export function kgText(value: string): string {
  return litersText(value).replace(/ L$/, ' kg');
}

// --- Fase 7D-2a: operations and balances -------------------------------------------------------------

export type WineOperationKind =
  | 'PURCHASE_IN'
  | 'TRANSFER'
  | 'BLEND'
  | 'PRACTICE'
  | 'EXIT'
  | 'LOSS'
  | 'GRAPES_IN'
  | 'VINIFICATION'
  | 'BOTTLING';
export type WineDocumentType = 'MVV_E' | 'DDT' | 'INVOICE' | 'DIRECT_SALE' | 'OTHER';
export type WineDirection = 'IN' | 'OUT';

export const OPERATION_KIND_LABELS: Record<WineOperationKind, string> = {
  PURCHASE_IN: 'Entrata di mosto o vino da terzi',
  TRANSFER: 'Travaso',
  BLEND: 'Taglio o assemblaggio',
  PRACTICE: 'Pratica enologica',
  EXIT: 'Uscita',
  LOSS: 'Calo o perdita',
  GRAPES_IN: 'Entrata delle uve',
  VINIFICATION: 'Pigiatura o vinificazione',
  BOTTLING: 'Imbottigliamento',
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
  /** Liters, or kilograms for grapes. */
  liters: string;
  unit: 'L' | 'KG';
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
  fieldPlotId: string | null;
  fieldPlotName: string | null;
  vineyard: string | null;
  grapeVariety: string | null;
  sugarContent: string | null;
  yieldPerQuintal: string | null;
  containers: number | null;
  containerLiters: string | null;
  lotCode: string | null;
  foodLotId: string | null;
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
    grapes: { productId: string; productName: string; kg: string }[];
  };
  /** Plots of «Terreni» (null when off), HACCP establishments (null when not usable). */
  options: {
    plots: { id: string; name: string }[] | null;
    establishments: { id: string; name: string }[] | null;
  };
  operations: WineOperation[];
  truncated: boolean;
};

// --- Fase 7D-3a: what leaves the register -------------------------------------------------------

export type WineStock = {
  winery: { id: string; name: string; registerStartOn: string | null };
  on: string;
  beforeStart: boolean;
  vessels: Array<{
    vesselId: string;
    code: string;
    capacityLiters: string;
    retired: boolean;
    productName: string | null;
    liters: string;
  }>;
  packaged: Array<{ productName: string; liters: string }>;
  grapes: Array<{ productName: string; kg: string }>;
};

export type WineHarvest = {
  winery: { id: string; name: string };
  campaign: number;
  from: string;
  to: string;
  grapes: Array<{
    origin: string;
    kind: 'plot' | 'vineyard' | 'grower';
    productName: string;
    kg: string;
    operations: number;
  }>;
  grapesKg: string;
  vinifications: Array<{
    productName: string;
    kg: string;
    liters: string;
    yieldPerQuintal: string;
    threshold: string | null;
    operations: number;
    overThreshold: number;
  }>;
  totals: { kg: string; liters: string; yieldPerQuintal: string | null };
};

export type WineExport = {
  id: string;
  kind: 'register' | 'stock' | 'harvest' | 'dossier' | 'package';
  fileName: string;
  format: string;
  sha256: string;
  createdAt: string;
  by: string | null;
};

export const WINE_EXPORT_KIND_LABELS: Record<WineExport['kind'], string> = {
  register: 'Registro di cantina',
  stock: 'Giacenza a una data',
  harvest: 'Riepilogo della vendemmia',
  dossier: 'Fascicolo (PDF)',
  package: 'Fascicolo (ZIP)',
};

export const HARVEST_ORIGIN_LABELS: Record<WineHarvest['grapes'][number]['kind'], string> = {
  plot: 'Appezzamento',
  vineyard: 'Vigneto',
  grower: 'Conferitore',
};

export type WineFileCheck = {
  sha256: string;
  match: { fileName: string; createdAt: string } | null;
};

/** The campaign that holds a day: from 1 August of its year to 31 July of the next. */
export function campaignOf(day: string): number {
  const year = Number(day.slice(0, 4));
  return Number(day.slice(5, 7)) >= 8 ? year : year - 1;
}

/** «1,5»: a number from the API with the decimal comma, without trailing zeros. */
export function decimalText(value: string): string {
  return Number(value).toLocaleString('it-IT', { maximumFractionDigits: 2 });
}

// --- Fase 7D-3b: the deadlines of the published rules on the cellar -----------------------------

export type WineDeadline = {
  id: string;
  title: string;
  dueDate: string;
  certainty: 'CONFIRMED' | 'TO_VERIFY' | 'INFORMATIONAL';
  notes: string | null;
};
