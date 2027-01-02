import { NotFoundError } from '../../data/errors/errors.js';
import { ComplianceRepository } from '../../data/repositories/compliance.repository.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { deadlineCategoriesOf } from '../../modules/registry.js';
import { requireDatabase } from '../../runtime/runtime.guard.js';
import { ComplianceValidationError } from '../errors/compliance.errors.js';
import { moduleOfTenant } from '../practice/practice-module.js';

import {
  addDays,
  daysUntil,
  overdueThresholdFor,
  parseIsoDate,
  REMINDER_DAY_CHOICES,
  reminderThresholdFor,
  todayInRome,
  toIsoDate,
} from './compliance.dates.js';
import { DEFAULT_REMINDER_SETTINGS, reminderSettingsOf } from './reminder-settings.js';

import type { ReminderSettings } from './reminder-settings.js';
import type { ComplianceDeadlineDTO } from '../../data/repositories/compliance.repository.js';
import type {
  ComplianceCategory,
  ComplianceDeadlineStatus,
  DeadlineCertainty,
  PrismaClient,
} from '@prisma/client';

/** The categories a person may choose; «PAC» (Fase 5C) comes only from the rules of the CAP. */
export const COMPLIANCE_CATEGORIES = [
  'DURC',
  'SICUREZZA_LAVORO',
  'CERTIFICAZIONE_BIO',
  'VISITA_MEDICA',
  'PATENTINO',
  'ALTRO',
] as const satisfies readonly ComplianceCategory[];

