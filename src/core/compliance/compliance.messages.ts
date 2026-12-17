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

/**
 * ART-A5: a reminder of an excise deadline to a person of the association with the delegation on
 * the excise refund, with the name of the company; it says so when the delegation ends first.
 */
export function formatExciseDelegateReminderMessage(
  payload: ComplianceReminderPayload,
  company: string,
  delegationEnds: Date,
): string {
  const dueDate = parseIsoDate(payload.dueDate);
  const endsFirst = dueDate !== null && delegationEnds.getTime() < dueDate.getTime();
  return [
    `${payload.thresholdDays < 0 ? '⚠️ Sollecito' : '⏰ Promemoria'} per ${company}: scadenza ${COMPLIANCE_CATEGORY_LABELS[payload.category]} ${whenText(payload.daysLeft)}`,
    `📌 ${payload.title}`,
    ...(payload.certainty === 'TO_VERIFY'
      ? ['🔎 Da verificare: la data non è ancora stata confermata']
      : []),
    `📅 ${dueDate ? formatItalianDate(dueDate) : payload.dueDate}`,
    ...(endsFirst
      ? [
          `❗ La delega di ${company} finisce il ${formatItalianDate(delegationEnds)}, prima della scadenza: chiedi di rinnovarla.`,
        ]
      : []),
    '',
    'Ti arriva perché l’azienda ti ha delegato il rimborso accise.',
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
