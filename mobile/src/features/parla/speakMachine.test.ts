import { describe, expect, it } from 'vitest';

import { INITIAL_SPEAK_STATE, reduceSpeak } from './speakMachine';

import { SPEAK_FIXTURE } from '@/api/mock/speak-fixtures';

describe('reduceSpeak', () => {
  it('percorre gli stati dimostrativi e torna a pronto', () => {
    let state = reduceSpeak(INITIAL_SPEAK_STATE, { type: 'START' });
    expect(state.status).toBe('listening');

    state = reduceSpeak(state, { type: 'STOP_LISTENING' });
    expect(state.status).toBe('processing');

    state = reduceSpeak(state, { type: 'PROCESSING_DONE' });
    expect(state.status).toBe('transcript');
    expect(state.transcript).toBe(SPEAK_FIXTURE.transcript);

    state = reduceSpeak(state, { type: 'OPEN_DRAFT' });
    expect(state.status).toBe('draft');
    expect(state.draft?.title).toBe(SPEAK_FIXTURE.draft.title);

    state = reduceSpeak(state, { type: 'CONFIRM' });
    expect(state.status).toBe('confirmed');

    state = reduceSpeak(state, { type: 'RESTART' });
    expect(state).toEqual(INITIAL_SPEAK_STATE);
  });

  it('ignora transizioni non valide', () => {
    expect(reduceSpeak(INITIAL_SPEAK_STATE, { type: 'CONFIRM' })).toEqual(INITIAL_SPEAK_STATE);
  });
});
