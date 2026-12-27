import { useCallback, useEffect, useRef, useState } from 'react';

import type { Recording } from './useRecorder';

import { useSession } from '@/session/session';

/** Il nome serve al server solo per l'estensione. */
const EXTENSIONS: Record<string, string> = { 'audio/ogg': 'ogg', 'audio/mp4': 'm4a' };

/** Una registrazione diventa testo; l'audio non si conserva. */
export function useTranscribe(callbacks: {
  onText: (text: string) => void;
  onProblem: (err: unknown) => void;
}) {
  const { api } = useSession();
  const [transcribing, setTranscribing] = useState(false);
  const latest = useRef(callbacks);
  useEffect(() => {
    latest.current = callbacks;
  });
  // Una trascrizione annullata, o di una pagina lasciata, può arrivare lo stesso: non si mostra.
  const attempt = useRef(0);
  useEffect(
    () => () => {
      attempt.current += 1;
    },
    [],
  );

  const transcribe = useCallback(
    async ({ blob, mimeType }: Recording) => {
      const mine = ++attempt.current;
      setTranscribing(true);
      try {
        const form = new FormData();
        const name = `voce.${EXTENSIONS[mimeType] ?? 'webm'}`;
        form.append('file', new File([blob], name, { type: mimeType }));
        const heard = await api<{ text: string }>('/voice/transcriptions', {
          method: 'POST',
          form,
        });
        if (attempt.current === mine) latest.current.onText(heard.text);
      } catch (err: unknown) {
        if (attempt.current === mine) latest.current.onProblem(err);
      } finally {
        if (attempt.current === mine) setTranscribing(false);
      }
    },
    [api],
  );
  const drop = useCallback(() => {
    attempt.current += 1;
    setTranscribing(false);
  }, []);
  return { transcribing, transcribe, drop };
}
