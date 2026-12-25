/** Fase 3A: parcels, plots and the links between them. Areas travel in whole square metres. */

export type Parcel = {
  id: string;
  municipality: string;
  municipalityCode: string | null;
  sheet: string;
  number: string;
  sub: string | null;
  label: string;
  cadastralArea: number | null;
  usedArea: number;
  plots: Array<{ id: string; name: string; area: number }>;
  /** Fase 3B: the conduct titles in force today. */
  tenures: Array<{ id: string; kind: TenureKind; validTo: string | null; share: number | null }>;
  notes: string | null;
  archivedAt: string | null;
};

export type PlotLink = {
  id: string;
  parcelId: string;
  parcelLabel: string;
  area: number;
  validFrom: string;
  validTo: string | null;
};

export type Plot = {
  id: string;
  name: string;
  notes: string | null;
  /** Fase 5F-1: the point a photo is measured from (WGS84 degrees). */
  reference: { lat: number; lon: number } | null;
  area: number;
  links: PlotLink[];
  archivedAt: string | null;
};

/**
 * Fase 5F-1: a coordinate as people write it, «45.9505» or «45,9505», within its range; a message
 * when it is not one.
 */
export function parseCoordinate(value: string, max: 90 | 180): number | string {
  const clean = value.trim().replace(',', '.');
  const n = Number(clean);
  if (!clean || !Number.isFinite(n)) return 'Scrivi un numero in gradi, es. 45.9505';
  if (Math.abs(n) > max) return `Il valore va da -${max} a ${max}`;
  return n;
}

/** «45.9505, 13.4705» pasted from a map: the two values, or null. */
export function splitCoordinates(value: string): { lat: string; lon: string } | null {
  const m = value.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;]\s*(-?\d+(?:\.\d+)?)$/);
  return m ? { lat: m[1], lon: m[2] } : null;
}

export type LandAnomaly =
  | { kind: 'DUPLICATE_PARCEL'; label: string; parcelIds: string[] }
  | {
      kind: 'PARCEL_OVERUSED';
      label: string;
      parcelId: string;
      usedArea: number;
      cadastralArea: number;
    }
  | { kind: 'PLOT_WITHOUT_PARCELS'; label: string; plotId: string }
  | { kind: 'PARCEL_WITHOUT_PLOT'; label: string; parcelId: string }
  | { kind: 'PARCEL_WITHOUT_TENURE'; label: string; parcelId: string }
  | { kind: 'TENURE_EXPIRED'; label: string; parcelId: string; validTo: string }
  | { kind: 'TENURE_OVER_SHARE'; label: string; parcelId: string; day: string; share: number }
  // Fase 3D: the field book against the land and the crop plan.
  | {
      kind: 'FIELD_BOOK_CROP_NOT_IN_PLAN';
      label: string;
      recordId: string;
      date: string;
      plot: string;
      crop: string;
      campaign: number;
    }
  | {
      kind: 'FIELD_BOOK_AREA_OVER_PLOT';
      label: string;
      recordId: string;
      area: number;
      plotArea: number;
    }
  | { kind: 'FIELD_BOOK_PLOT_ARCHIVED'; label: string; recordId: string; date: string }
  // Fase 4A-1: products not chosen from the catalog, or not verified.
  | { kind: 'FIELD_BOOK_PRODUCT_UNKNOWN'; label: string; recordId: string; product: string }
  | { kind: 'FIELD_BOOK_PRODUCT_UNVERIFIED'; label: string; recordId: string; product: string }
  // SPE F6b: on the day of the entry the authorization had expired or was revoked.
  | {
      kind: 'FIELD_BOOK_PRODUCT_AUTHORIZATION';
      label: string;
      recordId: string;
      product: string;
      state: 'EXPIRED' | 'REVOKED' | 'SUSPENDED';
      since: string | null;
    }
  // Fase 4A-2: operators and equipment of the treatments.
  | { kind: 'FIELD_BOOK_OPERATOR_UNKNOWN'; label: string; recordId: string; operator: string }
  | {
      kind: 'FIELD_BOOK_OPERATOR_LICENSE';
      label: string;
      recordId: string;
      operator: string;
      expiresOn: string | null;
    }
  | {
      kind: 'FIELD_BOOK_EQUIPMENT_CHECK';
      label: string;
      recordId: string;
      equipment: string;
      due: string;
    }
  // Fase 4D: checks of the values of the entries.
  | {
      kind: 'FIELD_BOOK_LATE_ENTRY';
      label: string;
      recordId: string;
      date: string;
      recordedOn: string;
      days: number;
    }
  | { kind: 'FIELD_BOOK_DUPLICATE'; label: string; recordId: string; recordIds: string[] }
  | {
      kind: 'FIELD_BOOK_HARVEST_BEFORE_SOWING';
      label: string;
      recordId: string;
      sowingDate: string;
    }
  | { kind: 'FIELD_BOOK_UNIT_UNUSUAL'; label: string; recordId: string; unit: string };

