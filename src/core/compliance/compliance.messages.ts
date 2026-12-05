import { formatItalianDate, parseIsoDate } from './compliance.dates.js';
import { COMPLIANCE_CATEGORY_LABELS } from './compliance.service.js';

import type { ComplianceReminderPayload } from './compliance.service.js';

function whenText(daysLeft: number): string {
  if (daysLeft < 0) {
    const days = -daysLeft;
    return `è scaduta da ${days} ${days === 1 ? 'giorno' : 'giorni'}`;
  }
  if (daysLeft === 0) return 'scade oggi';
  if (daysLeft === 1) return 'scade domani';
  return `scade tra ${daysLeft} giorni`;
}

/**
 * Fase 6A-2: the text of an overdue CAP deadline for a delegate (a CAA): which company, what and
 * when. No command to close it: closing a deadline stays with the company.
 */
export function formatDelegateReminderMessage(
  payload: ComplianceReminderPayload,
  company: string,
): string {
  const dueDate = parseIsoDate(payload.dueDate);
  return [
    `⚠️ Sollecito per ${company}: scadenza ${COMPLIANCE_CATEGORY_LABELS[payload.category]} ${whenText(payload.daysLeft)} e non è ancora chiusa`,
    `📌 ${payload.title}`,
    ...(payload.certainty === 'TO_VERIFY'
      ? ['🔎 Da verificare: la data non è ancora stata confermata']
      : []),
    `📅 ${dueDate ? formatItalianDate(dueDate) : payload.dueDate}`,
    '',
    'Ti arriva perché l’azienda ti ha delegato le campagne PAC e ha scelto di avvisarti.',
  ].join('\n');
}

/** Telegram text of a deadline reminder. */
export function formatReminderMessage(payload: ComplianceReminderPayload): string {
  const icon = payload.daysLeft <= 1 ? '⚠️' : '⏰';
  const dueDate = parseIsoDate(payload.dueDate);
  // Fase 2C-2: a «sollecito» says that the deadline is still open after its date.
  const overdue = payload.thresholdDays < 0;
  return [
    overdue
      ? `${icon} Sollecito: scadenza ${COMPLIANCE_CATEGORY_LABELS[payload.category]} ${whenText(payload.daysLeft)} e non è ancora chiusa`
      : `${icon} Scadenza ${COMPLIANCE_CATEGORY_LABELS[payload.category]}: ${whenText(payload.daysLeft)}`,
    `📌 ${payload.title}`,
    // Fase 1B: a deadline not yet confirmed says so, it is reminded all the same.
    ...(payload.certainty === 'TO_VERIFY'
      ? ['🔎 Da verificare: la data non è ancora stata confermata']
      : []),
    `📅 ${dueDate ? formatItalianDate(dueDate) : payload.dueDate}`,
    '',
    `Quando è rinnovata: "chiudi scadenza ${payload.deadlineId.slice(0, 8)}"`,
  ].join('\n');
}
