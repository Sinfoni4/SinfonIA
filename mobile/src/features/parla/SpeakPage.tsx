import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { canRecord, MAX_SECONDS, useRecorder, type Recording } from './useRecorder';

import { describeError } from '@/api/http';
import { DiamondField } from '@/design-system/DiamondField';
import { MicGlyph } from '@/design-system/MicGlyph';
import { ScreenHeader } from '@/design-system/ScreenHeader';
import { MESSAGE_MAX, useChat } from '@/features/assistente/chat';
import { useMe, useSession } from '@/session/session';

import './speak.css';

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** Il nome serve al server solo per l'estensione. */
const EXTENSIONS: Record<string, string> = { 'audio/ogg': 'ogg', 'audio/mp4': 'm4a' };

const NO_MIC =
  'Il microfono non è disponibile: consenti l’accesso nelle impostazioni del telefono, oppure scrivi.';

/**
 * «Parla»: registra, mostra il testo da controllare e lo manda all'assistente, che prima di creare
 * una pratica o una scadenza chiede conferma (docs/mobile/PIANO.md, scelta 4a).
 */
export function SpeakPage() {
  const me = useMe();
  const { api } = useSession();
  const chat = useChat();
  const navigate = useNavigate();
  const [transcribing, setTranscribing] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Una trascrizione annullata può arrivare lo stesso: non si mostra.
  const attempt = useRef(0);
  useEffect(
    () => () => {
      attempt.current += 1;
    },
    [],
  );

  async function transcribe({ blob, mimeType }: Recording) {
    const mine = ++attempt.current;
    setTranscribing(true);
    try {
      const form = new FormData();
      const name = `voce.${EXTENSIONS[mimeType] ?? 'webm'}`;
      form.append('file', new File([blob], name, { type: mimeType }));
      const heard = await api<{ text: string }>('/voice/transcriptions', { method: 'POST', form });
      if (attempt.current === mine) setText(heard.text);
    } catch (err: unknown) {
      if (attempt.current === mine) setProblem(describeError(err));
    } finally {
      if (attempt.current === mine) setTranscribing(false);
    }
  }

  const recorder = useRecorder({
    onRecorded: (recording) => void transcribe(recording),
    onUnavailable: () => setProblem(NO_MIC),
  });

  function record() {
    setProblem(null);
    setText(null);
    void recorder.start();
  }

  function sendText() {
    // La trascrizione chiude le frasi con il punto, che finirebbe nel nome di una pratica.
    const said = (text ?? '').trim().replace(/(?<!\.)\.$/, '');
    if (!said || chat.waiting) return;
    chat.send(said);
    void navigate('/assistente');
  }

  const voiceOn = me.current.voiceInput === true;
  const available = voiceOn && canRecord();
  const listening = recorder.state === 'recording';
  const checking = text !== null;
  const status = !available
    ? ''
    : listening
      ? 'Ti ascolto'
      : recorder.state === 'asking'
        ? 'Aspetto il permesso di usare il microfono'
        : transcribing
          ? 'Trascrivo quello che hai detto'
          : checking
            ? 'Testo pronto: controllalo prima di mandarlo'
            : 'Tocca per parlare';

  return (
    <main className="speak">
      <DiamondField fadeCx="50%" fadeCy="38%" />
      <div className="speak__header">
        <ScreenHeader
          organizationName={
            me.organizations.find((o) => o.orgId === me.current.orgId)?.name ?? 'SinfonIA'
          }
        />
      </div>
      <h1 className="speak__title">Parla</h1>

      {!available && (
        <section className="speak__panel" aria-label="Voce non disponibile">
          <p className="speak__confirm">
            {voiceOn
              ? 'Questo browser non può registrare la voce. Puoi scrivere all’assistente.'
              : 'La voce non è attiva per la tua organizzazione. Puoi scrivere all’assistente.'}
          </p>
          <div className="speak__actions">
            <Link className="speak__primary speak__link" to="/assistente">
              Scrivi all’assistente
            </Link>
          </div>
        </section>
      )}

      {available && !checking && (
        <section className="speak__stage" aria-label="Microfono">
          <button
            type="button"
            className={listening || transcribing ? 'speak__orb speak__orb--active' : 'speak__orb'}
            aria-label={listening ? 'Ho finito di parlare' : 'Inizia a parlare'}
            disabled={transcribing || recorder.state === 'asking'}
            onClick={listening ? recorder.stop : record}
          >
            <span className="speak__orb-glow" />
            <span className="speak__orb-core">
              <MicGlyph />
            </span>
          </button>
          <p className="speak__hint" aria-hidden="true">
            {status}
          </p>
          {listening ? (
            <>
              <p className="speak__time">
                {clock(recorder.seconds)} / {clock(MAX_SECONDS)}
              </p>
              <div className="speak__wave speak__wave--listening" aria-hidden="true">
                {Array.from({ length: 15 }, (_, index) => (
                  <span key={index} />
                ))}
              </div>
            </>
          ) : (
            recorder.state === 'idle' &&
            !transcribing && (
              <p className="speak__guide">
                Ad esempio: «crea una scadenza per il DURC il 31 dicembre». L’audio non viene
                conservato.
              </p>
            )
          )}
        </section>
      )}

      <p className="speak__sr-only" role="status">
        {status}
      </p>

      {problem && (
        <div className="speak__problem" role="alert">
          <p>{problem}</p>
          <Link to="/assistente">Scrivi all’assistente</Link>
        </div>
      )}

      {listening && (
        <div className="speak__actions">
          <button type="button" className="speak__primary" onClick={recorder.stop}>
            Ho finito
          </button>
          <button type="button" className="speak__secondary" onClick={recorder.cancel}>
            Annulla
          </button>
        </div>
      )}
      {transcribing && (
        <div className="speak__actions">
          <button
            type="button"
            className="speak__secondary"
            onClick={() => {
              attempt.current += 1;
              setTranscribing(false);
            }}
          >
            Annulla
          </button>
        </div>
      )}

      {checking && (
        <section className="speak__panel" aria-label="Testo da controllare">
          <label className="speak__field">
            Ho capito così: correggi se serve
            <textarea
              className="speak__transcript"
              value={text}
              maxLength={MESSAGE_MAX}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          <div className="speak__actions">
            <button
              type="button"
              className="speak__primary"
              disabled={!text.trim() || chat.waiting}
              onClick={sendText}
            >
              Manda all’assistente
            </button>
            <button type="button" className="speak__secondary" onClick={record}>
              Registra di nuovo
            </button>
            <button type="button" className="speak__secondary" onClick={() => setText(null)}>
              Annulla
            </button>
          </div>
        </section>
      )}
    </main>
  );
}
