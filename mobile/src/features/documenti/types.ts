/** Tipi documentali dimostrativi. Nessun file reale, nessuna autorizzazione. */
export type DocumentStatus = 'present' | 'missing' | 'review';

export type DocumentFilter = 'all' | DocumentStatus;

export type DocumentItem = {
  id: string;
  title: string;
  status: DocumentStatus;
  practiceId: string;
  category: string;
  description?: string;
  dateLabel?: string;
};

export type PracticeDocumentSummary = {
  id: string;
  title: string;
  reference: string;
  sector: string;
  note?: string;
  documents: DocumentItem[];
};

export type DocumentCounts = {
  present: number;
  missing: number;
  review: number;
  total: number;
};

export type PracticeCompleteness = 'complete' | 'incomplete' | 'review';
