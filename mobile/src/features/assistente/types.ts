/** Tipi locali della chat dimostrativa. Nessuna persistenza, nessuna rete. */
export type ChatRole = 'user' | 'assistant';

export type ChatNavTarget = '/attivita' | '/documenti';

export type ChatNavAction = {
  label: string;
  to: ChatNavTarget;
};

export type ChatMessage = {
  id: string;
  role: ChatRole;
  content: string;
  action?: ChatNavAction;
};

export type QuickActionId = 'deadlines' | 'practices' | 'documents' | 'capabilities';

export type QuickAction = {
  id: QuickActionId;
  label: string;
  userMessage: string;
};

export type AssistantReply = {
  content: string;
  action?: ChatNavAction;
};

export type ConversationState = {
  messages: ChatMessage[];
  nextSeq: number;
};

export type ConversationEvent =
  { type: 'SEND'; text: string } | { type: 'QUICK_ACTION'; id: QuickActionId } | { type: 'RESET' };
