/** Stati locali della demo vocale. Nessuna acquisizione audio. */
export type SpeakStatus =
  'ready' | 'listening' | 'processing' | 'transcript' | 'draft' | 'confirmed';

export type SpeakDraftField = 'kind' | 'title' | 'scope' | 'dueLabel' | 'description';

export type SpeakDraft = {
  kind: string;
  title: string;
  scope: string;
  dueLabel: string;
  description: string;
  origin: string;
};

export type SpeakFixture = {
  transcript: string;
  draft: SpeakDraft;
};

export type SpeakState = {
  status: SpeakStatus;
  transcript: string;
  transcriptEdited: boolean;
  draft: SpeakDraft | null;
};

export type SpeakEvent =
  | { type: 'START' }
  | { type: 'STOP_LISTENING' }
  | { type: 'PROCESSING_DONE' }
  | { type: 'CANCEL' }
  | { type: 'EDIT_TRANSCRIPT'; value: string }
  | { type: 'OPEN_DRAFT' }
  | { type: 'EDIT_DRAFT'; field: SpeakDraftField; value: string }
  | { type: 'BACK_TO_TRANSCRIPT' }
  | { type: 'CONFIRM' }
  | { type: 'RESTART' };