/** Fase 3B: how the company holds a parcel. */
export type TenureKind = 'PROPRIETA' | 'AFFITTO' | 'COMODATO' | 'USUFRUTTO' | 'ENFITEUSI' | 'ALTRO';

export const TENURE_KIND_LABELS: Record<TenureKind, string> = {
  PROPRIETA: 'Proprietà',
  AFFITTO: 'Affitto',
  COMODATO: 'Comodato',
  USUFRUTTO: 'Usufrutto',
  ENFITEUSI: 'Enfiteusi',
  ALTRO: 'Altro titolo',
};

export const TENURE_STATE_LABELS: Record<Tenure['state'], string> = {
  CURRENT: 'in corso',
  ENDED: 'finito',
  FUTURE: 'da iniziare',
};

export type Tenure = {
  id: string;
  parcelId: string;
  kind: TenureKind;
  validFrom: string;
  validTo: string | null;
  /** Hundredths of a percent; null = the whole. */
  share: number | null;
  /** Square metres; null = the whole parcel. */
  area: number | null;
  grantor: string | null;
  document: { id: string; title: string } | { hidden: true } | null;
  notes: string | null;
  state: 'CURRENT' | 'ENDED' | 'FUTURE';
  archivedAt: string | null;
};

/** «2030-11-10» → «10/11/2030». */
export function italianDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

/** «50%», «33,33%» from hundredths of a percent. */
export function percent(share: number): string {
  return `${(share / 100).toLocaleString('it-IT', { maximumFractionDigits: 2 })}%`;
}

/** Hundredths of a percent from what a person wrote («50», «33,33»), or an error in Italian. */
export function toShare(text: string): number | string {
  const value = text.trim().replace(/\s/g, '').replace(/%$/, '');
  if (!/^\d+([.,]\d+)?$/.test(value)) return 'Scrivi una percentuale, per esempio 50';
  const hundredths = Number(value.replace(',', '.')) * 100;
  const whole = Math.round(hundredths);
  if (Math.abs(hundredths - whole) > 1e-6) return 'Quota: al massimo 2 decimali';
  if (whole < 1 || whole > 10_000) return 'Quota: da 0,01% a 100%';
  return whole;
}

/** The titles in force today in a few words: «Affitto fino al 10/11/2030», «Proprietà 50%». */
export function tenureSummary(tenures: Parcel['tenures']): string {
  if (tenures.length === 0) return 'nessun titolo';
  return tenures
    .map(
      (t) =>
        `${TENURE_KIND_LABELS[t.kind]}${t.share !== null ? ` ${percent(t.share)}` : ''}${
          t.validTo ? ` fino al ${italianDate(t.validTo)}` : ''
        }`,
    )
    .join(', ');
}

export type ImportPreview = {
  rows: Array<{
    line: number;
    label: string | null;
    status: 'NEW' | 'EXISTING' | 'REPEATED' | 'ERROR';
    errors: string[];
  }>;
  counts: Record<'NEW' | 'EXISTING' | 'REPEATED' | 'ERROR', number>;
};

export const IMPORT_STATUS_LABELS: Record<ImportPreview['rows'][number]['status'], string> = {
  NEW: 'nuova',
  EXISTING: 'già presente',
  REPEATED: 'ripetuta nel file',
  ERROR: 'da correggere',
};

export type AreaUnit = 'ha' | 'm2';

/** «1,2345 ha» from square metres. */
export function hectares(m2: number): string {
  return `${(m2 / 10_000).toLocaleString('it-IT', {
    minimumFractionDigits: 4,
    maximumFractionDigits: 4,
  })} ha`;
}

/**
 * Square metres from what a person wrote, or an error in Italian: one decimal separator (comma or
 * dot), at most 4 decimals in hectares, whole in square metres.
 */
