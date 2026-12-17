import { AuditService } from '../../data/services/audit.service.js';
import { sectorFeatureApplies } from '../../modules/sector-features.js';
import { parseIsoDate, todayInRome } from '../compliance/compliance.dates.js';

import { quarterOf } from './excise-rates.js';
import { quarterLabel } from './excise-refund.service.js';
import { EXCISE_FEATURE } from './excise-vehicles.service.js';
import { admWindow, creditTerms, previousQuarter, windowNoticeFrom } from './excise-window.js';

import type { PrismaLike } from '../../data/types/prisma.js';

/**
 * Fase ART-A5 (ART-32): the deadlines of the excise refund in «Scadenze», category «Accise».
 *
 * - The ADM window of a quarter, from the first day of its last month: «da verificare» (ADM
 *   confirms each window in its notice), closed when the declaration of the quarter is sent.
 * - With the compensation in F24, when the sending is noted: from when the credit can be used and
 *   until when, both «da verificare»; closed by a rejection, or when a newer version is sent.
 *
 * Each deadline once (unique key per organization); a person may still close or confirm it by hand.
 * Their reminders are those of every deadline, to the company and to the delegates of the
 * excise refund (ComplianceReminderHandler).
 */

const windowKey = (quarter: string) => `WINDOW:${quarter}`;

async function exciseOn(db: PrismaLike, orgId: string): Promise<boolean> {
  const org = await db.tenant.findUnique({
    where: { id: orgId },
    select: { module: true, enabledFeatures: true, status: true },
  });
  return (
    org?.status === 'ACTIVE' &&
    org.enabledFeatures.includes(EXCISE_FEATURE) &&
    sectorFeatureApplies(EXCISE_FEATURE, org.module ?? '')
  );
}

async function created(db: PrismaLike, orgId: string, deadlineId: string, userId: string | null) {
  await new AuditService(db).logEvent({
    tenantId: orgId,
    userId,
    eventType: 'COMPLIANCE_DEADLINE_CREATED',
    payload: { deadlineId, source: 'excise' },
  });
}

/**
 * The deadline of the ADM window of the quarters that need one today: the current quarter from
 * the first day of its last month, the one before until its window closes. Nothing for a quarter
 * whose declaration is already sent. Returns how many it created.
 */
export async function syncExciseDeadlines(
  db: PrismaLike,
  orgId: string,
  now: Date = new Date(),
): Promise<number> {
  if (!(await exciseOn(db, orgId))) return 0;
  const today = todayInRome(now);
  const current = quarterOf(today);
  const quarters = [previousQuarter(current), current].filter((q) => {
    const w = admWindow(q);
    return today >= windowNoticeFrom(q) && today <= w.closes;
  });
  let made = 0;
  for (const quarter of quarters) {
    const key = windowKey(quarter);
    const existing = await db.complianceDeadline.findUnique({
      where: { tenantId_exciseKey: { tenantId: orgId, exciseKey: key } },
      select: { id: true },
    });
    if (existing) continue;
    const sent = await db.exciseDeclaration.findFirst({
      where: { orgId, quarter, supersededAt: null, sentAt: { not: null } },
      select: { id: true },
    });
    if (sent) continue;
    const w = admWindow(quarter);
    const row = await db.complianceDeadline.create({
      data: {
        tenantId: orgId,
        category: 'ACCISE',
        exciseKey: key,
        title: `Dichiarazione rimborso accise gasolio del ${quarterLabel(quarter)}`,
        dueDate: parseIsoDate(w.closes)!,
        certainty: 'TO_VERIFY',
        notes:
          `Finestra ADM dal ${it(w.opens)} al ${it(w.closes)}: è la regola del mese dopo il ` +
          'trimestre (ultimo giorno lavorativo). Da verificare sull’informativa ADM del trimestre. ' +
          'Si chiude da sola quando la dichiarazione risulta inviata.',
      },
      select: { id: true },
    });
    await created(db, orgId, row.id, null);
    made += 1;
  }
  return made;
}

const it = (day: string) => day.split('-').reverse().join('/');

async function closeKeys(
  db: PrismaLike,
  orgId: string,
  exciseKey: string,
  userId: string,
  now: Date,
): Promise<void> {
  const open = await db.complianceDeadline.findMany({
    where: { tenantId: orgId, status: 'OPEN', exciseKey },
    select: { id: true },
  });
  for (const d of open) {
    await db.complianceDeadline.update({
      where: { id: d.id },
      data: { status: 'CLOSED', closedAt: now },
    });
    await new AuditService(db).logEvent({
      tenantId: orgId,
      userId,
      eventType: 'COMPLIANCE_DEADLINE_CLOSED',
      payload: { deadlineId: d.id, source: 'excise' },
    });
  }
}

/**
 * The sending of a declaration is noted: the window of its quarter closes; with the compensation
 * in F24 the terms of the credit appear, and those of the versions before it close.
 */
export async function exciseDeclarationSent(
  db: PrismaLike,
  input: {
    orgId: string;
    userId: string;
    declarationId: string;
    quarter: string;
    mode: 'COMPENSATION' | 'CASH';
    sentOn: string;
  },
  now: Date = new Date(),
): Promise<void> {
  const { orgId, userId, declarationId, quarter } = input;
  await closeKeys(db, orgId, windowKey(quarter), userId, now);
  const others = await db.exciseDeclaration.findMany({
    where: { orgId, quarter, id: { not: declarationId } },
    select: { id: true },
  });
  for (const o of others) {
    await closeKeys(db, orgId, `CREDIT_FROM:${o.id}`, userId, now);
    await closeKeys(db, orgId, `CREDIT_UNTIL:${o.id}`, userId, now);
  }
  if (input.mode !== 'COMPENSATION') return;
  const terms = creditTerms(input.sentOn);
  const label = quarterLabel(quarter);
  for (const [key, title, day, note] of [
    [
      `CREDIT_FROM:${declarationId}`,
      `Credito accise del ${label} utilizzabile in F24 (codice 6740)`,
      terms.usableFrom,
      'Dal giorno dopo i 30 giorni del silenzio-assenso dell’invio via E.D.I., se ADM non ha risposto prima.',
    ],
    [
      `CREDIT_UNTIL:${declarationId}`,
      `Ultimo giorno per usare in F24 il credito accise del ${label}`,
      terms.usableUntil,
      'Entro il 31 dicembre dell’anno dopo l’invio; il credito non usato si chiede in denaro.',
    ],
  ] as const) {
    const row = await db.complianceDeadline.create({
      data: {
        tenantId: orgId,
        category: 'ACCISE',
        exciseKey: key,
        title,
        dueDate: parseIsoDate(day)!,
        certainty: 'TO_VERIFY',
        createdBy: userId,
        notes: `${note} Termine da verificare con l’ufficio.`,
      },
      select: { id: true },
    });
    await created(db, orgId, row.id, userId);
  }
}

/** ADM rejected the declaration: its credit will not come, its deadlines close. */
export async function exciseDeclarationRejected(
  db: PrismaLike,
  input: { orgId: string; userId: string; declarationId: string },
  now: Date = new Date(),
): Promise<void> {
  for (const prefix of ['CREDIT_FROM', 'CREDIT_UNTIL']) {
    await closeKeys(db, input.orgId, `${prefix}:${input.declarationId}`, input.userId, now);
  }
}
