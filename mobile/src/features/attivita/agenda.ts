import type { MiniAppSummary } from '@/api/miniapp-summary';

import { dayLabel } from '@/api/practices';

export type AgendaItem = {
  id: string;
  kind: 'deadline' | 'request' | 'confirm';
  title: string;
  detail: string | null;
  /** `YYYY-MM-DD`; assente per ciò che non ha una data. */
  date: string | null;
  badge: string;
  tone: 'overdue' | 'upcoming' | 'todo';
  practiceId: string | null;
};

const DAY = 86_400_000;
/** Entro questi giorni una data è «imminente». */
const SOON = 7;

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
}

export function whenLabel(days: number): string {
  if (days < 0) return days === -1 ? 'Scaduta ieri' : `Scaduta da ${-days} giorni`;
  if (days === 0) return 'Oggi';
  if (days === 1) return 'Domani';
  return `Tra ${days} giorni`;
}

const tone = (days: number) => (days < 0 ? 'overdue' : days <= SOON ? 'upcoming' : 'todo');

/**
 * Ciò che resta da fare, dalla data più vicina; in fondo ciò che non ha una data. Il server manda
 * solo cose ancora aperte: qui non esiste «completata».
 */
export function agendaItems(summary: MiniAppSummary, today: string): AgendaItem[] {
  const deadlines = summary.deadlines.map((d): AgendaItem => {
    const informational = d.certainty === 'INFORMATIONAL';
    const note = informational
      ? ' · solo informativa'
      : d.certainty === 'TO_VERIFY'
        ? ' · data da verificare'
        : '';
    return {
      id: `d-${d.id}`,
      kind: 'deadline',
      title: d.title,
      detail: `Scadenza del ${dayLabel(d.dueDate)}${note}`,
      date: d.dueDate,
      badge: whenLabel(d.daysLeft),
      tone: informational ? 'todo' : tone(d.daysLeft),
      practiceId: null,
    };
  });
  const requests = summary.requests.map((r): AgendaItem => {
    const days = r.dueDate ? daysBetween(today, r.dueDate) : null;
    return {
      id: `r-${r.id}`,
      kind: 'request',
      title: `Manda: ${r.label ?? r.message}`,
      detail: r.practiceName,
      date: r.dueDate,
      badge: days === null ? 'Da mandare' : whenLabel(days),
      tone: days === null ? 'todo' : tone(days),
      practiceId: r.practiceId,
    };
  });
  const confirm = summary.toConfirm.map((c): AgendaItem => ({
    id: `c-${c.attachmentId}`,
    kind: 'confirm',
    title: `Controlla ${c.fileName}`,
    detail: c.practiceName,
    date: null,
    badge: 'Da verificare',
    tone: 'todo',
    practiceId: c.practiceId,
  }));
  return [...deadlines, ...requests, ...confirm].sort((a, b) =>
    (a.date ?? '9999').localeCompare(b.date ?? '9999'),
  );
}
