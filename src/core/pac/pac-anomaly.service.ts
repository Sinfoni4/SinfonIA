import { NotFoundError } from '../../data/errors/errors.js';
import { OutboxRepository } from '../../data/repositories/outbox.repository.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { parseIsoDate, todayInRome, toIsoDate } from '../compliance/compliance.dates.js';
import { syncPacCaseDeadline } from '../compliance/linked-deadlines.js';
import { photoView, type PhotoPlaces, type PhotoView } from '../documents/photo-check.js';
import { parcelLabel } from '../land/land-label.js';
import { documentWhere } from '../land/land-tenure.js';
import { personLabel } from '../sector/sector-records.service.js';

import { type Actor, type PacReach } from './pac-campaign.service.js';
import { lockCampaign } from './pac-checklist.service.js';
import { PacError } from './pac-interventions.js';

import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';
import type { ImageMeta } from '../../shared/exif.js';
import type {
  PacAnomalyKind,
  PacAnomalySeverity,
  PacAnomalyState,
  PacEvidenceQuality,
  PrismaClient,
} from '@prisma/client';

/**
 * Fase 5F-2A (PAC-08): anomaly cases of a CAP campaign — a signal of the Area Monitoring System, a
 * check, or else.
 *
 * - The company (who manages its campaigns) and its delegate with UPDATE open and work a case: its
 *   plots and parcels, who follows it, its deadline, its evidence. Only the company closes it, with
 *   an outcome written by a person (and the document of the authority, if there is one): never an
 *   automatic outcome.
 * - The deadline is written by a person with where it is written; it is «confermata» only while
 *   the official document it is read from is linked, «da verificare» otherwise. Never computed.
 * - Evidence is documents of the archive, assessed by who reviews them with a note. Asking for
 *   evidence is a request of 5E-2 on the case; the documents of its answers enter the evidence
 *   «da valutare».
 * - The position of a photo is shown only after a person confirmed «uso la posizione come prova»
 *   for that version of the file, and only to who sees the document; the confirmation can be
 *   withdrawn until the case is closed.
 *
 * Everything is in the history of the case (never changed) and in the activity log, without the
 * texts.
 */

export const PAC_ANOMALY_KIND_LABELS: Record<PacAnomalyKind, string> = {
  AMS_SIGNAL: 'Segnalazione AMS',
  CHECK: 'Controllo',
  OTHER: 'Altro',
};
export const PAC_ANOMALY_SEVERITY_LABELS: Record<PacAnomalySeverity, string> = {
  LOW: 'Bassa',
  MEDIUM: 'Media',
  HIGH: 'Alta',
};
export const PAC_ANOMALY_STATE_LABELS: Record<PacAnomalyState, string> = {
  OPEN: 'Aperta',
  EVIDENCE_REQUESTED: 'Prove richieste',
  IN_REVIEW: 'In revisione',
  CLOSED: 'Chiusa',
};
export const PAC_EVIDENCE_QUALITY_LABELS: Record<PacEvidenceQuality, string> = {
  TO_ASSESS: 'Da valutare',
  GOOD: 'Adeguata',
  INSUFFICIENT: 'Non sufficiente',
};
export const PAC_ANOMALY_KINDS = Object.keys(PAC_ANOMALY_KIND_LABELS) as PacAnomalyKind[];
export const PAC_ANOMALY_SEVERITIES = Object.keys(
  PAC_ANOMALY_SEVERITY_LABELS,
) as PacAnomalySeverity[];
export const PAC_EVIDENCE_QUALITIES = Object.keys(
  PAC_EVIDENCE_QUALITY_LABELS,
) as PacEvidenceQuality[];

// Fase 5F-2B: what people hear in chat about a case (src/core/outbox/pac-anomaly.handler.ts).
export const PAC_CASE_OPENED_NOTICE = 'PAC_CASE_OPENED';
export const PAC_CASE_ASSIGNED_NOTICE = 'PAC_CASE_ASSIGNED';
export const PAC_CASE_CLOSED_NOTICE = 'PAC_CASE_CLOSED';
export const PAC_CASE_REOPENED_NOTICE = 'PAC_CASE_REOPENED';
/** The case, for the administrators of the company (opened through a delegation). */
export type PacCaseOpenedPayload = { caseId: string };
/** The case and the person it is for: who follows it, or who opened it. */
export type PacCasePersonPayload = { caseId: string; userId: string };

/** The person who follows the case hears it, unless they chose themselves. */
async function noticeAssignee(tx: PrismaTx, actor: Actor, caseId: string, userId: string | null) {
  if (!userId || userId === actor.userId) return;
  await new OutboxRepository(tx).createMessage({
    tenantId: actor.orgId,
    eventType: PAC_CASE_ASSIGNED_NOTICE,
    payload: { caseId, userId } satisfies PacCasePersonPayload,
  });
}

/** Who opened the case hears it is closed or reopened, in their own organization. */
async function noticeOpener(
  tx: PrismaTx,
  actor: Actor,
  anomaly: { id: string; openedBy: string | null; openerOrgId: string },
  eventType: typeof PAC_CASE_CLOSED_NOTICE | typeof PAC_CASE_REOPENED_NOTICE,
) {
  if (!anomaly.openedBy || anomaly.openedBy === actor.userId) return;
  await new OutboxRepository(tx).createMessage({
    tenantId: anomaly.openerOrgId,
    eventType,
    payload: { caseId: anomaly.id, userId: anomaly.openedBy } satisfies PacCasePersonPayload,
  });
}

