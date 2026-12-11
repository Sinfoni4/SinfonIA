/**
 * Fase 7D-2a (AGR-04): the balances of a cellar, never stored. They are replayed from the opening
 * stock and the operations not voided, in order of date: on each day the opening stock first,
 * then the operations by number. Quantities are in hundredths of a liter, to add them exactly.
 *
 * One product per vessel at a time: a vessel that empties has no product any more, and liters of
 * another product never enter a vessel that is not empty.
 *
 * Fase 7D-2b: grapes are in kilograms (hundredths of a kilogram here), in a balance of their own
 * per product («uve in carico»), never in a vessel.
 */

export type WineUnitCode = 'L' | 'KG';

export type LedgerMovement = {
  direction: 'IN' | 'OUT';
  vesselId: string | null;
  productId: string;
  /** Hundredths of a liter (of a kilogram for grapes). */
  cents: number;
  /** Liters unless said otherwise. */
  unit?: WineUnitCode;
};

export type LedgerOperation = {
  id: string;
  occurredOn: string;
  year: number;
  number: number;
  /** A transfer or a blend: leaving an empty vessel is worth a warning. */
  moves: boolean;
  movements: LedgerMovement[];
};

export type LedgerOpening = {
  vesselId: string | null;
  productId: string;
  cents: number;
  onDate: string;
};

export type VesselInfo = { code: string; capacityCents: number };

export type Content = { productId: string | null; cents: number };

/**
 * The contents by vessel id; the packaged stock under `pk:<productId>`, the grapes under
 * `gr:<productId>`.
 */
export type LedgerState = Map<string, Content>;

/** What one operation finds: warnings a person accepts, and a product mixed into a vessel. */
export type Findings = { warnings: string[]; mixing: string[] };

export const keyOf = (m: {
  vesselId: string | null;
  productId: string;
  unit?: WineUnitCode;
}): string => (m.unit === 'KG' ? `gr:${m.productId}` : (m.vesselId ?? `pk:${m.productId}`));

export const toCents = (liters: { toString(): string } | string | number): number =>
  Math.round(Number(String(liters)) * 100);

export const centsToLiters = (cents: number): string => (cents / 100).toFixed(2);

/** «5.000,50 L», «225 L», «-30 L», «1.200 kg». */
export function centsText(cents: number, unit: WineUnitCode = 'L'): string {
  const abs = Math.abs(cents);
  const int = String(Math.trunc(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const dec = String(abs % 100).padStart(2, '0');
  return `${cents < 0 ? '-' : ''}${int}${dec === '00' ? '' : `,${dec}`} ${unit === 'KG' ? 'kg' : 'L'}`;
}

export function contentOf(state: LedgerState, key: string): Content {
  return state.get(key) ?? { productId: null, cents: 0 };
}

/**
 * Applies one operation to the state: the outgoing lines first, then the incoming ones. Returns
 * the warnings (an empty vessel left by a transfer, a stock below zero, a vessel over its
 * capacity) and the products mixed into a vessel that holds another one.
 */
export function applyOperation(
  state: LedgerState,
  op: Pick<LedgerOperation, 'moves' | 'movements'>,
  vessels: ReadonlyMap<string, VesselInfo>,
  productName: (id: string) => string,
): Findings {
  const found: Findings = { warnings: [], mixing: [] };
  const code = (vesselId: string) => vessels.get(vesselId)?.code ?? '?';
  const of = (m: LedgerMovement) =>
    m.unit === 'KG'
      ? `delle uve ${productName(m.productId)}`
      : m.vesselId
        ? `del vaso ${code(m.vesselId)}`
        : `di ${productName(m.productId)} confezionato`;
  const ordered = [
    ...op.movements.filter((m) => m.direction === 'OUT'),
    ...op.movements.filter((m) => m.direction === 'IN'),
  ];
  for (const m of ordered) {
    const key = keyOf(m);
    const before = contentOf(state, key);
    if (m.direction === 'OUT') {
      if (op.moves && m.vesselId && before.cents <= 0) {
        found.warnings.push(`Travaso dal vaso ${code(m.vesselId)}, che a quella data è vuoto.`);
      }
      const cents = before.cents - m.cents;
      if (cents < 0 && before.cents >= 0) {
        found.warnings.push(
          `La giacenza ${of(m)} va sotto zero (${centsText(cents, m.unit)}): manca un’entrata nel registro.`,
        );
      }
      state.set(key, { productId: cents > 0 ? before.productId : null, cents });
      continue;
    }
    if (
      m.unit !== 'KG' &&
      m.vesselId &&
      before.cents > 0 &&
      before.productId &&
      before.productId !== m.productId
    ) {
      found.mixing.push(
        `Il vaso ${code(m.vesselId)} contiene ancora ${productName(before.productId)} (${centsText(before.cents)}): un vaso tiene un prodotto alla volta.`,
      );
    }
    const cents = before.cents + m.cents;
    state.set(key, { productId: m.productId, cents });
    const vessel = m.vesselId ? vessels.get(m.vesselId) : undefined;
    if (vessel && cents > vessel.capacityCents) {
      found.warnings.push(
        `Il vaso ${vessel.code} supera la sua capacità (${centsText(cents)} su ${centsText(vessel.capacityCents)}).`,
      );
    }
  }
  return found;
}

const byOrder = (a: LedgerOperation, b: LedgerOperation) =>
  a.occurredOn.localeCompare(b.occurredOn) || a.year - b.year || a.number - b.number;

/**
 * Replays the opening stock and the operations up to `until` (inclusive; all of them when
 * missing). Returns the state and what each operation finds as things stand now.
 */
export function replay(
  openings: readonly LedgerOpening[],
  operations: readonly LedgerOperation[],
  vessels: ReadonlyMap<string, VesselInfo>,
  productName: (id: string) => string,
  until?: string,
): { state: LedgerState; findings: Map<string, Findings> } {
  const state: LedgerState = new Map();
  const findings = new Map<string, Findings>();
  const within = (day: string) => until === undefined || day <= until;
  const ops = operations.filter((o) => within(o.occurredOn)).sort(byOrder);
  const opens = openings.filter((o) => within(o.onDate));
  const days = [...new Set([...opens.map((o) => o.onDate), ...ops.map((o) => o.occurredOn)])];
  let next = 0;
  for (const day of days.sort()) {
    for (const o of opens.filter((x) => x.onDate === day)) {
      const key = keyOf(o);
      state.set(key, { productId: o.productId, cents: contentOf(state, key).cents + o.cents });
    }
    while (next < ops.length && ops[next].occurredOn === day) {
      const op = ops[next];
      findings.set(op.id, applyOperation(state, op, vessels, productName));
      next += 1;
    }
  }
  return { state, findings };
}
