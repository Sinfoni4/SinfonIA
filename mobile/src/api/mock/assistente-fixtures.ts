import type { AssistantReply, ChatMessage, QuickAction } from '../../features/assistente/types';

/** Testi dimostrativi. Nessun dato reale e nessuna consultazione di archivi. */
export const ASSISTENTE_DEMO_NOTICE = 'Modalità dimostrativa: le risposte sono predefinite.';

export const ASSISTENTE_WELCOME: ChatMessage = {
  id: 'assistant-welcome',
  role: 'assistant',
  content:
    'Ciao! Sono l’Assistente SinfonIA. Posso aiutarti a consultare attività, scadenze e documenti della tua organizzazione.',
};

export const ASSISTENTE_GENERIC_REPLY =
  'Questa versione è dimostrativa e non interpreta ancora richieste libere. Puoi utilizzare le azioni rapide per esplorare le funzionalità.';

export const ASSISTENTE_OPERATIONAL_REPLY =
  'Questa versione è dimostrativa: non posso creare, modificare o eliminare attività, pratiche, scadenze o documenti. Nessuna operazione è stata eseguita.';

export const QUICK_ACTIONS: readonly QuickAction[] = [
  { id: 'deadlines', label: 'Le mie scadenze', userMessage: 'Le mie scadenze' },
  { id: 'practices', label: 'Pratiche da seguire', userMessage: 'Pratiche da seguire' },
  { id: 'documents', label: 'Documenti disponibili', userMessage: 'Documenti disponibili' },
  { id: 'capabilities', label: 'Cosa posso fare?', userMessage: 'Cosa posso fare?' },
];

export const QUICK_ACTION_REPLIES: Record<QuickAction['id'], AssistantReply> = {
  deadlines: {
    content:
      'Questa è una simulazione. Puoi consultare le scadenze di esempio nella sezione Attività.',
    action: { label: 'Apri Attività', to: '/attivita' },
  },
  practices: {
    content:
      'Nella demo sono disponibili alcune pratiche di esempio. Puoi visualizzarle nella sezione Attività.',
    action: { label: 'Vai alle pratiche', to: '/attivita' },
  },
  documents: {
    content:
      'Puoi consultare le pratiche e le checklist documentali dimostrative nella sezione Documenti. I dati sono di esempio e non corrispondono a documenti reali.',
    action: { label: 'Apri Documenti', to: '/documenti' },
  },
  capabilities: {
    content:
      'In questa demo posso mostrare risposte predefinite alle azioni rapide e proporti di aprire sezioni già disponibili, come Attività e Documenti. Non consulto dati reali, non creo attività e non carico documenti.',
  },
};

/** Frasi operative riconosciute in modo deterministico, senza interpretazione semantica. */
export const OPERATIONAL_PHRASES = [
  'crea una pratica',
  'elimina un documento',
  'aggiorna una scadenza',
] as const;
