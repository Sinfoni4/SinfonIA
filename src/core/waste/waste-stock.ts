import { syncSiteDeadline } from './waste-deadlines.js';

import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';
import type { Prisma, WasteMovement, WasteUnit } from '@prisma/client';

/** Fase 7B-2: the stock of the waste of a site, from the lines of its register not voided. */

const num = (d: Prisma.Decimal) => Number(d.toString());

export type StockLine = {
  siteId: string;
  typeId: string;
  unit: WasteUnit;
  loaded: number;
  unloaded: number;
  balance: number;
  /** The day of the oldest load not yet covered by unloads (first in, first out). */
  oldestOn: Date | null;
};

export type EntryRow = {
  siteId: string;
  typeId: string;
  unit: WasteUnit;
  movement: WasteMovement;
  quantity: Prisma.Decimal;
  operationOn: Date;
  year: number;
  number: number;
};

/** The stock of every site, type and unit, from the lines not voided (first in, first out). */
export function stockOf(entries: readonly EntryRow[]): StockLine[] {
  const groups = new Map<string, EntryRow[]>();
  for (const e of entries) {
    const key = `${e.siteId}|${e.typeId}|${e.unit}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const out: StockLine[] = [];
  for (const rows of groups.values()) {
    rows.sort(
      (a, b) =>
        a.operationOn.getTime() - b.operationOn.getTime() || a.year - b.year || a.number - b.number,
    );
    const loads = rows
      .filter((r) => r.movement === 'LOAD')
      .map((r) => ({ on: r.operationOn, left: num(r.quantity) }));
    let unloaded = 0;
    for (const r of rows.filter((x) => x.movement === 'UNLOAD')) {
      let q = num(r.quantity);
      unloaded += q;
      for (const l of loads) {
        if (q <= 0) break;
        const take = Math.min(l.left, q);
        l.left -= take;
        q -= take;
      }
    }
    const loaded = rows
      .filter((r) => r.movement === 'LOAD')
      .reduce((s, r) => s + num(r.quantity), 0);
    const open = loads.find((l) => l.left > 1e-9);
    out.push({
      siteId: rows[0].siteId,
      typeId: rows[0].typeId,
      unit: rows[0].unit,
      loaded,
      unloaded,
      balance: Math.round((loaded - unloaded) * 1000) / 1000,
      oldestOn: open?.on ?? null,
    });
  }
  return out;
}

export async function siteEntries(tx: PrismaLike, orgId: string, siteId?: string) {
  return tx.wasteRegisterEntry.findMany({
    where: { orgId, voidedAt: null, ...(siteId ? { siteId } : {}) },
    select: {
      siteId: true,
      typeId: true,
      unit: true,
      movement: true,
      quantity: true,
      operationOn: true,
      year: true,
      number: true,
    },
  });
}

/** After every change of the register of a site: its storage deadline follows the oldest waste. */
export async function refreshSite(
  tx: PrismaTx,
  actor: { orgId: string; userId: string },
  siteId: string,
  now: Date,
) {
  const site = await tx.wasteSite.findUniqueOrThrow({
    where: { id: siteId },
    select: { id: true, name: true, storageCriterion: true, archivedAt: true },
  });
  const lines = stockOf(await siteEntries(tx, actor.orgId, siteId));
  const oldest = lines
    .filter((l) => l.balance > 0 && l.oldestOn)
    .map((l) => l.oldestOn!)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  await syncSiteDeadline(tx, actor, site, oldest ?? null, now);
}
