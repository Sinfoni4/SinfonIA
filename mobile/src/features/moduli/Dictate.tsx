import { Mic, Square } from 'lucide-react';
import { useState } from 'react';

import { describeError } from '@/api/http';
import { canRecord, useRecorder } from '@/features/parla/useRecorder';
import { useTranscribe } from '@/features/parla/useTranscribe';
import { useMe } from '@/session/session';

/** Detta un campo lungo: il testo entra nel campo e si controlla prima di salvare. */
export function Dictate({ label, onText }: { label: string; onText: (text: string) => void }) {
  const me = useMe();
  const [problem, setProblem] = useState<string | null>(null);
  const voice = useTranscribe({ onText, onProblem: (err) => setProblem(describeError(err)) });
  const recorder = useRecorder({
    onRecorded: (recording) => void voice.transcribe(recording),
    onUnavailable: () =>
      setProblem('Il microfono non è disponibile: consenti l’accesso, oppure scrivi.'),
  });
  if (me.current.voiceInput !== true || !canRecord()) return null;
  const listening = recorder.state === 'recording';
  return (
    <div className="dictate">
      <button
        type="button"
        className="documenti-back"
        disabled={voice.transcribing || recorder.state === 'asking'}
        onClick={() => {
          if (listening) return recorder.stop();
          setProblem(null);
          void recorder.start();
        }}
      >
        {listening ? <Square size={16} aria-hidden /> : <Mic size={16} aria-hidden />}
        {listening ? 'Ho finito' : voice.transcribing ? 'Trascrivo…' : `Detta: ${label}`}
      </button>
      {listening && (
        <button type="button" className="documenti-back" onClick={recorder.cancel}>
          Annulla la dettatura
        </button>
      )}
      <span className="documenti-note" role="status">
        {listening ? `Ti ascolto (${recorder.seconds} s, al massimo 2 minuti)` : ''}
      </span>
      {problem && (
        <p className="access__error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
