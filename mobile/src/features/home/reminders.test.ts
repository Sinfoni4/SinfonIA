import { describe, expect, it } from 'vitest';

import { homeReminders } from './reminders';

import type { MiniAppSummary } from '@/api/miniapp-summary';

const empty: MiniAppSummary = {
  documents: { confirmed: 0, expected: 0, percent: null },
  practices: [],
  requests: [],
  toConfirm: [],
  deadlines: [],
  feed: [],
};
const deadline = (
  daysLeft: number,
  certainty: 'CONFIRMED' | 'INFORMATIONAL' = 'CONFIRMED',
): MiniAppSummary['deadlines'][number] => ({
  id: `d${daysLeft}`,
  title: 'Dato di prova',
  category: 'OTHER',
  dueDate: '2027-01-01',
  daysLeft,
  certainty,
});
const labels = (summary: Partial<MiniAppSummary>) =>
  homeReminders({ ...empty, ...summary }).map((r) => r.label);

describe('promemoria della Home', () => {
  it('niente in sospeso: nessuna riga', () => {
    expect(labels({})).toEqual([]);
  });

  it('dal più urgente, al massimo quattro, singolare e plurale', () => {
    expect(
      labels({
        deadlines: [deadline(-3), deadline(-1), deadline(0), deadline(7), deadline(8)],
        requests: [
          {
            id: 'r',
            practiceId: 'p',
            practiceName: 'P',
            label: null,
            message: 'm',
            dueDate: null,
          },
        ],
        toConfirm: [{ attachmentId: 'a', practiceId: 'p', practiceName: 'P', fileName: 'f' }],
      }),
    ).toEqual([
      '2 scadenze passate',
      '1 scadenza oggi',
      '1 documento richiesto',
      '1 scadenza nei prossimi 7 giorni',
    ]);
  });

  it('le scadenze solo informative non si contano', () => {
    expect(labels({ deadlines: [deadline(0, 'INFORMATIONAL')] })).toEqual([]);
  });

  it('con un elenco pieno non finge di sapere il numero esatto', () => {
    const deadlines = [deadline(-1), ...Array.from({ length: 19 }, () => deadline(3))];
    expect(labels({ deadlines })).toEqual([
      '1 scadenza passata',
      'Almeno 19 scadenze nei prossimi 7 giorni',
    ]);
  });
});
