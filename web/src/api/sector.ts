/**
 * Registers of the functions of a sector (Quaderno di campagna, Abilitazioni e patentini, ...).
 * The server declares the kinds of entry and their fields; the dashboard and the Mini App build
 * their forms from that, and reach the register on paths of their own (`/sector`,
 * `/miniapp/sector`), because the function is turned on apart for each. SinfonIA Mobile has the same
 * file (mobile/src/api/sector.ts), kept equal by tests/mobile-m10d.rules.test.ts.
 */

export type SectorField = {
  key: string;
  label: string;
  type: 'text' | 'number' | 'date' | 'choice';
  required?: boolean;
  maxLength?: number;
  min?: number;
  max?: number;
  /** number: the most decimal places accepted. */
  decimals?: number;
  options?: ReadonlyArray<{ value: string; label: string }>;
};

export type SectorRecordKind = {
  kind: string;
  label: string;
  fields: readonly SectorField[];
  titleFields: readonly string[];
  dateField?: string;
  dueField?: string;
  /** Label of the optional person of the organization to remind of the expiry. */
  notify?: string;
  /** Fase 3D: the entry may name a plot of the company, chosen from a list. */
  plotLink?: boolean;
  /** Fase 4A-1: the entry may name a product of the catalog of these kinds. */
  productLink?: readonly string[];
  /** Fase 4A-2: the entry may name an operator and a piece of equipment of the company. */
  registryLink?: boolean;
  /** Fase 4B: the entries are reviewed (bozza, in revisione, approvata). */
  review?: boolean;
  /** Fase 4D: the date of an entry cannot be after today. */
  pastOnly?: boolean;
};

/** Today in Rome, YYYY-MM-DD. */
export const todayInRome = () =>
  new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });

/** Fase 4D: the latest day the date of an entry may have, for the date input. */
export function maxDateOf(kind: SectorRecordKind, key: string): string | undefined {
  return kind.pastOnly && key === kind.dateField ? todayInRome() : undefined;
}

/** Fase 4A-2: the form values holding the operator and the equipment of the company. */
export const OPERATOR_KEY = 'operatorId';
export const EQUIPMENT_KEY = 'equipmentId';
const REGISTRY_FIELDS: Record<string, { key: string; other: string }> = {
  operator: { key: OPERATOR_KEY, other: 'Altro operatore (scrivilo)' },
  equipment: { key: EQUIPMENT_KEY, other: 'Altra attrezzatura (scrivila)' },
};

/**
 * Fase 4A-2: «Operatore» and «Attrezzatura» from those of the company, with «Altro» to write them
 * by hand; null when the field is written as usual.
 */
export function registryChoice(
  kind: SectorRecordKind,
  fieldKey: string,
  lists: {
    operators?: readonly { id: string; name: string }[];
    equipment?: readonly { id: string; name: string }[];
  },
  values: Record<string, string>,
): LinkedChoice | null {
  const def = REGISTRY_FIELDS[fieldKey];
  if (!kind.registryLink || !def) return null;
  const items = (fieldKey === 'operator' ? lists.operators : lists.equipment) ?? [];
  if (items.length === 0) return null;
  const value = values[def.key] ?? (values[fieldKey] ? OTHER_CHOICE : '');
  return {
    options: [
      ...items.map((i) => ({ value: i.id, label: i.name })),
      { value: OTHER_CHOICE, label: def.other },
    ],
    value,
    other: value === OTHER_CHOICE,
    choose: (next) => ({
      ...values,
      [def.key]: next,
      [fieldKey]: items.find((i) => i.id === next)?.name ?? '',
    }),
  };
}

/** Fase 4A-1: the form value holding the product of the catalog (beside the declared fields). */
export const PRODUCT_KEY = 'productId';

/** A product to choose in an entry. */
export type ProductChoice = {
  id: string;
  name: string;
  registrationNumber: string | null;
  kind: string;
  verified: boolean;
  own: boolean;
  /** SPE F6b: «autorizzazione scaduta il …», today. */
  problem?: string | null;
};

