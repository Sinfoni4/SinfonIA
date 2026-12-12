import { ITALIAN_REGIONS, isItalianRegion } from '../../modules/italian-regions.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { FactDefinition, Facts } from '../pac/pac-rule-engine.js';

/**
 * Fase 7D-3b (AGR-04): the facts the rules on the cellar read. The region comes from the company
 * profile, as for the CAP; the others come from what the cellar register holds, so they are always
 * known once the register is kept. The outcome is a deadline «da verificare», never a decision.
 */

export const WINE_FACTS: readonly FactDefinition[] = [
  {
    id: 'company.region',
    label: 'Regione della sede',
    group: 'Azienda',
    type: 'choice',
    options: ITALIAN_REGIONS,
  },
  {
    id: 'wine.buysGrapes',
    label: 'Riceve uve da conferitori',
    group: 'Cantina',
    type: 'boolean',
  },
  { id: 'wine.bottles', label: 'Imbottiglia o confeziona', group: 'Cantina', type: 'boolean' },
  {
    id: 'wine.pdoPgi',
    label: 'Ha prodotti DOP o IGP',
    group: 'Cantina',
    type: 'boolean',
  },
];

/** The facts of a company for the rules on the cellar. */
export async function wineFacts(db: PrismaLike, orgId: string): Promise<Facts> {
  const facts: Facts = {};
  const [profile, grower, bottling, pdo] = await Promise.all([
    db.companyProfileVersion.findFirst({
      where: { orgId },
      orderBy: { version: 'desc' },
      select: { data: true },
    }),
    db.wineOperation.findFirst({
      where: { orgId, kind: 'GRAPES_IN', voidedAt: null, counterpartyName: { not: null } },
      select: { id: true },
    }),
    db.wineOperation.findFirst({
      where: { orgId, kind: 'BOTTLING', voidedAt: null },
      select: { id: true },
    }),
    db.wineProduct.findFirst({
      where: { orgId, archivedAt: null, category: { in: ['WINE_PDO', 'WINE_PGI'] } },
      select: { id: true },
    }),
  ]);
  const region = ((profile?.data ?? {}) as { common?: { region?: unknown } }).common?.region;
  if (typeof region === 'string' && isItalianRegion(region)) facts['company.region'] = region;
  facts['wine.buysGrapes'] = grower !== null;
  facts['wine.bottles'] = bottling !== null;
  facts['wine.pdoPgi'] = pdo !== null;
  return facts;
}
