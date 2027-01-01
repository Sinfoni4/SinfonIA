/** Pratiche, documenti e file come li manda il server (web/src/api/practices.ts, documents.ts). */
import type { Me } from './http';
import type { MiniAppPracticeState } from './miniapp-summary';

export type PracticeState = MiniAppPracticeState;

export type Practice = {
  id: string;
  name: string;
  status: PracticeState;
  typeLabel: string;
  updatedAt: string;
  /** Chi l'ha aperta e, se diversa, la persona per cui è stata aperta. */
  userId: string;
  holderUserId?: string | null;
  waitingOnCompany?: boolean;
};

export type Page<T> = { items: T[]; page: number; total: number; totalPages: number };

export type ChecklistState = 'missing' | 'to_verify' | 'valid' | 'rejected';

export type Checklist = {
  items: Array<{
    key: string;
    label: string;
    required: boolean;
    state: ChecklistState;
    rejectionReason: string | null;
  }>;
  counts: Record<ChecklistState, number>;
};

export type DocumentRequest = {
  id: string;
  expectedKey: string | null;
  expectedLabel: string | null;
  message: string;
  dueDate: string | null;
  status: 'OPEN' | 'FULFILLED' | 'CANCELLED';
};

export type Attachment = {
  id: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  validatedAt: string | null;
  rejectedAt?: string | null;
  rejectionReason?: string | null;
  createdAt: string;
};

/** Una voce di GET /documents/overview: i file dell'archivio, delle pratiche e dei registri. */
export type FileItem = {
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

export const PRACTICE_STATES: Record<PracticeState, string> = {
  DRAFT: 'Bozza',
  CREATED: 'Aperta',
  VALIDATED: 'In verifica (validata)',
  SUBMITTED: 'In verifica (inviata)',
  FAILED: 'Esito negativo',
  COMPLETED: 'Completata',
  CANCELLED: 'Annullata',
};

export const DOCUMENT_STATES: Record<ChecklistState, string> = {
  valid: 'Presente',
  to_verify: 'Da verificare',
  missing: 'Mancante',
  rejected: 'Da rifare',
};

export function isClosed(state: PracticeState): boolean {
  return state === 'COMPLETED' || state === 'FAILED' || state === 'CANCELLED';
}

/** Un rifiuto vale più di una conferma, come sul server. */
export function fileState(file: Attachment): ChecklistState {
  if (file.rejectedAt) return 'rejected';
  return file.validatedAt ? 'valid' : 'to_verify';
}

/** Il server accetta file solo da chi ha aperto la pratica o dalla persona per cui è aperta. */
export function canSend(practice: Practice, me: Me): boolean {
  return (
    !isClosed(practice.status) &&
    (practice.userId === me.userId || practice.holderUserId === me.userId) &&
    allows(me, 'attachment.create')
  );
}

export function allows(me: Me, permission: string): boolean {
  return me.current.permissions?.includes(permission) ?? true;
}

/** Ciò che solo un amministratore può fare, tra quello che qui si chiede: vale senza `scopes`. */
const ADMIN_ONLY = new Set(['organization.manage']);

/**
 * A4-1: il permesso vale su tutta l'organizzazione, non solo sulle proprie cose. Lo dice il
 * server; con un server più vecchio si guarda il ruolo, qui e in nessun altro posto.
 */
export function allowsAll(me: Me, permission: string): boolean {
  if (me.current.scopes) return me.current.scopes[permission] === 'tenant';
  if (!allows(me, permission) || me.current.role === 'MEMBER') return false;
  return me.current.role === 'ADMIN' || !ADMIN_ONLY.has(permission);
}

/** `15/11/2026` da `2026-11-15`. */
export function dayLabel(iso: string): string {
  return iso.slice(0, 10).split('-').reverse().join('/');
}

/** Il giorno, sul telefono, di un momento scritto dal server. */
export function momentLabel(iso: string): string {
  return new Date(iso).toLocaleDateString('it-IT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

export function sizeLabel(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} kB`;
  return `${(bytes / 1024 / 1024).toLocaleString('it-IT', { maximumFractionDigits: 1 })} MB`;
}