/** How a product is shown in the list: «Rame 35 (reg. 12345)», «… · non verificato». */
export function productChoiceLabel(c: ProductChoice): string {
  return `${c.name}${c.registrationNumber ? ` (reg. ${c.registrationNumber})` : ''}${
    c.verified ? '' : ' · non verificato'
  }${c.problem ? ` · ${c.problem}` : ''}`;
}

/**
 * The form values after writing in «Prodotto»: a product of the list when the text is one of
 * them (its name is kept), otherwise text written by hand (no product of the catalog).
 */
export function writeProduct(
  values: Record<string, string>,
  text: string,
  choices: readonly ProductChoice[],
): Record<string, string> {
  const chosen = choices.find((c) => productChoiceLabel(c) === text);
  return chosen
    ? { ...values, product: chosen.name, [PRODUCT_KEY]: chosen.id }
    : { ...values, product: text, [PRODUCT_KEY]: '' };
}

/** Where to look for products, for the channel of the register. */
export function productChoicesPath(channel: SectorChannel, q: string, kinds: readonly string[]) {
  const root =
    typeof channel === 'object'
      ? `/grants/${encodeURIComponent(channel.grantId)}/products`
      : '/products';
  return `${root}/choices?q=${encodeURIComponent(q)}&kinds=${kinds.join(',')}`;
}

/** Fase 3D: a plot an entry may name, with the crops of the plan per campaign (year). */
export type SectorPlot = {
  id: string;
  name: string;
  area: number;
  crops: Record<string, string[]>;
};

/** The form value holding the plot of the company (beside the declared fields). */
export const PLOT_KEY = 'plotId';
/** The choice «write it by hand» in the lists of plots and crops. */
export const OTHER_CHOICE = '__other__';
const CROP_OTHER = '__cropOther';

/** A field of a kind that links a plot, shown as a list to choose from. */
export type LinkedChoice = {
  options: Array<{ value: string; label: string }>;
  value: string;
  /** Written by hand: the field's own input is shown too. */
  other: boolean;
  /** The form values after choosing `value`. */
  choose: (value: string) => Record<string, string>;
};

/**
 * Fase 3D: «Appezzamento» from the plots of the company and «Coltura» from the crops of the plan
 * on that plot in the year of the entry, with «Altro» to write them by hand; null when the field
 * is written as usual (no plots, no crops in the plan, another field).
 */
export function linkedChoice(
  kind: SectorRecordKind,
  fieldKey: string,
  plots: readonly SectorPlot[],
  values: Record<string, string>,
): LinkedChoice | null {
  if (!kind.plotLink || plots.length === 0) return null;
  if (fieldKey === 'plot') {
    const value = values[PLOT_KEY] ?? '';
    return {
      options: [
        ...plots.map((p) => ({ value: p.id, label: p.name })),
        { value: OTHER_CHOICE, label: 'Altro appezzamento (scrivilo)' },
      ],
      value,
      other: value === OTHER_CHOICE,
      choose: (next) => ({
        ...values,
        [PLOT_KEY]: next,
        plot: plots.find((p) => p.id === next)?.name ?? '',
      }),
    };
  }
  if (fieldKey === 'crop') {
    const plot = plots.find((p) => p.id === values[PLOT_KEY]);
    const year = (kind.dateField ? (values[kind.dateField] ?? '') : '').slice(0, 4);
    const crops = plot?.crops[year] ?? [];
    if (crops.length === 0) return null;
    const crop = values.crop ?? '';
    const other = values[CROP_OTHER] === '1' || (crop !== '' && !crops.includes(crop));
    return {
      options: [
        ...crops.map((c) => ({ value: c, label: c })),
        { value: OTHER_CHOICE, label: 'Altra coltura (scrivila)' },
      ],
      value: other ? OTHER_CHOICE : crop,
      other,
      choose: (next) =>
        next === OTHER_CHOICE
          ? { ...values, [CROP_OTHER]: '1', crop: '' }
          : { ...values, [CROP_OTHER]: '', crop: next },
    };
  }
  return null;
}

