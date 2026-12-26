import type { PracticeDocumentSummary } from '../../features/documenti/types';

/**
 * Fixture documentali fittizie per Cooperativa Esempio.
 * I riferimenti DEMO-DOC non sono protocolli reali.
 */
export const DOCUMENTI_FIXTURES: PracticeDocumentSummary[] = [
  {
    id: 'prac-doc-001',
    title: 'Fascicolo organizzativo',
    reference: 'DEMO-DOC-001',
    sector: 'Organizzazione',
    note: 'Checklist dimostrativa del fascicolo interno. Nessun documento reale è allegato.',
    documents: [
      {
        id: 'doc-001-a',
        title: 'Documento identificativo',
        status: 'present',
        practiceId: 'prac-doc-001',
        category: 'Identità',
        description: 'Copia dimostrativa già presente nel fascicolo di esempio.',
        dateLabel: '12 dicembre 2026',
      },
      {
        id: 'doc-001-b',
        title: 'Attestazione interna',
        status: 'review',
        practiceId: 'prac-doc-001',
        category: 'Attestazioni',
        description: 'Documento dimostrativo in attesa di verifica locale.',
        dateLabel: '15 dicembre 2026',
      },
      {
        id: 'doc-001-c',
        title: 'Allegato integrativo',
        status: 'missing',
        practiceId: 'prac-doc-001',
        category: 'Allegati',
        description: 'Allegato di esempio non presente nella demo.',
      },
    ],
  },
  {
    id: 'prac-doc-002',
    title: 'Verifica periodica',
    reference: 'DEMO-DOC-002',
    sector: 'Controlli interni',
    note: 'Pratica dimostrativa di controllo periodico. Nessuna verifica reale è stata eseguita.',
    documents: [
      {
        id: 'doc-002-a',
        title: 'Verbale di verifica',
        status: 'present',
        practiceId: 'prac-doc-002',
        category: 'Verbali',
        description: 'Verbale dimostrativo già disponibile in elenco.',
        dateLabel: '8 dicembre 2026',
      },
      {
        id: 'doc-002-b',
        title: 'Scheda di controllo',
        status: 'present',
        practiceId: 'prac-doc-002',
        category: 'Controlli',
        description: 'Scheda dimostrativa completa per la pratica di esempio.',
        dateLabel: '8 dicembre 2026',
      },
      {
        id: 'doc-002-c',
        title: 'Dichiarazione integrativa',
        status: 'missing',
        practiceId: 'prac-doc-002',
        category: 'Dichiarazioni',
        description: 'Dichiarazione di esempio ancora mancante.',
      },
    ],
  },
  {
    id: 'prac-doc-003',
    title: 'Aggiornamento documentale',
    reference: 'DEMO-DOC-003',
    sector: 'Amministrazione',
    note: 'Aggiornamento dimostrativo. Gli stati non possono essere modificati in questa fase.',
    documents: [
      {
        id: 'doc-003-a',
        title: 'Modulo aggiornamento',
        status: 'present',
        practiceId: 'prac-doc-003',
        category: 'Moduli',
        description: 'Modulo dimostrativo già presente.',
        dateLabel: '18 dicembre 2026',
      },
      {
        id: 'doc-003-b',
        title: 'Documento di supporto',
        status: 'review',
        practiceId: 'prac-doc-003',
        category: 'Supporto',
        description: 'Documento dimostrativo da verificare.',
        dateLabel: '18 dicembre 2026',
      },
      {
        id: 'doc-003-c',
        title: 'Conferma finale',
        status: 'review',
        practiceId: 'prac-doc-003',
        category: 'Conferme',
        description: 'Conferma dimostrativa ancora da verificare.',
      },
    ],
  },
];
