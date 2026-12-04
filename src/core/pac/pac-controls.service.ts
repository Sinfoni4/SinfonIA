import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { parseIsoDate, todayInRome, toIsoDate } from '../compliance/compliance.dates.js';
import { syncPacInternalDeadline } from '../compliance/linked-deadlines.js';
import { documentWhere } from '../land/land-tenure.js';
import { personLabel } from '../sector/sector-records.service.js';

import { PAC_STATE_LABELS, type Actor, type PacReach } from './pac-campaign.service.js';
import { lockCampaign } from './pac-checklist.service.js';
import { PacError } from './pac-interventions.js';
import { syncReview } from './pac-review.js';

import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';
import type {
  PacActionStatus,
  PacCampaignState,
  PacCheckOutcome,
  PacInspectionKind,
  PacInspectionOutcome,
  PacNonconformityState,
  PrismaClient,
} from '@prisma/client';

/**
 * Fase 5D-2A (PAC-09): what happens to a CAP campaign after the rules said what applies.
 *
 * - Verifications of an item, made by the company or its delegate: never changed, only cancelled
 *   once with the reason. The periodic ones the rule asks for move the next one (pac-review.ts).
 * - Controls of the paying agency or of another body, with the items they touched and the report;
 *   recorded in any state of the campaign, even closed: controls come late.
 * - Non-conformities, from a verification, a control or written by hand, and their corrective
 *   actions with a date (a deadline with the usual reminders). Resolved only when the actions are
 *   done and a person verified it («autoverifica» when it is who did every action); closed without
 *   action only with a reason. Never blocking: SinfonIA never says the company complies.
 *
 * Everything is in the history of the checklist and in the activity log.
 */

export const PAC_CHECK_OUTCOME_LABELS: Record<PacCheckOutcome, string> = {
  NO_FINDINGS: 'Senza rilievi',
  NON_CONFORMITY: 'Non conformità',
  NOT_VERIFIABLE: 'Non verificabile',
};
export const PAC_INSPECTION_KIND_LABELS: Record<PacInspectionKind, string> = {
  ON_SITE: 'In azienda',
  DOCUMENTARY: 'Documentale',
  REMOTE: 'Da telerilevamento',
  OTHER: 'Altro',
};
export const PAC_INSPECTION_OUTCOME_LABELS: Record<PacInspectionOutcome, string> = {
  PENDING: 'In attesa del verbale',
  NO_FINDINGS: 'Senza rilievi',
  FINDINGS: 'Con rilievi',
};
export const PAC_NONCONFORMITY_STATE_LABELS: Record<PacNonconformityState, string> = {
  OPEN: 'Aperta',
  IN_PROGRESS: 'Azione in corso',
  RESOLVED: 'Risolta',
  CLOSED: 'Chiusa senza azione',
};
export const PAC_ACTION_STATUS_LABELS: Record<PacActionStatus, string> = {
  TO_DO: 'Da fare',
  DONE: 'Fatta',
};
export const PAC_CHECK_OUTCOMES = Object.keys(PAC_CHECK_OUTCOME_LABELS) as PacCheckOutcome[];
export const PAC_INSPECTION_KINDS = Object.keys(PAC_INSPECTION_KIND_LABELS) as PacInspectionKind[];
export const PAC_INSPECTION_OUTCOMES = Object.keys(
  PAC_INSPECTION_OUTCOME_LABELS,
) as PacInspectionOutcome[];

const MAX_TEXT = 2000;
const MAX_BODY = 200;
const MAX_NAME = 200;
const MAX_DOCUMENTS = 10;
const OPEN_STATES: readonly PacNonconformityState[] = ['OPEN', 'IN_PROGRESS'];

// --- small checks --------------------------------------------------------------------------------

function textOf(value: string | null | undefined, label: string, max = MAX_TEXT): string | null {
  const clean = (value ?? '').trim();
  if (clean.length > max) throw new PacError(`${label}: al massimo ${max} caratteri`);
  return clean || null;
}

function required(value: string | null | undefined, message: string, max = MAX_TEXT): string {
  const clean = textOf(value, message, max);
  if (!clean) throw new PacError(message);
  return clean;
}

function dayOf(value: string | null | undefined, label: string, notAfterToday = false): Date {
  const day = value ? parseIsoDate(value) : null;
  if (!day) throw new PacError(`${label}: data non valida`);
  if (notAfterToday && toIsoDate(day) > todayInRome()) {
    throw new PacError(`${label}: non può essere dopo oggi`);
  }
  return day;
}

/** The documents of the archive a person gives, checked: of the company, visible, not archived. */
async function documentsOf(
  tx: PrismaTx,
  orgId: string,
  ids: readonly string[] | undefined,
  reach: PacReach,
): Promise<string[]> {
  const unique = [...new Set(ids ?? [])];
  if (unique.length === 0) return [];
  if (unique.length > MAX_DOCUMENTS) {
    throw new PacError(`Al massimo ${MAX_DOCUMENTS} documenti alla volta`);
  }
  const where = documentWhere(reach.documents);
  const found = where
    ? await tx.companyDocument.findMany({
        where: { ...where, id: { in: unique }, orgId, archivedAt: null },
        select: { id: true },
      })
    : [];
  if (found.length !== unique.length) throw new PacError('Documento non trovato nell’archivio');
  return unique;
}

type Subject = {
  campaignId: string;
  itemId?: string | null;
  ruleCode?: string | null;
  ruleVersion?: number | null;
};

