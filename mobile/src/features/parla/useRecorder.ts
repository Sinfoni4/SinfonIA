import { useCallback, useEffect, useRef, useState } from 'react';

/** La registrazione più lunga, come per i messaggi vocali del bot. */
export const MAX_SECONDS = 120;

/** I formati che il server sa trascrivere, in ordine di preferenza; `audio/mp4` è l'iPhone. */
const FORMATS = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'];

export function canRecord(): boolean {
  return (
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof window.MediaRecorder === 'function'
  );
}

export type Recording = { blob: Blob; mimeType: string };
type RecorderState = 'idle' | 'asking' | 'recording';

/**
 * Il microfono: al massimo due minuti, tenuti in memoria. Si spegne quando si finisce, si annulla,
 * si lascia la pagina o si mette l'app in secondo piano.
 */
export function useRecorder(callbacks: {
  onRecorded: (recording: Recording) => void;
  /** Il telefono non dà il microfono: permesso negato, occupato, assente. */
  onUnavailable: () => void;
}) {
  const [state, setState] = useState<RecorderState>('idle');
  const [seconds, setSeconds] = useState(0);
  const latest = useRef(callbacks);
  useEffect(() => {
    latest.current = callbacks;
  });
  // Cresce a ogni inizio e annullamento: ciò che arriva da una prova precedente si scarta.
  const attempt = useRef(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const release = useRef<() => void>(() => undefined);

  const cancel = useCallback(() => {
    attempt.current += 1;
    release.current();
    setState('idle');
  }, []);

  const stop = useCallback(() => {
    if (recorder.current?.state === 'recording') recorder.current.stop();
  }, []);

  const start = useCallback(async () => {
    const mine = ++attempt.current;
    release.current();
    setSeconds(0);
    setState('asking');
    const failed = () => {
      if (attempt.current !== mine) return;
      attempt.current += 1;
      release.current();
      setState('idle');
      latest.current.onUnavailable();
    };
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      failed();
      return;
    }
    const silence = () => media.getTracks().forEach((track) => track.stop());
    // Il permesso è arrivato dopo che la persona se n'era andata: il microfono non resta acceso.
    if (attempt.current !== mine) {
      silence();
      return;
    }
    const format = FORMATS.find((f) => window.MediaRecorder.isTypeSupported?.(f));
    let machine: MediaRecorder;
    const ticking: { timer?: ReturnType<typeof setInterval> } = {};
    release.current = () => {
      clearInterval(ticking.timer);
      silence();
      recorder.current = null;
      release.current = () => undefined;
    };
    try {
      machine = new MediaRecorder(media, format ? { mimeType: format } : undefined);
      const chunks: Blob[] = [];
      machine.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      machine.onerror = failed;
      machine.onstop = () => {
        if (attempt.current !== mine) return;
        attempt.current += 1;
        release.current();
        setState('idle');
        const mimeType = (machine.mimeType || format || 'audio/webm').split(';')[0];
        latest.current.onRecorded({ blob: new Blob(chunks, { type: mimeType }), mimeType });
      };
      machine.start();
    } catch {
      failed();
      return;
    }
    recorder.current = machine;
    setState('recording');
    const began = Date.now();
    ticking.timer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - began) / 1000);
      setSeconds(Math.min(elapsed, MAX_SECONDS));
      if (elapsed >= MAX_SECONDS && machine.state === 'recording') machine.stop();
    }, 250);
  }, []);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') stop();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      attempt.current += 1;
      release.current();
    };
  }, [stop]);

  return { state, seconds, start, stop, cancel };
}
