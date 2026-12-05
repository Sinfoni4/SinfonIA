import type { PrismaLike } from '../../data/types/prisma.js';

/**
 * Fase 2C: the clock of the platform is Europe/Rome. The daily checks start at 8:00 there, and the
 * automatic notices to people born in the quiet hours of an organization (21:00–8:00 by default)
 * wait until they end. Webhooks are machines: they are never held.
 */

export const ROME_TIME_ZONE = 'Europe/Rome';

/** Hour at which the daily reminders start, in Rome. */
export const DAILY_CHECK_HOUR = 8;

export const DEFAULT_QUIET_HOURS: QuietHours = { enabled: true, from: 21, to: 8 };

export type QuietHours = { enabled: boolean; from: number; to: number };

const PARTS = new Intl.DateTimeFormat('en-GB', {
  timeZone: ROME_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** The day (YYYY-MM-DD) and hour of `now` in Rome. */
export function romeClock(now: Date): { day: string; hour: number; minute: number } {
  const parts = Object.fromEntries(PARTS.formatToParts(now).map((p) => [p.type, p.value]));
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

/** Minutes Rome is ahead of UTC at `instant` (60 in winter, 120 in summer). */
export function romeOffsetMinutes(instant: Date): number {
  const { day, hour, minute } = romeClock(instant);
  const [y, m, d] = day.split('-').map(Number);
  const asUtc = Date.UTC(y, m - 1, d, hour, minute);
  const exact = Math.floor(instant.getTime() / 60_000) * 60_000;
  return Math.round((asUtc - exact) / 60_000);
}

/** The instant of `hour`:00 in Rome on the Rome day `day` (YYYY-MM-DD). */
export function romeTimeOn(day: string, hour: number): Date {
  const [y, m, d] = day.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d, hour);
  let instant = new Date(wall - romeOffsetMinutes(new Date(wall)) * 60_000);
  // Near a change of summer time the first guess can be an hour off: correct it once.
  instant = new Date(wall - romeOffsetMinutes(instant) * 60_000);
  return instant;
}

function nextDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

function validHour(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 23;
}

/** Whether `now` falls in the quiet hours (an empty or invalid window is never quiet). */
export function inQuietHours(quiet: QuietHours, now: Date): boolean {
  if (!quiet.enabled || quiet.from === quiet.to) return false;
  if (!validHour(quiet.from) || !validHour(quiet.to)) return false;
  const { hour } = romeClock(now);
  return quiet.from < quiet.to
    ? hour >= quiet.from && hour < quiet.to
    : hour >= quiet.from || hour < quiet.to;
}

/** When the quiet hours around `now` end, or null when `now` is not in them. */
export function quietHoursEnd(quiet: QuietHours, now: Date): Date | null {
  if (!inQuietHours(quiet, now)) return null;
  const { day } = romeClock(now);
  const today = romeTimeOn(day, quiet.to);
  return today.getTime() > now.getTime() ? today : romeTimeOn(nextDay(day), quiet.to);
}

/**
 * The notices that answer something the person just did (the reading of a file they sent): they
 * are a reply, not a notice, and are never held.
 */
export const NEVER_HELD_EVENTS: ReadonlySet<string> = new Set(['ATTACHMENT_READ']);

/** A target that reaches a person's chat (`telegram:…`, `whatsapp:…`), held in the quiet hours. */
export function isPersonTarget(target: string): boolean {
  return target.startsWith('telegram:') || target.startsWith('whatsapp:');
}

/** The quiet hours of an organization; the defaults when it cannot be read. */
export async function quietHoursOf(prisma: PrismaLike, tenantId: string): Promise<QuietHours> {
  const row = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { quietHoursEnabled: true, quietFrom: true, quietTo: true },
  });
  return row
    ? { enabled: row.quietHoursEnabled, from: row.quietFrom, to: row.quietTo }
    : DEFAULT_QUIET_HOURS;
}

/**
 * For the dispatcher: until when the notices of an organization wait, or null to send them now.
 * Reads the settings at every message, so a change applies at once.
 */
export function quietHoursResolver(
  prisma: PrismaLike,
): (tenantId: string, now: Date) => Promise<Date | null> {
  return async (tenantId, now) => quietHoursEnd(await quietHoursOf(prisma, tenantId), now);
}
