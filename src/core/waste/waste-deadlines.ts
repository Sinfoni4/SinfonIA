import { parseIsoDate, toIsoDate } from '../compliance/compliance.dates.js';
import { deadlineOf, deadlineIso } from '../pac/pac-deadline.js';
import { addMonths } from '../pac/pac-review.js';

import type { PrismaTx } from '../../data/types/prisma.js';
import type { DeadlineCertainty, WastePartnerKind } from '@prisma/client';

/**
 * Fase 7B-2: the deadlines of waste in the calendar of the company («Scadenze»), each following
 * the thing it comes from and closed when that thing is done:
 *
 * - the fourth copy of a FIR, awaited within 3 months of the transport;
 * - the expiry of the Albo, authorization or agreement of a transporter, plant or intermediary;
 * - the temporary storage of a site kept by time (every 3 months), from the oldest waste still in;
 * - the yearly deadline of a published rule on waste that applies (MUD, RENTRI fee…).
 */

type Actor = { orgId: string; userId: string };

/** The fourth copy of the FIR comes back within 3 months of the transport. */
export const FORM_RETURN_MONTHS = 3;
/** The temporary storage kept by time leaves at least every 3 months. */
export const STORAGE_MONTHS = 3;

export function formReturnDue(transportOn: Date): Date {
  return addMonths(transportOn, FORM_RETURN_MONTHS);
}

export function storageDue(oldestLoadOn: Date): Date {
  return addMonths(oldestLoadOn, STORAGE_MONTHS);
}

const title = (text: string) => text.slice(0, 200);

type Link =
  | { wasteFormId: string }
  | { wastePartnerId: string }
  | { wasteSiteId: string }
  | { wasteObligationId: string };

/**
 * The deadline linked to `link`: created, moved or reopened when there is a date, closed with
 * `closeNote` when there is none.
 */
async function syncLinked(
  tx: PrismaTx,
  actor: Actor,
  link: Link,
  wanted: {
    dueDate: Date;
    title: string;
    notes: string;
    certainty?: DeadlineCertainty;
  } | null,
  closeNote: string,
  now: Date,
): Promise<void> {
  const existing = await tx.complianceDeadline.findUnique({
    where: link as never,
    select: { id: true, dueDate: true, status: true, title: true },
  });
  if (!wanted) {
    if (existing && existing.status === 'OPEN') {
      await tx.complianceDeadline.update({
        where: { id: existing.id },
        data: { status: 'CLOSED', closedAt: now, notes: closeNote },
      });
    }
    return;
  }
  if (!existing) {
    await tx.complianceDeadline.create({
      data: {
        ...link,
        tenantId: actor.orgId,
        createdBy: actor.userId,
        category: 'RIFIUTI',
        title: title(wanted.title),
        dueDate: wanted.dueDate,
        notes: wanted.notes,
        certainty: wanted.certainty ?? 'CONFIRMED',
      },
    });
    return;
  }
  const same =
    existing.status === 'OPEN' &&
    existing.dueDate.getTime() === wanted.dueDate.getTime() &&
    existing.title === title(wanted.title);
  if (same) return;
  await tx.complianceDeadline.update({
    where: { id: existing.id },
    data: {
      dueDate: wanted.dueDate,
      title: title(wanted.title),
      notes: wanted.notes,
      status: 'OPEN',
      closedAt: null,
      ...(wanted.certainty ? { certainty: wanted.certainty } : {}),
    },
  });
}

/** The fourth copy of an open FIR; closed when it is back or the FIR is cancelled. */
export async function syncFormDeadline(
  tx: PrismaTx,
  actor: Actor,
  form: { id: string; number: string; state: string; returnDueOn: Date },
  now: Date,
): Promise<void> {
  await syncLinked(
    tx,
    actor,
    { wasteFormId: form.id },
    form.state === 'OPEN'
      ? {
          dueDate: form.returnDueOn,
          title: `Quarta copia del FIR n. ${form.number}`,
          notes:
            'La copia firmata dall’impianto torna entro 3 mesi dal trasporto: se non torna, va segnalato.',
        }
      : null,
    form.state === 'RETURNED' ? 'Quarta copia ricevuta' : 'FIR annullato',
    now,
  );
}

const PARTNER_DATES: Array<{
  key: 'alboExpiresOn' | 'authorizationExpiresOn' | 'agreementExpiresOn';
  label: string;
}> = [
  { key: 'alboExpiresOn', label: 'iscrizione all’Albo' },
  { key: 'authorizationExpiresOn', label: 'autorizzazione' },
  { key: 'agreementExpiresOn', label: 'convenzione' },
];

