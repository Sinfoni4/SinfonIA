import type { MiniAppSummary } from './miniapp-summary';
import type { OrganizationSummary } from './types';

/**
 * Tipi di presentazione per la schermata Attività.
 *
 * MiniAppSummary non include un calendario già composto, né gli stati visivi
 * «scaduta / imminente / da fare / completata», né le voci completate.
 * Quei campi sono di presentazione: il mock li fornisce già pronti.
 *
 * Mappatura futura (solo traduzione, nessuna regola autorizzativa):
 * - organization ← GET /auth/me (nome dell'organizzazione corrente)
 * - practices / deadlines / requests / documents ← GET /miniapp/summary
 * - featuredPractice ← prima pratica di MiniAppSummary.practices
 * - avanzamento documentale ← practices[].documents.confirmed / expected
 * - Da fare ← deadlines + requests, con etichette già calcolate dal backend
 *   (`daysLeft`) senza ricalcolare permessi o perimetro
 * - settimana ← helper di sola UI sui dueDate già restituiti
 * - stato «completata» ← non presente in MiniAppSummary; servirà un campo
 *   esplicito del backend, da non inventare lato client
 */
export type ActivityTodoStatus = 'overdue' | 'upcoming' | 'todo' | 'done';

export type ActivityTodo = {
  id: string;
  title: string;
  detail: string | null;
  dueDate: string | null;
  status: ActivityTodoStatus;
  statusLabel: string;
};

export type ActivityFeaturedPractice = {
  id: string;
  name: string;
  statusLabel: string;
  documentsLabel: string;
};

export type ActivityDayPlan = {
  iso: string;
  deadlineCount: number;
  practiceCount: number;
  featuredPractice: ActivityFeaturedPractice | null;
  todos: ActivityTodo[];
};

export type ActivityPayload = {
  organization: OrganizationSummary;
  today: string;
  days: ActivityDayPlan[];
  /** Conservato per la futura mappatura da GET /miniapp/summary. */
  sourceSummary: MiniAppSummary;
};

export const PRACTICE_STATUS_LABELS: Record<MiniAppSummary['practices'][number]['status'], string> =
  {
    DRAFT: 'Bozza',
    CREATED: 'Aperta',
    VALIDATED: 'Validata',
    SUBMITTED: 'Inviata',
    FAILED: 'Non riuscita',
    COMPLETED: 'Completata',
    CANCELLED: 'Annullata',
  };

export const TODO_STATUS_LABELS: Record<ActivityTodoStatus, string> = {
  overdue: 'Scaduta',
  upcoming: 'Imminente',
  todo: 'Da fare',
  done: 'Completata',
};