/** A person of the organization: email, or a chat-only account. */
export type SectorPerson = { id: string; label: string };

/** The form value holding the person to remind (beside the declared fields). */
export const NOTIFY_KEY = 'notify';

export type SectorRecord = {
  id: string;
  feature: string;
  kind: string;
  kindLabel: string;
  title: string;
  data: Record<string, unknown>;
  occurredOn: string | null;
  dueDate: string | null;
  daysLeft: number | null;
  author: { id: string; email: string } | null;
  notify: SectorPerson | null;
  mine: boolean;
  attachments: SectorAttachment[];
  /** The current version: 1 when written, +1 at every correction or voiding (older APIs: none). */
  version?: number;
  /** When, why and by whom it was voided; null for an entry in force (older APIs: none). */
  voided?: { at: string; reason: string; by: string | null } | null;
  /** Fase 4B: the review of the entry (reviewed registers only); older APIs: none. */
  review?: SectorReview | null;
  createdAt: string;
  updatedAt: string;
};

/** Fase 4B: the states of the review of an entry of the field book. */
export type ReviewState = 'DRAFT' | 'INCOMPLETE' | 'IN_REVIEW' | 'APPROVED' | 'CORRECTED';

export const REVIEW_STATE_LABELS: Record<ReviewState, string> = {
  DRAFT: 'Bozza',
  INCOMPLETE: 'Incompleta',
  IN_REVIEW: 'In revisione',
  APPROVED: 'Approvata',
  CORRECTED: 'Rettificata, in revisione',
};

export type SectorReview = {
  state: ReviewState;
  reasons: string[];
  by: string | null;
  at: string | null;
  note: string | null;
};

/** Whether a reviewer can approve the entry now. */
export function reviewable(r: SectorRecord): boolean {
  return !r.voided && (r.review?.state === 'IN_REVIEW' || r.review?.state === 'CORRECTED');
}

/** A closure of a reviewed register. */
export type RegisterClosure = {
  id: string;
  closedUntil: string;
  note: string | null;
  closedAt: string;
  closedBy: string | null;
  reopenedAt: string | null;
  reopenReason: string | null;
};

/** A recorded export of a reviewed register. */
export type RegisterExportRow = {
  id: string;
  format: string;
  fileName: string;
  sha256: string;
  rows: number;
  createdAt: string;
  by: string | null;
};

export type ExportCheck = {
  sha256: string;
  match: { fileName: string; createdAt: string; rows: number } | null;
};

/** Where an entry is approved, sent back or sent to review (POST). */
export function sectorReviewPath(
  channel: SectorChannel,
  feature: string,
  id: string,
  step: 'approve' | 'send-back' | 'submit',
): string {
  return `${sectorPath(channel, feature, id)}/${step}`;
}

/** The closures and the recorded exports of a register (dashboard only). */
export function registerPath(feature: string, what: 'closures' | 'exports'): string {
  return `/sector/${encodeURIComponent(feature)}/${what}`;
}

/** One version of an entry, as kept in its history. */
export type SectorRecordVersion = {
  version: number;
  action: 'CREATED' | 'CORRECTED' | 'VOIDED' | 'APPROVED' | 'RETURNED';
  title: string;
  data: Record<string, unknown>;
  occurredOn: string | null;
  dueDate: string | null;
  reason: string | null;
  channel: string | null;
  author: string | null;
  changedAt: string;
};

export const VERSION_ACTIONS: Record<SectorRecordVersion['action'], string> = {
  CREATED: 'Inserita',
  CORRECTED: 'Rettificata',
  VOIDED: 'Annullata',
  APPROVED: 'Approvata',
  RETURNED: 'Rimandata indietro',
};

/** The shortest reason the server accepts for a correction or a voiding. */
export const REASON_MIN = 3;

