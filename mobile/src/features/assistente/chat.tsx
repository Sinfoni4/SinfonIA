import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { ApiError, describeError, featureOn, type Me } from '@/api/http';
import { useSession } from '@/session/session';

export type ReplyButton = { label: string; answer: string };
type Reply = { text: string; buttons: ReplyButton[] };

export type ChatMessage = {
  id: number;
  from: 'me' | 'assistant' | 'problem';
  text: string;
  buttons: ReplyButton[];
};

/** Quanto scrive al massimo una persona in un messaggio: il limite del server. */
export const MESSAGE_MAX = 2000;

/** Una frase d'esempio che l'organizzazione può davvero usare. */
export function exampleFor(me: Me): string {
  return featureOn(me, 'deadlines')
    ? 'crea una scadenza per il DURC il 31 dicembre'
    : 'crea una pratica per il nuovo trattore';
}
/** Una domanda libera passa dall'intelligenza artificiale, che può impiegare più di 30 secondi. */
const CHAT_TIMEOUT_MS = 75_000;

type Chat = {
  messages: ChatMessage[];
  /** Si aspetta la risposta: un messaggio alla volta. */
  waiting: boolean;
  /** I pulsanti dell'ultima risposta: quelli vecchi non rispondono più a nulla. */
  buttons: ReplyButton[];
  /** `sent` è ciò che riceve l'assistente, se diverso da ciò che si legge. */
  send: (shown: string, sent?: string) => void;
};

const ChatContext = createContext<Chat | null>(null);

function problemOf(err: unknown): string {
  // Senza risposta non si sa se è stato scritto qualcosa: non si rimanda da soli.
  if (err instanceof ApiError && err.status === 0 && err.code !== 'OFFLINE') {
    return 'Non è arrivata la risposta, e il messaggio potrebbe essere stato ricevuto. Se chiedevi di registrare qualcosa, controlla prima di rimandarlo.';
  }
  if (err instanceof ApiError && err.status === 404) {
    return 'L’assistente non è disponibile su questo server.';
  }
  return describeError(err);
}

/**
 * La conversazione con l'assistente, la stessa del bot. Sta solo in memoria: chiudendo l'app,
 * uscendo o cambiando organizzazione non ne resta nulla sul telefono.
 */
export function ChatProvider({ children }: { children: ReactNode }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [waiting, setWaiting] = useState(false);
  const nextId = useRef(0);
  // Subito, non al prossimo disegno: due tocchi veloci su «Sì» sono un solo messaggio.
  const busy = useRef(false);

  const add = useCallback(
    (from: ChatMessage['from'], text: string, buttons: ReplyButton[] = []) => {
      const id = nextId.current++;
      setMessages((list) => [...list, { id, from, text, buttons }]);
    },
    [],
  );

  const send = useCallback(
    (shown: string, sent = shown) => {
      const text = sent.trim().slice(0, MESSAGE_MAX);
      if (!text || busy.current) return;
      busy.current = true;
      setWaiting(true);
      add('me', shown.trim());
      api<{ replies: Reply[] }>('/miniapp/chat', {
        method: 'POST',
        body: { text },
        timeoutMs: CHAT_TIMEOUT_MS,
      })
        .then(({ replies }) => {
          for (const reply of replies) add('assistant', reply.text, reply.buttons);
          if (replies.length === 0) add('problem', 'L’assistente non ha risposto: riprova.');
        })
        .catch((err: unknown) => add('problem', problemOf(err)))
        .finally(() => {
          busy.current = false;
          setWaiting(false);
          // L'assistente può aver scritto qualcosa: le altre schermate rileggono.
          void queryClient.invalidateQueries();
        });
    },
    [api, add, queryClient],
  );

  const value = useMemo<Chat>(() => {
    const lastMine = messages.map((m) => m.from).lastIndexOf('me');
    const buttons = waiting ? [] : messages.slice(lastMine + 1).flatMap((m) => m.buttons);
    return { messages, waiting, buttons, send };
  }, [messages, waiting, send]);
  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChat(): Chat {
  const chat = useContext(ChatContext);
  if (!chat) throw new Error('useChat fuori da ChatProvider');
  return chat;
}
