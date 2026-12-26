import type { SpeakEvent, SpeakState } from './speak-types';

import { SPEAK_FIXTURE } from '@/api/mock/speak-fixtures';

export const INITIAL_SPEAK_STATE: SpeakState = {
  status: 'ready',
  transcript: '',
  transcriptEdited: false,
  draft: null,
};

function cloneDraft() {
  return { ...SPEAK_FIXTURE.draft };
}

/** Transizioni locali e reversibili. Nessuna persistenza, nessuna rete. */
export function reduceSpeak(state: SpeakState, event: SpeakEvent): SpeakState {
  switch (event.type) {
    case 'START':
      return state.status === 'ready' ? { ...state, status: 'listening' } : state;
    case 'STOP_LISTENING':
      return state.status === 'listening' ? { ...state, status: 'processing' } : state;
    case 'PROCESSING_DONE':
      return state.status === 'processing'
        ? {
            status: 'transcript',
            transcript: SPEAK_FIXTURE.transcript,
            transcriptEdited: false,
            draft: null,
          }
        : state;
    case 'EDIT_TRANSCRIPT':
      return state.status === 'transcript'
        ? {
            ...state,
            transcript: event.value,
            transcriptEdited: event.value !== SPEAK_FIXTURE.transcript,
          }
        : state;
    case 'OPEN_DRAFT':
      return state.status === 'transcript'
        ? { ...state, status: 'draft', draft: cloneDraft() }
        : state;
    case 'EDIT_DRAFT':
      return state.status === 'draft' && state.draft
        ? { ...state, draft: { ...state.draft, [event.field]: event.value } }
        : state;
    case 'BACK_TO_TRANSCRIPT':
      return state.status === 'draft' ? { ...state, status: 'transcript', draft: null } : state;
    case 'CONFIRM':
      return state.status === 'draft' ? { ...state, status: 'confirmed' } : state;
    case 'CANCEL':
    case 'RESTART':
      return { ...INITIAL_SPEAK_STATE };
    default:
      return state;
  }
}