async function log(
  tx: PrismaTx,
  actor: Actor,
  subject: Subject,
  kind: string,
  values: { fromValue?: string | null; toValue?: string | null; reason?: string | null },
  auditType: string,
  payload: Record<string, unknown>,
) {
  await tx.pacChecklistEvent.create({
    data: {
      orgId: actor.orgId,
      campaignId: subject.campaignId,
      itemId: subject.itemId ?? null,
      kind,
      ruleCode: subject.ruleCode ?? null,
      ruleVersion: subject.ruleVersion ?? null,
      fromValue: values.fromValue ?? null,
      toValue: values.toValue ?? null,
      reason: values.reason ?? null,
      changedBy: actor.userId,
      byDelegation: Boolean(actor.actorOrgId),
    },
  });
  await new AuditService(tx).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType: auditType,
    payload: {
      campaignId: subject.campaignId,
      ...payload,
      ...(actor.actorOrgId ? { byDelegation: true } : {}),
    },
  });
}

/** The item of the company and its locked campaign. */
async function itemOf(tx: PrismaTx, orgId: string, itemId: string) {
  const item = await tx.pacChecklistItem.findFirst({
    where: { id: itemId, orgId },
    include: { rule: { select: { code: true } }, ruleVersion: { select: { version: true } } },
  });
  if (!item) throw new NotFoundError('Checklist item not found');
  const campaign = await lockCampaign(tx, orgId, item.campaignId);
  return { item, campaign };
}

function subjectOfItem(item: {
  id: string;
  campaignId: string;
  rule: { code: string };
  ruleVersion: { version: number };
}): Subject {
  return {
    campaignId: item.campaignId,
    itemId: item.id,
    ruleCode: item.rule.code,
    ruleVersion: item.ruleVersion.version,
  };
}

/** The non-conformity of the company, with its locked campaign and its item (if any). */
async function nonconformityOf(tx: PrismaTx, orgId: string, id: string) {
  const nc = await tx.pacNonconformity.findFirst({
    where: { id, orgId },
    include: {
      actions: true,
      item: {
        select: {
          id: true,
          campaignId: true,
          rule: { select: { code: true } },
          ruleVersion: { select: { version: true } },
        },
      },
    },
  });
  if (!nc) throw new NotFoundError('Non-conformity not found');
  const campaign = await lockCampaign(tx, orgId, nc.campaignId);
  const subject: Subject = nc.item ? subjectOfItem(nc.item) : { campaignId: nc.campaignId };
  return { nc, campaign, subject };
}

function requireOpen(state: PacNonconformityState) {
  if (!OPEN_STATES.includes(state)) {
    throw new PacError(
      `La non conformità è «${PAC_NONCONFORMITY_STATE_LABELS[state]}»: riaprila per cambiarla`,
      409,
      'PAC_NONCONFORMITY_CLOSED',
    );
  }
}

/** Keeps the deadline of a corrective action in step: open while it is to do and the non-conformity open. */
async function syncActionDeadline(
  tx: PrismaTx,
  orgId: string,
  actionId: string,
  campaign: { year: number },
  actorUserId: string | null,
  reopen = false,
) {
  const action = await tx.pacCorrectiveAction.findUniqueOrThrow({
    where: { id: actionId },
    include: { nonconformity: { select: { state: true } } },
  });
  const open = action.status === 'TO_DO' && OPEN_STATES.includes(action.nonconformity.state);
  await syncPacInternalDeadline(tx, {
    orgId,
    link: { pacActionId: actionId },
    desired: open
      ? {
          title: `Azione correttiva PAC ${campaign.year} (interna): ${action.description}`,
          dueDate: action.dueDate,
          userId: action.responsibleUserId,
        }
      : null,
    actorUserId,
    reopen,
  });
}

async function linkDocuments(
  tx: PrismaTx,
  actor: Actor,
  owner: { checkId: string } | { inspectionId: string } | { actionId: string },
  documentIds: readonly string[],
) {
  for (const documentId of documentIds) {
    await tx.pacRecordDocument.create({
      data: { orgId: actor.orgId, documentId, linkedBy: actor.userId, ...owner },
    });
  }
}

// --- verifications -------------------------------------------------------------------------------

export type CheckInput = {
  checkedOn: string;
  outcome: PacCheckOutcome;
  notes?: string | null;
  documentIds?: string[];
};

/** A verification of an item. With «non conformità» it opens a non-conformity on the item. */
export async function recordCheck(
  prisma: PrismaClient,
  actor: Actor,
  itemId: string,
  input: CheckInput,
  reach: PacReach,
): Promise<{ id: string; nonconformityId: string | null }> {
  if (!PAC_CHECK_OUTCOMES.includes(input.outcome)) throw new PacError('Esito non valido');
  const checkedOn = dayOf(input.checkedOn, 'Data della verifica', true);
  const notes = textOf(input.notes, 'Note');
  if (input.outcome === 'NON_CONFORMITY' && !notes) {
    throw new PacError('Scrivi cosa non è in regola');
  }
  return withTransaction(prisma, async (tx) => {
    const { item, campaign } = await itemOf(tx, actor.orgId, itemId);
    if (campaign.state === 'CLOSED') {
      throw new PacError(
        'La campagna è chiusa: le verifiche periodiche sono finite',
        409,
        'PAC_LOCKED',
      );
    }
    if (item.removedAt) {
      throw new PacError(
        'La regola non è più pubblicata: la voce resta solo nello storico',
        409,
        'PAC_ITEM_REMOVED',
      );
    }
    const documents = await documentsOf(tx, actor.orgId, input.documentIds, reach);
    const check = await tx.pacCheck.create({
      data: {
        orgId: actor.orgId,
        campaignId: item.campaignId,
        itemId,
        checkedOn,
        outcome: input.outcome,
        notes,
        checkedBy: actor.userId,
        byDelegation: Boolean(actor.actorOrgId),
      },
    });
    await linkDocuments(tx, actor, { checkId: check.id }, documents);
    const subject = subjectOfItem(item);
    await log(
      tx,
      actor,
      subject,
      'CHECKED',
      { toValue: input.outcome, reason: toIsoDate(checkedOn) },
      'PAC_CHECK_RECORDED',
      { checkId: check.id, itemId, outcome: input.outcome },
    );
    let nonconformityId: string | null = null;
    if (input.outcome === 'NON_CONFORMITY') {
      const nc = await tx.pacNonconformity.create({
        data: {
          orgId: actor.orgId,
          campaignId: item.campaignId,
          itemId,
          checkId: check.id,
          description: notes!,
          openedBy: actor.userId,
        },
      });
      nonconformityId = nc.id;
      await log(
        tx,
        actor,
        subject,
        'NC_OPENED',
        { toValue: 'OPEN', reason: 'dalla verifica' },
        'PAC_NONCONFORMITY_OPENED',
        { nonconformityId: nc.id, itemId },
      );
    }
    await syncReview(tx, actor.orgId, itemId, campaign, actor.userId);
    return { id: check.id, nonconformityId };
  });
}

