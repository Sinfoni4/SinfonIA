/** Fase 2A: the archive of the company's documents, as the API returns it. */

export type DocumentVerification = 'TO_REVIEW' | 'VERIFIED' | 'REJECTED';
export type DocumentVisibility = 'ORGANIZATION' | 'ADMINS';
export type OcrStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

/** Fase 5F-1: what the metadata of a photo tell; the coordinates are never sent here. */
export type PhotoFlag =
  'NO_METADATA' | 'NO_POSITION' | 'EDITED' | 'TAKEN_AFTER_UPLOAD' | 'FAR_FROM_PLOT';

export type DocumentPhoto = {
  flags: PhotoFlag[];
  takenAt: string | null;
  hasPosition: boolean;
  accuracy: number | null;
  device: string | null;
  software: string | null;
  nearestPlot: { name: string; distance: number } | null;
};

export type DocumentFile = {
  version: number;
  fileName: string;
  mimeType: string;
  fileSize: number;
  ocrStatus: OcrStatus;
  confidence: number | null;
  createdAt: string;
  photo: DocumentPhoto | null;
};

export type ArchiveDocument = {
  id: string;
  title: string;
  category: string;
  categoryLabel: string;
  documentDate: string | null;
  expiresOn: string | null;
  daysLeft: number | null;
  source: string;
  uploadedBy: { id: string; label: string } | null;
  mine: boolean;
  verification: DocumentVerification;
  verifiedAt: string | null;
  rejectionReason: string | null;
  visibility: DocumentVisibility;
  retainUntil: string | null;
  practice: { id: string; name: string } | null;
  notes: string | null;
  archived: { at: string; reason: string | null } | null;
  file: DocumentFile | null;
  /** Upload by email or link: still in «Da smistare» (older APIs: absent). */
  toSort?: boolean;
  /** Upload links: the link it came through and the target proposed (older APIs: absent). */
  link?: {
    label: string;
    proposal:
      | { kind: 'practice'; practiceId: string; title: string }
      | { kind: 'record'; feature: string; recordId: string; title: string }
      | null;
  } | null;
  createdAt: string;
  updatedAt: string;
};

/** Upload by email: whether it is on, the address, and the emails waiting for an organization. */
export type EmailIntakeInfo = {
  enabled: boolean;
  address: string | null;
  pending: Array<{
    id: string;
    subject: string | null;
    receivedAt: string;
    files: Array<{ name: string; size: number }>;
    expiresOn: string;
  }>;
};

export type SortTarget =
  | { kind: 'practice'; practiceId: string }
  | { kind: 'record'; feature: string; recordId: string }
  | { kind: 'archive' };

export type FieldValue = string | number | null;

export type ArchiveDocumentDetail = ArchiveDocument & {
  versions: DocumentFile[];
  read: {
    documentType: string | null;
    fields: Record<string, FieldValue>;
    reviewRequired: boolean;
    warnings: string[];
  } | null;
  validated: { documentType: string; fields: Record<string, FieldValue>; at: string } | null;
  delegation?: { grantorName: string; operations: string[]; validUntil: string };
};

export type DocumentCategory = { id: string; label: string };

