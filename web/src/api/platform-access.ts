/** A3-4: who works on SinfonIA reads a company, when one of its administrators lets them. */
export type AccessPart = { id: string; label: string };
export type AccessStatus = 'PENDING' | 'ACTIVE' | 'REFUSED' | 'WITHDRAWN' | 'EXPIRED' | 'CLOSED';

export type PlatformAccess = {
  id: string;
  organization: { id: string; name: string };
  requester: { email: string; staff: 'OWNER' | 'TECHNICIAN' | null };
  reason: string;
  requestedParts: AccessPart[];
  requestedHours: number;
  status: AccessStatus;
  createdAt: string;
  answerBy: string;
  decidedBy: string | null;
  decidedAt: string | null;
  grantedParts: AccessPart[];
  validUntil: string | null;
  closedBy: string | null;
  closedAt: string | null;
};

export type CompanyAccesses = { items: PlatformAccess[]; mayAnswer: boolean };
export type ConsoleAccesses = { parts: AccessPart[]; items: PlatformAccess[] };
export type AccessReading = {
  at: string;
  part: AccessPart;
  action: string;
  object: string | null;
};

export const ACCESS_STATUS_LABELS: Record<AccessStatus, string> = {
  PENDING: 'In attesa di risposta',
  ACTIVE: 'Aperto',
  REFUSED: 'Rifiutato',
  WITHDRAWN: 'Ritirato',
  EXPIRED: 'Scaduto',
  CLOSED: 'Chiuso',
};

export const DEFAULT_ACCESS_HOURS = 4;
export const MAX_ACCESS_HOURS = 24;
/** How often the notices on the screen are checked again. */
export const ACCESS_REFRESH_MS = 60_000;

/** «Tecnico», «Titolare»; who no longer has a role is just of SinfonIA. */
export function staffLabel(staff: PlatformAccess['requester']['staff']): string {
  if (staff === 'OWNER') return 'Titolare di SinfonIA';
  return staff === 'TECHNICIAN' ? 'Tecnico di SinfonIA' : 'SinfonIA';
}

export const hoursText = (hours: number) => (hours === 1 ? '1 ora' : `${hours} ore`);
export const partsText = (parts: AccessPart[]) => parts.map((p) => p.label).join(', ');

/** «Pratiche: elenco», or what was opened. */
export function readingText(r: AccessReading): string {
  if (r.action === 'list') return `${r.part.label}: elenco`;
  return `${r.part.label}: ${r.object ? `«${r.object}»` : 'una scheda'}`;
}

// What the console reads: only these fields arrive.
export type ReadPracticeRow = {
  id: string;
  name: string;
  typeLabel: string;
  status: string;
  priority: string;
  waitingOnCompany: boolean;
  createdAt: string;
  updatedAt: string;
};
export type ReadPractice = ReadPracticeRow & {
  subState: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  fields: Array<{ label: string; value: unknown }>;
  attachments: Array<{
    id: string;
    fileName: string;
    mimeType: string;
    fileSize: number;
    createdAt: string;
    validatedAt: string | null;
    rejectedAt: string | null;
  }>;
  checklist: Array<{ key: string; label: string; required: boolean; state: string }>;
};
export type ReadDocument = {
  id: string;
  title: string;
  categoryLabel: string;
  documentDate: string | null;
  expiresOn: string | null;
  verification: string;
  practice: string | null;
  file: { fileName: string; mimeType: string; fileSize: number } | null;
  createdAt: string;
};
export type ReadPage<T> = { items: T[]; total: number; page: number; totalPages: number };

/** A3-4b: every other part arrives as titles, columns and words already chosen by the server. */
export type ReadSection = {
  title: string;
  facts?: Array<{ label: string; value: string }>;
  columns?: string[];
  rows?: Array<{ id?: string; cells: string[] }>;
};
export type PartReading = {
  title?: string;
  choice?: { key: 'quarter' | 'year'; label: string; value: string; options: string[] };
  sections: ReadSection[];
  page?: number;
  totalPages?: number;
};

/** «2027-Q1» for people. */
export const choiceText = (value: string) =>
  value.replace(/^(\d{4})-Q(\d)$/, (_, year: string, q: string) => `${q}° trimestre ${year}`);
