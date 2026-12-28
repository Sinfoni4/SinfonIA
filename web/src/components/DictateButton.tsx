import { LoaderCircle, Mic, Square, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { describeError } from '../api/client';
import { useSession } from '../session/session';

/** The longest recording, as for the voice messages of the chat. */
export const DICTATION_MAX_SECONDS = 120;

/** The formats the server and Mistral are asked to read, in order of preference. */
const FORMATS = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'];

const MIC_UNAVAILABLE =
  'Il microfono non è disponibile: consenti l’accesso al microfono oppure scrivi il testo.';

/** Whether this browser (or the Telegram view) can record from the microphone. */
export function canRecord(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof window !== 'undefined' &&
    typeof window.MediaRecorder === 'function'
  );
}

function pickFormat(): string | undefined {
  const isSupported = window.MediaRecorder.isTypeSupported?.bind(window.MediaRecorder);
  return isSupported ? FORMATS.find((f) => isSupported(f)) : undefined;
}

function extensionOf(mimeType: string): string {
  if (mimeType.includes('ogg')) return 'ogg';
  if (mimeType.includes('mp4') || mimeType.includes('aac')) return 'm4a';
  if (mimeType.includes('webm')) return 'webm';
  return 'audio';
}

/**
 * The fields of the sector registers worth dictating: the notes and the free texts (findings,
 * subjects, products used…), not the codes, names and numbers.
 */
export function isDictatable(field: { key: string; type: string; maxLength?: number }): boolean {
  return field.key === 'notes' || (field.type === 'text' && (field.maxLength ?? 0) >= 300);
}

/** The dictated text after what is already written, within the field's length. */
export function withDictated(current: string, text: string, maxLength?: number): string {
  const joined = current.trim() ? `${current.trimEnd()} ${text}` : text;
  return maxLength ? joined.slice(0, maxLength) : joined;
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

type State = 'idle' | 'recording' | 'sending';

/**
 * 🎙️ Dictation of a text field (Mini App and dashboard): records at most 2 minutes, sends the
 * recording to be transcribed and gives back the text, which goes into the field to be read
 * before saving. Shown only where dictation is on and the device can record.
 */
export function DictateButton({
  onText,
  className,
  variant = 'web',
  disabled,
}: {
  onText: (text: string) => void;
  className?: string;
  /** The look: the dashboard's or the Mini App's. */
  variant?: 'web' | 'miniapp';
  disabled?: boolean;
}) {
  const { state: session, api } = useSession();
  const [state, setState] = useState<State>('idle');
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const cancelled = useRef(false);
  const gone = useRef(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const release = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  };

  // Leaving the page stops the microphone and drops the recording.
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      cancelled.current = true;
      if (recorder.current?.state === 'recording') recorder.current.stop();
      release();
    };
  }, []);

  const on = session.status === 'ready' && session.me.current.voiceInput === true && canRecord();
  if (!on) return null;

  const send = async (blob: Blob) => {
    setState('sending');
    try {
      const type = (blob.type || 'audio/webm').split(';')[0];
      const form = new FormData();
      form.append('file', new File([blob], `dettatura.${extensionOf(type)}`, { type }));
      const result = await api<{ text: string }>('/voice/transcriptions', {
        method: 'POST',
        form,
      });
      onTextRef.current(result.text);
    } catch (err: unknown) {
      setError(describeError(err));
    } finally {
      setState('idle');
    }
  };

  const start = async () => {
    setError(null);
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError(MIC_UNAVAILABLE);
      return;
    }
    // M11: the permission given after the page was left must not keep the microphone on.
    if (gone.current) {
      media.getTracks().forEach((t) => t.stop());
      return;
    }
    const format = pickFormat();
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(media, format ? { mimeType: format } : undefined);
    } catch {
      media.getTracks().forEach((t) => t.stop());
      setError(MIC_UNAVAILABLE);
      return;
    }
    const chunks: Blob[] = [];
    cancelled.current = false;
    stream.current = media;
    recorder.current = rec;
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    rec.onstop = () => {
      release();
      recorder.current = null;
      if (cancelled.current) {
        setState('idle');
        return;
      }
      void send(new Blob(chunks, { type: rec.mimeType || format || 'audio/webm' }));
    };
    rec.start();
    setSeconds(0);
    setState('recording');
    const began = Date.now();
    timer.current = setInterval(() => {
      const elapsed = Math.floor((Date.now() - began) / 1000);
      setSeconds(elapsed);
      if (elapsed >= DICTATION_MAX_SECONDS && rec.state === 'recording') rec.stop();
    }, 250);
  };

  const stop = (cancel: boolean) => {
    cancelled.current = cancel;
    if (recorder.current?.state === 'recording') recorder.current.stop();
    else release();
  };

  const base = variant === 'miniapp' ? 'ma-dictate' : 'dictate';
  return (
    <span className={`${base}${className ? ` ${className}` : ''}`}>
      {state === 'recording' ? (
        <>
          <button
            type="button"
            className={`${base}-btn recording`}
            aria-label="Ferma e trascrivi"
            onClick={() => stop(false)}
          >
            <Square aria-hidden />
          </button>
          <span className={`${base}-time`} aria-live="polite">
            {clock(seconds)} / {clock(DICTATION_MAX_SECONDS)}
          </span>
          <button
            type="button"
            className={`${base}-btn ghost`}
            aria-label="Annulla la dettatura"
            onClick={() => stop(true)}
          >
            <X aria-hidden />
          </button>
        </>
      ) : (
        <button
          type="button"
          className={`${base}-btn`}
          aria-label={state === 'sending' ? 'Trascrivo…' : 'Detta il testo'}
          title="Detta il testo"
          disabled={disabled || state === 'sending'}
          onClick={() => void start()}
        >
          {state === 'sending' ? (
            <LoaderCircle className="spin" aria-hidden />
          ) : (
            <Mic aria-hidden />
          )}
        </button>
      )}
      {error ? (
        <span className={`${base}-error`} role="alert">
          {error}
        </span>
      ) : null}
    </span>
  );
}