const MAX_TEXT = 2000;
const MAX_SOURCE = 300;
const MIN_OUTCOME = 3;
const MAX_LINKS = 50;
const MAX_DOCUMENTS = 10;

/** Who acts, and through which delegation (when they work for the delegate). */
export type CaseActor = Actor & { grantId?: string };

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

function dayOf(value: string, label: string): Date {
  const day = parseIsoDate(value);
  if (!day) throw new PacError(`${label}: data non valida`);
  return day;
}

async function audit(tx: PrismaTx, actor: Actor, eventType: string, payload: object) {
  await new AuditService(tx).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType,
    payload: { ...payload, ...(actor.actorOrgId ? { byDelegation: true } : {}) },
  });
}

async function event(
  tx: PrismaTx,
  actor: Actor,
  caseId: string,
  kind: string,
  values: { from?: string | null; to?: string | null; note?: string | null } = {},
) {
  await tx.pacAnomalyEvent.create({
    data: {
      orgId: actor.orgId,
      caseId,
      kind,
      fromValue: values.from ?? null,
      toValue: values.to ?? null,
      note: values.note ?? null,
      changedBy: actor.userId,
      byDelegation: Boolean(actor.actorOrgId),
    },
  });
}

/** A document of the company the person sees, not archived. */
async function visibleDocument(
  tx: PrismaTx,
  orgId: string,
  id: string,
  reach: PacReach,
): Promise<string> {
  const where = documentWhere(reach.documents);
  const found = where
    ? await tx.companyDocument.findFirst({
        where: { ...where, id, orgId, archivedAt: null },
        select: { id: true },
      })
    : null;
  if (!found) throw new PacError('Documento non trovato nell’archivio');
  return found.id;
}

/** The case of the company, with its campaign locked: one change at a time. */
async function caseOf(tx: PrismaTx, orgId: string, id: string) {
  const found = await tx.pacAnomalyCase.findFirst({ where: { id, orgId } });
  if (!found) throw new NotFoundError('Case not found');
  const campaign = await lockCampaign(tx, orgId, found.campaignId);
  return { anomaly: found, campaign };
}

function notClosed(state: PacAnomalyState) {
  if (state === 'CLOSED') {
    throw new PacError('Il caso è chiuso: riaprilo per cambiarlo', 409, 'PAC_CASE_CLOSED');
  }
}

/** Only the company closes and reopens a case, never its delegate. */
function companyOnly(actor: Actor) {
  if (actor.actorOrgId) {
    throw new PacError('Chiude e riapre il caso solo l’azienda', 403, 'PAC_CASE_COMPANY_ONLY');
  }
}

async function assigneeOf(tx: PrismaTx, actor: Actor, userId: string | null | undefined) {
  if (!userId) return null;
  // Who works through a delegation does not see the people of the company.
  if (actor.actorOrgId) throw new PacError('Con una delega non si sceglie chi segue il caso');
  const member = await tx.membership.findFirst({
    where: { orgId: actor.orgId, userId, status: 'ACTIVE' },
    select: { userId: true },
  });
  if (!member) throw new PacError('La persona non è nell’azienda');
  return userId;
}

async function plotsOf(tx: PrismaTx, orgId: string, ids: readonly string[] | undefined) {
  const unique = [...new Set(ids ?? [])];
  if (unique.length > MAX_LINKS) throw new PacError(`Al massimo ${MAX_LINKS} appezzamenti`);
  if (unique.length === 0) return [];
  const found = await tx.fieldPlot.count({ where: { id: { in: unique }, orgId } });
  if (found !== unique.length) throw new PacError('Appezzamento non trovato');
  return unique;
}

async function parcelsOf(tx: PrismaTx, orgId: string, ids: readonly string[] | undefined) {
  const unique = [...new Set(ids ?? [])];
  if (unique.length > MAX_LINKS) throw new PacError(`Al massimo ${MAX_LINKS} particelle`);
  if (unique.length === 0) return [];
  const found = await tx.landParcel.count({ where: { id: { in: unique }, orgId } });
  if (found !== unique.length) throw new PacError('Particella non trovata');
  return unique;
}

type Due = { dueDate: Date | null; dueSource: string | null; dueDocumentId: string | null };

/** A deadline is a date with where it is written, and the official document if there is one. */
async function dueOf(
  tx: PrismaTx,
  orgId: string,
  input: { dueDate?: string | null; dueSource?: string | null; dueDocumentId?: string | null },
  reach: PacReach,
): Promise<Due> {
  const source = textOf(input.dueSource, 'Fonte della scadenza', MAX_SOURCE);
  if (!input.dueDate) {
    if (source || input.dueDocumentId) {
      throw new PacError('Scrivi la data della scadenza, oppure togli la fonte');
    }
    return { dueDate: null, dueSource: null, dueDocumentId: null };
  }
  const dueDate = dayOf(input.dueDate, 'Scadenza');
  if (!source) {
    throw new PacError('Scrivi dove è indicata la scadenza (es. «comunicazione AGEA del 3/11»)');
  }
  const dueDocumentId = input.dueDocumentId
    ? await visibleDocument(tx, orgId, input.dueDocumentId, reach)
    : null;
  return { dueDate, dueSource: source, dueDocumentId };
}