/**
 * A verification is never changed: it is cancelled, once, with the reason. Its non-conformity, if
 * still open without actions, is closed with it; with actions, it is to be closed first.
 */
export async function cancelCheck(
  prisma: PrismaClient,
  actor: Actor,
  checkId: string,
  input: { reason?: string | null },
): Promise<{ id: string }> {
  const reason = required(input.reason, 'Scrivi perché annulli la verifica');
  return withTransaction(prisma, async (tx) => {
    const found = await tx.pacCheck.findFirst({
      where: { id: checkId, orgId: actor.orgId },
      select: { itemId: true },
    });
    if (!found) throw new NotFoundError('Check not found');
    const { item, campaign } = await itemOf(tx, actor.orgId, found.itemId);
    const check = await tx.pacCheck.findUniqueOrThrow({
      where: { id: checkId },
      include: { nonconformity: { include: { actions: { select: { id: true } } } } },
    });
    if (check.cancelledAt) {
      throw new PacError('La verifica è già annullata', 409, 'PAC_CHECK_CANCELLED');
    }
    const nc = check.nonconformity;
    if (nc && OPEN_STATES.includes(nc.state) && nc.actions.length > 0) {
      throw new PacError(
        'La verifica ha una non conformità con azioni correttive: chiudila prima',
        409,
        'PAC_NONCONFORMITY_OPEN',
      );
    }
    await tx.pacCheck.update({
      where: { id: checkId },
      data: { cancelledAt: new Date(), cancelledBy: actor.userId, cancelReason: reason },
    });
    const subject = subjectOfItem(item);
    await log(
      tx,
      actor,
      subject,
      'CHECK_CANCELLED',
      { fromValue: check.outcome, reason },
      'PAC_CHECK_CANCELLED',
      { checkId, itemId: item.id },
    );
    if (nc && OPEN_STATES.includes(nc.state)) {
      await tx.pacNonconformity.update({
        where: { id: nc.id },
        data: { state: 'CLOSED', closedReason: 'La verifica che l’aveva aperta è stata annullata' },
      });
      await log(
        tx,
        actor,
        subject,
        'NC_CLOSED',
        { fromValue: nc.state, toValue: 'CLOSED', reason: 'verifica annullata' },
        'PAC_NONCONFORMITY_CLOSED',
        { nonconformityId: nc.id },
      );
    }
    await syncReview(tx, actor.orgId, item.id, campaign, actor.userId);
    return { id: checkId };
  });
}

// --- external controls ---------------------------------------------------------------------------

export type InspectionInput = {
  inspectedOn?: string;
  body?: string;
  kind?: PacInspectionKind;
  outcome?: PacInspectionOutcome;
  notes?: string | null;
  itemIds?: string[];
};

async function itemsOfCampaign(
  tx: PrismaTx,
  orgId: string,
  campaignId: string,
  ids: readonly string[] | undefined,
): Promise<string[]> {
  const unique = [...new Set(ids ?? [])];
  if (unique.length === 0) return [];
  const found = await tx.pacChecklistItem.findMany({
    where: { id: { in: unique }, orgId, campaignId },
    select: { id: true },
  });
  if (found.length !== unique.length) throw new PacError('Voce della checklist non trovata');
  return unique;
}

/** A control of the paying agency or of another body; in any state of the campaign. */
export async function createInspection(
  prisma: PrismaClient,
  actor: Actor,
  campaignId: string,
  input: InspectionInput & { documentIds?: string[] },
  reach: PacReach,
): Promise<{ id: string }> {
  const inspectedOn = dayOf(input.inspectedOn, 'Data del controllo', true);
  const body = required(input.body, 'Scrivi chi ha fatto il controllo', MAX_BODY);
  if (!input.kind || !PAC_INSPECTION_KINDS.includes(input.kind)) {
    throw new PacError('Tipo di controllo non valido');
  }
  const outcome = input.outcome ?? 'PENDING';
  if (!PAC_INSPECTION_OUTCOMES.includes(outcome)) throw new PacError('Esito non valido');
  const notes = textOf(input.notes, 'Note');
  return withTransaction(prisma, async (tx) => {
    await lockCampaign(tx, actor.orgId, campaignId);
    const items = await itemsOfCampaign(tx, actor.orgId, campaignId, input.itemIds);
    const documents = await documentsOf(tx, actor.orgId, input.documentIds, reach);
    const row = await tx.pacInspection.create({
      data: {
        orgId: actor.orgId,
        campaignId,
        inspectedOn,
        body,
        kind: input.kind!,
        outcome,
        notes,
        createdBy: actor.userId,
        items: { create: items.map((itemId) => ({ itemId })) },
      },
    });
    await linkDocuments(tx, actor, { inspectionId: row.id }, documents);
    await log(
      tx,
      actor,
      { campaignId },
      'INSPECTION_ADDED',
      { toValue: outcome, reason: `${body}, ${toIsoDate(inspectedOn)}` },
      'PAC_INSPECTION_RECORDED',
      { inspectionId: row.id },
    );
    return { id: row.id };
  });
}

