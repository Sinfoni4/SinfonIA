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
  reader: SupplierReader;
  archived: boolean;
  updatedAt: string;
};

/** ART-A2a: how the invoices of a supplier are read. */
export type SupplierReader = 'SAVO' | 'GENERIC';

export const READER_LABELS: Record<SupplierReader, string> = {
  SAVO: 'Formato SAVO (blocchi «Erogazioni Scheda … Targa …»)',
  GENERIC: 'Generico (sempre da rivedere)',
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

// --- Fase ART-A2a: the fuel invoices of a company -------------------------------------------------

export type InvoiceState = 'TO_REVIEW' | 'VALIDATED' | 'DISCARDED';
export type LineProduct =
  'DIESEL' | 'HVO' | 'ADBLUE' | 'FUEL_CONTRIBUTION' | 'UREA_CONTRIBUTION' | 'OTHER';

export const LINE_PRODUCT_LABELS: Record<LineProduct, string> = {
  DIESEL: 'Gasolio',
  HVO: 'HVO',
  ADBLUE: 'AdBlue',
  FUEL_CONTRIBUTION: 'Contributo carburante',
  UREA_CONTRIBUTION: 'Contributo urea',
  OTHER: 'Altro',
};

export type InvoiceLine = {
  id: string;
  position: number;
  block: string | null;
  plate: string | null;
  product: LineProduct;
  productLabel: string;
  refuelDate: string | null;
  refuelTime: string | null;
  liters: string;
  price: string | null;
  amount: string | null;
  litersDerived: boolean;
  excludedReason: string | null;
  page: number | null;
  sourceText: string;
  edited: boolean;
};

export type CheckIssue = {
  code: string;
  severity: 'BLOCKING' | 'WARNING';
  message: string;
  ref: string | null;
  lineId: string | null;
  acceptable: boolean;
  accepted: { reason: string } | null;
};

export type InvoiceSummary = {
  id: string;
  number: string | null;
  issueDate: string | null;
  kind: 'INVOICE' | 'CREDIT_NOTE';
  supplier: string | null;
  total: string | null;
  dieselLiters: string;
  state: InvoiceState;
  stateLabel: string;
  readBy: string;
  readByLabel: string;
  fileName: string;
  blocking: number;
  warnings: number;
  viaDelegation: boolean;
  createdAt: string;
};

export type InvoiceDetail = InvoiceSummary & {
  supplierVat: string | null;
  taxable: string | null;
  vat: string | null;
  creditOf: { id: string; number: string | null; issueDate: string | null } | null;
  format: string;
  pages: number;
  documentId: string | null;
  discardReason: string | null;
  validatedAt: string | null;
  lines: InvoiceLine[];
  issues: CheckIssue[];
  creditCandidates: Array<{ id: string; number: string | null; issueDate: string | null }>;
  /** ART-A4a: approved declarations in force that use its lines. */
  inDeclarations?: Array<{ id: string; quarter: string; version: number }>;
  /** SPE F3b: the layout of SPE that read it (absent or null: the reader of before). */
  layoutId?: string | null;
  documentIndex?: number;
  /** SPE F3b: the other invoices of the same file. */
  sameFile?: Array<{ id: string; number: string | null; documentIndex: number }>;
};

export type InvoiceList = {
  invoices: InvoiceSummary[];
  counts: Record<InvoiceState, number>;
  cloudOcr: { available: boolean; on: boolean };
  /** SPE F4: electronic invoices (.xml, .xml.p7m) can be uploaded. */
  xml?: boolean;
  canManage: boolean;
};

/** SPE F4: an invoice read from its XML, as a text; `signed`: it came in a .p7m. */
export type InvoiceTextView = { lines: string[]; signed: boolean };

/** What the file picker offers for the electronic invoices. */
export const XML_ACCEPT = '.xml,.p7m,application/xml,text/xml,application/pkcs7-mime';
export const isXmlFile = (f: { name: string }) => /\.(xml|p7m)$/i.test(f.name);

/** «2283.35» → «2.283,35»; the decimals as given (at least two). */
export function numberLabel(value: string | null, decimals = 2): string {
  if (value === null || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  const [int, dec] = Math.abs(n).toFixed(decimals).split('.');
  return `${n < 0 ? '-' : ''}${int.replace(/\B(?=(\d{3})+(?!\d))/g, '.')}${dec ? `,${dec}` : ''}`;
}

// --- Fase ART-A2b: the refund of the quarter ---------------------------------------------------------

export type RefundLine = {
  lineId: string;
  invoiceId: string;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  creditNote: boolean;
  plate: string | null;
  product: LineProduct;
  refuelDate: string;
  refuelTime: string | null;
  liters: string;
};

export type RefundRow = {
  plate: string;
  quadro: string;
  liters: string;
  km: number | null;
  kmSource: 'DECLARED' | 'PROPOSED' | null;
  unit: 'km' | 'ore';
  refundPer1000L: string;
  refund: string;
  special: boolean;
  possessionFrom: string;
  possessionTo: string;
  refuels: number;
  firstRefuel: string;
  lastRefuel: string;
  lines: RefundLine[];
};

export type RefundAnomaly = {
  code: string;
  blocking: boolean;
  message: string;
  plate: string | null;
  quadro: string | null;
  invoices: Array<{ id: string; label: string }>;
};

/** ART-A4a: the km of a vehicle per quadro, to confirm or correct. */
export type KmPlan = {
  plate: string;
  unit: 'km' | 'ore';
  total: number | null;
  source: 'DECLARED' | 'PROPOSED' | null;
  quadri: Array<{ quadro: string; km: number | null; liters: string }>;
};

export type RefundMode = 'COMPENSATION' | 'CASH';
export type SendChannel = 'EDI' | 'PEC' | 'PAPER';

export const MODE_OPTIONS: Array<{ value: RefundMode; label: string }> = [
  { value: 'COMPENSATION', label: 'Compensazione in F24 (codice tributo 6740)' },
  { value: 'CASH', label: 'Restituzione in denaro' },
];

export const CHANNEL_OPTIONS: Array<{ value: SendChannel; label: string }> = [
  { value: 'EDI', label: 'Servizio telematico E.D.I.' },
  { value: 'PEC', label: 'PEC' },
  { value: 'PAPER', label: 'Cartaceo' },
];

/** An approved declaration of the quarter. */
export type DeclarationSummary = {
  id: string;
  quarter: string;
  version: number;
  approvedAt: string;
  approvedBy: string;
  viaDelegation: boolean;
  mode: RefundMode;
  modeLabel: string;
  totalLiters: string;
  totalRefund: string;
  rateTable: { version: number; verified: boolean };
  ratesChecked: boolean;
  reason: string | null;
  superseded: boolean;
  supersededAt: string | null;
  sent: {
    date: string;
    channel: SendChannel;
    channelLabel: string;
    protocol: string | null;
  } | null;
  outcome: { text: string; at: string } | null;
  pdfSha256: string;
  fingerprint: string;
};

export type RefundView = {
  quarter: string;
  orgName: string;
  vatNumber: string | null;
  rateTable: { quarter: string; version: number; verified: boolean } | null;
  rounding: string;
  computedAt: string;
  totals: { liters: string; refund: string };
  byQuadro: Array<{ quadro: string; liters: string; refund: string }>;
  rows: RefundRow[];
  excluded: Array<RefundLine & { reason: string }>;
  anomalies: RefundAnomaly[];
  blocking: number;
  toReview: number;
  kmPlan: KmPlan[];
  fingerprint: string;
  declarations: DeclarationSummary[];
  current: DeclarationSummary | null;
  changed: boolean;
  canApprove: boolean;
  canManage: boolean;
  /** A4-2: the files of the refund may be downloaded; older APIs: not said. */
  canExport?: boolean;
  /** ART-A5: the ADM window of the quarter (to be checked on the ADM notice). */
  window?: { opens: string; closes: string };
  /** ART-A5: the end of the delegation used, when the page is opened through one. */
  delegationUntil?: string | null;
};