/** The deadline of the case kept in step: open while the case is, with its certainty. */
async function syncDeadline(tx: PrismaTx, actor: Actor, caseId: string, reopen = false) {
  const c = await tx.pacAnomalyCase.findUniqueOrThrow({
    where: { id: caseId },
    include: { campaign: { select: { year: true } } },
  });
  await syncPacCaseDeadline(tx, {
    orgId: c.orgId,
    caseId,
    desired:
      c.dueDate && c.state !== 'CLOSED'
        ? {
            title: `Anomalia PAC ${c.campaign.year} (${PAC_ANOMALY_KIND_LABELS[c.kind]}): ${c.source}`,
            dueDate: c.dueDate,
            userId: c.assigneeId,
            confirmed: c.dueDocumentId !== null,
          }
        : null,
    actorUserId: actor.userId,
    reopen,
  });
}

// --- opening and changing ------------------------------------------------------------------------

export type CaseInput = {
  kind: PacAnomalyKind;
  source: string;
  receivedOn: string;
  description: string;
  severity?: PacAnomalySeverity;
  plotIds?: string[];
  parcelIds?: string[];
  assigneeId?: string | null;
  dueDate?: string | null;
  dueSource?: string | null;
  dueDocumentId?: string | null;
};

function received(value: string): Date {
  const day = dayOf(value, 'Ricevuta il');
  if (toIsoDate(day) > todayInRome()) throw new PacError('Ricevuta il: non può essere dopo oggi');
  return day;
}

/** A case on the campaign, in any state of it: signals and checks also come late. */
export async function openCase(
  db: PrismaClient,
  actor: CaseActor,
  campaignId: string,
  input: CaseInput,
  reach: PacReach,
): Promise<{ id: string }> {
  const source = required(input.source, 'Scrivi da dove arriva (es. «app AGEA»)', MAX_SOURCE);
  const description = required(input.description, 'Descrivi l’anomalia');
  const receivedOn = received(input.receivedOn);
  return withTransaction(db, async (tx) => {
    await lockCampaign(tx, actor.orgId, campaignId);
    const plots = await plotsOf(tx, actor.orgId, input.plotIds);
    const parcels = await parcelsOf(tx, actor.orgId, input.parcelIds);
    const assigneeId = await assigneeOf(tx, actor, input.assigneeId);
    const due = await dueOf(tx, actor.orgId, input, reach);
    const created = await tx.pacAnomalyCase.create({
      data: {
        orgId: actor.orgId,
        campaignId,
        kind: input.kind,
        source,
        receivedOn,
        description,
        severity: input.severity ?? 'MEDIUM',
        assigneeId,
        ...due,
        openedBy: actor.userId,
        openerOrgId: actor.actorOrgId ?? actor.orgId,
        grantId: actor.actorOrgId ? (actor.grantId ?? null) : null,
        byDelegation: Boolean(actor.actorOrgId),
        plots: { create: plots.map((plotId) => ({ plotId })) },
        parcels: { create: parcels.map((parcelId) => ({ parcelId })) },
      },
      select: { id: true },
    });
    await event(tx, actor, created.id, 'OPENED', { to: input.kind });
    if (due.dueDate) {
      await event(tx, actor, created.id, 'DEADLINE', {
        to: toIsoDate(due.dueDate),
        note: due.dueSource,
      });
    }
    await audit(tx, actor, 'PAC_CASE_OPENED', {
      campaignId,
      caseId: created.id,
      kind: input.kind,
      severity: input.severity ?? 'MEDIUM',
    });
    await syncDeadline(tx, actor, created.id);
    // The administrators of the company hear a case the delegate opened.
    if (actor.actorOrgId) {
      await new OutboxRepository(tx).createMessage({
        tenantId: actor.orgId,
        eventType: PAC_CASE_OPENED_NOTICE,
        payload: { caseId: created.id } satisfies PacCaseOpenedPayload,
      });
    }
    await noticeAssignee(tx, actor, created.id, assigneeId);
    return created;
  });
}

export type CasePatch = Partial<CaseInput>;

