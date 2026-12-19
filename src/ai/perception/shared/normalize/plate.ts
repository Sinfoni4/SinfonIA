/**
 * SPE (ADR-003): vehicle plates. Moved unchanged from the excise engine (ART-A1).
 */

/** Upper case, without spaces, dots or dashes. */
export function normalizePlate(plate: string | null | undefined): string {
  return (plate ?? '').toUpperCase().replace(/[\s.\-_]/g, '');
}