/** A control is corrected (the report arrives, the outcome is known…); every change is in the history. */
export async function updateInspection(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
  input: InspectionInput,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const found = await tx.pacInspection.findFirst({
      where: { id, orgId: actor.orgId },
      include: { items: { select: { itemId: true } } },
    });
    if (!found) throw new NotFoundError('Inspection not found');
    await lockCampaign(tx, actor.orgId, found.campaignId);
    const data: {
      inspectedOn?: Date;
      body?: string;
      kind?: PacInspectionKind;
      outcome?: PacInspectionOutcome;
      notes?: string | null;
    } = {};
    const changed: string[] = [];
    if (input.inspectedOn !== undefined) {
      const day = dayOf(input.inspectedOn, 'Data del controllo', true);
      if (day.getTime() !== found.inspectedOn.getTime()) {
        data.inspectedOn = day;
        changed.push('data');
      }
    }
    if (input.body !== undefined) {
      const body = required(input.body, 'Scrivi chi ha fatto il controllo', MAX_BODY);
      if (body !== found.body) {
        data.body = body;
        changed.push('ente');
      }
    }
    if (input.kind !== undefined && input.kind !== found.kind) {
      if (!PAC_INSPECTION_KINDS.includes(input.kind))
        throw new PacError('Tipo di controllo non valido');
      data.kind = input.kind;
      changed.push('tipo');
    }
    if (input.outcome !== undefined && input.outcome !== found.outcome) {
      if (!PAC_INSPECTION_OUTCOMES.includes(input.outcome)) throw new PacError('Esito non valido');
      data.outcome = input.outcome;
      changed.push('esito');
    }
    if (input.notes !== undefined) {
      const notes = textOf(input.notes, 'Note');
      if (notes !== found.notes) {
        data.notes = notes;
        changed.push('note');
      }
    }
    let items: string[] | null = null;
    if (input.itemIds !== undefined) {
      items = await itemsOfCampaign(tx, actor.orgId, found.campaignId, input.itemIds);
      const before = found.items.map((i) => i.itemId).sort();
      if (before.join(',') !== [...items].sort().join(',')) changed.push('voci');
      else items = null;
    }
    if (changed.length === 0) return { id };
    await tx.pacInspection.update({
      where: { id },
      data: {
        ...data,
        ...(items
          ? { items: { deleteMany: {}, create: items.map((itemId) => ({ itemId })) } }
          : {}),
      },
    });
    await log(
      tx,
      actor,
      { campaignId: found.campaignId },
      'INSPECTION_CHANGED',
      {
        fromValue: data.outcome ? found.outcome : null,
        toValue: data.outcome ?? null,
        reason: `cambiati: ${changed.join(', ')}`,
      },
      'PAC_INSPECTION_CHANGED',
      { inspectionId: id, changed },
    );
    return { id };
  });
}

// --- documents of controls and actions -----------------------------------------------------------

export async function linkRecordDocument(
  prisma: PrismaClient,
  actor: Actor,
  owner: { inspectionId: string } | { actionId: string },
  documentId: string,
  reach: PacReach,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    let campaignId: string;
    if ('inspectionId' in owner) {
      const found = await tx.pacInspection.findFirst({
        where: { id: owner.inspectionId, orgId: actor.orgId },
        select: { campaignId: true },
      });
      if (!found) throw new NotFoundError('Inspection not found');
      campaignId = found.campaignId;
    } else {
      const found = await tx.pacCorrectiveAction.findFirst({
        where: { id: owner.actionId, orgId: actor.orgId },
        select: { nonconformity: { select: { campaignId: true } } },
      });
      if (!found) throw new NotFoundError('Corrective action not found');
      campaignId = found.nonconformity.campaignId;
    }
    await lockCampaign(tx, actor.orgId, campaignId);
    const [doc] = await documentsOf(tx, actor.orgId, [documentId], reach);
    const twice = await tx.pacRecordDocument.findFirst({
      where: { documentId: doc, ...owner },
      select: { id: true },
    });
    if (twice) throw new PacError('Il documento è già collegato', 409, 'PAC_DUPLICATE');
    const row = await tx.pacRecordDocument.create({
      data: { orgId: actor.orgId, documentId: doc, linkedBy: actor.userId, ...owner },
    });
    await log(
      tx,
      actor,
      { campaignId },
      'RECORD_DOCUMENT_LINKED',
      { toValue: 'inspectionId' in owner ? 'controllo' : 'azione correttiva' },
      'PAC_RECORD_DOCUMENT_LINKED',
      { linkId: row.id, ...owner },
    );
    return { id: row.id };
  });
}

