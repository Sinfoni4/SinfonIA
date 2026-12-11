import type {
  WineColor,
  WineDocumentType,
  WineOperationKind,
  WineProductCategory,
  WineVesselKind,
} from '@prisma/client';

/**
 * Fase 7D-1 (AGR-04): the words of the cellar pages. SinfonIA keeps an internal register that
 * prepares the data for the official telematic registers (SIAN): it never sends anything there.
 */

export const WINERY_LIMITS =
  'Registro interno di cantina: prepara i dati da riportare nei registri telematici ufficiali (SIAN), non li invia e non li sostituisce. Conformità non verificata.';

export const VESSEL_KIND_LABELS: Record<WineVesselKind, string> = {
  TANK: 'Vasca o serbatoio',
  BARREL: 'Botte',
  BARRIQUE: 'Barrique o tonneau',
  AUTOCLAVE: 'Autoclave',
  AMPHORA: 'Anfora',
  OTHER: 'Altro',
};

export const PRODUCT_CATEGORY_LABELS: Record<WineProductCategory, string> = {
  GRAPES: 'Uve',
  MUST: 'Mosto',
  WINE: 'Vino',
  WINE_PDO: 'Vino DOP',
  WINE_PGI: 'Vino IGP',
  OTHER: 'Altro prodotto',
};

export const WINE_COLOR_LABELS: Record<WineColor, string> = {
  RED: 'Rosso',
  WHITE: 'Bianco',
  ROSE: 'Rosato',
};

/** The categories that need the name of the denomination. */
export const WITH_DENOMINATION: readonly WineProductCategory[] = ['WINE_PDO', 'WINE_PGI'];

const options = <K extends string>(labels: Record<K, string>) =>
  (Object.entries(labels) as Array<[K, string]>).map(([value, label]) => ({ value, label }));

export const WINERY_CATALOG = {
  vesselKinds: options(VESSEL_KIND_LABELS),
  categories: options(PRODUCT_CATEGORY_LABELS),
  colors: options(WINE_COLOR_LABELS),
};

/** Fase 7D-3a: the kinds of operation and the documents, as the exported register names them. */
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
