import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import {
  cleanDays,
  OVERDUE_DAY_CHOICES,
  REMINDER_DAY_CHOICES,
} from '../compliance/compliance.dates.js';
import { REMINDER_SETTINGS_SELECT, reminderSettingsFrom } from '../compliance/reminder-settings.js';

import { changeMark, normalizeTaxCode, normalizeVatNumber } from './company-identifiers.js';
import { checkBackground } from './organization-appearance.js';

import type { QuietHours } from '../notifications/quiet-hours.js';
import type { SchedulerFrequency } from '../tenant/tenant.store.js';
import type { OrganizationType, PrismaClient } from '@prisma/client';

/**
 * Settings an administrator manages from the dashboard (P12, docs/PROGETTO_FRONTEND_V2.md §3):
 * the name, the profile, the identifiers (AGX-02), the scheduled export of the organization and the
 * background of its Telegram Mini App. The type is shown but changed only by
 * the platform; deadline reminders are always on.
 *
 * Fase 2C: the quiet hours, in which automatic notices to people wait (Europe/Rome).
 * Fase 2C-2: the days of the reminders and of the «solleciti», and whether operators get these.
 */

export const FREQUENCIES: readonly SchedulerFrequency[] = ['daily', 'weekly', 'monthly'];

export type OrganizationSettings = {
  id: string;
  name: string;
  type: OrganizationType;
  /** MF9: what a network sees of its members, with the name (I1). */
  municipality: string | null;
  sector: string | null;
  /** AGX-02: codice fiscale / CUAA and partita IVA, never shown to networks. */
  taxCode: string | null;
  vatNumber: string | null;
  scheduledExport: { enabled: boolean; frequency: SchedulerFrequency };
  /** The days before a deadline on which it is reminded (the day itself always is). */
  reminderDays: number[];
  /** Fase 2C-2: reminders and «solleciti» as the organization chose them. */
  reminders: Reminders;
  /** The background of the Telegram Mini App (#rrggbb); null for the default dark grey. */
  miniAppBackground: string | null;
  /** Fase 2C: hours (0-23, Europe/Rome) in which notices to people wait for `to`. */
  quietHours: QuietHours;
};

export type OrganizationSettingsChange = {
  name?: string;
  municipality?: string | null;
  sector?: string | null;
  taxCode?: string | null;
  vatNumber?: string | null;
  scheduledExport?: { enabled: boolean; frequency?: SchedulerFrequency };
  miniAppBackground?: string | null;
  quietHours?: QuietHours;
  reminders?: Reminders;
};

export type Reminders = {
  /** Days before the deadline, among 60, 30, 15, 7, 3, 1. */
  days: number[];
  /** Days after it, among 1, 3, 7, 15, 30, on which a «sollecito» goes out while still open. */
  overdueDays: number[];
  /** The operators get the «solleciti» too. */
  operators: boolean;
};

export class OrganizationSettingsError extends Error {
  readonly statusCode = 400;
  readonly code = 'ORGANIZATION_SETTINGS_INVALID';
  constructor(message: string) {
    super(message);
    this.name = 'OrganizationSettingsError';
  }
}

function frequencyOf(value: string | null): SchedulerFrequency {
  return FREQUENCIES.includes(value as SchedulerFrequency)
    ? (value as SchedulerFrequency)
    : 'monthly';
}

export async function getOrganizationSettings(
  prisma: PrismaClient,
  orgId: string,
): Promise<OrganizationSettings> {
  const row = await prisma.tenant.findUnique({
    where: { id: orgId },
    select: {
      id: true,
      name: true,
      type: true,
      municipality: true,
      sector: true,
      taxCode: true,
      vatNumber: true,
      schedulerEnabled: true,
      schedulerFrequency: true,
      miniAppBackground: true,
      quietHoursEnabled: true,
      quietFrom: true,
      quietTo: true,
      ...REMINDER_SETTINGS_SELECT,
    },
  });
  if (!row) throw new NotFoundError('Organization not found');
  const reminders = reminderSettingsFrom(row);
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    municipality: row.municipality,
    sector: row.sector,
    taxCode: row.taxCode,
    vatNumber: row.vatNumber,
    scheduledExport: {
      enabled: row.schedulerEnabled,
      frequency: frequencyOf(row.schedulerFrequency),
    },
    reminderDays: reminders.reminderDays,
    reminders: {
      days: reminders.reminderDays,
      overdueDays: reminders.overdueDays,
      operators: reminders.remindOperators,
    },
    miniAppBackground: row.miniAppBackground,
    quietHours: { enabled: row.quietHoursEnabled, from: row.quietFrom, to: row.quietTo },
  };
}

function checkQuietHours(quiet: QuietHours | undefined): QuietHours | undefined {
  if (quiet === undefined) return undefined;
  const hour = (h: number) => Number.isInteger(h) && h >= 0 && h <= 23;
  if (!hour(quiet.from) || !hour(quiet.to)) {
    throw new OrganizationSettingsError('Fascia di silenzio: le ore vanno da 0 a 23');
  }
  if (quiet.enabled && quiet.from === quiet.to) {
    throw new OrganizationSettingsError(
      "Fascia di silenzio: l'inizio e la fine devono essere diversi",
    );
  }
  return quiet;
}

function checkReminders(reminders: Reminders | undefined): Reminders | undefined {
  if (reminders === undefined) return undefined;
  const days = cleanDays(reminders.days, REMINDER_DAY_CHOICES);
  const overdueDays = cleanDays(reminders.overdueDays, OVERDUE_DAY_CHOICES);
  if (days.length !== new Set(reminders.days).size) {
    throw new OrganizationSettingsError(
      `Promemoria: i giorni possibili sono ${REMINDER_DAY_CHOICES.join(', ')}`,
    );
  }
  if (overdueDays.length !== new Set(reminders.overdueDays).size) {
    throw new OrganizationSettingsError(
      `Solleciti: i giorni possibili sono ${OVERDUE_DAY_CHOICES.join(', ')}`,
    );
  }
  return { days, overdueDays, operators: reminders.operators };
}

