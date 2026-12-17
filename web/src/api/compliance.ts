/** Compliance deadlines and practice exports, as the API returns them. */

export type DeadlineCategory =
  | 'DURC'
  | 'SICUREZZA_LAVORO'
  | 'CERTIFICAZIONE_BIO'
  | 'VISITA_MEDICA'
  | 'PATENTINO'
  | 'ALTRO'
  /** Fase 5C: from a rule of the CAP; never chosen by hand. */
  | 'PAC'
  /** Fase 7A-1: the closing date of a call the company follows; never chosen by hand. */
  | 'BANDO'
  | 'RIFIUTI'
  | 'HACCP'
  | 'VITIVINICOLO'
  | 'ACCISE';

export type Deadline = {
  id: string;
  shortId: string;
  category: DeadlineCategory;
  title: string;
  dueDate: string;
  daysLeft: number;
  status: 'OPEN' | 'CLOSED';
  /** Fase 1B; missing on older APIs: confirmed. */
  certainty?: DeadlineCertainty;
  verifiedAt?: string | null;
  userId: string | null;
  notes: string | null;
  closedAt: string | null;
  createdAt: string;
  /** Fase 2C: what the deadline follows, if anything; missing on older APIs. */
  source?: DeadlineSource | null;
};

export type DeadlineSource = {
  kind:
    | 'document'
    | 'practice'
    | 'register'
    | 'tenure'
    | 'equipment'
    | 'pac'
    | 'pac_review'
    | 'pac_action'
    | 'call'
    | 'application'
    | 'waste'
    | 'food_safety'
    | 'food_recall'
    | 'winery'
    | 'excise';
  id: string;
};

/** Fase 2C: where the date of a linked deadline comes from, and where to see it. */
export function sourceLink(source: DeadlineSource): { label: string; to: string | null } {
  switch (source.kind) {
    case 'document':
      return { label: 'Dal documento in archivio', to: `/archivio/${source.id}` };
    case 'practice':
      return { label: 'Dal termine della pratica', to: `/pratiche/${source.id}` };
    case 'register':
      return { label: 'Da una voce di registro', to: null };
    case 'tenure':
      return { label: 'Dai terreni', to: '/terreni' };
    case 'equipment':
      return { label: 'Dalle attrezzature', to: '/attrezzature' };
    case 'pac':
      return { label: 'Da una regola PAC della campagna', to: '/campagne-pac' };
    case 'pac_review':
      return { label: 'Verifica periodica di una campagna PAC (interna)', to: '/campagne-pac' };
    case 'pac_action':
      return { label: 'Azione correttiva di una campagna PAC (interna)', to: '/campagne-pac' };
    case 'call':
      return { label: 'Dalla chiusura di un bando che segui', to: '/bandi' };
    case 'application':
      return {
        label: 'Dalla rendicontazione di una domanda di contributo',
        to: `/bandi/domande/${source.id}`,
      };
    // Fase 7B-2: a FIR, a transporter or plant, a temporary storage, a yearly obligation.
    case 'waste':
      return { label: 'Dai rifiuti', to: '/rifiuti' };
    // Fase 7C-1: the review of a self-control plan.
    case 'food_safety':
      return { label: 'Revisione del piano di autocontrollo (interna)', to: '/haccp' };
    // Fase 7C-3b-1: the communication to the authority of a withdrawal or recall.
    case 'food_recall':
      return { label: 'Da un ritiro o richiamo (termine da scrivere nel richiamo)', to: '/haccp' };
    // Fase 7D-3b: the yearly obligation of a published rule on the cellar.
    // ART-A5: the ADM window of a quarter, or the terms of the credit of a declaration.
    case 'excise':
      return { label: 'Dal rimborso accise gasolio', to: '/rimborso-accise' };
    case 'winery':
      return { label: 'Da una regola vitivinicola pubblicata', to: '/cantina' };
  }
}

/** Fase 2C: one line of the send log. */
export type SendLogEntry = {
  id: string;
  eventType: string;
  notice: string;
  channel: string;
  outcome: SendOutcome;
  error: string | null;
  createdAt: string;
  person: { id: string; label: string } | null;
};

export type SendOutcome = 'SENT' | 'RETRY' | 'FAILED' | 'DEFERRED';

export const OUTCOME_LABELS: Record<SendOutcome, string> = {
  SENT: 'Inviato',
  RETRY: 'Da riprovare',
  FAILED: 'Non inviato',
  DEFERRED: 'Rimandato (fascia di silenzio)',
};

export const CHANNEL_LABELS: Record<string, string> = {
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  webhook: 'Webhook',
  email: 'Email',
};

export const CATEGORY_LABELS: Record<DeadlineCategory, string> = {
  DURC: 'DURC',
  SICUREZZA_LAVORO: 'Formazione sicurezza sul lavoro',
  CERTIFICAZIONE_BIO: 'Certificazione biologica',
  VISITA_MEDICA: 'Visita medica',
  PATENTINO: 'Patentino',
  ALTRO: 'Altro',
  PAC: 'PAC',
  BANDO: 'Bandi e contributi',
  RIFIUTI: 'Rifiuti',
  HACCP: 'HACCP e autocontrollo',
  VITIVINICOLO: 'Cantina e registri vitivinicoli',
  ACCISE: 'Rimborso accise gasolio',
};

/**
 * Fase 1B: how sure a deadline is. Confirmed is reminded as usual, to be checked is reminded
 * saying so, for information only is never reminded nor counted.
 */
export type DeadlineCertainty = 'CONFIRMED' | 'TO_VERIFY' | 'INFORMATIONAL';

export const CERTAINTY_LABELS: Record<DeadlineCertainty, string> = {
  CONFIRMED: 'Confermata',
  TO_VERIFY: 'Da verificare',
  INFORMATIONAL: 'Informativa',
};

export const CERTAINTY_HINTS: Record<DeadlineCertainty, string> = {
  CONFIRMED: 'promemoria come sempre',
  TO_VERIFY: 'promemoria con «da verificare», finché qualcuno la conferma',
  INFORMATIONAL: 'nessun promemoria, non conta tra le scadute',
};

export type DeadlineFilters = {
  status: 'OPEN' | 'CLOSED' | '';
  category: DeadlineCategory | '';
  certainty?: DeadlineCertainty | '';
};

export function deadlinesQuery(filters: DeadlineFilters): string {
  const params = new URLSearchParams({ limit: '200' });
  if (filters.status) params.set('status', filters.status);
  if (filters.category) params.set('category', filters.category);
  if (filters.certainty) params.set('certainty', filters.certainty);
  return `/compliance/deadlines?${params.toString()}`;
}

/** «tra 12 giorni», «oggi», «scaduta da 3 giorni». */
export function daysLabel(daysLeft: number): string {
  if (daysLeft === 0) return 'oggi';
  if (daysLeft === 1) return 'domani';
  if (daysLeft > 1) return `tra ${daysLeft} giorni`;
  return daysLeft === -1 ? 'scaduta da 1 giorno' : `scaduta da ${-daysLeft} giorni`;
}

/** An ISO date (YYYY-MM-DD) as dd/mm/yyyy. */
export function isoToItalian(date: string): string {
  return date.slice(0, 10).split('-').reverse().join('/');
}

export type ExportFilter =
  { type: 'all' } | { type: 'today' } | { type: 'month' } | { type: 'year'; value: number };

export type ExportResult = { title: string; csv: string; count: number };

/** A safe file name for the exported CSV. */
export function exportFileName(title: string): string {
  const base = title
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\w-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  return `${base || 'export-pratiche'}.csv`;
}