export function toSquareMetres(text: string, unit: AreaUnit): number | string {
  const value = text.trim().replace(/\s/g, '');
  if (!/^\d+([.,]\d+)?$/.test(value)) return 'Scrivi un numero, per esempio 1,2345';
  const amount = Number(value.replace(',', '.'));
  const m2 = unit === 'ha' ? amount * 10_000 : amount;
  const whole = Math.round(m2);
  if (Math.abs(m2 - whole) > 1e-6) {
    return unit === 'ha' ? 'In ettari al massimo 4 decimali' : 'In m² un numero intero';
  }
  if (whole < 1) return 'La superficie deve essere maggiore di zero';
  if (whole > 1_000_000_000) return 'La superficie va da 1 m² a 100.000 ettari';
  return whole;
}

/** What each problem is, in Italian. */
export function describeAnomaly(a: LandAnomaly): string {
  switch (a.kind) {
    case 'DUPLICATE_PARCEL':
      return `${a.label}: inserita ${a.parcelIds.length} volte`;
    case 'PARCEL_OVERUSED':
      return `${a.label}: negli appezzamenti ${hectares(a.usedArea)}, più della superficie catastale (${hectares(a.cadastralArea)})`;
    case 'PLOT_WITHOUT_PARCELS':
      return `Appezzamento «${a.label}» senza particelle`;
    case 'PARCEL_WITHOUT_PLOT':
      return `${a.label}: in nessun appezzamento`;
    case 'PARCEL_WITHOUT_TENURE':
      return `${a.label}: in un appezzamento, ma senza titolo di conduzione`;
    case 'TENURE_EXPIRED':
      return `${a.label}: titolo di conduzione finito il ${italianDate(a.validTo)}, ma la particella è ancora in un appezzamento`;
    case 'FIELD_BOOK_CROP_NOT_IN_PLAN':
      return `Quaderno, ${a.label}: «${a.crop}» non risulta su ${a.plot} il ${italianDate(a.date)} nel piano colturale ${a.campaign}`;
    case 'FIELD_BOOK_AREA_OVER_PLOT':
      return `Quaderno, ${a.label}: superficie ${hectares(a.area)}, più dell'appezzamento (${hectares(a.plotArea)})`;
    case 'FIELD_BOOK_PRODUCT_UNKNOWN':
      return `Quaderno, ${a.label}: il prodotto «${a.product}» non è scelto dal catalogo`;
    case 'FIELD_BOOK_PRODUCT_UNVERIFIED':
      return `Quaderno, ${a.label}: il prodotto «${a.product}» non è verificato`;
    case 'FIELD_BOOK_PRODUCT_AUTHORIZATION': {
      const what = { EXPIRED: 'scaduta', REVOKED: 'revocata', SUSPENDED: 'sospesa' }[a.state];
      const since = a.since
        ? ` ${a.state === 'EXPIRED' ? 'il' : 'dal'} ${italianDate(a.since)}`
        : '';
      return `Quaderno, ${a.label}: l'autorizzazione di «${a.product}» risulta ${what}${since}. Controlla se vale ancora un periodo per usare le scorte`;
    }
    case 'FIELD_BOOK_OPERATOR_UNKNOWN':
      return `Quaderno, ${a.label}: l'operatore «${a.operator}» non è scelto tra quelli dell'azienda`;
    case 'FIELD_BOOK_OPERATOR_LICENSE':
      return a.expiresOn
        ? `Quaderno, ${a.label}: il patentino di ${a.operator} era scaduto il ${italianDate(a.expiresOn)}`
        : `Quaderno, ${a.label}: ${a.operator} non ha un patentino collegato`;
    case 'FIELD_BOOK_EQUIPMENT_CHECK':
      return `Quaderno, ${a.label}: il controllo funzionale di ${a.equipment} era scaduto il ${italianDate(a.due)}`;
    case 'FIELD_BOOK_LATE_ENTRY':
      return `Quaderno, ${a.label}: registrata il ${italianDate(a.recordedOn)}, ${a.days} giorni dopo`;
    case 'FIELD_BOOK_DUPLICATE':
      return a.recordIds.length === 1
        ? `Quaderno, ${a.label}: c'è un'altra voce uguale, forse un doppione`
        : `Quaderno, ${a.label}: ci sono altre ${a.recordIds.length} voci uguali, forse doppioni`;
    case 'FIELD_BOOK_HARVEST_BEFORE_SOWING':
      return `Quaderno, ${a.label}: raccolta prima della semina del ${italianDate(a.sowingDate)}`;
    case 'FIELD_BOOK_UNIT_UNUSUAL':
      return `Quaderno, ${a.label}: trattamento in ${a.unit}, unità insolita per una dose`;
    case 'FIELD_BOOK_PLOT_ARCHIVED':
      return `Quaderno, ${a.label}: l'appezzamento era già archiviato il ${italianDate(a.date)}`;
    case 'TENURE_OVER_SHARE':
      return `${a.label}: dal ${italianDate(a.day)} titoli insieme per il ${percent(a.share)}, più del totale`;
  }
}

