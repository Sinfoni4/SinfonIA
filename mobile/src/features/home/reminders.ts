import type { MiniAppSummary } from '@/api/miniapp-summary';
import type { HomeReminder } from '@/api/types';

/** Il server manda al massimo 20 voci per elenco: oltre, il numero esatto non si conosce. */
const LIST = 20;
const SHOWN = 4;

function line(id: string, count: number, one: string, many: string, more = false): HomeReminder[] {
  if (count === 0) return [];
  return [{ id, label: `${more ? 'Almeno ' : ''}${count} ${count === 1 ? one : many}` }];
}

/**
 * Che cosa aspetta la persona, dal più urgente: al massimo quattro righe. Solo conti di ciò che il
 * server ha mandato, che è già limitato a ciò che la persona può vedere.
 */
export function homeReminders(summary: MiniAppSummary): HomeReminder[] {
  const { deadlines, requests, toConfirm, practices } = summary;
  // Le scadenze solo informative si elencano, non si contano (come nella Mini App).
  const counted = deadlines.filter((d) => d.certainty !== 'INFORMATIONAL');
  const among = (test: (days: number) => boolean) => {
    const last = deadlines.at(-1);
    return {
      count: counted.filter((d) => test(d.daysLeft)).length,
      // L'elenco è in ordine di data: se è pieno, può mancare qualcosa solo dall'ultima in poi.
      more: deadlines.length >= LIST && last !== undefined && test(last.daysLeft),
    };
  };
  const overdue = among((d) => d < 0);
  const today = among((d) => d === 0);
  const week = among((d) => d > 0 && d <= 7);
  return [
    ...line('overdue', overdue.count, 'scadenza passata', 'scadenze passate', overdue.more),
    ...line('today', today.count, 'scadenza oggi', 'scadenze oggi', today.more),
    ...line(
      'requests',
      requests.length,
      'documento richiesto',
      'documenti richiesti',
      requests.length >= LIST,
    ),
    ...line(
      'week',
      week.count,
      'scadenza nei prossimi 7 giorni',
      'scadenze nei prossimi 7 giorni',
      week.more,
    ),
    ...line(
      'to-confirm',
      toConfirm.length,
      'documento da verificare',
      'documenti da verificare',
      toConfirm.length >= LIST,
    ),
    ...line(
      'practices',
      practices.length,
      'pratica aperta',
      'pratiche aperte',
      practices.length >= LIST,
    ),
  ].slice(0, SHOWN);
}