const sameDays = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((d, i) => d === b[i]);

/** Applies the changes and records what changed (values, never who receives the export). */
export async function updateOrganizationSettings(
  prisma: PrismaClient,
  orgId: string,
  change: OrganizationSettingsChange,
  actor: { userId: string },
): Promise<OrganizationSettings> {
  const name = change.name?.trim().replace(/\s+/g, ' ');
  if (name !== undefined && (name.length < 2 || name.length > 120)) {
    throw new OrganizationSettingsError('Il nome deve avere da 2 a 120 caratteri');
  }
  const profile = (value: string | null | undefined, label: string) => {
    if (value === undefined) return undefined;
    const clean = value?.trim().replace(/\s+/g, ' ') ?? '';
    if (clean.length > 80) {
      throw new OrganizationSettingsError(`${label}: al massimo 80 caratteri`);
    }
    return clean || null;
  };
  const municipality = profile(change.municipality, 'Comune');
  const sector = profile(change.sector, 'Settore');
  const taxCode = normalizeTaxCode(change.taxCode);
  const vatNumber = normalizeVatNumber(change.vatNumber);
  const background =
    change.miniAppBackground === undefined ? undefined : checkBackground(change.miniAppBackground);
  const quiet = checkQuietHours(change.quietHours);
  const reminders = checkReminders(change.reminders);
  await withTransaction(prisma, async (tx) => {
    const current = await tx.tenant.findUnique({
      where: { id: orgId },
      select: {
        name: true,
        municipality: true,
        sector: true,
        taxCode: true,
        vatNumber: true,
        schedulerEnabled: true,
        schedulerFrequency: true,
        miniAppBackground: true,
        quietHoursEnabled: true,
        quietFrom: true,
        quietTo: true,
        ...REMINDER_SETTINGS_SELECT,
      },
    });
    if (!current) throw new NotFoundError('Organization not found');
    const data: {
      name?: string;
      municipality?: string | null;
      sector?: string | null;
      taxCode?: string | null;
      vatNumber?: string | null;
      schedulerEnabled?: boolean;
      schedulerFrequency?: string;
      miniAppBackground?: string | null;
      quietHoursEnabled?: boolean;
      quietFrom?: number;
      quietTo?: number;
      reminderDays?: number[];
      overdueReminderDays?: number[];
      remindOperators?: boolean;
    } = {};
    const changed: Record<string, string | number | boolean | null> = {};
    if (name !== undefined && name !== current.name) {
      data.name = name;
      changed.name = name;
    }
    if (municipality !== undefined && municipality !== current.municipality) {
      data.municipality = municipality;
      changed.municipality = municipality;
    }
    if (sector !== undefined && sector !== current.sector) {
      data.sector = sector;
      changed.sector = sector;
    }
    // The identifiers: the audit says set or removed, never the value (personal data).
    if (taxCode !== undefined && taxCode !== current.taxCode) {
      data.taxCode = taxCode;
      changed.taxCode = changeMark(taxCode);
    }
    if (vatNumber !== undefined && vatNumber !== current.vatNumber) {
      data.vatNumber = vatNumber;
      changed.vatNumber = changeMark(vatNumber);
    }
    if (background !== undefined && background !== current.miniAppBackground) {
      data.miniAppBackground = background;
      changed.miniAppBackground = background ?? 'default';
    }
    if (quiet) {
      if (quiet.enabled !== current.quietHoursEnabled) {
        data.quietHoursEnabled = quiet.enabled;
        changed.quietHours = quiet.enabled;
      }
      if (quiet.from !== current.quietFrom) {
        data.quietFrom = quiet.from;
        changed.quietFrom = quiet.from;
      }
      if (quiet.to !== current.quietTo) {
        data.quietTo = quiet.to;
        changed.quietTo = quiet.to;
      }
    }
    if (reminders) {
      const now = reminderSettingsFrom(current);
      // The audit keeps the days as text («30, 15, 7, 1»; «nessuno» when none).
      const text = (days: number[]) => (days.length ? days.join(', ') : 'nessuno');
      if (!sameDays(reminders.days, now.reminderDays)) {
        data.reminderDays = reminders.days;
        changed.reminderDays = text(reminders.days);
      }
      if (!sameDays(reminders.overdueDays, now.overdueDays)) {
        data.overdueReminderDays = reminders.overdueDays;
        changed.overdueDays = text(reminders.overdueDays);
      }
      if (reminders.operators !== now.remindOperators) {
        data.remindOperators = reminders.operators;
        changed.remindOperators = reminders.operators;
      }
    }
    const exportChange = change.scheduledExport;
    if (exportChange) {
      if (exportChange.enabled !== current.schedulerEnabled) {
        data.schedulerEnabled = exportChange.enabled;
        changed.scheduledExport = exportChange.enabled;
      }
      const frequency = exportChange.frequency;
      if (frequency && frequency !== frequencyOf(current.schedulerFrequency)) {
        data.schedulerFrequency = frequency;
        changed.frequency = frequency;
      }
    }
    if (Object.keys(changed).length === 0) return;
    await tx.tenant.update({ where: { id: orgId }, data });
    await new AuditService(tx).logEvent({
      tenantId: orgId,
      userId: actor.userId,
      eventType: 'ORGANIZATION_SETTINGS_CHANGED',
      payload: changed,
    });
  });
  return getOrganizationSettings(prisma, orgId);
}
