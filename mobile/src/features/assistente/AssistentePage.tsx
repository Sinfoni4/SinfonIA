import { Send } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';

import { exampleFor, MESSAGE_MAX, useChat } from './chat';
import { isNearConversationBottom, useKeyboardInset } from './thread';

import { featureOn } from '@/api/http';
import { DiamondField } from '@/design-system/DiamondField';
import { OrganizationHeader } from '@/features/aspetto/OrganizationHeader';
import { useMe } from '@/session/session';

import './assistente.css';

/** Le prime domande, con le parole che l'assistente riconosce senza intelligenza artificiale. */
const FIRST_QUESTIONS: Array<{
  label: string;
  answer: string;
  needs?: 'documents' | 'deadlines';
}> = [
  { label: 'Le mie pratiche', answer: 'lista pratiche' },
  { label: 'I miei documenti', answer: 'documenti', needs: 'documents' },
  { label: 'Le mie scadenze', answer: 'scadenze', needs: 'deadlines' },
  { label: 'Aiuto', answer: 'aiuto' },
];

export function AssistentePage() {
  const me = useMe();
  const { messages, waiting, buttons, send } = useChat();
  const [draft, setDraft] = useState('');
  const keyboardPad = useKeyboardInset();
  const threadRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const choices =
    messages.length === 0
      ? FIRST_QUESTIONS.filter((q) => !q.needs || featureOn(me, q.needs))
      : buttons;

  useEffect(() => {
    const thread = threadRef.current;
    if (thread && stickToBottom.current) thread.scrollTop = thread.scrollHeight;
  }, [messages.length, waiting, choices.length, keyboardPad]);

  // Quando si apre la tastiera lo spazio si accorcia: l'ultima risposta resta in vista.
  useEffect(() => {
    const thread = threadRef.current;
    if (!thread || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (stickToBottom.current) thread.scrollTop = thread.scrollHeight;
    });
    observer.observe(thread);
    return () => observer.disconnect();
  }, []);

  function ask(shown: string, sent?: string) {
    stickToBottom.current = true;
    send(shown, sent);
  }

  function sendDraft() {
    if (waiting || !draft.trim()) return;
    ask(draft);
    setDraft('');
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    sendDraft();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    sendDraft();
  }

  return (
    <main className="assistente" style={{ ['--assistente-kb' as string]: `${keyboardPad}px` }}>
      <DiamondField fadeCx="50%" fadeCy="28%" />
      <div className="assistente__header">
        <OrganizationHeader />
      </div>
      <div className="assistente__heading">
        <h1 className="assistente__title">Assistente</h1>
      </div>

      <div
        ref={threadRef}
        className="assistente__thread"
        role="log"
        aria-label="Conversazione"
        // Si scorre anche dalla tastiera.
        tabIndex={0}
        onScroll={(event) => {
          stickToBottom.current = isNearConversationBottom(event.currentTarget);
        }}
      >
        {messages.length === 0 && (
          <p className="assistente__intro">
            Scrivi con parole tue, ad esempio «{exampleFor(me)}». Prima di creare qualcosa ti chiedo
            conferma.
          </p>
        )}
        <ol className="assistente__messages">
          {messages.map((message) => (
            <li
              key={message.id}
              className={
                message.from === 'me'
                  ? 'assistente__row assistente__row--user'
                  : 'assistente__row assistente__row--assistant'
              }
            >
              <div
                className={`assistente__bubble ${
                  message.from === 'me'
                    ? 'assistente__bubble--user'
                    : message.from === 'problem'
                      ? 'assistente__bubble--problem'
                      : 'assistente__bubble--assistant'
                }`}
              >
                <span className="assistente__sr-only">
                  {message.from === 'me' ? 'Tu: ' : 'Assistente: '}
                </span>
                <p>{message.text}</p>
              </div>
            </li>
          ))}
        </ol>
        {waiting && <p className="assistente__waiting">Sto preparando la risposta…</p>}
      </div>

      <div className="assistente__composer">
        {choices.length > 0 && (
          <div className="assistente__quick" role="group" aria-label="Risposte rapide">
            {choices.map((choice) => (
              <button
                key={choice.answer}
                type="button"
                className="assistente__chip"
                onClick={() => ask(choice.label, choice.answer)}
              >
                {choice.label}
              </button>
            ))}
          </div>
        )}
        <form className="assistente__form" onSubmit={onSubmit}>
          <label className="assistente__sr-only" htmlFor="assistente-input">
            Messaggio per l’assistente
          </label>
          <textarea
            id="assistente-input"
            className="assistente__input"
            rows={1}
            value={draft}
            maxLength={MESSAGE_MAX}
            enterKeyHint="send"
            placeholder="Scrivi un messaggio"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <button
            type="submit"
            className="assistente__send"
            aria-label="Invia"
            disabled={waiting || !draft.trim()}
          >
            <Send size={18} strokeWidth={1.8} aria-hidden />
          </button>
        </form>
      </div>
    </main>
  );
}
