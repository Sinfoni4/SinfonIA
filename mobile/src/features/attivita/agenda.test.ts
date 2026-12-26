import { describe, expect, it } from 'vitest';

import { agendaItems, daysBetween, whenLabel } from './agenda';

import type { MiniAppSummary } from '@/api/miniapp-summary';

const EMPTY: MiniAppSummary = {
  documents: { confirmed: 0, expected: 0, percent: null },
  practices: [],
  requests: [],
  toConfirm: [],
  deadlines: [],
  feed: [],
};
const deadline = (id: string, dueDate: string, daysLeft: number) => ({
  id,
  title: id,
  category: 'OTHER',
  dueDate,
  daysLeft,
});

describe('agendaItems (M9)', () => {
  it('mette in ordine di data scadenze e richieste, e in fondo ciò che non ha data', () => {
    const items = agendaItems(
      {
        ...EMPTY,
        deadlines: [deadline('passata', '2026-12-20', -6), deadline('dopo', '2027-01-20', 25)],
        requests: [
          {
            id: 'r',
            practiceId: 'p',
            practiceName: 'Pratica',
            label: 'Visura',
            message: 'Serve la visura',
            dueDate: '2026-12-27',
          },
        ],
        toConfirm: [{ attachmentId: 'a', practiceId: 'p', practiceName: 'P', fileName: 'f.pdf' }],
      },
      '2026-12-26',
    );
    expect(items.map((i) => [i.title, i.badge, i.tone])).toEqual([
      ['passata', 'Scaduta da 6 giorni', 'overdue'],
      ['Manda: Visura', 'Domani', 'upcoming'],
      ['dopo', 'Tra 25 giorni', 'todo'],
      ['Controlla f.pdf', 'Da verificare', 'todo'],
    ]);
    expect(items.map((i) => i.practiceId)).toEqual([null, 'p', null, 'p']);
  });

  it('una scadenza solo informativa non mette fretta', () => {
    const [item] = agendaItems(
      { ...EMPTY, deadlines: [{ ...deadline('x', '2026-12-26', 0), certainty: 'INFORMATIONAL' }] },
      '2026-12-26',
    );
    expect(item.tone).toBe('todo');
    expect(item.detail).toContain('solo informativa');
  });

  it('conta i giorni anche a cavallo dell’ora legale', () => {
    expect(daysBetween('2026-03-28', '2026-03-30')).toBe(2);
    expect([-1, 0, 1].map(whenLabel)).toEqual(['Scaduta ieri', 'Oggi', 'Domani']);
  });
});
