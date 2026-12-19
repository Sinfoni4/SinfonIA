/**
 * SPE (ADR-003): dates as printed on Italian documents. Moved unchanged from the excise invoice
 * reader (ART-A2a).
 */

/**
 * Day, month and year as printed (a two-digit year is 20xx) to YYYY-MM-DD; null when the day does
 * not exist (31/02, month 13…).
 */
export function isoDay(d: string, m: string, y: string): string | null {
  const year = y.length === 2 ? `20${y}` : y;
  const day = Number(d);
  const month = Number(m);
  if (!/^\d{4}$/.test(year) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const check = new Date(`${iso}T00:00:00Z`);
  return check.getUTCDate() === day ? iso : null;
}
