import { toIsoDate } from '../compliance/compliance.dates.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { SectorRecordKind } from '../../modules/sector-records.js';
import type { RecordReviewState } from '@prisma/client';

/**
 * Fase 4B (QD-09): the review of the entries of a register (the field book).
 *
 * - An entry is never «verified» by itself: it waits for a person with the review permission.
 * - Bozza: saved as a draft, or sent back by the reviewer with a reason.
 * - Incompleta: what cannot be approved (a product not chosen from the catalog, a quantity
 *   without its unit or the other way round, a dose per hectare without the area, an irrigation
 *   with neither volume nor duration): it does not go to review until it is fixed.
 * - In revisione → Approvata; an approved entry corrected later is «rettificata» and waits for a
 *   new review. Annullata is the voiding of the register, as before.
 * - A register closed up to a day: its entries until then are no longer written, corrected,
 *   voided or reviewed, until an administrator reopens it with a reason.
 */

export const REVIEW_STATE_LABELS: Record<RecordReviewState, string> = {
  DRAFT: 'Bozza',
  INCOMPLETE: 'Incompleta',
  IN_REVIEW: 'In revisione',
  APPROVED: 'Approvata',
  CORRECTED: 'Rettificata, in revisione',
};

/** The states a reviewer can act on. */
export const REVIEWABLE: readonly RecordReviewState[] = ['IN_REVIEW', 'CORRECTED'];

/** Fase 4D: why a dose per hectare cannot be approved alone. */
export const PER_HECTARE_REASON = 'Quantità per ettaro senza superficie';

function has(data: Record<string, unknown>, key: string): boolean {
  const v = data[key];
  return v !== undefined && v !== null && v !== '';
}

/** What keeps an entry from being approved, in Italian; empty when it can go to review. */
export function incompleteReasons(kind: SectorRecordKind, data: Record<string, unknown>): string[] {
  if (!kind.review) return [];
  const out: string[] = [];
  if (kind.productLink && has(data, 'product') && !has(data, 'productId')) {
    out.push('Prodotto non scelto dal catalogo');
  }
  const unitOf = kind.units ?? {};
  const hasArea = kind.fields.some((f) => f.key === 'area');
  for (const [value, unit] of Object.entries(unitOf)) {
    if (has(data, value) && !has(data, unit)) out.push('Quantità senza unità di misura');
    if (!has(data, value) && has(data, unit)) out.push('Unità di misura senza quantità');
    // Fase 4D: a dose per hectare says nothing of the total without the area of the entry.
    const perHectare = typeof data[unit] === 'string' && data[unit].endsWith('_ha');
    if (perHectare && has(data, value) && hasArea && !has(data, 'area')) {
      out.push(PER_HECTARE_REASON);
    }
  }
  // Fase 4C: a value that needs another field (water measured or estimated, weather source).
  for (const [value, { field, reason }] of Object.entries(kind.qualifiedBy ?? {})) {
    if (has(data, value) && !has(data, field) && !out.includes(reason)) out.push(reason);
  }
  // Fase 4D: nothing that says what was done (an irrigation with neither volume nor duration).
  for (const { fields, reason } of kind.oneOf ?? []) {
    if (!fields.some((f) => has(data, f))) out.push(reason);
  }
  return out;
}

/**
 * The state of an entry after it is written: a draft when asked, incomplete when it cannot be
 * approved, otherwise in review («rettificata» when it had been approved).
 */
export function stateOnSave(
  kind: SectorRecordKind,
  data: Record<string, unknown>,
  draft: boolean,
  before: RecordReviewState | null,
): RecordReviewState | null {
  if (!kind.review) return null;
  if (draft) return 'DRAFT';
  if (incompleteReasons(kind, data).length > 0) return 'INCOMPLETE';
  return before === 'APPROVED' || before === 'CORRECTED' ? 'CORRECTED' : 'IN_REVIEW';
}

/** The day up to which a register is closed (the latest closure not reopened), or null. */
export async function closedUntil(
  db: PrismaLike,
  orgId: string,
  feature: string,
): Promise<string | null> {
  const row = await db.registerPeriodClose.findFirst({
    where: { orgId, feature, reopenedAt: null },
    orderBy: { closedUntil: 'desc' },
    select: { closedUntil: true },
  });
  return row ? toIsoDate(row.closedUntil) : null;
}

/** Whether a day falls in a closed period. */
export function inClosedPeriod(day: Date | null, until: string | null): boolean {
  return day !== null && until !== null && toIsoDate(day) <= until;
}