/** A document of a verification stays with it; one of a control or of an action to do can be taken away. */
export async function unlinkRecordDocument(
  prisma: PrismaClient,
  actor: Actor,
  linkId: string,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const link = await tx.pacRecordDocument.findFirst({
      where: { id: linkId, orgId: actor.orgId },
      include: {
        inspection: { select: { campaignId: true } },
        action: { select: { status: true, nonconformity: { select: { campaignId: true } } } },
      },
    });
    if (!link) throw new NotFoundError('Document link not found');
    if (link.checkId) {
      throw new PacError(
        'I documenti di una verifica restano con la verifica',
        409,
        'PAC_CHECK_LOCKED',
      );
    }
    if (link.action && link.action.status === 'DONE') {
      throw new PacError('L’azione è fatta: i suoi documenti restano', 409, 'PAC_ACTION_DONE');
    }
    const campaignId = link.inspection?.campaignId ?? link.action!.nonconformity.campaignId;
    await lockCampaign(tx, actor.orgId, campaignId);
    await tx.pacRecordDocument.delete({ where: { id: linkId } });
    await log(
      tx,
      actor,
      { campaignId },
      'RECORD_DOCUMENT_UNLINKED',
      { fromValue: link.inspectionId ? 'controllo' : 'azione correttiva' },
      'PAC_RECORD_DOCUMENT_UNLINKED',
      { linkId },
    );
    return { id: linkId };
  });
}

// --- non-conformities ----------------------------------------------------------------------------

/** A non-conformity written by hand: on an item, on a control, or on the whole campaign. */
export async function openNonconformity(
  prisma: PrismaClient,
  actor: Actor,
  campaignId: string,
  input: { description?: string | null; itemId?: string | null; inspectionId?: string | null },
): Promise<{ id: string }> {
  const description = required(input.description, 'Scrivi cosa non è in regola');
  return withTransaction(prisma, async (tx) => {
    await lockCampaign(tx, actor.orgId, campaignId);
    let subject: Subject = { campaignId };
    if (input.itemId) {
      const item = await tx.pacChecklistItem.findFirst({
        where: { id: input.itemId, orgId: actor.orgId, campaignId },
        include: { rule: { select: { code: true } }, ruleVersion: { select: { version: true } } },
      });
      if (!item) throw new PacError('Voce della checklist non trovata');
      subject = subjectOfItem(item);
    }
    if (input.inspectionId) {
      const inspection = await tx.pacInspection.findFirst({
        where: { id: input.inspectionId, orgId: actor.orgId, campaignId },
        select: { id: true },
      });
      if (!inspection) throw new PacError('Controllo non trovato');
    }
    const nc = await tx.pacNonconformity.create({
      data: {
        orgId: actor.orgId,
        campaignId,
        itemId: input.itemId ?? null,
        inspectionId: input.inspectionId ?? null,
        description,
        openedBy: actor.userId,
      },
    });
    await log(
      tx,
      actor,
      subject,
      'NC_OPENED',
      { toValue: 'OPEN', reason: input.inspectionId ? 'dal controllo' : 'scritta a mano' },
      'PAC_NONCONFORMITY_OPENED',
      { nonconformityId: nc.id },
    );
    return { id: nc.id };
  });
}

/**
 * Resolved: every action is done and the person who resolves it verified it. When that person did
 * every action, it is an «autoverifica» and stays written so.
 */
export async function resolveNonconformity(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
  input: { note?: string | null },
): Promise<{ id: string; selfVerified: boolean }> {
  const note = required(input.note, 'Scrivi come hai verificato che è risolta');
  return withTransaction(prisma, async (tx) => {
    const { nc, subject } = await nonconformityOf(tx, actor.orgId, id);
    requireOpen(nc.state);
    if (nc.actions.length === 0) {
      throw new PacError(
        'Senza azioni correttive la non conformità si chiude «senza azione», con il motivo',
        409,
        'PAC_NO_ACTIONS',
      );
    }
    if (nc.actions.some((a) => a.status !== 'DONE')) {
      throw new PacError('Ci sono azioni correttive ancora da fare', 409, 'PAC_ACTIONS_OPEN');
    }
    const selfVerified = nc.actions.every((a) => a.doneBy === actor.userId);
    await tx.pacNonconformity.update({
      where: { id },
      data: {
        state: 'RESOLVED',
        resolvedBy: actor.userId,
        resolvedAt: new Date(),
        resolutionNote: note,
        selfVerified,
      },
    });
    await log(
      tx,
      actor,
      subject,
      'NC_RESOLVED',
      {
        fromValue: nc.state,
        toValue: 'RESOLVED',
        reason: selfVerified ? `${note} (autoverifica)` : note,
      },
      'PAC_NONCONFORMITY_RESOLVED',
      { nonconformityId: id, selfVerified },
    );
    return { id, selfVerified };
  });
}

/** Closed without action, with the reason; the deadlines of its actions to do close. */
export async function closeNonconformity(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
  input: { reason?: string | null },
): Promise<{ id: string }> {
  const reason = required(input.reason, 'Scrivi perché la chiudi senza azione');
  return withTransaction(prisma, async (tx) => {
    const { nc, campaign, subject } = await nonconformityOf(tx, actor.orgId, id);
    requireOpen(nc.state);
    await tx.pacNonconformity.update({
      where: { id },
      data: { state: 'CLOSED', closedReason: reason },
    });
    await log(
      tx,
      actor,
      subject,
      'NC_CLOSED',
      { fromValue: nc.state, toValue: 'CLOSED', reason },
      'PAC_NONCONFORMITY_CLOSED',
      { nonconformityId: id },
    );
    for (const a of nc.actions) {
      await syncActionDeadline(tx, actor.orgId, a.id, campaign, actor.userId);
    }
    return { id };
  });
}

