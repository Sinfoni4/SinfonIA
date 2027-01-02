import { authorize, permits, scopedUserId } from '../../core/authz/authorization.service.js';
import {
  DEFAULT_REMINDER_DAYS,
  formatItalianDate,
  parseIsoDate,
} from '../../core/compliance/compliance.dates.js';
import {
  COMPLIANCE_CATEGORY_LABELS,
  DEADLINE_CERTAINTY_LABELS,
} from '../../core/compliance/compliance.service.js';
import { ComplianceValidationError } from '../../core/errors/compliance.errors.js';
import { featureEnabled } from '../../core/features/features.js';
import { NotFoundError } from '../../data/errors/errors.js';

import type { CustomPermissions } from '../../core/authz/permissions.js';
import type { ComplianceCommand } from '../../core/compliance/compliance.commands.js';
import type {
  ComplianceDeadlineView,
  ComplianceService,
} from '../../core/compliance/compliance.service.js';
import type { UserRole } from '@prisma/client';

const LIST_LIMIT = 15;

function dueText(deadline: ComplianceDeadlineView): string {
  const date = formatItalianDate(parseIsoDate(deadline.dueDate)!);
  if (deadline.daysLeft < 0) return `${date} — scaduta`;
  if (deadline.daysLeft === 0) return `${date} — oggi`;
  if (deadline.daysLeft === 1) return `${date} — domani`;
  return `${date} — tra ${deadline.daysLeft} giorni`;
}

/**
 * The reminders still to come for a deadline `daysLeft` away (the one due now, if any, is sent
 * right after registration), e.g. "a 1 giorno e il giorno della scadenza". Fase 2C-2: on the days
 * the organization chose.
 */
export function upcomingRemindersText(
  daysLeft: number,
  reminderDays: readonly number[] = DEFAULT_REMINDER_DAYS,
): string {
  if (daysLeft <= 0) {
    return 'La scadenza è già oggi o passata: ricevi subito un avviso.';
  }
  const days = [...reminderDays]
    .sort((a, b) => b - a)
    .filter((t) => t > 0 && t < daysLeft)
    .map((t) => (t === 1 ? '1 giorno' : `${t} giorni`));
  return `Promemoria: ${[...days, 'il giorno della scadenza'].join(', ').replace(/, ([^,]*)$/, ' e $1')}.`;
}

export function formatDeadlineList(deadlines: ComplianceDeadlineView[]): string {
  if (deadlines.length === 0) {
    return '✅ Nessuna scadenza aperta.';
  }
  const lines = deadlines.map((d) => {
    const icon = d.daysLeft <= 7 ? '⚠️' : '📅';
    // Fase 1B: only what is not confirmed is labelled.
    const sure = d.certainty === 'CONFIRMED' ? '' : ` · ${DEADLINE_CERTAINTY_LABELS[d.certainty]}`;
    return `${icon} ${d.title}\n   ${COMPLIANCE_CATEGORY_LABELS[d.category]} · ${dueText(d)}${sure} · codice ${d.shortId}`;
  });
  return ['🗓️ Scadenze aperte', '', ...lines].join('\n');
}

/**
 * Runs a compliance command for a Telegram user. Members can list the deadlines that refer to
 * them; creating and closing deadlines is for operators and admins.
 */
export async function executeComplianceCommand(
  command: ComplianceCommand,
  ctx: {
    complianceService: Pick<
      ComplianceService,
      'listDeadlines' | 'createDeadline' | 'closeDeadline'
    > &
      Partial<Pick<ComplianceService, 'reminderSettings'>>;
    tenantId: string;
    userId: string;
    role: UserRole;
    /** A03: functions turned off for the organization. */
    disabledFeatures?: readonly string[];
    /** B2: the custom role of the membership, or null. */
    customPermissions: CustomPermissions | null;
  },
): Promise<string> {
  if (command.type === 'INVALID_COMPLIANCE_COMMAND') {
    return `⚠️ ${command.reason}`;
  }
  if (!featureEnabled(ctx.disabledFeatures, 'deadlines')) {
    return 'ℹ️ Questa funzione non è attiva per la tua organizzazione.';
  }

  if (command.type === 'LIST_DEADLINES') {
    const userId = scopedUserId(authorize(ctx, 'compliance.read'));
    const deadlines = await ctx.complianceService.listDeadlines({
      tenantId: ctx.tenantId,
      status: 'OPEN',
      limit: LIST_LIMIT,
      ...(userId ? { userId } : {}),
    });
    return formatDeadlineList(deadlines);
  }

  if (!permits(ctx, 'compliance.manage')) {
    return 'ℹ️ Le scadenze le gestiscono un operatore o un amministratore della tua organizzazione.';
  }

  // Who manages only their own deadlines adds them for themselves and closes only those.
  const ownUserId = scopedUserId(authorize(ctx, 'compliance.manage'));
  try {
    if (command.type === 'CREATE_DEADLINE') {
      const created = await ctx.complianceService.createDeadline({
        tenantId: ctx.tenantId,
        createdBy: ctx.userId,
        ...(ownUserId ? { userId: ownUserId } : {}),
        category: command.payload.category,
        title: command.payload.title,
        dueDate: command.payload.dueDate,
      });
      const settings = await ctx.complianceService.reminderSettings?.(ctx.tenantId);
      return [
        '✅ Scadenza registrata',
        `📌 ${created.title}`,
        `${COMPLIANCE_CATEGORY_LABELS[created.category]} · ${dueText(created)}`,
        `${upcomingRemindersText(created.daysLeft, settings?.reminderDays)} Codice: ${created.shortId}`,
      ].join('\n');
    }

    const closed = await ctx.complianceService.closeDeadline({
      tenantId: ctx.tenantId,
      idOrPrefix: command.payload.code,
      closedBy: ctx.userId,
      ...(ownUserId ? { userId: ownUserId } : {}),
    });
    return `✅ Scadenza chiusa: ${closed.title}\nNon riceverai altri promemoria.`;
  } catch (err: unknown) {
    if (err instanceof NotFoundError) {
      return '⚠️ Scadenza non trovata. Controlla il codice con "scadenze".';
    }
    if (err instanceof ComplianceValidationError) {
      return `⚠️ ${err.message}`;
    }
    throw err;
  }
}
