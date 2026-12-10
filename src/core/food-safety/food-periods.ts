import { todayInRome } from '../compliance/compliance.dates.js';
import { romeTimeOn } from '../notifications/quiet-hours.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { FoodPointFrequency } from '@prisma/client';

/**
 * Fase 7C-2 (AGR-07): the periods of the frequencies of the control points (Rome), and what is
 * still awaited in the current one.
 */

/** YYYY-MM-DD plus some days. */
export function shiftDay(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The Monday of the week of a day. */
function mondayOf(day: string): string {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return shiftDay(day, -((weekday + 6) % 7));
}

export type Period = { key: string; label: string; from: Date; to: Date };

/**
 * The period of a frequency that contains `day` (Rome): the day for «a ogni turno» and «ogni
 * giorno», the week from Monday, the month. «A ogni lotto» has none.
 */
export function periodOf(frequency: FoodPointFrequency, day: string): Period | null {
  const it = (d: string) => d.split('-').reverse().join('/');
  if (frequency === 'SHIFT' || frequency === 'DAILY') {
    return {
      key: day,
      label: `il ${it(day)}`,
      from: romeTimeOn(day, 0),
      to: romeTimeOn(shiftDay(day, 1), 0),
    };
  }
  if (frequency === 'WEEKLY') {
    const monday = mondayOf(day);
    return {
      key: `W${monday}`,
      label: `la settimana dal ${it(monday)} al ${it(shiftDay(monday, 6))}`,
      from: romeTimeOn(monday, 0),
      to: romeTimeOn(shiftDay(monday, 7), 0),
    };
  }
  if (frequency === 'MONTHLY') {
    const first = `${day.slice(0, 7)}-01`;
    const [y, m] = first.split('-').map(Number);
    const next = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
    const month = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('it-IT', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
    return {
      key: day.slice(0, 7),
      label: `il mese di ${month}`,
      from: romeTimeOn(first, 0),
      to: romeTimeOn(next, 0),
    };
  }
  return null;
}

/** The period just closed before the one of `today`. */
export function previousPeriod(frequency: FoodPointFrequency, today: string): Period | null {
  if (!periodOf(frequency, today)) return null;
  // The last day of the previous period is the day before the first of the current one.
  const firstOfCurrent =
    frequency === 'WEEKLY'
      ? mondayOf(today)
      : frequency === 'MONTHLY'
        ? `${today.slice(0, 7)}-01`
        : today;
  return periodOf(frequency, shiftDay(firstOfCurrent, -1));
}

// --- what is due ----------------------------------------------------------------------------------

/**
 * For the page and the Mini App: for each active point, its last reading and whether a reading
 * is still awaited in the current period (never for «a ogni lotto»).
 */
export async function pointStatus(
  db: PrismaLike,
  orgId: string,
  pointIds: Array<{ id: string; frequency: FoodPointFrequency }>,
  now = new Date(),
): Promise<
  Map<string, { last: { measuredAt: Date; conform: boolean; late: boolean } | null; due: boolean }>
> {
  const out = new Map<
    string,
    { last: { measuredAt: Date; conform: boolean; late: boolean } | null; due: boolean }
  >();
  if (pointIds.length === 0) return out;
  const today = todayInRome(now);
  const earliest = romeTimeOn(`${shiftDay(today, -40).slice(0, 7)}-01`, 0);
  const readings = await db.foodReading.findMany({
    where: {
      orgId,
      pointId: { in: pointIds.map((p) => p.id) },
      voidedAt: null,
      measuredAt: { gte: earliest },
    },
    orderBy: { measuredAt: 'desc' },
    select: { pointId: true, measuredAt: true, conform: true, late: true },
  });
  for (const p of pointIds) {
    const mine = readings.filter((r) => r.pointId === p.id);
    const period = periodOf(p.frequency, today);
    const due = period
      ? !mine.some((r) => r.measuredAt >= period.from && r.measuredAt < period.to)
      : false;
    const last = mine[0];
    out.set(p.id, {
      last: last ? { measuredAt: last.measuredAt, conform: last.conform, late: last.late } : null,
      due,
    });
  }
  return out;
}