/** A non-conformity resolved or closed is opened again, with the reason. */
export async function reopenNonconformity(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
  input: { reason?: string | null },
): Promise<{ id: string }> {
  const reason = required(input.reason, 'Scrivi perché la riapri');
  return withTransaction(prisma, async (tx) => {
    const { nc, campaign, subject } = await nonconformityOf(tx, actor.orgId, id);
    if (OPEN_STATES.includes(nc.state)) {
      throw new PacError('La non conformità è già aperta', 409, 'PAC_NONCONFORMITY_OPEN');
    }
    const state: PacNonconformityState = nc.actions.length > 0 ? 'IN_PROGRESS' : 'OPEN';
    await tx.pacNonconformity.update({
      where: { id },
      data: {
        state,
        resolvedBy: null,
        resolvedAt: null,
        resolutionNote: null,
        selfVerified: false,
        closedReason: null,
      },
    });
    await log(
      tx,
      actor,
      subject,
      'NC_REOPENED',
      { fromValue: nc.state, toValue: state, reason },
      'PAC_NONCONFORMITY_REOPENED',
      { nonconformityId: id },
    );
    for (const a of nc.actions) {
      await syncActionDeadline(tx, actor.orgId, a.id, campaign, actor.userId, true);
    }
    return { id };
  });
}

// --- corrective actions --------------------------------------------------------------------------

export type ActionInput = {
  description?: string | null;
  responsibleUserId?: string | null;
  responsibleName?: string | null;
  dueDate?: string;
};

/** Who is responsible: a person of the company (never through a delegation), or a name. */
async function responsibleOf(
  tx: PrismaTx,
  actor: Actor,
  input: ActionInput,
): Promise<{ responsibleUserId: string | null; responsibleName: string | null }> {
  const name = textOf(input.responsibleName, 'Responsabile', MAX_NAME);
  if (input.responsibleUserId) {
    if (name) throw new PacError('Scegli una persona oppure scrivi un nome, non tutti e due');
    // Who works through a delegation does not see the people of the company.
    if (actor.actorOrgId) throw new PacError('Con una delega il responsabile si scrive per nome');
    const member = await tx.membership.findFirst({
      where: { orgId: actor.orgId, userId: input.responsibleUserId, status: 'ACTIVE' },
      select: { userId: true },
    });
    if (!member) throw new PacError('La persona non è nell’azienda');
    return { responsibleUserId: input.responsibleUserId, responsibleName: null };
  }
  if (!name) throw new PacError('Indica chi è responsabile dell’azione');
  return { responsibleUserId: null, responsibleName: name };
}

export async function addAction(
  prisma: PrismaClient,
  actor: Actor,
  nonconformityId: string,
  input: ActionInput,
): Promise<{ id: string }> {
  const description = required(input.description, 'Scrivi che cosa va fatto');
  const dueDate = dayOf(input.dueDate, 'Entro quando');
  return withTransaction(prisma, async (tx) => {
    const { nc, campaign, subject } = await nonconformityOf(tx, actor.orgId, nonconformityId);
    requireOpen(nc.state);
    const responsible = await responsibleOf(tx, actor, input);
    const action = await tx.pacCorrectiveAction.create({
      data: {
        orgId: actor.orgId,
        nonconformityId,
        description,
        dueDate,
        createdBy: actor.userId,
        ...responsible,
      },
    });
    if (nc.state === 'OPEN') {
      await tx.pacNonconformity.update({
        where: { id: nonconformityId },
        data: { state: 'IN_PROGRESS' },
      });
    }
    await log(
      tx,
      actor,
      subject,
      'ACTION_ADDED',
      { toValue: toIsoDate(dueDate), reason: description },
      'PAC_ACTION_ADDED',
      { nonconformityId, actionId: action.id },
    );
    await syncActionDeadline(tx, actor.orgId, action.id, campaign, actor.userId);
    return { id: action.id };
  });
}

async function actionOf(tx: PrismaTx, orgId: string, id: string) {
  const found = await tx.pacCorrectiveAction.findFirst({
    where: { id, orgId },
    select: { nonconformityId: true },
  });
  if (!found) throw new NotFoundError('Corrective action not found');
  const ctx = await nonconformityOf(tx, orgId, found.nonconformityId);
  const action = ctx.nc.actions.find((a) => a.id === id)!;
  return { ...ctx, action };
}

/** An action still to do is changed (what, who, by when) while its non-conformity is open. */
export async function updateAction(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
  input: ActionInput,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const { nc, campaign, subject, action } = await actionOf(tx, actor.orgId, id);
    requireOpen(nc.state);
    if (action.status === 'DONE') {
      throw new PacError('L’azione è già fatta', 409, 'PAC_ACTION_DONE');
    }
    const data: {
      description?: string;
      dueDate?: Date;
      responsibleUserId?: string | null;
      responsibleName?: string | null;
    } = {};
    if (input.description !== undefined) {
      const description = required(input.description, 'Scrivi che cosa va fatto');
      if (description !== action.description) data.description = description;
    }
    if (input.dueDate !== undefined) {
      const due = dayOf(input.dueDate, 'Entro quando');
      if (due.getTime() !== action.dueDate.getTime()) data.dueDate = due;
    }
    if (input.responsibleUserId !== undefined || input.responsibleName !== undefined) {
      const r = await responsibleOf(tx, actor, input);
      if (
        r.responsibleUserId !== action.responsibleUserId ||
        r.responsibleName !== action.responsibleName
      ) {
        Object.assign(data, r);
      }
    }
    if (Object.keys(data).length === 0) return { id };
    await tx.pacCorrectiveAction.update({ where: { id }, data });
    await log(
      tx,
      actor,
      subject,
      'ACTION_CHANGED',
      {
        fromValue: data.dueDate ? toIsoDate(action.dueDate) : null,
        toValue: data.dueDate ? toIsoDate(data.dueDate) : null,
        reason: data.description ?? action.description,
      },
      'PAC_ACTION_CHANGED',
      { actionId: id },
    );
    await syncActionDeadline(tx, actor.orgId, id, campaign, actor.userId);
    return { id };
  });
}

