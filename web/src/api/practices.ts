/** Practices and their attachments, as the API returns them (src/core/practice). */

export type PracticeState =
  'DRAFT' | 'CREATED' | 'VALIDATED' | 'SUBMITTED' | 'FAILED' | 'COMPLETED' | 'CANCELLED';
export type PracticeKind =
  'generic' | 'music' | 'artist' | 'agri' | 'artisan' | 'agri_cap' | 'agri_grant' | 'agri_cert';

/** Fase 2B: how urgent a practice is. */
export type PracticePriority = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';

export type Practice = {
  id: string;
  userId: string;
  status: PracticeState;
  name: string;
  kind: PracticeKind;
  typeLabel: string;
  summary: string;
  createdAt: string;
  updatedAt: string;
  /** A4: the administrator or operator who follows the practice, if anyone. */
  assignedTo: string | null;
  /** AGX-03: the person the practice was opened for; null = its creator. */
  holderUserId?: string | null;
  /** A05: the step of the module inside the common state, if any. */
  subState?: string | null;
  /** A04: the values of the fields of the module (missing on an older backend). */
  fields?: Record<string, unknown>;
  /** Fase 2B (missing on an older backend): priority, cancellation, waiting for the company. */
  priority?: PracticePriority;
  cancelledAt?: string | null;
  cancelReason?: string | null;
  waitingOnCompany?: boolean;
};

export type PracticeDetail = Practice & {
  allowedTransitions: PracticeState[];
  /** Fase 2B: what else the caller may do on it (missing on an older backend). */
  actions?: { cancel: boolean; prioritize: boolean; comment: boolean; note: boolean };
};

/** Fase 2B: a comment, or an internal note, on a practice. */
export type PracticeComment = {
  id: string;
  /** Null once withdrawn. */
  body: string | null;
  internal: boolean;
  author: { id: string; label: string } | null;
  delegated: boolean;
  mine: boolean;
  createdAt: string;
  withdrawnAt: string | null;
};