/** What is wrong with a reason before sending it, or null. */
export function reasonProblem(
  reason: string,
  what: 'rettifica' | 'annullamento' | 'rinvio',
): string | null {
  const of = {
    rettifica: 'della rettifica',
    annullamento: 'dell’annullamento',
    rinvio: 'del rinvio',
  };
  return reason.trim().length >= REASON_MIN
    ? null
    : `Scrivi il motivo ${of[what]} (almeno ${REASON_MIN} caratteri).`;
}

/** The fields a version changed from the one before, as people read them. */
export function versionChanges(
  kind: SectorRecordKind | undefined,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Array<{ label: string; before: string; after: string }> {
  if (!kind) return [];
  return kind.fields
    .map((f) => ({
      label: f.label,
      before: fieldValueLabel(f, before[f.key]),
      after: fieldValueLabel(f, after[f.key]),
    }))
    .filter((c) => c.before !== c.after);
}

export type SectorAttachment = {
  id: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  createdAt: string;
};

export type SectorRegisterPage = {
  feature: { id: string; label: string; description: string };
  kinds: readonly SectorRecordKind[];
  canManage: boolean;
  /** A4-2: whether the register may be downloaded; older APIs: not said. */
  canExport?: boolean;
  /** Whether entries may be voided (through a delegation: with its DELETE); older APIs: none. */
  canVoid?: boolean;
  /** Who may be named as the person to remind (all people for staff, oneself for a member). */
  people: SectorPerson[];
  /** Fase 3D: the plots an entry may name; empty without «Terreni». Older APIs: none. */
  plots?: SectorPlot[];
  /** Fase 4A-2: the operators and the equipment an entry may name. Older APIs: none. */
  operators?: Array<{ id: string; name: string }>;
  equipment?: Array<{ id: string; name: string }>;
  /**
   * Fase 4B: for a reviewed register, whether the caller reviews, may reopen a closed period, and
   * the day up to which it is closed; null (or none, older APIs) for the other registers.
   */
  review?: { canReview: boolean; canReopen: boolean; closedUntil: string | null } | null;
  /** Through a delegation: whose register it is and what the delegation allows. */
  delegation?: { grantorName: string; operations: string[]; validUntil: string };
  items: SectorRecord[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

/**
 * Where a register is reached: the dashboard, the Mini App, SinfonIA Mobile, or a delegation
 * received (MF8).
 */
export type SectorChannel = 'dashboard' | 'miniapp' | 'mobile' | { grantId: string };

/** Entries in force, voided ones, or both. */
export type SectorRecordState = 'active' | 'voided' | 'all';

export type SectorFilters = {
  kind?: string;
  state?: SectorRecordState | '';
  search?: string;
  from?: string;
  to?: string;
  expiringWithinDays?: number;
  review?: ReviewState | '';
  page?: number;
  limit?: number;
};

/** The base path of a register for the channel. */
export function sectorPath(channel: SectorChannel, feature: string, id?: string): string {
  const root =
    typeof channel === 'object'
      ? `/grants/${encodeURIComponent(channel.grantId)}/sector`
      : channel === 'dashboard'
        ? '/sector'
        : `/${channel}/sector`;
  const base = `${root}/${encodeURIComponent(feature)}/records`;
  return id ? `${base}/${encodeURIComponent(id)}` : base;
}

export function sectorRecordsQuery(
  channel: SectorChannel,
  feature: string,
  filters: SectorFilters,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '' && value !== null) params.set(key, String(value));
  }
  const query = params.toString();
  return `${sectorPath(channel, feature)}${query ? `?${query}` : ''}`;
}

/** Where an entry is voided (POST, with the reason). */
export function sectorVoidPath(channel: SectorChannel, feature: string, id: string): string {
  return `${sectorPath(channel, feature, id)}/void`;
}

/** The history of an entry. */
export function sectorVersionsPath(channel: SectorChannel, feature: string, id: string): string {
  return `${sectorPath(channel, feature, id)}/versions`;
}

/** A stored scalar as text (the server stores only strings and numbers). */
function asText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/** The values of a form (all strings) as the data the server expects: numbers, no empty fields. */
export function formToData(
  kind: SectorRecordKind,
  values: Record<string, string>,
): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const field of kind.fields) {
    const raw = (values[field.key] ?? '').trim();
    if (raw === '') continue;
    data[field.key] = field.type === 'number' ? Number(raw.replace(',', '.')) : raw;
  }
  // No person sent clears it on the server.
  if (kind.notify && values[NOTIFY_KEY]) data[NOTIFY_KEY] = values[NOTIFY_KEY];
  // A plot of the company, not one written by hand.
  const plot = values[PLOT_KEY];
  if (kind.plotLink && plot && plot !== OTHER_CHOICE) data[PLOT_KEY] = plot;
  // A product of the catalog, not one written by hand.
  if (kind.productLink && values[PRODUCT_KEY]) data[PRODUCT_KEY] = values[PRODUCT_KEY];
  // An operator or a piece of equipment of the company, not written by hand.
  for (const key of [OPERATOR_KEY, EQUIPMENT_KEY]) {
    const id = values[key];
    if (kind.registryLink && id && id !== OTHER_CHOICE) data[key] = id;
  }
  return data;
}

