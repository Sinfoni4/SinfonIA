import { sectorFeatureApplies } from '../../modules/sector-features.js';
import { parseIsoDate, todayInRome, toIsoDate } from '../compliance/compliance.dates.js';
import { deadlineIso, deadlineOf } from '../pac/pac-deadline.js';
import { evaluateRule } from '../pac/pac-rule-engine.js';
import { contentOf } from '../pac/pac-rules.service.js';

import { wineFacts } from './winery-facts.js';
import { WINERY_FEATURE } from './winery.service.js';

import type { PrismaLike } from '../../data/types/prisma.js';

/**
 * Fase 7D-3b (AGR-04): the yearly deadlines of the published rules on the cellar, in «Scadenze».
 * For a company with «Cantina» on and at least one cellar whose register has started, every
 * published rule with a day of the year that applies, or that cannot be evaluated because a fact
 * is missing, gives the deadline of its next date: once per rule and year. The deadline is
 * «da verificare» unless the rule is confirmed and applies; a rule that could not be evaluated says
 * so in the note. Nothing is preloaded: the rules are written and published by the platform, with
 * their official source, by two people. Run every night and when the start of a register is saved.
 */

export type WineDeadlineView = {
  id: string;
  title: string;
  dueDate: string;
  certainty: string;
  notes: string | null;
};

const title = (text: string) => text.slice(0, 200);

/** Whether the company keeps a cellar register: the function on, a cellar with its start. */
async function keepsRegister(db: PrismaLike, orgId: string): Promise<boolean> {
  const org = await db.tenant.findUnique({
    where: { id: orgId },
    select: { module: true, enabledFeatures: true },
  });
  if (
    !org?.enabledFeatures.includes(WINERY_FEATURE) ||
    !sectorFeatureApplies(WINERY_FEATURE, org.module ?? '')
  ) {
    return false;
  }
  const cellar = await db.winery.findFirst({
    where: { orgId, archivedAt: null, registerStartOn: { not: null } },
    select: { id: true },
  });
  return cellar !== null;
}

/** Creates the deadlines still missing; returns how many it created. */
export async function syncWineObligations(
  db: PrismaLike,
  orgId: string,
  now: Date = new Date(),
  userId: string | null = null,
): Promise<number> {
  // The published rules first: while there is none (the usual case), one query and nothing else.
  const versions = await db.pacRuleVersion.findMany({
    where: { state: 'PUBLISHED', rule: { domain: 'WINE' } },
    include: { rule: { select: { id: true, code: true } } },
    orderBy: { rule: { code: 'asc' } },
  });
  if (versions.length === 0) return 0;
  if (!(await keepsRegister(db, orgId))) return 0;
  const today = todayInRome(now);
  const facts = await wineFacts(db, orgId);
  let created = 0;
  for (const v of versions) {
    const d = deadlineOf(v);
    if (!d) continue;
    const result = evaluateRule(contentOf(v, 'WINE'), facts, today);
    if (result.outcome === 'NOT_APPLICABLE') continue;
    const thisYear = Number(today.slice(0, 4));
    const year = deadlineIso({ ...d, yearShift: 0 }, thisYear) >= today ? thisYear : thisYear + 1;
    const existing = await db.wineObligation.findUnique({
      where: { orgId_ruleId_year: { orgId, ruleId: v.rule.id, year } },
      select: { id: true },
    });
    if (existing) continue;
    const unsure = result.missing.length > 0;
    const confirmed = result.outcome === 'APPLIES' && v.certainty === 'CONFIRMED' && !unsure;
    const ob = await db.wineObligation.create({
      data: { orgId, ruleId: v.rule.id, versionId: v.id, year, unsure },
    });
    await db.complianceDeadline.create({
      data: {
        tenantId: orgId,
        createdBy: userId,
        wineObligationId: ob.id,
        category: 'VITIVINICOLO',
        title: title(`${d.label} (${v.rule.code})`),
        dueDate: parseIsoDate(deadlineIso({ ...d, yearShift: 0 }, year))!,
        notes: [
          `Dalla regola vitivinicola ${v.rule.code}, versione ${v.version}.`,
          unsure
            ? `Non è certo che si applichi all’azienda: manca ${result.missing.join(', ')}.`
            : 'Si applica all’azienda secondo i dati della cantina.',
          'SinfonIA non invia nulla al SIAN.',
        ].join(' '),
        certainty: confirmed ? 'CONFIRMED' : 'TO_VERIFY',
      },
    });
    created += 1;
  }
  return created;
}

/** The open deadlines of the cellar, soonest first, for the cellar page and the Mini App. */
export async function openWineDeadlines(
  db: PrismaLike,
  orgId: string,
): Promise<WineDeadlineView[]> {
  const rows = await db.complianceDeadline.findMany({
    where: { tenantId: orgId, category: 'VITIVINICOLO', status: 'OPEN' },
    orderBy: { dueDate: 'asc' },
    take: 50,
    select: { id: true, title: true, dueDate: true, certainty: true, notes: true },
  });
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    dueDate: toIsoDate(r.dueDate),
    certainty: r.certainty,
    notes: r.notes,
  }));
}