export type PracticePage = {
  items: Practice[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
};

export type OcrStatus = 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

export type Attachment = {
  id: string;
  practiceId: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  ocrStatus: OcrStatus;
  ocrResult: Record<string, unknown> | null;
  /** A1: the data confirmed or corrected by a person; the official ones when present. */
  validatedData: ValidatedData | null;
  validatedAt: string | null;
  /** AGX-05: the expected document this file is, and its rejection (missing on older APIs). */
  expectedKey?: string | null;
  rejectedAt?: string | null;
  rejectionReason?: string | null;
  createdAt: string;
};

/** AGX-05: the state of an expected document, computed by the backend. */
export type ChecklistState = 'missing' | 'to_verify' | 'valid' | 'rejected';

export type DocumentChecklist = {
  items: Array<{
    key: string;
    label: string;
    required: boolean;
    state: ChecklistState;
    attachment: { id: string; fileName: string } | null;
    rejectionReason: string | null;
  }>;
  complete: boolean;
  counts: Record<ChecklistState, number>;
};

/** AGX-06: a request for a document on a practice, answered with a file. */
export type DocumentRequest = {
  id: string;
  practiceId: string;
  expectedKey: string | null;
  expectedLabel: string | null;
  message: string;
  dueDate: string | null;
  status: 'OPEN' | 'FULFILLED' | 'CANCELLED';
  createdAt: string;
  fulfilledAt: string | null;
  fulfilledAttachmentId: string | null;
  cancelledAt: string | null;
};

/** A document the practice's type expects (from the module). */
export type ExpectedDocument = { key: string; label: string; required: boolean };

export type ValidatedData = {
  documentType: string;
  fields: Record<string, string | number | null>;
};

export type PracticeFilters = {
  page: number;
  search: string;
  status: PracticeState | '';
  /** Fase 2B: one priority, and only those waiting for the company (both optional). */
  priority?: PracticePriority | '';
  waiting?: boolean;
  /** Only the caller's practices (for those who see the whole organization). */
  mine: boolean;
  /** Rows per page; `PAGE_SIZE` when absent. */
  limit?: number;
};

export const PAGE_SIZE = 20;

export function practicesQuery(filters: PracticeFilters, userId: string): string {
  const params = new URLSearchParams({
    page: String(filters.page),
    limit: String(filters.limit ?? PAGE_SIZE),
    sortBy: 'updatedAt',
    sortOrder: 'desc',
  });
  if (filters.search.trim()) params.set('search', filters.search.trim());
  if (filters.status) params.set('status', filters.status);
  if (filters.priority) params.set('priority', filters.priority);
  if (filters.waiting) params.set('waiting', 'true');
  if (filters.mine) params.set('userId', userId);
  return `/practices?${params.toString()}`;
}

/** A4: who can follow a practice. */
export type Assignee = { userId: string; email: string | null; role: 'ADMIN' | 'OPERATOR' };

/** AGX-03: a person a practice can be opened for (an active member of the organization). */
export type HolderCandidate = {
  userId: string;
  email: string | null;
  role: 'ADMIN' | 'OPERATOR' | 'MEMBER';
};

export function holderLabel(c: Pick<HolderCandidate, 'email' | 'role'>): string {
  if (c.email) return c.email;
  return c.role === 'MEMBER'
    ? 'membro (solo chat)'
    : c.role === 'ADMIN'
      ? 'amministratore (solo chat)'
      : 'operatore (solo chat)';
}

/** Whether the practice is the person's: created by them or opened for them (AGX-03). */
export function isMine(p: Pick<Practice, 'userId' | 'holderUserId'>, userId: string): boolean {
  return p.userId === userId || p.holderUserId === userId;
}

/** Who the board shows: everything, the caller's practices, or those followed by nobody. */
export type BoardFilter = 'all' | 'me' | 'none';

/** The columns of the board, in the order of the lifecycle. */
export const BOARD_STATES: PracticeState[] = [
  'DRAFT',
  'CREATED',
  'VALIDATED',
  'SUBMITTED',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
];

/**
 * Mirror of src/core/workflow/state-machine.ts: the board offers only valid moves. A cancellation
 * is not a move: it asks for a reason, in the page of the practice.
 */
export const NEXT_STATES: Record<PracticeState, PracticeState[]> = {
  DRAFT: ['CREATED'],
  CREATED: ['VALIDATED', 'SUBMITTED'],
  VALIDATED: ['SUBMITTED', 'COMPLETED'],
  SUBMITTED: ['COMPLETED', 'FAILED'],
  FAILED: [],
  COMPLETED: [],
  CANCELLED: [],
};

/** Fase 2B: no transition leaves these states. */
export function isClosed(state: PracticeState): boolean {
  return state === 'COMPLETED' || state === 'FAILED' || state === 'CANCELLED';
}

export const BOARD_COLUMN_SIZE = 50;

export function boardQuery(state: PracticeState, filter: BoardFilter): string {
  const params = new URLSearchParams({
    status: state,
    limit: String(BOARD_COLUMN_SIZE),
    sortBy: 'updatedAt',
    sortOrder: 'desc',
  });
  if (filter !== 'all') params.set('assignedTo', filter);
  return `/practices?${params.toString()}`;
}

export function assigneeLabel(a: Pick<Assignee, 'email' | 'role'>): string {
  return a.email ?? (a.role === 'ADMIN' ? 'amministratore (solo chat)' : 'operatore (solo chat)');
}

/** Fase 2B: the states in the words of the specification (§2.5). */
export const STATE_LABELS: Record<PracticeState, string> = {
  DRAFT: 'Bozza',
  CREATED: 'Aperta',
  VALIDATED: 'In verifica (validata)',
  SUBMITTED: 'In verifica (inviata)',
  FAILED: 'Esito negativo',
  COMPLETED: 'Completata',
  CANCELLED: 'Annullata',
};

/** Fase 2B: shown beside the state while an open request waits for documents. */
export const WAITING_LABEL = "In attesa dell'azienda";

export const PRIORITY_LABELS: Record<PracticePriority, string> = {
  LOW: 'Bassa',
  NORMAL: 'Normale',
  HIGH: 'Alta',
  URGENT: 'Urgente',
};

export const PRIORITIES: PracticePriority[] = ['URGENT', 'HIGH', 'NORMAL', 'LOW'];

/** The button that moves a practice to a state. */
export const TRANSITION_LABELS: Record<PracticeState, string> = {
  DRAFT: 'Riporta a bozza',
  CANCELLED: 'Annulla',
  CREATED: 'Apri la pratica',
  VALIDATED: 'Valida',
  SUBMITTED: 'Segna come inviata',
  FAILED: 'Segna come non riuscita',
  COMPLETED: 'Completa',
};

export const KIND_LABELS: Record<PracticeKind, string> = {
  generic: 'Generica',
  music: 'Musicale',
  artist: 'Artista',
  agri: 'Agricola',
  artisan: 'Artigiana',
  agri_cap: 'Domanda PAC',
  agri_grant: 'Bando e contributo',
  agri_cert: 'Certificazione (BIO, SQNPI)',
};

export const OCR_LABELS: Record<OcrStatus, string> = {
  PENDING: 'In attesa di lettura',
  PROCESSING: 'Lettura in corso',
  COMPLETED: 'Letto',
  FAILED: 'Lettura non riuscita',
};

export const DOCUMENT_TYPE_LABELS: Record<string, string> = {
  invoice: 'Fattura',
  delivery_note: 'Documento di trasporto',
  receipt: 'Ricevuta',
  certificate: 'Certificato',
  generic: 'Documento',
};

export const FIELD_LABELS: Record<string, string> = {
  supplierName: 'Fornitore',
  supplierVat: 'P. IVA fornitore',
  merchantName: 'Esercente',
  merchantVat: 'P. IVA esercente',
  documentNumber: 'Numero',
  documentDate: 'Data',
  recipientName: 'Destinatario',
  destinationAddress: 'Indirizzo di destinazione',
  carrierName: 'Vettore',
  taxableAmount: 'Imponibile',
  vatRate: 'Aliquota IVA (%)',
  vatAmount: 'IVA',
  totalAmount: 'Totale',
  title: 'Titolo',
  issuer: 'Emesso da',
  holderName: 'Intestatario',
  certificateNumber: 'Numero certificato',
  issueDate: 'Data di emissione',
  expiryDate: 'Scadenza',
  category: 'Categoria',
};

const AMOUNTS = new Set(['taxableAmount', 'vatAmount', 'totalAmount']);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Warnings of reads stored before they were written in Italian (the server writes them so now). */
const LEGACY_WARNINGS: Array<[RegExp, (m: RegExpExecArray) => string]> = [
  [
    /^Totals do not add up\b/,
    () => 'I totali non tornano: imponibile più IVA è diverso dal totale del documento',
  ],
  [
    /^Document total is zero\b/,
    () => 'Il totale del documento è zero: controlla se è un documento non fiscale',
  ],
  [
    /^VAT number (\S+) fails the check digit$/,
    (m) => `La partita IVA ${m[1]} non supera il controllo della cifra finale`,
  ],
  [
    /^VAT number (\S+) found without its label$/,
    (m) => `Partita IVA ${m[1]} trovata senza la dicitura «P.IVA»`,
  ],
  [/^Low OCR confidence \((\d+)%\)$/, (m) => `Lettura poco sicura (${m[1]}%): controlla i dati`],
];

export function italianWarning(warning: string): string {
  for (const [pattern, text] of LEGACY_WARNINGS) {
    const m = pattern.exec(warning);
    if (m) return text(m);
  }
  return warning;
}

/** The data read from a document, as label and value, in a stable order; text only. */
export function readFields(result: Record<string, unknown> | null): {
  documentType: string | null;
  fields: Array<{ label: string; value: string }>;
  reviewRequired: boolean;
  warnings: string[];
} {
  if (!result) return { documentType: null, fields: [], reviewRequired: false, warnings: [] };
  const currency = typeof result.currency === 'string' ? result.currency : 'EUR';
  const fields = Object.keys(FIELD_LABELS)
    .filter((key) => typeof result[key] === 'string' || typeof result[key] === 'number')
    .map((key) => {
      const raw = result[key] as string | number;
      const value =
        AMOUNTS.has(key) && typeof raw === 'number'
          ? raw.toLocaleString('it-IT', { style: 'currency', currency })
          : typeof raw === 'string' && ISO_DATE.test(raw)
            ? raw.split('-').reverse().join('/')
            : String(raw);
      return { label: FIELD_LABELS[key], value };
    });
  const type = typeof result.documentType === 'string' ? result.documentType : null;
  return {
    documentType: type ? (DOCUMENT_TYPE_LABELS[type] ?? type) : null,
    fields,
    reviewRequired: result.reviewRequired === true,
    warnings: Array.isArray(result.warnings)
      ? result.warnings.filter((w): w is string => typeof w === 'string').map(italianWarning)
      : [],
  };
}

/** Confirmed data in the same shape as the read data, for the same display. */
export function confirmedFields(data: ValidatedData): ReturnType<typeof readFields> {
  return readFields({ documentType: data.documentType, ...data.fields });
}

/** The type of a practice in Italian (the API label is in English). */
export function kindLabel(practice: Pick<Practice, 'kind' | 'typeLabel'>): string {
  return KIND_LABELS[practice.kind] ?? practice.typeLabel;
}

/** The summary, unless it only repeats the name («pratica <nome>»). */
export function usefulSummary(practice: Pick<Practice, 'name' | 'summary'>): string | null {
  const summary = practice.summary.trim();
  if (!summary || summary.toLowerCase() === `pratica ${practice.name}`.toLowerCase()) return null;
  return summary;
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('it-IT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
