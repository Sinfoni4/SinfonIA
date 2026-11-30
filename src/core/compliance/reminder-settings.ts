import {
  cleanDays,
  DEFAULT_OVERDUE_DAYS,
  DEFAULT_REMINDER_DAYS,
  OVERDUE_DAY_CHOICES,
  REMINDER_DAY_CHOICES,
  toIsoDate,
} from './compliance.dates.js';

import type { PrismaLike } from '../../data/types/prisma.js';

/**
 * Fase 2C-2: how an organization wants its deadlines reminded. The days before a deadline (the
 * day itself is always reminded), the days after it on which a «sollecito» goes out while it is
 * still open, and whether the operators get the «solleciti» too.
 */
export type ReminderSettings = {
  reminderDays: number[];
  overdueDays: number[];
  remindOperators: boolean;
  /** Only deadlines due on or after this day (YYYY-MM-DD) get a «sollecito». */
  overdueFrom: string;
};

export const DEFAULT_REMINDER_SETTINGS: ReminderSettings = {
  reminderDays: [...DEFAULT_REMINDER_DAYS],
  overdueDays: [...DEFAULT_OVERDUE_DAYS],
  remindOperators: false,
  overdueFrom: '1970-01-01',
};

type Row = {
  reminderDays: number[];
  overdueReminderDays: number[];
  remindOperators: boolean;
  overdueRemindersFrom: Date;
};

export function reminderSettingsFrom(row: Row): ReminderSettings {
  return {
    reminderDays: cleanDays(row.reminderDays ?? DEFAULT_REMINDER_DAYS, REMINDER_DAY_CHOICES),
    overdueDays: cleanDays(row.overdueReminderDays ?? DEFAULT_OVERDUE_DAYS, OVERDUE_DAY_CHOICES),
    remindOperators: row.remindOperators,
    overdueFrom: toIsoDate(row.overdueRemindersFrom),
  };
}

export const REMINDER_SETTINGS_SELECT = {
  reminderDays: true,
  overdueReminderDays: true,
  remindOperators: true,
  overdueRemindersFrom: true,
} as const;

/** The settings of the given organizations; an unknown one gets the defaults. */
export async function reminderSettingsOf(
  prisma: PrismaLike,
  tenantIds: readonly string[],
): Promise<Map<string, ReminderSettings>> {
  const ids = [...new Set(tenantIds)];
  const rows = ids.length
    ? await prisma.tenant.findMany({
        where: { id: { in: ids } },
        select: { id: true, ...REMINDER_SETTINGS_SELECT },
      })
    : [];
  return new Map(rows.map((r) => [r.id, reminderSettingsFrom(r)]));
}
