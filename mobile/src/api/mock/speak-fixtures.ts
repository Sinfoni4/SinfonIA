import type { SpeakFixture } from '../../features/parla/types';

/**
 * Fixture dimostrative per Parla.
 * Nessun dato personale reale, nessuna interpretazione automatica.
 * La bozza è precompilata: modificare la trascrizione non rielabora i campi.
 */
export const SPEAK_FIXTURE: SpeakFixture = {
  transcript:
    'Ricordami di verificare i documenti della pratica di esempio entro lunedì 28 dicembre 2026.',
  draft: {
    kind: 'Promemoria',
    title: 'Verificare documenti pratica di esempio',
    scope: 'Organizzazione attiva',
    dueLabel: 'lunedì 28 dicembre 2026',
    description:
      'Controllare i documenti dimostrativi della pratica di esempio entro lunedì 28 dicembre 2026.',
    origin: 'Simulazione vocale',
  },
};