export const COMPLIANCE_CATEGORY_LABELS: Record<ComplianceCategory, string> = {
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

/** Every category a list may be filtered by, also those only SinfonIA writes. */
export const LISTED_CATEGORIES = Object.keys(COMPLIANCE_CATEGORY_LABELS) as ComplianceCategory[];

export const DEADLINE_CERTAINTIES = [
  'CONFIRMED',
  'TO_VERIFY',
  'INFORMATIONAL',
] as const satisfies readonly DeadlineCertainty[];

/** How sure a deadline is, for people (Fase 1B). */
export const DEADLINE_CERTAINTY_LABELS: Record<DeadlineCertainty, string> = {
  CONFIRMED: 'confermata',
  TO_VERIFY: 'da verificare',
  INFORMATIONAL: 'informativa',
};

export const COMPLIANCE_DEADLINE_REMINDER = 'COMPLIANCE_DEADLINE_REMINDER';

/** Outbox payload of a reminder; the dispatcher turns it into Telegram and webhook messages. */
export type ComplianceReminderPayload = {
  deadlineId: string;
  category: ComplianceCategory;
  title: string;
  dueDate: string;
  daysLeft: number;
  /** Days before the due date; 0 = the day itself (or late); negative = a «sollecito» (Fase 2C-2). */
  thresholdDays: number;
  userId: string | null;
  /** Missing in reminders enqueued before Fase 1B: confirmed. */
  certainty?: DeadlineCertainty;
};

export type ComplianceDeadlineView = {
  id: string;
  shortId: string;
  category: ComplianceCategory;
  title: string;
  dueDate: string;
  daysLeft: number;
  status: ComplianceDeadlineStatus;
  certainty: DeadlineCertainty;
  /** When it was confirmed after being to check; null otherwise. */
  verifiedAt: string | null;
  userId: string | null;
  notes: string | null;
  closedAt: string | null;
  createdAt: string;
  /**
   * Fase 2C: what the deadline follows, if anything: an archive document, a practice («termine di
   * presentazione»), an entry of a sector register or (Fase 3B) a conduct title of a parcel. Its
   * date comes from there.
   */
  source: DeadlineSource | null;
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

function sourceOf(row: ComplianceDeadlineDTO): DeadlineSource | null {
  if (row.companyDocumentId) return { kind: 'document', id: row.companyDocumentId };
  if (row.practiceId) return { kind: 'practice', id: row.practiceId };
  if (row.sectorRecordId) return { kind: 'register', id: row.sectorRecordId };
  if (row.landTenureId) return { kind: 'tenure', id: row.landTenureId };
  if (row.equipmentId) return { kind: 'equipment', id: row.equipmentId };
  if (row.pacChecklistItemId) return { kind: 'pac', id: row.pacChecklistItemId };
  if (row.pacReviewItemId) return { kind: 'pac_review', id: row.pacReviewItemId };
  if (row.pacActionId) return { kind: 'pac_action', id: row.pacActionId };
  // Fase 7A-1: the closing date of a call the company follows.
  if (row.grantInterestId) return { kind: 'call', id: row.grantInterestId };
  // Fase 7A-2a: the reporting deadline of an application for a grant.
  if (row.grantApplicationId) return { kind: 'application', id: row.grantApplicationId };
  // Fase 7B-2: a FIR, a transporter or plant, a temporary storage or a yearly obligation of waste.
  const waste = row.wasteFormId ?? row.wastePartnerId ?? row.wasteSiteId ?? row.wasteObligationId;
  if (waste) return { kind: 'waste', id: waste };
  // Fase 7C-1: the review of the self-control plan of a plant.
  if (row.foodPlanId) return { kind: 'food_safety', id: row.foodPlanId };
  // Fase 7C-3b-1: the communication to the authority of a withdrawal or recall.
  if (row.foodRecallId) return { kind: 'food_recall', id: row.foodRecallId };
  // Fase 7D-3b: the yearly obligation of a published rule on the cellar.
  if (row.wineObligationId) return { kind: 'winery', id: row.wineObligationId };
  // ART-A5: the ADM window of a quarter, or the terms of the credit of a declaration.
  if (row.exciseKey) return { kind: 'excise', id: row.exciseKey };
  return null;
}

const MAX_TITLE_LENGTH = 200;
const MAX_NOTES_LENGTH = 2000;
const SHORT_ID_LENGTH = 8;

export function toDeadlineView(row: ComplianceDeadlineDTO, today: string): ComplianceDeadlineView {
  return {
    id: row.id,
    shortId: row.id.slice(0, SHORT_ID_LENGTH),
    category: row.category,
    title: row.title,
    dueDate: toIsoDate(row.dueDate),
    daysLeft: daysUntil(row.dueDate, today),
    status: row.status,
    certainty: row.certainty,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    userId: row.userId,
    notes: row.notes,
    closedAt: row.closedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    source: sourceOf(row),
  };
}

/**
 * Compliance deadlines of a cooperative (DURC, safety training, organic certification, medical
 * checks, licences) and their reminders on the days the organization chose (30/15/7/1 unless it
 * changed them) and on the due date; Fase 2C-2: «solleciti» while a deadline stays open after it.
 *
 * Fase 1B: a deadline is confirmed (default), to be checked (reminded saying so, until someone
 * confirms it) or for information only (shown, never reminded).
 */
export class ComplianceService {
  private readonly repository: ComplianceRepository;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.repository = new ComplianceRepository(prisma);
  }

  async createDeadline(input: {
    tenantId: string;
    createdBy: string;
    userId?: string | null;
    category: string;
    title: string;
    dueDate: string;
    notes?: string | null;
    certainty?: DeadlineCertainty;
  }): Promise<ComplianceDeadlineView> {
    requireDatabase();
    const certainty = input.certainty ?? 'CONFIRMED';
    if (!DEADLINE_CERTAINTIES.includes(certainty)) {
      throw new ComplianceValidationError(
        `Unknown certainty: allowed values are ${DEADLINE_CERTAINTIES.join(', ')}`,
      );
    }
    const category = input.category.toUpperCase() as ComplianceCategory;
    if (!(COMPLIANCE_CATEGORIES as readonly ComplianceCategory[]).includes(category)) {
      throw new ComplianceValidationError(
        `Unknown category: allowed values are ${COMPLIANCE_CATEGORIES.join(', ')}`,
      );
    }
    // A02: the categories of the organization's module (ALTRO always).
    const module = await moduleOfTenant(this.prisma, input.tenantId);
    const allowed = deadlineCategoriesOf(module);
    if (!allowed.includes(category)) {
      throw new ComplianceValidationError(
        `Category not used by the module ${module.label}: allowed values are ${allowed.join(', ')}`,
      );
    }
    const title = input.title.trim();
    if (!title || title.length > MAX_TITLE_LENGTH) {
      throw new ComplianceValidationError(`Title must be 1-${MAX_TITLE_LENGTH} characters`);
    }
    const dueDate = parseIsoDate(input.dueDate);
    if (!dueDate) {
      throw new ComplianceValidationError('dueDate must be a valid date (YYYY-MM-DD)');
    }
    const notes = input.notes?.trim() || null;
    if (notes && notes.length > MAX_NOTES_LENGTH) {
      throw new ComplianceValidationError(`Notes must be at most ${MAX_NOTES_LENGTH} characters`);
    }

    const created = await withTransaction(this.prisma, async (tx) => {
      if (input.userId) {
        const member = await tx.membership.findFirst({
          where: { orgId: input.tenantId, userId: input.userId, status: 'ACTIVE' },
          select: { id: true },
        });
        if (!member) {
          throw new ComplianceValidationError('userId must be a person of the organization');
        }
      }
      const row = await new ComplianceRepository(tx).create({
        tenantId: input.tenantId,
        createdBy: input.createdBy,
        userId: input.userId ?? null,
        category,
        title,
        dueDate,
        notes,
        certainty,
      });
      await new AuditService(tx).logEvent({
        tenantId: input.tenantId,
        userId: input.createdBy,
        eventType: 'COMPLIANCE_DEADLINE_CREATED',
        payload: { deadlineId: row.id, category, dueDate: input.dueDate, certainty },
      });
      return row;
    });

    // A deadline created close to its due date is reminded now, not at the next daily run.
    await this.sendDueReminders({ deadlineId: created.id, tenantId: input.tenantId });
    return toDeadlineView(created, todayInRome(this.clock()));
  }

  async listDeadlines(input: {
    tenantId: string;
    status?: ComplianceDeadlineStatus;
    category?: ComplianceCategory;
    certainty?: DeadlineCertainty;
    userId?: string;
    withinDays?: number;
    limit?: number;
  }): Promise<ComplianceDeadlineView[]> {
    requireDatabase();
    const today = todayInRome(this.clock());
    const rows = await this.repository.list(input.tenantId, {
      status: input.status,
      category: input.category,
      certainty: input.certainty,
      userId: input.userId,
      limit: input.limit,
      ...(input.withinDays !== undefined
        ? { dueBefore: addDays(parseIsoDate(today)!, input.withinDays) }
        : {}),
    });
    return rows.map((row) => toDeadlineView(row, today));
  }

  /**
   * Closes a deadline (renewed, handled). `idOrPrefix` is a full id or the short code shown on
   * Telegram. `userId` restricts the lookup to that member's deadlines.
   */
  async closeDeadline(input: {
    tenantId: string;
    idOrPrefix: string;
    closedBy: string;
    userId?: string;
  }): Promise<ComplianceDeadlineView> {
    requireDatabase();
    const id = await this.resolveId(input.tenantId, input.idOrPrefix);
    const existing = await this.repository.getById(input.tenantId, id);
    if (input.userId && existing.userId !== input.userId) {
      throw new NotFoundError('Compliance deadline not found');
    }

    const now = this.clock();
    const closed = await withTransaction(this.prisma, async (tx) => {
      const row = await new ComplianceRepository(tx).close(input.tenantId, id, now);
      if (existing.status === 'OPEN') {
        await new AuditService(tx).logEvent({
          tenantId: input.tenantId,
          userId: input.closedBy,
          eventType: 'COMPLIANCE_DEADLINE_CLOSED',
          payload: { deadlineId: id },
        });
      }
      return row;
    });
    return toDeadlineView(closed, todayInRome(now));
  }

  /**
   * Changes how sure a deadline is (staff): confirming one to be checked records who and when;
   * making it for information only stops its reminders. Every change goes in the log.
   */
  async setCertainty(input: {
    tenantId: string;
    id: string;
    certainty: DeadlineCertainty;
    changedBy: string;
    /** Restricts the lookup to that person's deadlines, as in closeDeadline. */
    userId?: string;
  }): Promise<ComplianceDeadlineView> {
    requireDatabase();
    if (!DEADLINE_CERTAINTIES.includes(input.certainty)) {
      throw new ComplianceValidationError(
        `Unknown certainty: allowed values are ${DEADLINE_CERTAINTIES.join(', ')}`,
      );
    }
    const existing = await this.repository.getById(input.tenantId, input.id);
    if (input.userId && existing.userId !== input.userId) {
      throw new NotFoundError('Compliance deadline not found');
    }
    if (existing.certainty === input.certainty) {
      return toDeadlineView(existing, todayInRome(this.clock()));
    }
    // Fase 5C: how sure a CAP deadline is comes from its rule, and a doubt is settled in the
    // checklist of the campaign. By hand it can only become «informativa», or stop being one.
    if (
      existing.pacChecklistItemId &&
      (input.certainty === 'CONFIRMED' ||
        (input.certainty === 'TO_VERIFY' && existing.certainty !== 'INFORMATIONAL'))
    ) {
      throw new ComplianceValidationError(
        'La certezza di una scadenza PAC viene dalla regola: per chiudere un dubbio decidi l’adempimento nella checklist della campagna',
      );
    }
    // Fase 7C-3b-1: the term of a withdrawal or recall is confirmed in the recall, with its source.
    if (existing.foodRecallId && input.certainty === 'CONFIRMED') {
      throw new ComplianceValidationError(
        'Il termine di un ritiro o richiamo si conferma nel richiamo, scrivendo la data e la sua fonte (pagina «HACCP e autocontrollo»)',
      );
    }
    const now = this.clock();
    const changed = await withTransaction(this.prisma, async (tx) => {
      const row = await new ComplianceRepository(tx).setCertainty(
        input.tenantId,
        input.id,
        input.certainty,
        input.changedBy,
        now,
      );
      if (!row) throw new NotFoundError('Compliance deadline not found');
      await new AuditService(tx).logEvent({
        tenantId: input.tenantId,
        userId: input.changedBy,
        eventType: 'COMPLIANCE_DEADLINE_CERTAINTY_CHANGED',
        payload: { deadlineId: input.id, from: existing.certainty, to: input.certainty },
      });
      return row;
    });
    // Back among the reminded ones: what is due now goes out now.
    if (existing.certainty === 'INFORMATIONAL') {
      await this.sendDueReminders({ deadlineId: input.id, tenantId: input.tenantId });
    }
    return toDeadlineView(changed, todayInRome(now));
  }

  /**
   * Enqueues the reminders due today: for every open deadline, the tightest of the days its
   * organization chose that was reached (or 0 on/after the due date), and once it is late a
   * «sollecito» on the chosen days after it. Safe to run any number of times and from several
   * workers: each (deadline, threshold) reminder is created once.
   */
  async sendDueReminders(
    options: { tenantId?: string; deadlineId?: string; now?: Date } = {},
  ): Promise<{ checked: number; enqueued: number; alreadySent: number }> {
    const { now, ...filter } = options;
    const today = todayInRome(now ?? this.clock());
    // The farthest day any organization may choose.
    const horizon = addDays(parseIsoDate(today)!, REMINDER_DAY_CHOICES[0]);
    const due = await this.repository.findDueOpen({ dueBefore: horizon, ...filter });
    const settings = await reminderSettingsOf(
      this.prisma,
      due.map((d) => d.tenantId),
    );

    let enqueued = 0;
    let alreadySent = 0;
    for (const deadline of due) {
      const chosen = settings.get(deadline.tenantId) ?? DEFAULT_REMINDER_SETTINGS;
      const daysLeft = daysUntil(deadline.dueDate, today);
      // A deadline found late sends its latest «sollecito» only, never the earlier ones as a burst;
      // deadlines due before the «solleciti» were introduced get none.
      const late =
        daysLeft < 0 && toIsoDate(deadline.dueDate) >= chosen.overdueFrom
          ? overdueThresholdFor(-daysLeft, chosen.overdueDays)
          : null;
      const thresholdDays = late ?? reminderThresholdFor(daysLeft, chosen.reminderDays);
      if (thresholdDays === null) continue;

      const payload: ComplianceReminderPayload = {
        deadlineId: deadline.id,
        category: deadline.category,
        title: deadline.title,
        dueDate: toIsoDate(deadline.dueDate),
        daysLeft,
        thresholdDays,
        userId: deadline.userId,
        certainty: deadline.certainty,
      };
      const created = await this.repository.createReminderOnce({
        tenantId: deadline.tenantId,
        deadlineId: deadline.id,
        thresholdDays,
        eventType: COMPLIANCE_DEADLINE_REMINDER,
        payload,
      });
      if (created) enqueued++;
      else alreadySent++;
    }
    return { checked: due.length, enqueued, alreadySent };
  }

  /** Fase 2C-2: how the organization wants its deadlines reminded. */
  async reminderSettings(tenantId: string): Promise<ReminderSettings> {
    return (
      (await reminderSettingsOf(this.prisma, [tenantId])).get(tenantId) ?? DEFAULT_REMINDER_SETTINGS
    );
  }

  private async resolveId(tenantId: string, idOrPrefix: string): Promise<string> {
    const value = idOrPrefix.trim().toLowerCase();
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)) return value;
    if (!/^[0-9a-f]{6,}$/.test(value)) {
      throw new NotFoundError('Compliance deadline not found');
    }
    const ids = await this.repository.findIdsByPrefix(tenantId, value);
    if (ids.length !== 1 || !ids[0]) {
      throw new NotFoundError('Compliance deadline not found');
    }
    return ids[0];
  }
}