/** The first expiry among Albo, authorization and agreement; closed when archived or none. */
export async function syncPartnerDeadline(
  tx: PrismaTx,
  actor: Actor,
  partner: {
    id: string;
    name: string;
    kind: WastePartnerKind;
    archivedAt: Date | null;
    alboExpiresOn: Date | null;
    authorizationExpiresOn: Date | null;
    agreementExpiresOn: Date | null;
  },
  now: Date,
): Promise<void> {
  const first = PARTNER_DATES.map((d) => ({ label: d.label, day: partner[d.key] }))
    .filter((d): d is { label: string; day: Date } => d.day !== null)
    .sort((a, b) => a.day.getTime() - b.day.getTime())[0];
  await syncLinked(
    tx,
    actor,
    { wastePartnerId: partner.id },
    first && !partner.archivedAt
      ? {
          dueDate: first.day,
          title: `Scadenza ${first.label}: ${partner.name}`,
          notes:
            'Dopo questa data il soggetto non può più ricevere o trasportare i rifiuti: chiedi il rinnovo e aggiorna i dati.',
        }
      : null,
    partner.archivedAt ? 'Soggetto archiviato' : 'Nessuna data di scadenza',
    now,
  );
}

/**
 * The temporary storage of a site kept by time: the oldest waste still in leaves within 3 months.
 * `oldestLoadOn` null: nothing in storage, the deadline is closed.
 */
export async function syncSiteDeadline(
  tx: PrismaTx,
  actor: Actor,
  site: { id: string; name: string; storageCriterion: string | null; archivedAt: Date | null },
  oldestLoadOn: Date | null,
  now: Date,
): Promise<void> {
  const wanted =
    site.storageCriterion === 'TIME' && !site.archivedAt && oldestLoadOn
      ? {
          dueDate: storageDue(oldestLoadOn),
          title: `Deposito temporaneo da svuotare: ${site.name}`,
          notes: `Il rifiuto più vecchio in deposito è stato caricato il ${toIsoDate(oldestLoadOn)
            .split('-')
            .reverse()
            .join('/')}: va avviato a recupero o smaltimento entro 3 mesi.`,
        }
      : null;
  await syncLinked(
    tx,
    actor,
    { wasteSiteId: site.id },
    wanted,
    'Deposito temporaneo svuotato',
    now,
  );
}

export type ApplyingRule = {
  versionId: string;
  outcome: string;
};

/**
 * The yearly deadline of every published rule on waste that applies to the confirmed screening
 * and has one: the next date of that day on or after today, once per rule and year.
 */
export async function syncObligations(
  tx: PrismaTx,
  actor: Actor,
  results: readonly ApplyingRule[],
  today: string,
  now: Date,
): Promise<number> {
  const ids = results.filter((r) => r.outcome === 'APPLIES').map((r) => r.versionId);
  if (ids.length === 0) return 0;
  const versions = await tx.pacRuleVersion.findMany({
    where: { id: { in: ids }, state: 'PUBLISHED', rule: { domain: 'WASTE' } },
    include: { rule: { select: { id: true, code: true } } },
  });
  let created = 0;
  for (const v of versions) {
    const d = deadlineOf(v);
    if (!d) continue;
    const thisYear = Number(today.slice(0, 4));
    const year = deadlineIso({ ...d, yearShift: 0 }, thisYear) >= today ? thisYear : thisYear + 1;
    const due = parseIsoDate(deadlineIso({ ...d, yearShift: 0 }, year))!;
    const existing = await tx.wasteObligation.findUnique({
      where: { orgId_ruleId_year: { orgId: actor.orgId, ruleId: v.rule.id, year } },
      select: { id: true },
    });
    if (existing) continue;
    const ob = await tx.wasteObligation.create({
      data: { orgId: actor.orgId, ruleId: v.rule.id, versionId: v.id, year },
    });
    await syncLinked(
      tx,
      actor,
      { wasteObligationId: ob.id },
      {
        dueDate: due,
        title: `${d.label} (${v.rule.code})`,
        notes: `Dalla regola sui rifiuti ${v.rule.code}, versione ${v.version}, che si applica all’azienda.`,
        certainty: v.certainty === 'CONFIRMED' ? 'CONFIRMED' : 'TO_VERIFY',
      },
      '',
      now,
    );
    created += 1;
  }
  return created;
}
