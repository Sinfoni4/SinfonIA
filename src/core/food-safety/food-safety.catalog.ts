import type {
  FoodLotDateKind,
  FoodLotState,
  FoodLotUnit,
  FoodNcState,
  FoodProductDecision,
  FoodRecallChannel,
  FoodRecallDestination,
  FoodRecallKind,
  FoodRecallState,
} from '@prisma/client';

/**
 * Fase 7C-1 (AGR-07): the words of food safety SinfonIA offers to choose from. It names things,
 * never values: the limits of a control point are written by the responsible of the plan.
 *
 * Reference (cited from memory, to be checked): Reg. CE 852/2004 (hygiene, HACCP-based
 * self-control, registration of the plants), Reg. CE 853/2004 (plants that need an approval),
 * Reg. CE 178/2002 artt. 18–19 (traceability, withdrawal and recall). Compliance not verified.
 */

export const FOOD_ACTIVITIES = [
  { value: 'PRIMARY', label: 'Produzione primaria (coltivazione, allevamento, raccolta)' },
  { value: 'PROCESSING', label: 'Trasformazione (conserve, formaggi, salumi, olio, vino…)' },
  { value: 'BAKERY', label: 'Panificio, pasticceria, laboratorio' },
  { value: 'BREWING', label: 'Birrificio' },
  { value: 'PACKAGING', label: 'Confezionamento ed etichettatura' },
  { value: 'STORAGE', label: 'Deposito e magazzino' },
  { value: 'DIRECT_SALE', label: 'Vendita diretta (spaccio, mercati)' },
  { value: 'CATERING', label: 'Somministrazione, agriturismo, degustazioni' },
  { value: 'TRANSPORT', label: 'Trasporto di alimenti' },
] as const;

export type FoodActivity = (typeof FOOD_ACTIVITIES)[number]['value'];

export const FOOD_ACTIVITY_IDS: ReadonlySet<string> = new Set(FOOD_ACTIVITIES.map((a) => a.value));

export const POINT_KIND_LABELS = {
  TEMPERATURE: 'Temperatura',
  CLEANING: 'Pulizia e sanificazione',
  PEST: 'Infestanti',
  RECEIPT: 'Controllo merci in arrivo',
  OTHER: 'Altro',
} as const;

export const POINT_FREQUENCY_LABELS = {
  SHIFT: 'A ogni turno',
  DAILY: 'Ogni giorno',
  WEEKLY: 'Ogni settimana',
  MONTHLY: 'Ogni mese',
  BATCH: 'A ogni lotto',
} as const;

/**
 * Typical control points, as examples of names only: the responsible chooses what applies and
 * writes the limits. Nothing here is a legal limit.
 */
export const POINT_EXAMPLES: ReadonlyArray<{
  kind: keyof typeof POINT_KIND_LABELS;
  name: string;
}> = [
  { kind: 'TEMPERATURE', name: 'Temperatura frigorifero / cella' },
  { kind: 'TEMPERATURE', name: 'Temperatura congelatore' },
  { kind: 'TEMPERATURE', name: 'Cottura o pastorizzazione' },
  { kind: 'TEMPERATURE', name: 'Abbattimento' },
  { kind: 'CLEANING', name: 'Pulizia superfici e attrezzature di lavoro' },
  { kind: 'CLEANING', name: 'Pulizia locali e servizi' },
  { kind: 'PEST', name: 'Controllo trappole e infestanti' },
  { kind: 'RECEIPT', name: 'Merci in arrivo: temperatura, integrità, etichetta, scadenza' },
  { kind: 'OTHER', name: 'Acqua: controllo potabilità' },
  { kind: 'OTHER', name: 'Formazione e igiene del personale' },
];

/** What a plant must still have before its self-control is in order, in words. */
export const LIMITS_NOTE =
  'SinfonIA registra il piano approvato dal responsabile e i limiti che ha scritto: non genera piani HACCP e non propone limiti di legge. Conformità non verificata.';

/** Fase 7C-2: the states of a non-conformity. */
export const NC_STATE_LABELS: Record<FoodNcState, string> = {
  OPEN: 'Da valutare',
  IN_PROGRESS: 'Azione in corso',
  CLOSED: 'Chiusa',
};

/** Fase 7C-2: what was decided about the product involved in a non-conformity. */
export const PRODUCT_DECISION_LABELS: Record<FoodProductDecision, string> = {
  NONE_INVOLVED: 'Nessun prodotto coinvolto',
  DISCARDED: 'Prodotto scartato',
  REWORKED: 'Prodotto rilavorato',
  RELEASED_AFTER_CHECK: 'Prodotto liberato dopo verifica',
  OTHER: 'Altro (descritto nelle note)',
};

/** Fase 7C-3a: the states of a lot. */
export const LOT_STATE_LABELS: Record<FoodLotState, string> = {
  ACTIVE: 'Attivo',
  BLOCKED: 'Bloccato',
  CLOSED: 'Chiuso',
};

/** Fase 7C-3a: the units of a lot. */
export const LOT_UNIT_LABELS: Record<FoodLotUnit, string> = {
  KG: 'kg',
  L: 'L',
  PIECES: 'pezzi',
  PACKS: 'confezioni',
};

/** Fase 7C-3a: the date on the label of a lot. */
export const LOT_DATE_KIND_LABELS: Record<FoodLotDateKind, string> = {
  EXPIRY: 'Da consumarsi entro (scadenza)',
  TMC: 'Da consumarsi preferibilmente entro (TMC)',
};

/** Fase 7C-3b-1: «ritiro» (not yet at the consumer) or «richiamo» (already at the consumer). */
export const RECALL_KIND_LABELS: Record<FoodRecallKind, string> = {
  WITHDRAWAL: 'Ritiro',
  RECALL: 'Richiamo',
};

export const RECALL_STATE_LABELS: Record<FoodRecallState, string> = {
  OPEN: 'Aperto',
  CLOSED: 'Chiuso',
};

/** Fase 7C-3b-1: where the product that came back went. */
export const RECALL_DESTINATION_LABELS: Record<FoodRecallDestination, string> = {
  DESTROYED: 'Distrutto',
  RETURNED_TO_SUPPLIER: 'Reso al fornitore',
  REWORKED: 'Rilavorato',
  OTHER: 'Altro (descritto nelle note)',
};

/** Fase 7C-3b-1: how a customer was told. */
export const RECALL_CHANNEL_LABELS: Record<FoodRecallChannel, string> = {
  PHONE: 'Telefono',
  EMAIL: 'Email',
  PEC: 'PEC',
  IN_PERSON: 'Di persona',
  OTHER: 'Altro',
};
