import { describe, expect, it } from 'vitest';

import {
  INITIAL_CONVERSATION,
  findQuickAction,
  isOperationalRequest,
  reduceConversation,
  replyForUserText,
} from './conversation';

import {
  ASSISTENTE_GENERIC_REPLY,
  ASSISTENTE_OPERATIONAL_REPLY,
  ASSISTENTE_WELCOME,
  QUICK_ACTION_REPLIES,
} from '@/api/mock/assistente-fixtures';

describe('conversation M4', () => {
  it('parte dal messaggio iniziale dimostrativo', () => {
    expect(INITIAL_CONVERSATION.messages).toEqual([ASSISTENTE_WELCOME]);
    expect(INITIAL_CONVERSATION.messages[0]?.id).toBe('assistant-welcome');
  });

  it('riconosce solo le azioni rapide in modo deterministico', () => {
    expect(findQuickAction('  Le mie scadenze  ')?.id).toBe('deadlines');
    expect(findQuickAction('testo libero')).toBeUndefined();
    expect(replyForUserText('Le mie scadenze')).toEqual(QUICK_ACTION_REPLIES.deadlines);
    expect(replyForUserText('Documenti disponibili')).toEqual(QUICK_ACTION_REPLIES.documents);
    expect(QUICK_ACTION_REPLIES.documents.action).toEqual({
      label: 'Apri Documenti',
      to: '/documenti',
    });
    expect(replyForUserText('Qualcosa di nuovo')).toEqual({ content: ASSISTENTE_GENERIC_REPLY });
  });

  it('non tratta le richieste operative come eseguite', () => {
    expect(isOperationalRequest('crea una pratica')).toBe(true);
    expect(replyForUserText('elimina un documento')).toEqual({
      content: ASSISTENTE_OPERATIONAL_REPLY,
    });
    expect(replyForUserText('aggiorna una scadenza').content).not.toMatch(
      /aggiornata|salvata|completata/i,
    );
  });

  it('ignora i messaggi vuoti e azzera la conversazione', () => {
    const afterEmpty = reduceConversation(INITIAL_CONVERSATION, { type: 'SEND', text: '   ' });
    expect(afterEmpty).toBe(INITIAL_CONVERSATION);

    const afterSend = reduceConversation(INITIAL_CONVERSATION, {
      type: 'SEND',
      text: 'Messaggio libero di prova',
    });
    expect(afterSend.messages).toHaveLength(3);
    expect(afterSend.messages[1]?.role).toBe('user');
    expect(afterSend.messages[2]?.content).toBe(ASSISTENTE_GENERIC_REPLY);

    const reset = reduceConversation(afterSend, { type: 'RESET' });
    expect(reset).toEqual(INITIAL_CONVERSATION);
  });
});