/** Changes what is given; the deadline as a whole (date, source, document) when one of them is. */
export async function updateCase(
  db: PrismaClient,
  actor: CaseActor,
  id: string,
  input: CasePatch,
  reach: PacReach,
): Promise<{ id: string }> {
  return withTransaction(db, async (tx) => {
    const { anomaly } = await caseOf(tx, actor.orgId, id);
    notClosed(anomaly.state);
    const data: Record<string, unknown> = {};
    const changed: string[] = [];
    if (input.kind !== undefined && input.kind !== anomaly.kind) {
      data.kind = input.kind;
      changed.push('kind');
    }
    if (input.source !== undefined) {
      data.source = required(input.source, 'Scrivi da dove arriva', MAX_SOURCE);
      if (data.source !== anomaly.source) changed.push('source');
    }
    if (input.description !== undefined) {
      data.description = required(input.description, 'Descrivi l’anomalia');
      if (data.description !== anomaly.description) changed.push('description');
    }
    if (input.receivedOn !== undefined) {
      data.receivedOn = received(input.receivedOn);
      changed.push('receivedOn');
    }
    if (input.severity !== undefined && input.severity !== anomaly.severity) {
      data.severity = input.severity;
      await event(tx, actor, id, 'SEVERITY', { from: anomaly.severity, to: input.severity });
    }
    if (input.assigneeId !== undefined && input.assigneeId !== anomaly.assigneeId) {
      if (actor.actorOrgId) {
        throw new PacError('Con una delega non si sceglie chi segue il caso');
      }
      data.assigneeId = await assigneeOf(tx, actor, input.assigneeId);
      changed.push('assignee');
      await noticeAssignee(tx, actor, id, data.assigneeId as string | null);
    }
    if (input.plotIds !== undefined) {
      const plots = await plotsOf(tx, actor.orgId, input.plotIds);
      await tx.pacAnomalyCasePlot.deleteMany({ where: { caseId: id } });
      await tx.pacAnomalyCasePlot.createMany({
        data: plots.map((plotId) => ({ caseId: id, plotId })),
      });
      changed.push('plots');
    }
    if (input.parcelIds !== undefined) {
      const parcels = await parcelsOf(tx, actor.orgId, input.parcelIds);
      await tx.pacAnomalyCaseParcel.deleteMany({ where: { caseId: id } });
      await tx.pacAnomalyCaseParcel.createMany({
        data: parcels.map((parcelId) => ({ caseId: id, parcelId })),
      });
      changed.push('parcels');
    }
    if (
      input.dueDate !== undefined ||
      input.dueSource !== undefined ||
      input.dueDocumentId !== undefined
    ) {
      const due = await dueOf(tx, actor.orgId, input, reach);
      const before = anomaly.dueDate ? toIsoDate(anomaly.dueDate) : null;
      const after = due.dueDate ? toIsoDate(due.dueDate) : null;
      if (
        before !== after ||
        due.dueSource !== anomaly.dueSource ||
        due.dueDocumentId !== anomaly.dueDocumentId
      ) {
        Object.assign(data, due);
        await event(tx, actor, id, 'DEADLINE', {
          from: before,
          to: after,
          note: due.dueSource,
        });
      }
    }
    if (changed.length > 0) await event(tx, actor, id, 'CHANGED', { to: changed.join(',') });
    if (Object.keys(data).length > 0) {
      await tx.pacAnomalyCase.update({ where: { id }, data });
      await audit(tx, actor, 'PAC_CASE_UPDATED', { campaignId: anomaly.campaignId, caseId: id });
      await syncDeadline(tx, actor, id);
    }
    return { id };
  });
}

/**
 * A person moves the case between «aperta» and «in revisione» (also from «prove richieste» when
 * the evidence arrived); «prove richieste» follows a request for evidence.
 */
export async function moveCase(
  db: PrismaClient,
  actor: CaseActor,
  id: string,
  to: 'OPEN' | 'IN_REVIEW',
): Promise<{ id: string; state: PacAnomalyState }> {
  return withTransaction(db, async (tx) => {
    const { anomaly } = await caseOf(tx, actor.orgId, id);
    notClosed(anomaly.state);
    if (anomaly.state === to) return { id, state: to };
    await tx.pacAnomalyCase.update({ where: { id }, data: { state: to } });
    await event(tx, actor, id, 'STATE', { from: anomaly.state, to });
    await audit(tx, actor, 'PAC_CASE_STATE', {
      campaignId: anomaly.campaignId,
      caseId: id,
      from: anomaly.state,
      to,
    });
    return { id, state: to };
  });
}

/** Only the company closes a case, with a written outcome and the authority's document if any. */
export async function closeCase(
  db: PrismaClient,
  actor: CaseActor,
  id: string,
  input: { outcome: string; outcomeDocumentId?: string | null },
  reach: PacReach,
): Promise<{ id: string; state: PacAnomalyState }> {
  companyOnly(actor);
  const outcome = textOf(input.outcome, 'Esito');
  if (!outcome || outcome.length < MIN_OUTCOME) {
    throw new PacError(
      'Per chiudere il caso scrivi l’esito (almeno 3 caratteri)',
      400,
      'PAC_CASE_OUTCOME_REQUIRED',
    );
  }
  return withTransaction(db, async (tx) => {
    const { anomaly } = await caseOf(tx, actor.orgId, id);
    if (anomaly.state === 'CLOSED') {
      throw new PacError('Il caso è già chiuso', 409, 'PAC_CASE_CLOSED');
    }
    const outcomeDocumentId = input.outcomeDocumentId
      ? await visibleDocument(tx, actor.orgId, input.outcomeDocumentId, reach)
      : null;
    await tx.pacAnomalyCase.update({
      where: { id },
      data: {
        state: 'CLOSED',
        outcome,
        outcomeDocumentId,
        closedBy: actor.userId,
        closedAt: new Date(),
      },
    });
    await event(tx, actor, id, 'CLOSED', { from: anomaly.state, note: outcome });
    await audit(tx, actor, 'PAC_CASE_CLOSED', {
      campaignId: anomaly.campaignId,
      caseId: id,
      withDocument: outcomeDocumentId !== null,
    });
    await syncDeadline(tx, actor, id);
    await noticeOpener(tx, actor, anomaly, PAC_CASE_CLOSED_NOTICE);
    return { id, state: 'CLOSED' as const };
  });
}

/** The company takes a closed case up again, with the reason; the outcome stays in the history. */
export async function reopenCase(
  db: PrismaClient,
  actor: CaseActor,
  id: string,
  input: { reason: string },
): Promise<{ id: string; state: PacAnomalyState }> {
  companyOnly(actor);
  const reason = required(input.reason, 'Scrivi perché riapri il caso');
  return withTransaction(db, async (tx) => {
    const { anomaly } = await caseOf(tx, actor.orgId, id);
    if (anomaly.state !== 'CLOSED') {
      throw new PacError('Il caso non è chiuso', 409, 'PAC_CASE_NOT_CLOSED');
    }
    await tx.pacAnomalyCase.update({
      where: { id },
      data: {
        state: 'IN_REVIEW',
        outcome: null,
        outcomeDocumentId: null,
        closedBy: null,
        closedAt: null,
      },
    });
    await event(tx, actor, id, 'REOPENED', { to: 'IN_REVIEW', note: reason });
    await audit(tx, actor, 'PAC_CASE_REOPENED', { campaignId: anomaly.campaignId, caseId: id });
    await syncDeadline(tx, actor, id, true);
    await noticeOpener(tx, actor, anomaly, PAC_CASE_REOPENED_NOTICE);
    return { id, state: 'IN_REVIEW' as const };
  });
}

