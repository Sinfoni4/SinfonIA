import type {
  AssistantReply,
  ConversationEvent,
  ConversationState,
  QuickAction,
} from './assistente-types';

import {
  ASSISTENTE_GENERIC_REPLY,
  ASSISTENTE_OPERATIONAL_REPLY,
  ASSISTENTE_WELCOME,
  OPERATIONAL_PHRASES,
  QUICK_ACTIONS,
  QUICK_ACTION_REPLIES,
} from '@/api/mock/assistente-fixtures';

export const INITIAL_CONVERSATION: ConversationState = {
  messages: [ASSISTENTE_WELCOME],
  nextSeq: 1,
};

export function normalizeUserText(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

function lookupKey(text: string): string {
  return normalizeUserText(text).toLocaleLowerCase('it-IT');
}

export function findQuickAction(text: string): QuickAction | undefined {
  const key = lookupKey(text);
  return QUICK_ACTIONS.find(
    (action) => lookupKey(action.label) === key || lookupKey(action.userMessage) === key,
  );
}

export function isOperationalRequest(text: string): boolean {
  const key = lookupKey(text);
  return OPERATIONAL_PHRASES.some((phrase) => key === phrase || key.includes(phrase));
}

export function replyForUserText(text: string): AssistantReply {
  const quick = findQuickAction(text);
  if (quick) return QUICK_ACTION_REPLIES[quick.id];
  if (isOperationalRequest(text)) return { content: ASSISTENTE_OPERATIONAL_REPLY };
  return { content: ASSISTENTE_GENERIC_REPLY };
}

function nextMessageId(role: 'user' | 'assistant', seq: number): string {
  return `${role}-${seq}`;
}

function appendExchange(
  state: ConversationState,
  userText: string,
  reply: AssistantReply,
): ConversationState {
  const userSeq = state.nextSeq;
  const assistantSeq = state.nextSeq + 1;
  return {
    nextSeq: state.nextSeq + 2,
    messages: [
      ...state.messages,
      {
        id: nextMessageId('user', userSeq),
        role: 'user',
        content: userText,
      },
      {
        id: nextMessageId('assistant', assistantSeq),
        role: 'assistant',
        content: reply.content,
        action: reply.action,
      },
    ],
  };
}

/** Transizioni locali e reversibili. Nessuna persistenza, nessuna rete, nessun NLP. */
export function reduceConversation(
  state: ConversationState,
  event: ConversationEvent,
): ConversationState {
  switch (event.type) {
    case 'SEND': {
      const text = normalizeUserText(event.text);
      if (!text) return state;
      return appendExchange(state, text, replyForUserText(text));
    }
    case 'QUICK_ACTION': {
      const action = QUICK_ACTIONS.find((item) => item.id === event.id);
      if (!action) return state;
      return appendExchange(state, action.userMessage, QUICK_ACTION_REPLIES[action.id]);
    }
    case 'RESET':
      return {
        messages: [{ ...ASSISTENTE_WELCOME }],
        nextSeq: 1,
      };
    default:
      return state;
  }
}
