import { useQuery } from '@tanstack/react-query';
import { useEffect, useReducer } from 'react';

import { INITIAL_SPEAK_STATE, reduceSpeak } from './speakMachine';

import type { SpeakDraftField } from './speak-types';

import { api } from '@/api/demo-client';
import { DiamondField } from '@/design-system/DiamondField';
import { MicGlyph } from '@/design-system/MicGlyph';
import { ScreenHeader } from '@/design-system/ScreenHeader';

import '@/design-system/header.css';
import '@/features/parla/speak.css';

type DemoSpeakPageProps = {
  processingDelayMs?: number;
};

const DRAFT_FIELDS: Array<{ field: SpeakDraftField; label: string; multiline?: boolean }> = [
  { field: 'kind', label: 'Tipo' },
  { field: 'title', label: 'Titolo' },
  { field: 'scope', label: 'Ambito' },
  { field: 'dueLabel', label: 'Scadenza' },
  { field: 'description', label: 'Descrizione', multiline: true },
];

export function DemoSpeakPage({ processingDelayMs = 800 }: DemoSpeakPageProps) {
  const home = useQuery({
    queryKey: ['home'],
    queryFn: () => api.getHome(),
  });
  const [state, dispatch] = useReducer(reduceSpeak, INITIAL_SPEAK_STATE);

  useEffect(() => {
    if (state.status !== 'processing') return undefined;
    const timer = window.setTimeout(() => {
      dispatch({ type: 'PROCESSING_DONE' });
    }, processingDelayMs);
    return () => window.clearTimeout(timer);
  }, [processingDelayMs, state.status]);

  const statusLabel = {
    ready: 'Pronto',
    listening: 'Ascolto simulato',
    processing: 'Elaborazione della richiesta',
    transcript: 'Trascrizione simulata',
    draft: 'Verifica bozza',
    confirmed: 'Conferma simulata',
  }[state.status];

  const liveMessage = {
    ready: 'Pronto. Tocca per parlare. Demo locale, nessun audio viene registrato.',
    listening: 'Ascolto simulato. Nessun audio reale viene acquisito.',
    processing: 'Elaborazione simulata della richiesta. Nessuna rete.',
    transcript: 'Trascrizione simulata disponibile.',
    draft: 'Bozza dimostrativa pronta per la verifica. Struttura precompilata, non rielaborata.',
    confirmed: 'Simulazione completata. Nessun promemoria è stato salvato.',
  }[state.status];

  const compactStage =
    state.status === 'transcript' || state.status === 'draft' || state.status === 'confirmed';

  return (
    <main className="speak">
      <DiamondField fadeCx="50%" fadeCy="38%" />
      {home.isPending && <p className="speak__status">Caricamento…</p>}
      {home.isError && (
        <p className="speak__status" role="alert">
          I dati dimostrativi non sono disponibili.
        </p>
      )}
      {home.data && (
        <>
          <div className="speak__header">
            <ScreenHeader organizationName={home.data.organization.name} />
          </div>
          <h1 className="speak__title">Parla</h1>
          <p className="speak__subtitle">Dimostrazione vocale locale, senza registrazione reale</p>

          <section
            className={compactStage ? 'speak__stage speak__stage--compact' : 'speak__stage'}
            aria-label="Microfono dimostrativo"
          >
            <button
              type="button"
              className={
                state.status === 'listening' || state.status === 'processing'
                  ? 'speak__orb speak__orb--active'
                  : 'speak__orb'
              }
              aria-label={
                state.status === 'ready' ? 'Avvia simulazione vocale' : 'Microfono dimostrativo'
              }
              disabled={state.status !== 'ready'}
              onClick={() => dispatch({ type: 'START' })}
            >
              <span className="speak__orb-glow" />
              <span className="speak__orb-core">
                <MicGlyph />
              </span>
            </button>

            {state.status === 'ready' && (
              <>
                <p className="speak__hint">Tocca per parlare</p>
                <p className="speak__guide">Descrivi un'attività, una scadenza o un promemoria</p>
              </>
            )}
            {state.status === 'listening' && (
              <>
                <p className="speak__hint">Ascolto simulato</p>
                <p className="speak__demo">Demo: nessun audio viene registrato</p>
                <div className="speak__wave speak__wave--listening" aria-hidden="true">
                  {Array.from({ length: 15 }, (_, index) => (
                    <span key={index} />
                  ))}
                </div>
              </>
            )}
            {state.status === 'processing' && (
              <>
                <p className="speak__hint">Elaborazione della richiesta</p>
                <p className="speak__demo">Simulazione locale, nessuna rete</p>
                <div className="speak__wave speak__wave--processing" aria-hidden="true">
                  {Array.from({ length: 15 }, (_, index) => (
                    <span key={index} />
                  ))}
                </div>
              </>
            )}
          </section>

          <p className="speak__sr-only" aria-live="polite">
            {liveMessage}
          </p>
          <p className="speak__status">{statusLabel}</p>

          {state.status === 'listening' && (
            <div className="speak__actions">
              <button
                type="button"
                className="speak__primary"
                onClick={() => dispatch({ type: 'STOP_LISTENING' })}
              >
                Termina simulazione
              </button>
              <button
                type="button"
                className="speak__secondary"
                onClick={() => dispatch({ type: 'CANCEL' })}
              >
                Annulla
              </button>
            </div>
          )}

          {state.status === 'processing' && (
            <div className="speak__actions">
              <button
                type="button"
                className="speak__secondary"
                onClick={() => dispatch({ type: 'CANCEL' })}
              >
                Annulla
              </button>
            </div>
          )}

          {state.status === 'transcript' && (
            <section className="speak__panel" aria-label="Trascrizione simulata">
              <p className="speak__panel-kicker">Trascrizione simulata</p>
              <label className="speak__field">
                Testo dimostrativo
                <textarea
                  className="speak__transcript"
                  value={state.transcript}
                  onChange={(event) =>
                    dispatch({ type: 'EDIT_TRANSCRIPT', value: event.target.value })
                  }
                />
              </label>
              <div className="speak__actions">
                <button
                  type="button"
                  className="speak__primary"
                  onClick={() => dispatch({ type: 'OPEN_DRAFT' })}
                >
                  Verifica bozza
                </button>
                <button
                  type="button"
                  className="speak__secondary"
                  onClick={() => dispatch({ type: 'RESTART' })}
                >
                  Ricomincia
                </button>
              </div>
            </section>
          )}

          {state.status === 'draft' && state.draft && (
            <section className="speak__panel" aria-label="Verifica bozza dimostrativa">
              <p className="speak__panel-kicker">Bozza dimostrativa</p>
              <p className="speak__note">
                Struttura dimostrativa precompilata. Non viene rielaborata da un sistema automatico.
              </p>
              {state.transcriptEdited && (
                <p className="speak__note">
                  La trascrizione è stata modificata: la bozza resta dimostrativa e non viene
                  aggiornata.
                </p>
              )}
              {DRAFT_FIELDS.map(({ field, label, multiline }) => (
                <label key={field} className="speak__field">
                  {label}
                  {multiline ? (
                    <textarea
                      value={state.draft?.[field] ?? ''}
                      onChange={(event) =>
                        dispatch({ type: 'EDIT_DRAFT', field, value: event.target.value })
                      }
                    />
                  ) : (
                    <input
                      value={state.draft?.[field] ?? ''}
                      onChange={(event) =>
                        dispatch({ type: 'EDIT_DRAFT', field, value: event.target.value })
                      }
                    />
                  )}
                </label>
              ))}
              <p className="speak__note">Origine: {state.draft.origin}</p>
              <div className="speak__actions">
                <button
                  type="button"
                  className="speak__primary"
                  onClick={() => dispatch({ type: 'CONFIRM' })}
                >
                  Conferma simulazione
                </button>
                <button
                  type="button"
                  className="speak__secondary"
                  onClick={() => dispatch({ type: 'BACK_TO_TRANSCRIPT' })}
                >
                  Torna alla trascrizione
                </button>
                <button
                  type="button"
                  className="speak__secondary"
                  onClick={() => dispatch({ type: 'CANCEL' })}
                >
                  Annulla
                </button>
              </div>
            </section>
          )}

          {state.status === 'confirmed' && (
            <section className="speak__panel" aria-label="Conferma simulata">
              <p className="speak__confirm">
                Simulazione completata. Nessun promemoria è stato salvato.
              </p>
              <div className="speak__actions">
                <button
                  type="button"
                  className="speak__primary"
                  onClick={() => dispatch({ type: 'RESTART' })}
                >
                  Nuova simulazione
                </button>
              </div>
            </section>
          )}
        </>
      )}
    </main>
  );
}