// --- evidence ------------------------------------------------------------------------------------

/** Documents of the archive given as evidence; those already given are left as they are. */
export async function addEvidence(
  db: PrismaClient,
  actor: CaseActor,
  id: string,
  input: { documentIds: string[] },
  reach: PacReach,
): Promise<{ added: number }> {
  const unique = [...new Set(input.documentIds)];
  if (unique.length === 0) throw new PacError('Scegli almeno un documento');
  if (unique.length > MAX_DOCUMENTS) {
    throw new PacError(`Al massimo ${MAX_DOCUMENTS} documenti alla volta`);
  }
  return withTransaction(db, async (tx) => {
    const { anomaly } = await caseOf(tx, actor.orgId, id);
    notClosed(anomaly.state);
    let added = 0;
    for (const documentId of unique) {
      await visibleDocument(tx, actor.orgId, documentId, reach);
      added += await linkEvidence(tx, actor, id, documentId, null);
    }
    if (added > 0) {
      await audit(tx, actor, 'PAC_CASE_EVIDENCE_ADDED', {
        campaignId: anomaly.campaignId,
        caseId: id,
        count: added,
      });
    }
    return { added };
  });
}

/** Links a document to a case, once; 1 when it was not there yet. */
async function linkEvidence(
  tx: PrismaTx,
  actor: Actor,
  caseId: string,
  documentId: string,
  answerId: string | null,
): Promise<number> {
  const exists = await tx.pacAnomalyEvidence.findUnique({
    where: { caseId_documentId: { caseId, documentId } },
    select: { id: true },
  });
  if (exists) return 0;
  await tx.pacAnomalyEvidence.create({
    data: {
      orgId: actor.orgId,
      caseId,
      documentId,
      answerId,
      addedBy: actor.userId,
      byDelegation: Boolean(actor.actorOrgId),
    },
  });
  await event(tx, actor, caseId, 'EVIDENCE_ADDED', {
    to: documentId,
    note: answerId ? 'dalla risposta a una richiesta di prove' : null,
  });
  return 1;
}

/**
 * Fase 5E-2 → 5F-2A: the document of an answer to a request for evidence enters the evidence of
 * its case «da valutare», while the case is open. Called inside the answer's transaction.
 */
export async function evidenceFromAnswer(
  tx: PrismaTx,
  actor: Actor,
  input: { caseId: string; documentId: string; answerId: string },
): Promise<void> {
  const anomaly = await tx.pacAnomalyCase.findFirst({
    where: { id: input.caseId, orgId: actor.orgId },
    select: { state: true },
  });
  if (!anomaly || anomaly.state === 'CLOSED') return;
  await linkEvidence(tx, actor, input.caseId, input.documentId, input.answerId);
}

async function evidenceOf(tx: PrismaTx, orgId: string, id: string) {
  const evidence = await tx.pacAnomalyEvidence.findFirst({ where: { id, orgId } });
  if (!evidence) throw new NotFoundError('Evidence not found');
  const { anomaly } = await caseOf(tx, orgId, evidence.caseId);
  notClosed(anomaly.state);
  return { evidence, anomaly };
}

export async function removeEvidence(
  db: PrismaClient,
  actor: CaseActor,
  evidenceId: string,
): Promise<{ id: string }> {
  return withTransaction(db, async (tx) => {
    const { evidence, anomaly } = await evidenceOf(tx, actor.orgId, evidenceId);
    await tx.pacAnomalyEvidence.delete({ where: { id: evidenceId } });
    await event(tx, actor, anomaly.id, 'EVIDENCE_REMOVED', { from: evidence.documentId });
    await audit(tx, actor, 'PAC_CASE_EVIDENCE_REMOVED', {
      campaignId: anomaly.campaignId,
      caseId: anomaly.id,
    });
    return { id: evidenceId };
  });
}

/** What the reviewer says of a piece of evidence; «non sufficiente» needs a note. */
export async function assessEvidence(
  db: PrismaClient,
  actor: CaseActor,
  evidenceId: string,
  input: { quality: PacEvidenceQuality; note?: string | null },
): Promise<{ id: string; quality: PacEvidenceQuality }> {
  const note = textOf(input.note, 'Nota sulla qualità');
  if (input.quality === 'INSUFFICIENT' && !note) {
    throw new PacError('Scrivi perché la prova non è sufficiente');
  }
  return withTransaction(db, async (tx) => {
    const { evidence, anomaly } = await evidenceOf(tx, actor.orgId, evidenceId);
    const back = input.quality === 'TO_ASSESS';
    await tx.pacAnomalyEvidence.update({
      where: { id: evidenceId },
      data: {
        quality: input.quality,
        qualityNote: note,
        assessedBy: back ? null : actor.userId,
        assessedAt: back ? null : new Date(),
      },
    });
    await event(tx, actor, anomaly.id, 'ASSESSED', {
      from: evidence.quality,
      to: input.quality,
      note,
    });
    await audit(tx, actor, 'PAC_CASE_EVIDENCE_ASSESSED', {
      campaignId: anomaly.campaignId,
      caseId: anomaly.id,
      quality: input.quality,
    });
    return { id: evidenceId, quality: input.quality };
  });
}

