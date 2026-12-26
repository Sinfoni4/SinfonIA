import type { HomePayload } from '../types';

/** Dati fittizi: nessuna organizzazione reale. */
export const HOME_FIXTURE: HomePayload = {
  organization: {
    orgId: 'org-demo-001',
    name: 'Cooperativa Esempio',
  },
  reminders: [
    { id: 'rem-1', label: '2 bozze da verificare' },
    { id: 'rem-2', label: 'Scadenze di oggi' },
    { id: 'rem-3', label: 'Attività programmate' },
    { id: 'rem-4', label: 'Documenti da firmare' },
  ],
};
