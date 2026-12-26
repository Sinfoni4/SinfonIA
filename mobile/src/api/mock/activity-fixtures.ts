import { isoDay, weekOf } from '../../features/attivita/week';

import { HOME_FIXTURE } from './fixtures';

import type { ActivityDayPlan, ActivityPayload, ActivityTodo } from '../activity';
import type { MiniAppSummary } from '../miniapp-summary';

function addDays(iso: string, amount: number): string {
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(year, month - 1, day + amount);
  return isoDay(date);
}

function todo(
  id: string,
  title: string,
  detail: string | null,
  dueDate: string | null,
  status: ActivityTodo['status'],
  statusLabel: string,
): ActivityTodo {
  return { id, title, detail, dueDate, status, statusLabel };
}

/** Riepilogo fittizio allineato ai campi verificati di MiniAppSummary. */
export function buildDemoSummary(todayIso: string): MiniAppSummary {
  return {
    documents: { confirmed: 0, expected: 4, percent: 0 },
    practices: [
      {
        id: 'prac-demo-1',
        name: 'Pratica di esempio 2027',
        status: 'CREATED',
        documents: { confirmed: 0, expected: 4 },
        openRequests: 1,
      },
      {
        id: 'prac-demo-2',
        name: 'Fascicolo interno demo',
        status: 'CREATED',
        documents: { confirmed: 2, expected: 3 },
        openRequests: 0,
      },
    ],
    requests: [
      {
        id: 'req-demo-1',
        practiceId: 'prac-demo-1',
        practiceName: 'Pratica di esempio 2027',
        label: 'Documento interno',
        message: 'Manca un documento dimostrativo',
        dueDate: addDays(todayIso, 4),
      },
    ],
    toConfirm: [],
    deadlines: [
      {
        id: 'ddl-demo-1',
        title: 'Controllo periodico interno',
        category: 'ALTRO',
        dueDate: addDays(todayIso, -2),
        daysLeft: -2,
        certainty: 'CONFIRMED',
      },
      {
        id: 'ddl-demo-2',
        title: 'Verifica documenti interni',
        category: 'ALTRO',
        dueDate: addDays(todayIso, 4),
        daysLeft: 4,
        certainty: 'CONFIRMED',
      },
      {
        id: 'ddl-demo-3',
        title: 'Rinnovo attestato interno',
        category: 'ALTRO',
        dueDate: todayIso,
        daysLeft: 0,
        certainty: 'CONFIRMED',
      },
      {
        id: 'ddl-demo-4',
        title: 'Aggiornamento fascicolo interno',
        category: 'ALTRO',
        dueDate: todayIso,
        daysLeft: 0,
        certainty: 'TO_VERIFY',
      },
    ],
    feed: [],
  };
}

function todosFor(todayIso: string, iso: string): ActivityTodo[] {
  if (iso !== todayIso) {
    if (iso === addDays(todayIso, 4)) {
      return [
        todo(
          `todo-${iso}-1`,
          'Verifica documenti interni',
          'Impegno dimostrativo',
          iso,
          'upcoming',
          'Tra 4 giorni',
        ),
      ];
    }
    return [];
  }

  return [
    todo(
      'todo-today-1',
      'Controllo periodico interno',
      'Scaduto',
      addDays(todayIso, -2),
      'overdue',
      'Scaduta',
    ),
    todo(
      'todo-today-2',
      'Verifica documenti interni',
      'Impegno dimostrativo',
      addDays(todayIso, 4),
      'upcoming',
      'Tra 4 giorni',
    ),
    todo(
      'todo-today-3',
      'Rinnovo attestato interno',
      'Chiuso in demo',
      todayIso,
      'done',
      'Completata',
    ),
    todo('todo-today-4', 'Aggiornamento fascicolo interno', null, todayIso, 'todo', 'Da fare'),
  ];
}

export function buildActivityFixture(today = new Date()): ActivityPayload {
  const todayIso = isoDay(today);
  const summary = buildDemoSummary(todayIso);
  const featured = {
    id: summary.practices[0].id,
    name: summary.practices[0].name,
    statusLabel: 'Aperta',
    documentsLabel: `${summary.practices[0].documents.confirmed} di ${summary.practices[0].documents.expected} documenti`,
  };

  const days: ActivityDayPlan[] = weekOf(today).map((day) => {
    const todos = todosFor(todayIso, day.iso);
    const isToday = day.iso === todayIso;
    return {
      iso: day.iso,
      deadlineCount: isToday ? 4 : todos.length,
      practiceCount: isToday ? 2 : 0,
      featuredPractice: isToday ? featured : null,
      todos,
    };
  });

  return {
    organization: { ...HOME_FIXTURE.organization },
    today: todayIso,
    days,
    sourceSummary: summary,
  };
}