/**
 * «Uso la posizione come prova»: from now on the position of this version of the photo is shown
 * in the case; withdrawn, it is hidden again. Only who sees the document, and only a photo with a
 * position.
 */
export async function confirmPosition(
  db: PrismaClient,
  actor: CaseActor,
  evidenceId: string,
  confirm: boolean,
  reach: PacReach,
): Promise<{ id: string; confirmed: boolean }> {
  return withTransaction(db, async (tx) => {
    const { evidence, anomaly } = await evidenceOf(tx, actor.orgId, evidenceId);
    await visibleDocument(tx, actor.orgId, evidence.documentId, reach);
    if (!confirm) {
      if (!evidence.positionConfirmedAt) return { id: evidenceId, confirmed: false };
      await tx.pacAnomalyEvidence.update({
        where: { id: evidenceId },
        data: { positionConfirmedAt: null, positionConfirmedBy: null, positionVersion: null },
      });
      await event(tx, actor, anomaly.id, 'POSITION_WITHDRAWN', { from: evidence.documentId });
      await audit(tx, actor, 'PAC_CASE_POSITION_WITHDRAWN', {
        campaignId: anomaly.campaignId,
        caseId: anomaly.id,
      });
      return { id: evidenceId, confirmed: false };
    }
    const document = await tx.companyDocument.findUniqueOrThrow({
      where: { id: evidence.documentId },
      select: {
        currentVersion: true,
        versions: { select: { version: true, imageMeta: true } },
      },
    });
    const current = document.versions.find((v) => v.version === document.currentVersion);
    const meta = current?.imageMeta as ImageMeta | null | undefined;
    if (!current || !meta?.gps) {
      throw new PacError('Questa foto non ha una posizione', 409, 'PAC_CASE_NO_POSITION');
    }
    await tx.pacAnomalyEvidence.update({
      where: { id: evidenceId },
      data: {
        positionConfirmedAt: new Date(),
        positionConfirmedBy: actor.userId,
        positionVersion: current.version,
      },
    });
    await event(tx, actor, anomaly.id, 'POSITION_CONFIRMED', {
      to: `${evidence.documentId}@${current.version}`,
    });
    await audit(tx, actor, 'PAC_CASE_POSITION_CONFIRMED', {
      campaignId: anomaly.campaignId,
      caseId: anomaly.id,
    });
    return { id: evidenceId, confirmed: true };
  });
}

/** After a request for evidence on the case: the case waits for it. */
export async function markEvidenceRequested(
  tx: PrismaTx,
  actor: Actor,
  caseId: string,
): Promise<void> {
  const anomaly = await tx.pacAnomalyCase.findFirst({
    where: { id: caseId, orgId: actor.orgId },
    select: { state: true },
  });
  if (!anomaly || anomaly.state === 'EVIDENCE_REQUESTED' || anomaly.state === 'CLOSED') return;
  await tx.pacAnomalyCase.update({ where: { id: caseId }, data: { state: 'EVIDENCE_REQUESTED' } });
  await event(tx, actor, caseId, 'STATE', { from: anomaly.state, to: 'EVIDENCE_REQUESTED' });
}

// --- reading -------------------------------------------------------------------------------------

export type CasePosition = {
  lat: number;
  lon: number;
  accuracy: number | null;
  altitude: number | null;
  confirmedAt: Date;
  /** Who confirmed it; null when the people are not shown. */
  confirmedBy: string | null;
  version: number;
};

/** A document of a case; title null when the person may not see it («documento riservato»). */
export type DocumentRef = {
  id: string;
  title: string | null;
  verification: 'TO_REVIEW' | 'VERIFIED' | 'REJECTED';
  archived: boolean;
};

export type EvidenceView = {
  id: string;
  /** Title null when the person may not see the document («documento riservato»). */
  document: DocumentRef & { fileName: string | null };
  quality: PacEvidenceQuality;
  qualityLabel: string;
  qualityNote: string | null;
  assessedAt: Date | null;
  fromAnswer: boolean;
  /** What the metadata of the photo tell; FAR_FROM_PLOT here is «far from the plots of the case». */
  photo: PhotoView | null;
  /** Shown only after the confirmation, to who sees the document. */
  position: CasePosition | null;
  /** The photo has a position not confirmed as evidence (or confirmed on an older version). */
  positionToConfirm: boolean;
  createdAt: Date;
};

export type CaseEventView = {
  kind: string;
  from: string | null;
  to: string | null;
  note: string | null;
  by: string | null;
  byDelegation: boolean;
  at: Date;
};

export type CaseView = {
  id: string;
  kind: PacAnomalyKind;
  kindLabel: string;
  source: string;
  receivedOn: string;
  description: string;
  severity: PacAnomalySeverity;
  severityLabel: string;
  state: PacAnomalyState;
  stateLabel: string;
  plots: Array<{ id: string; name: string }>;
  parcels: Array<{ id: string; label: string }>;
  assignee: { id: string; label: string } | null;
  due: {
    date: string;
    source: string | null;
    /** The official document; title null when the person may not see it. */
    document: DocumentRef | null;
    certainty: 'CONFIRMED' | 'TO_VERIFY';
  } | null;
  /** The deadline passed and the case is not closed. */
  overdue: boolean;
  outcome: string | null;
  outcomeDocument: DocumentRef | null;
  closedAt: Date | null;
  openedBy: string | null;
  byDelegation: boolean;
  evidence: EvidenceView[];
  requests: Array<{
    id: string;
    message: string;
    state: string;
    createdAt: Date;
    answers: Array<{ document: DocumentRef | null; note: string | null; createdAt: Date }>;
  }>;
  history: CaseEventView[];
  createdAt: Date;
};

