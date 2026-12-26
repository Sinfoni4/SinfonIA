import { useQuery } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { useEffect, useReducer, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link } from 'react-router';

import { INITIAL_CONVERSATION, normalizeUserText, reduceConversation } from './conversation';

import { api } from '@/api/client';
import { ASSISTENTE_DEMO_NOTICE, QUICK_ACTIONS } from '@/api/mock/assistente-fixtures';
import { DiamondField } from '@/design-system/DiamondField';
import { ScreenHeader } from '@/design-system/ScreenHeader';

import '@/design-system/header.css';
import './assistente.css';

const NEAR_BOTTOM_PX = 64;

function keyboardInset(): number {
  const viewport = window.visualViewport;
  if (!viewport) return 0;
  return Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
}

export function isNearConversationBottom(thread: HTMLElement, threshold = NEAR_BOTTOM_PX): boolean {
  return thread.scrollHeight - thread.scrollTop - thread.clientHeight <= threshold;
}

export function AssistentePage() {
  const home = useQuery({
    queryKey: ['home'],
    queryFn: () => api.getHome(),
  });
  const [state, dispatch] = useReducer(reduceConversation, INITIAL_CONVERSATION);
  const [draft, setDraft] = useState('');
  const [liveMessage, setLiveMessage] = useState('');
  const [keyboardPad, setKeyboardPad] = useState(0);
  const threadRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const canSend = normalizeUserText(draft).length > 0;

  useEffect(() => {
    const viewport = window.visualViewport;
    const update = () => setKeyboardPad(keyboardInset());
    update();
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);

  useEffect(() => {
    const thread = threadRef.current;
    if (!thread) return;
    if (state.messages.length <= 1) {
      thread.scrollTop = 0;
      stickToBottomRef.current = true;
      return;
    }
    if (stickToBottomRef.current) {
      thread.scrollTop = thread.scrollHeight;
    }
  }, [state.messages.length]);

  function onThreadScroll() {
    const thread = threadRef.current;
    if (!thread) return;
    stickToBottomRef.current = isNearConversationBottom(thread);
  }

  function announce(reply: string) {
    setLiveMessage(reply);
  }

  function sendText(raw: string) {
    const text = normalizeUserText(raw);
    if (!text) return;
    const next = reduceConversation(state, { type: 'SEND', text });
    const reply = next.messages.at(-1);
    dispatch({ type: 'SEND', text });
    setDraft('');
    if (reply?.role === 'assistant') announce(`Assistente: ${reply.content}`);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    sendText(draft);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    sendText(draft);
  }

  function onQuickAction(id: (typeof QUICK_ACTIONS)[number]['id']) {
    const next = reduceConversation(state, { type: 'QUICK_ACTION', id });
    const reply = next.messages.at(-1);
    dispatch({ type: 'QUICK_ACTION', id });
    if (reply?.role === 'assistant') announce(`Assistente: ${reply.content}`);
  }

  function onReset() {
    dispatch({ type: 'RESET' });
    setDraft('');
    setLiveMessage('Conversazione azzerata. Modalità dimostrativa.');
  }

  return (
    <main className="assistente" style={{ ['--assistente-kb' as string]: `${keyboardPad}px` }}>
      <DiamondField fadeCx="50%" fadeCy="28%" />
      {home.isPending && <p className="assistente__status">Caricamento…</p>}
      {home.isError && (
        <p className="assistente__status" role="alert">
          I dati dimostrativi non sono disponibili.
        </p>
      )}
      {home.data && (
        <>
          <div className="assistente__header">
            <ScreenHeader organizationName={home.data.organization.name} />
          </div>
          <div className="assistente__heading">
            <h1 className="assistente__title">Assistente</h1>
            <button
              type="button"
              className="assistente__reset"
              aria-label="Azzera conversazione"
              onClick={onReset}
            >
              Azzera
            </button>
          </div>
          <p className="assistente__subtitle">{ASSISTENTE_DEMO_NOTICE}</p>

          <div
            ref={threadRef}
            className="assistente__thread"
            aria-label="Conversazione dimostrativa"
            onScroll={onThreadScroll}
          >
            <ol className="assistente__messages">
              {state.messages.map((message) => (
                <li
                  key={message.id}
                  className={
                    message.role === 'user'
                      ? 'assistente__row assistente__row--user'
                      : 'assistente__row assistente__row--assistant'
                  }
                >
                  <div
                    className={
                      message.role === 'user'
                        ? 'assistente__bubble assistente__bubble--user'
                        : 'assistente__bubble assistente__bubble--assistant'
                    }
                  >
                    <p>{message.content}</p>
                    {message.action && (
                      <Link className="assistente__cta" to={message.action.to}>
                        {message.action.label}
                      </Link>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </div>

          <p className="assistente__sr-only" aria-live="polite">
            {liveMessage}
          </p>

          <div className="assistente__composer">
            <div className="assistente__quick" role="group" aria-label="Azioni rapide">
              {QUICK_ACTIONS.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  className="assistente__chip"
                  onClick={() => onQuickAction(action.id)}
                >
                  {action.label}
                </button>
              ))}
            </div>
            <form className="assistente__form" onSubmit={onSubmit}>
              <label className="assistente__sr-only" htmlFor="assistente-input">
                Messaggio
              </label>
              <textarea
                id="assistente-input"
                className="assistente__input"
                rows={1}
                value={draft}
                placeholder="Scrivi un messaggio"
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onKeyDown}
              />
              <button
                type="submit"
                className="assistente__send"
                aria-label="Invia"
                disabled={!canSend}
              >
                <Send size={18} strokeWidth={1.8} aria-hidden />
              </button>
            </form>
          </div>
        </>
      )}
    </main>
  );
}