/** A file read as base64, for the import. */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.onerror = () => reject(new Error('File non leggibile'));
    reader.readAsDataURL(file);
  });
}

// --- Fase 3C: crop plan -------------------------------------------------------------------------

export type CropStart = 'SEMINA' | 'TRAPIANTO';

export const CROP_START_LABELS: Record<CropStart, string> = {
  SEMINA: 'Semina',
  TRAPIANTO: 'Trapianto',
};

export type CropLine = {
  id: string;
  plotId: string;
  plotName: string;
  crop: string;
  variety: string | null;
  /** Square metres. */
  area: number;
  start: CropStart | null;
  startDate: string | null;
  harvestDate: string | null;
  notes: string | null;
};

export type CropCheck =
  | { kind: 'AREA_OVER_PLOT'; label: string; plotId: string; area: number; plotArea: number }
  | { kind: 'PLOT_WITHOUT_PARCELS'; label: string; plotId: string }
  | { kind: 'HARVEST_OUTSIDE_CAMPAIGN'; label: string; lineId: string; harvestDate: string };

export type CropPlanVersionSummary = {
  id: string;
  version: number;
  approvedAt: string;
  approvedBy: string | null;
  lines: number;
};

export type CropPlan = {
  campaign: number;
  draft: CropLine[];
  versions: CropPlanVersionSummary[];
  changed: boolean;
  previous: Record<string, string[]>;
  checks: CropCheck[];
  cropNames: string[];
};

export type CropPlanVersion = {
  id: string;
  campaign: number;
  version: number;
  approvedAt: string;
  approvedBy: string | null;
  lines: CropLine[];
};

/** What to check in a crop plan, in Italian. */
export function describeCropCheck(c: CropCheck): string {
  switch (c.kind) {
    case 'AREA_OVER_PLOT':
      return `${c.label}: colture nello stesso periodo per ${hectares(c.area)}, più dell'appezzamento (${hectares(c.plotArea)})`;
    case 'PLOT_WITHOUT_PARCELS':
      return `${c.label}: nessuna particella collegata oggi, la superficie non si può controllare`;
    case 'HARVEST_OUTSIDE_CAMPAIGN':
      return `${c.label}: raccolta il ${italianDate(c.harvestDate)}, fuori dall'anno della campagna`;
  }
}

/** «Semina 15/03/2027», «Trapianto», «15/03/2027» or «—». */
export function cropStartText(l: Pick<CropLine, 'start' | 'startDate'>): string {
  const kind = l.start ? CROP_START_LABELS[l.start] : '';
  const day = l.startDate ? italianDate(l.startDate) : '';
  return [kind, day].filter(Boolean).join(' ') || '—';
}

// --- Fase 3D: field book and land ---------------------------------------------------------------

/** An entry of the field book without a plot, with the plot of the same name if there is one. */
export type MatchProposal = {
  recordId: string;
  title: string;
  kind: string;
  date: string | null;
  plotText: string;
  proposed: { id: string; name: string } | null;
};

/** The areas of a campaign. */
export type AreaSummary = {
  campaign: number;
  source: { kind: 'version'; version: number } | { kind: 'draft' } | null;
  crops: Array<{ crop: string; area: number; plots: string[] }>;
  totals: { held: number; plots: number; planned: number };
  heldWithoutArea: string[];
};

/** Where the crops of the summary come from, in Italian. */
export function summarySource(s: AreaSummary['source']): string {
  if (!s) return 'Nessun piano per questa campagna.';
  return s.kind === 'version'
    ? `Dalla versione ${s.version} approvata.`
    : 'Dalla bozza: nessuna versione approvata.';
}