export type CasesView = {
  cases: CaseView[];
  /** The people of the company a case can be assigned to (empty for a delegate). */
  people: Array<{ id: string; label: string }>;
  /** The plots and parcels of the company, to choose from. */
  plots: Array<{ id: string; name: string }>;
  parcels: Array<{ id: string; label: string }>;
  can: { close: boolean };
};

const STATE_ORDER: Record<PacAnomalyState, number> = {
  OPEN: 0,
  EVIDENCE_REQUESTED: 1,
  IN_REVIEW: 2,
  CLOSED: 3,
};

/**
 * The cases of a campaign, open ones first. `viewer` is who looks: the organization they work in
 * (the delegate's, through a delegation), whether they see the people, and what documents.
 */
export async function listCases(
  db: PrismaLike,
  orgId: string,
  campaignId: string,
  viewer: {
    userId: string;
    orgId: string;
    reach: PacReach;
    people: boolean;
    /** Only this case (for its PDF). */
    caseId?: string;
  },
): Promise<CasesView> {
  const campaign = await db.pacCampaign.findFirst({
    where: { id: campaignId, orgId },
    select: { id: true },
  });
  if (!campaign) throw new NotFoundError('Campaign not found');
  const documentSelect = {
    id: true,
    title: true,
    visibility: true,
    verification: true,
    currentVersion: true,
    archivedAt: true,
    versions: { select: { version: true, fileName: true, imageMeta: true, createdAt: true } },
  } as const;
  const refSelect = {
    id: true,
    title: true,
    visibility: true,
    verification: true,
    archivedAt: true,
  } as const;
  const [rows, tenant, allPlots, allParcels, members] = await Promise.all([
    db.pacAnomalyCase.findMany({
      where: { orgId, campaignId, ...(viewer.caseId ? { id: viewer.caseId } : {}) },
      orderBy: { createdAt: 'desc' },
      include: {
        plots: {
          include: { plot: { select: { id: true, name: true, refLat: true, refLon: true } } },
        },
        parcels: {
          include: {
            parcel: {
              select: { id: true, municipality: true, sheet: true, number: true, sub: true },
            },
          },
        },
        dueDocument: { select: refSelect },
        outcomeDocument: { select: refSelect },
        evidence: {
          orderBy: { createdAt: 'asc' },
          include: { document: { select: documentSelect } },
        },
        events: { orderBy: { createdAt: 'asc' } },
        requests: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            message: true,
            state: true,
            createdAt: true,
            answers: {
              orderBy: { createdAt: 'asc' },
              select: { note: true, createdAt: true, document: { select: refSelect } },
            },
          },
        },
      },
    }),
    db.tenant.findUnique({ where: { id: orgId }, select: { photoDistanceM: true } }),
    db.fieldPlot.findMany({
      where: { orgId, archivedAt: null },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, refLat: true, refLon: true },
    }),
    db.landParcel.findMany({
      where: { orgId, archivedAt: null },
      orderBy: [{ municipality: 'asc' }, { sheet: 'asc' }, { number: 'asc' }],
      select: { id: true, municipality: true, sheet: true, number: true, sub: true },
    }),
    viewer.people
      ? db.membership.findMany({
          where: { orgId, status: 'ACTIVE' },
          include: { user: { select: { id: true, email: true } } },
        })
      : Promise.resolve([]),
  ]);

  const userIds = new Set<string>();
  const orgIds = new Set<string>();
  for (const r of rows) {
    if (r.assigneeId) userIds.add(r.assigneeId);
    if (r.byDelegation) orgIds.add(r.openerOrgId);
    else if (r.openedBy) userIds.add(r.openedBy);
    for (const e of r.events) if (e.changedBy && !e.byDelegation) userIds.add(e.changedBy);
    for (const ev of r.evidence) if (ev.positionConfirmedBy) userIds.add(ev.positionConfirmedBy);
  }
  const [users, orgs] = await Promise.all([
    viewer.people && userIds.size
      ? db.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, email: true } })
      : Promise.resolve([]),
    orgIds.size
      ? db.tenant.findMany({ where: { id: { in: [...orgIds] } }, select: { id: true, name: true } })
      : Promise.resolve([]),
  ]);
  const person = new Map(users.map((u) => [u.id, personLabel(u)]));
  const orgName = new Map(orgs.map((o) => [o.id, o.name]));
  const sees = (visibility: string) =>
    viewer.reach.documents === 'all' ||
    (viewer.reach.documents === 'organization' && visibility === 'ORGANIZATION');
  const docRef = (
    d: {
      id: string;
      title: string;
      visibility: string;
      verification: DocumentRef['verification'];
      archivedAt: Date | null;
    } | null,
  ): DocumentRef | null =>
    d
      ? {
          id: d.id,
          title: sees(d.visibility) ? d.title : null,
          verification: d.verification,
          archived: d.archivedAt !== null,
        }
      : null;
  const today = todayInRome();
  const distance = tenant?.photoDistanceM ?? 300;
  const withPoint = (p: { name: string; refLat: number | null; refLon: number | null }) =>
    p.refLat !== null && p.refLon !== null ? [{ name: p.name, lat: p.refLat, lon: p.refLon }] : [];
  const companyPlaces: PhotoPlaces = { distance, plots: allPlots.flatMap(withPoint) };

  const cases = rows.map((r): CaseView => {
    // A photo is measured from the plots of the case; without any of them with a point, from all.
    const casePoints = r.plots.flatMap((p) => withPoint(p.plot));
    const places: PhotoPlaces = casePoints.length ? { distance, plots: casePoints } : companyPlaces;
    return {
      id: r.id,
      kind: r.kind,
      kindLabel: PAC_ANOMALY_KIND_LABELS[r.kind],
      source: r.source,
      receivedOn: toIsoDate(r.receivedOn),
      description: r.description,
      severity: r.severity,
      severityLabel: PAC_ANOMALY_SEVERITY_LABELS[r.severity],
      state: r.state,
      stateLabel: PAC_ANOMALY_STATE_LABELS[r.state],
      plots: r.plots
        .map((p) => ({ id: p.plot.id, name: p.plot.name }))
        .sort((a, b) => a.name.localeCompare(b.name, 'it')),
      parcels: r.parcels.map((p) => ({ id: p.parcel.id, label: parcelLabel(p.parcel) })),
      assignee:
        r.assigneeId && person.has(r.assigneeId)
          ? { id: r.assigneeId, label: person.get(r.assigneeId) as string }
          : null,
      due: r.dueDate
        ? {
            date: toIsoDate(r.dueDate),
            source: r.dueSource,
            document: docRef(r.dueDocument),
            certainty: r.dueDocumentId ? 'CONFIRMED' : 'TO_VERIFY',
          }
        : null,
      overdue: r.state !== 'CLOSED' && r.dueDate !== null && toIsoDate(r.dueDate) < today,
      outcome: r.outcome,
      outcomeDocument: docRef(r.outcomeDocument),
      closedAt: r.closedAt,
      openedBy: r.byDelegation
        ? (orgName.get(r.openerOrgId) ?? null)
        : r.openedBy
          ? (person.get(r.openedBy) ?? null)
          : null,
      byDelegation: r.byDelegation,
      evidence: r.evidence.map((ev): EvidenceView => {
        const d = ev.document;
        const visible = sees(d.visibility);
        const current = d.versions.find((v) => v.version === d.currentVersion);
        const photo =
          visible && current ? photoView(current.imageMeta, current.createdAt, places) : null;
        const confirmed = ev.positionVersion
          ? d.versions.find((v) => v.version === ev.positionVersion)
          : undefined;
        const gps = (confirmed?.imageMeta as ImageMeta | null | undefined)?.gps;
        return {
          id: ev.id,
          document: {
            id: d.id,
            title: visible ? d.title : null,
            fileName: visible ? (current?.fileName ?? null) : null,
            verification: d.verification,
            archived: d.archivedAt !== null,
          },
          quality: ev.quality,
          qualityLabel: PAC_EVIDENCE_QUALITY_LABELS[ev.quality],
          qualityNote: ev.qualityNote,
          assessedAt: ev.assessedAt,
          fromAnswer: ev.answerId !== null,
          photo,
          position:
            visible && gps && ev.positionConfirmedAt && ev.positionVersion
              ? {
                  lat: gps.lat,
                  lon: gps.lon,
                  accuracy: gps.accuracy,
                  altitude: gps.altitude,
                  confirmedAt: ev.positionConfirmedAt,
                  confirmedBy: ev.positionConfirmedBy
                    ? (person.get(ev.positionConfirmedBy) ?? null)
                    : null,
                  version: ev.positionVersion,
                }
              : null,
          positionToConfirm:
            visible &&
            r.state !== 'CLOSED' &&
            photo?.hasPosition === true &&
            ev.positionVersion !== d.currentVersion,
          createdAt: ev.createdAt,
        };
      }),
      requests: r.requests.map((q) => ({
        id: q.id,
        message: q.message,
        state: q.state,
        createdAt: q.createdAt,
        answers: q.answers.map((a) => ({
          document: docRef(a.document),
          note: a.note,
          createdAt: a.createdAt,
        })),
      })),
      history: r.events.map((e) => ({
        kind: e.kind,
        from: e.fromValue,
        to: e.toValue,
        note: e.note,
        by: e.byDelegation ? null : e.changedBy ? (person.get(e.changedBy) ?? null) : null,
        byDelegation: e.byDelegation,
        at: e.createdAt,
      })),
      createdAt: r.createdAt,
    };
  });
  cases.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]);
  return {
    cases,
    people: members
      .map((m) => ({ id: m.user.id, label: personLabel(m.user) }))
      .sort((a, b) => a.label.localeCompare(b.label, 'it')),
    plots: allPlots.map((p) => ({ id: p.id, name: p.name })),
    parcels: allParcels.map((p) => ({ id: p.id, label: parcelLabel(p) })),
    can: { close: viewer.orgId === orgId },
  };
}

/** How many cases of the campaign are open, and how many of them are past their deadline. */
export async function openCases(
  db: PrismaLike,
  orgId: string,
  campaignId: string,
): Promise<{ open: number; overdue: number }> {
  const today = parseIsoDate(todayInRome()) as Date;
  const [open, overdue] = await Promise.all([
    db.pacAnomalyCase.count({ where: { orgId, campaignId, state: { not: 'CLOSED' } } }),
    db.pacAnomalyCase.count({
      where: { orgId, campaignId, state: { not: 'CLOSED' }, dueDate: { lt: today } },
    }),
  ]);
  return { open, overdue };
}
