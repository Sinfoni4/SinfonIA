import { useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { canRecord, MAX_SECONDS, useRecorder } from './useRecorder';
import { useTranscribe } from './useTranscribe';

import { describeError } from '@/api/http';
import { DiamondField } from '@/design-system/DiamondField';
import { MicGlyph } from '@/design-system/MicGlyph';
import { OrganizationHeader } from '@/features/aspetto/OrganizationHeader';
import { exampleFor, MESSAGE_MAX, useChat } from '@/features/assistente/chat';
import { useMe } from '@/session/session';

import './speak.css';

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

const NO_MIC =
  'Il microfono non è disponibile: consenti l’accesso nelle impostazioni del telefono, oppure scrivi.';

/**
 * «Parla»: registra, mostra il testo da controllare e lo manda all'assistente, che prima di creare
 * una pratica o una scadenza chiede conferma (docs/mobile/PIANO.md, scelta 4a).
 */
export function SpeakPage() {
  const me = useMe();
  const chat = useChat();
  const navigate = useNavigate();
  const [text, setText] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { transcribing, transcribe, drop } = useTranscribe({
    onText: setText,
    onProblem: (err) => setProblem(describeError(err)),
  });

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
        <OrganizationHeader />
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
                Ad esempio: «{exampleFor(me)}». L’audio non viene conservato.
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
          <button type="button" className="speak__secondary" onClick={drop}>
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
