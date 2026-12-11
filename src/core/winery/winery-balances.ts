import { toIsoDate } from '../compliance/compliance.dates.js';

import {
  replay,
  toCents,
  type Findings,
  type LedgerOpening,
  type LedgerOperation,
  type LedgerState,
  type VesselInfo,
} from './winery-ledger.js';

import type { PrismaLike } from '../../data/types/prisma.js';

/**
 * Fase 7D-2a (AGR-04): reads what the balances of a cellar are made of (vessels, products, opening
 * stock and operations in force) and replays them (src/core/winery/winery-ledger.ts).
 */

export type CellarLedger = {
  vessels: Map<string, VesselInfo>;
  productName: (id: string) => string;
  openings: LedgerOpening[];
  operations: LedgerOperation[];
};

export const MOVING_KINDS: readonly string[] = ['TRANSFER', 'BLEND'];

export async function loadLedger(
  db: PrismaLike,
  orgId: string,
  wineryId: string,
): Promise<CellarLedger> {
  const [vessels, products, openings, operations] = await Promise.all([
    db.wineVessel.findMany({
      where: { orgId, wineryId },
      select: { id: true, code: true, capacityLiters: true },
    }),
    db.wineProduct.findMany({ where: { orgId }, select: { id: true, name: true } }),
    db.wineOpeningStock.findMany({
      where: { orgId, wineryId, voidedAt: null },
      select: { vesselId: true, productId: true, liters: true, onDate: true },
    }),
    db.wineOperation.findMany({
      where: { orgId, wineryId, voidedAt: null },
      select: {
        id: true,
        occurredOn: true,
        year: true,
        number: true,
        kind: true,
        movements: {
          select: { direction: true, vesselId: true, productId: true, liters: true, unit: true },
          orderBy: { position: 'asc' },
        },
      },
    }),
  ]);
  const names = new Map(products.map((p) => [p.id, p.name]));
  return {
    vessels: new Map(
      vessels.map((v) => [v.id, { code: v.code, capacityCents: toCents(v.capacityLiters) }]),
    ),
    productName: (id) => names.get(id) ?? '—',
    openings: openings.map((o) => ({
      vesselId: o.vesselId,
      productId: o.productId,
      cents: toCents(o.liters),
      onDate: toIsoDate(o.onDate),
    })),
    operations: operations.map((o) => ({
      id: o.id,
      occurredOn: toIsoDate(o.occurredOn),
      year: o.year,
      number: o.number,
      moves: MOVING_KINDS.includes(o.kind),
      movements: o.movements.map((m) => ({
        direction: m.direction,
        vesselId: m.vesselId,
        productId: m.productId,
        cents: toCents(m.liters),
        unit: m.unit,
      })),
    })),
  };
}

export function replayLedger(
  ledger: CellarLedger,
  operations: readonly LedgerOperation[] = ledger.operations,
  until?: string,
): { state: LedgerState; findings: Map<string, Findings> } {
  return replay(ledger.openings, operations, ledger.vessels, ledger.productName, until);
}

/** The balances of a cellar today (every operation in force). */
export async function ledgerOf(
  db: PrismaLike,
  orgId: string,
  wineryId: string,
): Promise<{ ledger: CellarLedger; state: LedgerState; findings: Map<string, Findings> }> {
  const ledger = await loadLedger(db, orgId, wineryId);
  return { ledger, ...replayLedger(ledger) };
}