export type ArchivePage = {
  items: ArchiveDocument[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  categories: DocumentCategory[];
  can: {
    upload: boolean;
    manage: boolean;
    validate: boolean;
    confidential: boolean;
    /** A4-2: the list as a file; older APIs: not said. */
    export?: boolean;
  };
  delegation?: { grantorName: string; operations: string[]; validUntil: string };
};

export type OverviewItem = {
  source: 'archive' | 'practice' | 'register';
  id: string;
  title: string;
  fileName: string | null;
  mimeType: string | null;
  place: string;
  createdAt: string;
  link: {
    documentId?: string;
    practiceId?: string;
    attachmentId?: string;
    feature?: string;
    recordId?: string;
  };
};

export type OverviewPage = {
  items: OverviewItem[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  truncated: boolean;
};

export type ArchiveFilter = {
  state: 'active' | 'archived' | 'all';
  category: string;
  verification: '' | DocumentVerification;
  search: string;
  expiring: boolean;
};

/** The documents within this many days of their expiry, with «In scadenza». */
export const EXPIRING_DAYS = 60;

export const VERIFICATION_LABELS: Record<DocumentVerification, string> = {
  TO_REVIEW: 'da verificare',
  VERIFIED: 'verificato',
  REJECTED: 'rifiutato',
};

export const SOURCE_LABELS: Record<string, string> = {
  dashboard: 'dashboard',
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  delegate: 'delega',
  email: 'email',
  link: 'link esterno',
};

export const PHOTO_FLAG_LABELS: Record<PhotoFlag, string> = {
  NO_METADATA: 'foto senza metadati',
  NO_POSITION: 'foto senza posizione',
  EDITED: 'modificata con un programma',
  TAKEN_AFTER_UPLOAD: 'data di scatto dopo il caricamento',
  FAR_FROM_PLOT: 'lontana dall’appezzamento',
};

/** «1,2 km» or «70 m». */
export function distanceLabel(metres: number): string {
  return metres >= 1000
    ? `${(metres / 1000).toLocaleString('it-IT', { maximumFractionDigits: 1 })} km`
    : `${metres} m`;
}

/** Date and time in Italy, «03/12/2026 10:15». */
export function takenLabel(iso: string): string {
  return new Date(iso).toLocaleString('it-IT', {
    timeZone: 'Europe/Rome',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const OCR_LABELS: Record<OcrStatus, string> = {
  PENDING: 'lettura in corso',
  PROCESSING: 'lettura in corso',
  COMPLETED: 'letto',
  FAILED: 'non letto',
};

/** The field names of the data read, in Italian; unknown ones show their key. */
export const FIELD_LABELS: Record<string, string> = {
  title: 'Titolo',
  category: 'Categoria',
  issuer: 'Ente emittente',
  holderName: 'Intestatario',
  certificateNumber: 'Numero',
  issueDate: 'Data di rilascio',
  expiryDate: 'Scadenza',
  supplierName: 'Fornitore',
  supplierVat: 'Partita IVA fornitore',
  documentNumber: 'Numero documento',
  documentDate: 'Data documento',
  taxableAmount: 'Imponibile',
  vatRate: 'Aliquota IVA',
  vatAmount: 'IVA',
  totalAmount: 'Totale',
  recipientName: 'Destinatario',
  destinationAddress: 'Indirizzo di destinazione',
  carrierName: 'Vettore',
  merchantName: 'Esercente',
  merchantVat: 'Partita IVA esercente',
};

/** The base path of the archive: one's own, or the one of a delegation. */
export function archivePath(grantId?: string): string {
  return grantId ? `/grants/${encodeURIComponent(grantId)}/documents` : '/documents';
}

/** The query of a list (or of its CSV), from the filters chosen. */
export function archiveQuery(filter: ArchiveFilter, page?: number): string {
  const params = new URLSearchParams();
  if (filter.state !== 'active') params.set('state', filter.state);
  if (filter.category) params.set('category', filter.category);
  if (filter.verification) params.set('verification', filter.verification);
  if (filter.search.trim()) params.set('search', filter.search.trim());
  if (filter.expiring) params.set('expiringWithinDays', String(EXPIRING_DAYS));
  if (page && page > 1) params.set('page', String(page));
  const text = params.toString();
  return text ? `?${text}` : '';
}

/**
 * The values of the data to confirm, from what the person typed: numbers stay numbers where the
 * reader found a number, an empty field is no value.
 */
export function confirmedFields(
  read: Record<string, FieldValue>,
  typed: Record<string, string>,
): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  for (const key of Object.keys(read)) {
    const text = (typed[key] ?? (read[key] === null ? '' : String(read[key]))).trim();
    if (!text) out[key] = null;
    else if (typeof read[key] === 'number') {
      const n = Number(text.replace(',', '.'));
      out[key] = Number.isFinite(n) ? n : text;
    } else out[key] = text;
  }
  return out;
}

/** «scade tra 12 giorni», «scaduto da 3 giorni», «scade oggi». */
export function expiryText(daysLeft: number | null): string | null {
  if (daysLeft === null) return null;
  if (daysLeft === 0) return 'scade oggi';
  if (daysLeft < 0) return `scaduto da ${-daysLeft} ${-daysLeft === 1 ? 'giorno' : 'giorni'}`;
  return `scade tra ${daysLeft} ${daysLeft === 1 ? 'giorno' : 'giorni'}`;
}