/** The data of an entry as form values. */
export function dataToForm(
  kind: SectorRecordKind,
  data: Record<string, unknown>,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of kind.fields) {
    const value = data[field.key];
    values[field.key] = asText(value);
  }
  if (kind.notify) values[NOTIFY_KEY] = asText(data[NOTIFY_KEY]);
  if (kind.productLink) {
    values[PRODUCT_KEY] = typeof data[PRODUCT_KEY] === 'string' ? data[PRODUCT_KEY] : '';
  }
  if (kind.registryLink) {
    for (const [key, field] of [
      [OPERATOR_KEY, 'operator'],
      [EQUIPMENT_KEY, 'equipment'],
    ] as const) {
      values[key] = typeof data[key] === 'string' ? data[key] : data[field] ? OTHER_CHOICE : '';
    }
  }
  if (kind.plotLink) {
    values[PLOT_KEY] =
      typeof data[PLOT_KEY] === 'string' ? data[PLOT_KEY] : data.plot ? OTHER_CHOICE : '';
  }
  return values;
}

/** A value of an entry for people: choices by their label, dates as dd/mm/yyyy. */
export function fieldValueLabel(field: SectorField, value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (field.type === 'choice') {
    return field.options?.find((o) => o.value === value)?.label ?? asText(value);
  }
  if (field.type === 'date' && typeof value === 'string') {
    return value.slice(0, 10).split('-').reverse().join('/');
  }
  if (field.type === 'number' && typeof value === 'number') {
    return value.toLocaleString('it-IT');
  }
  return asText(value);
}

/** The first missing required field of a form, to say before sending. */
export function missingRequired(
  kind: SectorRecordKind,
  values: Record<string, string>,
): SectorField | undefined {
  return kind.fields.find((f) => f.required && !(values[f.key] ?? '').trim());
}

export type SectorExportFormat = 'csv' | 'xlsx' | 'pdf';

/** The register as a file, with the filters of the page (not its page and size). */
export function sectorExportPath(
  channel: SectorChannel,
  feature: string,
  format: SectorExportFormat,
  filters: SectorFilters,
): string {
  const query = sectorRecordsQuery(channel, feature, {
    ...filters,
    page: undefined,
    limit: undefined,
  }).split('?')[1];
  return `${sectorPath(channel, feature)}/export?format=${format}${query ? `&${query}` : ''}`;
}

/** The address of a file of an entry. */
export function sectorFilePath(
  channel: SectorChannel,
  feature: string,
  recordId: string,
  attachmentId?: string,
): string {
  const base = `${sectorPath(channel, feature, recordId)}/attachments`;
  return attachmentId ? `${base}/${encodeURIComponent(attachmentId)}` : base;
}

/** Saves a downloaded file on the device, never opening it in the page. */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

/** A file size for people: «820 kB», «2,4 MB». */
export function fileSizeLabel(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} kB`;
  return `${(bytes / 1024 / 1024).toLocaleString('it-IT', { maximumFractionDigits: 1 })} MB`;
}
