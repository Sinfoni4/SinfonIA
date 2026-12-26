/**
 * Sottoinsieme di MiniAppSummary (web/src/api/miniapp.ts del frontend esistente).
 * GET /miniapp/summary. Nessun campo non verificato.
 */
export type MiniAppPracticeState =
  'DRAFT' | 'CREATED' | 'VALIDATED' | 'SUBMITTED' | 'FAILED' | 'COMPLETED' | 'CANCELLED';

export type MiniAppSummary = {
  documents: { confirmed: number; expected: number; percent: number | null };
  practices: Array<{
    id: string;
    name: string;
    status: MiniAppPracticeState;
    documents: { confirmed: number; expected: number };
    openRequests: number;
  }>;
  requests: Array<{
    id: string;
    practiceId: string;
    practiceName: string;
    label: string | null;
    message: string;
    dueDate: string | null;
  }>;
  toConfirm: Array<{
    attachmentId: string;
    practiceId: string;
    practiceName: string;
    fileName: string;
  }>;
  deadlines: Array<{
    id: string;
    title: string;
    category: string;
    dueDate: string;
    daysLeft: number;
    certainty?: 'CONFIRMED' | 'TO_VERIFY' | 'INFORMATIONAL';
  }>;
  feed: Array<{
    type: string;
    practiceId: string;
    practiceName: string;
    at: string;
    to?: string;
    expectedLabel?: string;
  }>;
};