/** The action is done: when, how, and the evidence from the archive. Its deadline closes. */
export async function completeAction(
  prisma: PrismaClient,
  actor: Actor,
  id: string,
  input: { doneOn?: string; note?: string | null; documentIds?: string[] },
  reach: PacReach,
): Promise<{ id: string }> {
  const doneOn = dayOf(input.doneOn, 'Data in cui è stata fatta', true);
  const note = textOf(input.note, 'Note');
  return withTransaction(prisma, async (tx) => {
    const { nc, campaign, subject, action } = await actionOf(tx, actor.orgId, id);
    requireOpen(nc.state);
    if (action.status === 'DONE') {
      throw new PacError('L’azione è già fatta', 409, 'PAC_ACTION_DONE');
    }
    const documents = await documentsOf(tx, actor.orgId, input.documentIds, reach);
    await tx.pacCorrectiveAction.update({
      where: { id },
      data: { status: 'DONE', doneOn, doneBy: actor.userId, doneNote: note },
    });
    await linkDocuments(tx, actor, { actionId: id }, documents);
    await log(
      tx,
      actor,
      subject,
      'ACTION_DONE',
      { toValue: toIsoDate(doneOn), reason: action.description },
      'PAC_ACTION_DONE',
      { actionId: id, documents: documents.length },
    );
    await syncActionDeadline(tx, actor.orgId, id, campaign, actor.userId);
    return { id };
  });
}

// --- reading -------------------------------------------------------------------------------------

export type RecordDocumentView = {
  linkId: string;
  documentId: string;
  /** null when the person may not see the document. */
  title: string | null;
  verification: 'TO_REVIEW' | 'VERIFIED' | 'REJECTED';
  archived: boolean;
};

export type CheckView = {
  id: string;
  itemId: string;
  ruleCode: string;
  checkedOn: string;
  outcome: PacCheckOutcome;
  outcomeLabel: string;
  notes: string | null;
  by: string | null;
  byDelegation: boolean;
  createdAt: string;
  cancelled: { at: string; by: string | null; reason: string } | null;
  documents: RecordDocumentView[];
  nonconformityId: string | null;
};

export type InspectionView = {
  id: string;
  inspectedOn: string;
  body: string;
  kind: PacInspectionKind;
  kindLabel: string;
  outcome: PacInspectionOutcome;
  outcomeLabel: string;
  notes: string | null;
  items: Array<{ id: string; ruleCode: string; title: string }>;
  documents: RecordDocumentView[];
  createdBy: string | null;
};

export type ActionView = {
  id: string;
  description: string;
  responsible: { userId: string | null; label: string } | null;
  dueDate: string;
  status: PacActionStatus;
  statusLabel: string;
  late: boolean;
  doneOn: string | null;
  doneBy: string | null;
  doneNote: string | null;
  documents: RecordDocumentView[];
};

export type NonconformityView = {
  id: string;
  itemId: string | null;
  ruleCode: string | null;
  source: 'CHECK' | 'INSPECTION' | 'MANUAL';
  sourceLabel: string;
  checkId: string | null;
  inspectionId: string | null;
  description: string;
  state: PacNonconformityState;
  stateLabel: string;
  openedBy: string | null;
  openedAt: string;
  resolved: { by: string | null; at: string; note: string; selfVerified: boolean } | null;
  closedReason: string | null;
  actions: ActionView[];
};

export type ControlsView = {
  campaignId: string;
  state: PacCampaignState;
  stateLabel: string;
  /** Verifications can be recorded (the campaign is not closed). */
  canCheck: boolean;
  checks: CheckView[];
  inspections: InspectionView[];
  nonconformities: NonconformityView[];
  /** Who may be named responsible of an action (empty through a delegation). */
  people: Array<{ id: string; label: string }>;
};

const SOURCE_LABELS = {
  CHECK: 'Da una verifica',
  INSPECTION: 'Da un controllo',
  MANUAL: 'Scritta a mano',
} as const;

export async function getControls(
  db: PrismaLike,
  orgId: string,
  campaignId: string,
  reach: PacReach,
  options: { people: boolean },
): Promise<ControlsView> {
  const campaign = await db.pacCampaign.findFirst({
    where: { id: campaignId, orgId },
    select: { id: true, state: true },
  });
  if (!campaign) throw new NotFoundError('Campaign not found');
  const docSelect = {
    include: {
      document: {
        select: { id: true, title: true, visibility: true, verification: true, archivedAt: true },
      },
    },
    orderBy: { createdAt: 'asc' as const },
  };
  const [checks, inspections, nonconformities, members] = await Promise.all([
    db.pacCheck.findMany({
      where: { campaignId, orgId },
      orderBy: [{ checkedOn: 'desc' }, { createdAt: 'desc' }],
      include: {
        item: { select: { rule: { select: { code: true } } } },
        documents: docSelect,
        nonconformity: { select: { id: true } },
      },
    }),
    db.pacInspection.findMany({
      where: { campaignId, orgId },
      orderBy: [{ inspectedOn: 'desc' }, { createdAt: 'desc' }],
      include: {
        items: {
          include: {
            item: {
              select: {
                id: true,
                rule: { select: { code: true } },
                ruleVersion: { select: { title: true } },
              },
            },
          },
        },
        documents: docSelect,
      },
    }),
    db.pacNonconformity.findMany({
      where: { campaignId, orgId },
      orderBy: { openedAt: 'desc' },
      include: {
        item: { select: { rule: { select: { code: true } } } },
        actions: {
          orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
          include: { documents: docSelect },
        },
      },
    }),
    options.people
      ? db.membership.findMany({
          where: { orgId, status: 'ACTIVE' },
          select: { user: { select: { id: true, email: true } } },
          take: 1000,
        })
      : Promise.resolve([]),
  ]);
  const ids = new Set<string>();
  for (const c of checks) [c.checkedBy, c.cancelledBy].forEach((x) => x && ids.add(x));
  for (const i of inspections) if (i.createdBy) ids.add(i.createdBy);
  for (const n of nonconformities) {
    [n.openedBy, n.resolvedBy].forEach((x) => x && ids.add(x));
    for (const a of n.actions) [a.doneBy, a.responsibleUserId].forEach((x) => x && ids.add(x));
  }
  const users = ids.size
    ? await db.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, email: true } })
    : [];
  const people = new Map(users.map((u) => [u.id, personLabel(u)]));
  const who = (id: string | null) => (id ? (people.get(id) ?? null) : null);
  const seen = documentWhere(reach.documents);
  const docs = (
    rows: Array<{
      id: string;
      documentId: string;
      document: {
        title: string;
        visibility: string;
        verification: 'TO_REVIEW' | 'VERIFIED' | 'REJECTED';
        archivedAt: Date | null;
      };
    }>,
  ): RecordDocumentView[] =>
    rows.map((d) => ({
      linkId: d.id,
      documentId: d.documentId,
      title:
        seen !== null && (reach.documents === 'all' || d.document.visibility === 'ORGANIZATION')
          ? d.document.title
          : null,
      verification: d.document.verification,
      archived: d.document.archivedAt !== null,
    }));
  const today = todayInRome();

  return {
    campaignId,
    state: campaign.state,
    stateLabel: PAC_STATE_LABELS[campaign.state],
    canCheck: campaign.state !== 'CLOSED',
    checks: checks.map((c) => ({
      id: c.id,
      itemId: c.itemId,
      ruleCode: c.item.rule.code,
      checkedOn: toIsoDate(c.checkedOn),
      outcome: c.outcome,
      outcomeLabel: PAC_CHECK_OUTCOME_LABELS[c.outcome],
      notes: c.notes,
      by: who(c.checkedBy),
      byDelegation: c.byDelegation,
      createdAt: c.createdAt.toISOString(),
      cancelled: c.cancelledAt
        ? { at: c.cancelledAt.toISOString(), by: who(c.cancelledBy), reason: c.cancelReason ?? '' }
        : null,
      documents: docs(c.documents),
      nonconformityId: c.nonconformity?.id ?? null,
    })),
    inspections: inspections.map((i) => ({
      id: i.id,
      inspectedOn: toIsoDate(i.inspectedOn),
      body: i.body,
      kind: i.kind,
      kindLabel: PAC_INSPECTION_KIND_LABELS[i.kind],
      outcome: i.outcome,
      outcomeLabel: PAC_INSPECTION_OUTCOME_LABELS[i.outcome],
      notes: i.notes,
      items: i.items
        .map((x) => ({
          id: x.item.id,
          ruleCode: x.item.rule.code,
          title: x.item.ruleVersion.title,
        }))
        .sort((a, b) => a.ruleCode.localeCompare(b.ruleCode)),
      documents: docs(i.documents),
      createdBy: who(i.createdBy),
    })),
    nonconformities: nonconformities.map((n) => {
      const source = n.checkId ? 'CHECK' : n.inspectionId ? 'INSPECTION' : 'MANUAL';
      return {
        id: n.id,
        itemId: n.itemId,
        ruleCode: n.item?.rule.code ?? null,
        source,
        sourceLabel: SOURCE_LABELS[source],
        checkId: n.checkId,
        inspectionId: n.inspectionId,
        description: n.description,
        state: n.state,
        stateLabel: PAC_NONCONFORMITY_STATE_LABELS[n.state],
        openedBy: who(n.openedBy),
        openedAt: n.openedAt.toISOString(),
        resolved:
          n.state === 'RESOLVED' && n.resolvedAt
            ? {
                by: who(n.resolvedBy),
                at: n.resolvedAt.toISOString(),
                note: n.resolutionNote ?? '',
                selfVerified: n.selfVerified,
              }
            : null,
        closedReason: n.state === 'CLOSED' ? n.closedReason : null,
        actions: n.actions.map((a) => {
          const due = toIsoDate(a.dueDate);
          return {
            id: a.id,
            description: a.description,
            responsible: a.responsibleUserId
              ? {
                  userId: a.responsibleUserId,
                  label: who(a.responsibleUserId) ?? 'Persona non più nell’azienda',
                }
              : a.responsibleName
                ? { userId: null, label: a.responsibleName }
                : null,
            dueDate: due,
            status: a.status,
            statusLabel: PAC_ACTION_STATUS_LABELS[a.status],
            late: a.status === 'TO_DO' && OPEN_STATES.includes(n.state) && due < today,
            doneOn: a.doneOn ? toIsoDate(a.doneOn) : null,
            doneBy: who(a.doneBy),
            doneNote: a.doneNote,
            documents: docs(a.documents),
          };
        }),
      };
    }),
    people: members
      .map((m) => ({ id: m.user.id, label: personLabel(m.user) }))
      .sort((a, b) => a.label.localeCompare(b.label, 'it')),
  };
}
