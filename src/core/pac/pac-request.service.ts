import { NotFoundError } from '../../data/errors/errors.js';
import { OutboxRepository } from '../../data/repositories/outbox.repository.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { parseIsoDate, todayInRome, toIsoDate } from '../compliance/compliance.dates.js';
import { documentWhere } from '../land/land-tenure.js';
import { personLabel } from '../sector/sector-records.service.js';

import { evidenceFromAnswer, markEvidenceRequested } from './pac-anomaly.service.js';
import { type Actor, type PacReach } from './pac-campaign.service.js';
import { lockCampaign } from './pac-checklist.service.js';
import { PacError } from './pac-interventions.js';

import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';
import type { PacCampaignRequestState, PrismaClient } from '@prisma/client';

/**
 * Fase 5E-2 (PAC-07): requests on a CAP campaign.
 *
 * - Whom the company delegated its campaigns to (a CAA, through a delegation with UPDATE) or a
 *   person of the company opens a request: a text, an item of the checklist and a date if wanted.
 *   Not on a closed campaign.
 * - The administrators of the company hear it in chat when it comes through a delegation; with a
 *   date, they are reminded the day before and on the day (or the first day the check runs
 *   after it), each once, while nobody answered.
 * - The company answers with a document of the archive (a new file is uploaded to the archive
 *   first), a note, or both; it may answer again until the request is closed. Who opened it hears
 *   the answer, in their own organization.
 * - Only who opened a request closes it, with a note if wanted.
 *
 * The text of a request never enters the activity log: only what happened and to which campaign.
 */

export const PAC_REQUEST_OPENED = 'PAC_REQUEST_OPENED';
export const PAC_REQUEST_ANSWERED = 'PAC_REQUEST_ANSWERED';
export const PAC_REQUEST_DUE = 'PAC_REQUEST_DUE';

export type PacRequestOpenedPayload = { requestId: string };
export type PacRequestAnsweredPayload = { requestId: string; userId: string };
export type PacRequestDuePayload = { requestId: string; kind: 'before' | 'due' };

export const PAC_CAMPAIGN_REQUEST_STATE_LABELS: Record<PacCampaignRequestState, string> = {
  OPEN: 'Aperta',
  ANSWERED: 'Risposta data',
  CLOSED: 'Chiusa',
};

const MIN_MESSAGE = 3;
const MAX_MESSAGE = 2000;
const MAX_NOTE = 2000;

/** Who acts, and through which delegation (when they work for the delegate). */
export type RequestActor = Actor & { grantId?: string };

function textOf(value: string | null | undefined, label: string, max: number): string | null {
  const clean = (value ?? '').trim();
  if (clean.length > max) throw new PacError(`${label}: al massimo ${max} caratteri`);
  return clean || null;
}

async function audit(
  tx: PrismaTx,
  actor: Actor,
  eventType: string,
  payload: Record<string, unknown>,
) {
  await new AuditService(tx).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType,
    payload: { ...payload, ...(actor.actorOrgId ? { byDelegation: true } : {}) },
  });
}

/** The request of the company, with its campaign locked. */
async function requestOf(tx: PrismaTx, orgId: string, id: string) {
  const request = await tx.pacCampaignRequest.findFirst({ where: { id, orgId } });
  if (!request) throw new NotFoundError('Request not found');
  const campaign = await lockCampaign(tx, orgId, request.campaignId);
  return { request, campaign };
}

// --- opening, answering, closing -----------------------------------------------------------------

export type OpenRequestInput = {
  message: string;
  itemId?: string | null;
  dueDate?: string | null;
  /** Fase 5F-2A: the anomaly case this request asks evidence for. */
  caseId?: string | null;
};

export async function openRequest(
  db: PrismaClient,
  actor: RequestActor,
  campaignId: string,
  input: OpenRequestInput,
): Promise<{ id: string }> {
  const message = textOf(input.message, 'Richiesta', MAX_MESSAGE);
  if (!message || message.length < MIN_MESSAGE) {
    throw new PacError(`Scrivi cosa serve (almeno ${MIN_MESSAGE} caratteri)`);
  }
  let dueDate: Date | null = null;
  if (input.dueDate) {
    dueDate = parseIsoDate(input.dueDate);
    if (!dueDate) throw new PacError('Data: data non valida');
    if (toIsoDate(dueDate) < todayInRome()) throw new PacError('Data: non può essere già passata');
  }
  return withTransaction(db, async (tx) => {
    const campaign = await lockCampaign(tx, actor.orgId, campaignId);
    if (campaign.state === 'CLOSED') {
      throw new PacError(
        'La campagna è chiusa: non si aprono richieste',
        409,
        'PAC_CAMPAIGN_CLOSED',
      );
    }
    if (input.itemId) {
      const item = await tx.pacChecklistItem.findFirst({
        where: { id: input.itemId, orgId: actor.orgId, campaignId, removedAt: null },
        select: { id: true },
      });
      if (!item) throw new PacError('Adempimento non trovato nella campagna');
    }
    if (input.caseId) {
      const anomaly = await tx.pacAnomalyCase.findFirst({
        where: { id: input.caseId, orgId: actor.orgId, campaignId },
        select: { state: true },
      });
      if (!anomaly) throw new PacError('Caso non trovato nella campagna');
      if (anomaly.state === 'CLOSED') {
        throw new PacError('Il caso è chiuso: riaprilo per chiedere prove', 409, 'PAC_CASE_CLOSED');
      }
    }
    const created = await tx.pacCampaignRequest.create({
      data: {
        orgId: actor.orgId,
        campaignId,
        itemId: input.itemId ?? null,
        caseId: input.caseId ?? null,
        message,
        dueDate,
        openedBy: actor.userId,
        openerOrgId: actor.actorOrgId ?? actor.orgId,
        grantId: actor.actorOrgId ? (actor.grantId ?? null) : null,
        byDelegation: Boolean(actor.actorOrgId),
      },
      select: { id: true },
    });
    await audit(tx, actor, 'PAC_REQUEST_OPENED', {
      campaignId,
      requestId: created.id,
      ...(input.itemId ? { itemId: input.itemId } : {}),
      ...(input.caseId ? { caseId: input.caseId } : {}),
      ...(dueDate ? { dueDate: toIsoDate(dueDate) } : {}),
    });
    if (input.caseId) {
      await markEvidenceRequested(tx, actor, input.caseId);
      await tx.pacAnomalyEvent.create({
        data: {
          orgId: actor.orgId,
          caseId: input.caseId,
          kind: 'REQUESTED',
          toValue: created.id,
          changedBy: actor.userId,
          byDelegation: Boolean(actor.actorOrgId),
        },
      });
    }
    // The administrators of the company hear what the delegate asks; a person of the company who
    // asks has the request on the page, and the reminders.
    if (actor.actorOrgId) {
      await new OutboxRepository(tx).createMessage({
        tenantId: actor.orgId,
        eventType: PAC_REQUEST_OPENED,
        payload: { requestId: created.id } satisfies PacRequestOpenedPayload,
      });
    }
    return created;
  });
}

export type AnswerRequestInput = { documentId?: string | null; note?: string | null };

/** The company answers: a document of its archive that the person sees, a note, or both. */
export async function answerRequest(
  db: PrismaClient,
  actor: Actor,
  requestId: string,
  input: AnswerRequestInput,
  reach: PacReach,
): Promise<{ id: string; state: PacCampaignRequestState }> {
  if (actor.actorOrgId) {
    throw new PacError('Risponde l’azienda', 403, 'PAC_REQUEST_ANSWER_COMPANY');
  }
  const note = textOf(input.note, 'Nota', MAX_NOTE);
  if (!note && !input.documentId) {
    throw new PacError('Rispondi con un documento dell’archivio o con una nota');
  }
  return withTransaction(db, async (tx) => {
    const { request } = await requestOf(tx, actor.orgId, requestId);
    if (request.state === 'CLOSED') {
      throw new PacError('La richiesta è chiusa', 409, 'PAC_REQUEST_CLOSED');
    }
    if (input.documentId) {
      const where = documentWhere(reach.documents);
      const found = where
        ? await tx.companyDocument.findFirst({
            where: { ...where, id: input.documentId, orgId: actor.orgId, archivedAt: null },
            select: { id: true },
          })
        : null;
      if (!found) throw new PacError('Documento non trovato nell’archivio');
    }
    const answer = await tx.pacCampaignRequestAnswer.create({
      data: {
        orgId: actor.orgId,
        requestId,
        documentId: input.documentId ?? null,
        note,
        answeredBy: actor.userId,
      },
      select: { id: true },
    });
    await tx.pacCampaignRequest.update({
      where: { id: requestId },
      data: { state: 'ANSWERED', answeredAt: new Date() },
    });
    // Fase 5F-2A: a document answering a request for evidence is evidence of the case to assess.
    if (request.caseId && input.documentId) {
      await evidenceFromAnswer(tx, actor, {
        caseId: request.caseId,
        documentId: input.documentId,
        answerId: answer.id,
      });
    }
    await audit(tx, actor, 'PAC_REQUEST_ANSWERED', {
      campaignId: request.campaignId,
      requestId,
      answerId: answer.id,
      ...(input.documentId ? { documentId: input.documentId } : {}),
    });
    if (request.openedBy && request.openedBy !== actor.userId) {
      // In the organization of who asked: the delegate's, when they asked through a delegation.
      await new OutboxRepository(tx).createMessage({
        tenantId: request.openerOrgId,
        eventType: PAC_REQUEST_ANSWERED,
        payload: { requestId, userId: request.openedBy } satisfies PacRequestAnsweredPayload,
      });
    }
    return { id: answer.id, state: 'ANSWERED' as const };
  });
}

/** Only who opened the request closes it, from where they opened it. */
export async function closeRequest(
  db: PrismaClient,
  actor: Actor,
  requestId: string,
  input: { note?: string | null },
): Promise<{ id: string; state: PacCampaignRequestState }> {
  const note = textOf(input.note, 'Nota', MAX_NOTE);
  return withTransaction(db, async (tx) => {
    const { request } = await requestOf(tx, actor.orgId, requestId);
    if (
      request.openedBy !== actor.userId ||
      request.openerOrgId !== (actor.actorOrgId ?? actor.orgId)
    ) {
      throw new PacError(
        'La chiude solo chi ha aperto la richiesta',
        403,
        'PAC_REQUEST_NOT_OPENER',
      );
    }
    if (request.state === 'CLOSED') {
      throw new PacError('La richiesta è già chiusa', 409, 'PAC_REQUEST_CLOSED');
    }
    await tx.pacCampaignRequest.update({
      where: { id: requestId },
      data: { state: 'CLOSED', closedBy: actor.userId, closedAt: new Date(), closeNote: note },
    });
    await audit(tx, actor, 'PAC_REQUEST_CLOSED', {
      campaignId: request.campaignId,
      requestId,
      from: request.state,
    });
    return { id: requestId, state: 'CLOSED' as const };
  });
}

// --- reading -------------------------------------------------------------------------------------

export type RequestAnswerView = {
  id: string;
  /** The document given; title null when the person may not see it («documento riservato»). */
  document: { id: string; title: string | null } | null;
  note: string | null;
  /** Who answered; null for a delegate (the people of the company are not shown). */
  answeredBy: string | null;
  createdAt: Date;
};

export type RequestView = {
  id: string;
  message: string;
  item: { id: string; ruleCode: string; title: string } | null;
  /** Fase 5F-2A: the anomaly case it asks evidence for. */
  anomalyCase: { id: string; source: string } | null;
  dueDate: string | null;
  state: PacCampaignRequestState;
  stateLabel: string;
  /** Who opened it: the name of the delegate, or the person of the company. */
  openedBy: string | null;
  byDelegation: boolean;
  /** Opened by the organization looking at it. */
  openedByUs: boolean;
  /** Whether the person looking may close it (only who opened it). */
  canClose: boolean;
  createdAt: Date;
  answeredAt: Date | null;
  closedAt: Date | null;
  closeNote: string | null;
  answers: RequestAnswerView[];
};

/**
 * The requests of a campaign, open ones first, then the newest. `viewer` is who looks: the
 * organization they work in (the delegate's, through a delegation) and what they may see.
 */
export async function listRequests(
  db: PrismaLike,
  orgId: string,
  campaignId: string,
  viewer: { userId: string; orgId: string; reach: PacReach; people: boolean },
): Promise<RequestView[]> {
  const campaign = await db.pacCampaign.findFirst({
    where: { id: campaignId, orgId },
    select: { id: true },
  });
  if (!campaign) throw new NotFoundError('Campaign not found');
  const rows = await db.pacCampaignRequest.findMany({
    where: { orgId, campaignId },
    orderBy: { createdAt: 'desc' },
    include: {
      item: {
        select: {
          id: true,
          rule: { select: { code: true } },
          ruleVersion: { select: { title: true } },
        },
      },
      anomalyCase: { select: { id: true, source: true } },
      answers: {
        orderBy: { createdAt: 'asc' },
        include: { document: { select: { id: true, title: true, visibility: true } } },
      },
    },
  });
  const userIds = new Set<string>();
  const orgIds = new Set<string>();
  for (const r of rows) {
    if (r.byDelegation) orgIds.add(r.openerOrgId);
    else if (r.openedBy) userIds.add(r.openedBy);
    for (const a of r.answers) if (a.answeredBy) userIds.add(a.answeredBy);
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

  const views = rows.map((r): RequestView => ({
    id: r.id,
    message: r.message,
    item: r.item
      ? { id: r.item.id, ruleCode: r.item.rule.code, title: r.item.ruleVersion.title }
      : null,
    anomalyCase: r.anomalyCase,
    dueDate: r.dueDate ? toIsoDate(r.dueDate) : null,
    state: r.state,
    stateLabel: PAC_CAMPAIGN_REQUEST_STATE_LABELS[r.state],
    openedBy: r.byDelegation
      ? (orgName.get(r.openerOrgId) ?? null)
      : r.openedBy
        ? (person.get(r.openedBy) ?? null)
        : null,
    byDelegation: r.byDelegation,
    openedByUs: r.openerOrgId === viewer.orgId,
    canClose:
      r.state !== 'CLOSED' && r.openedBy === viewer.userId && r.openerOrgId === viewer.orgId,
    createdAt: r.createdAt,
    answeredAt: r.answeredAt,
    closedAt: r.closedAt,
    closeNote: r.closeNote,
    answers: r.answers.map((a) => ({
      id: a.id,
      document: a.document
        ? { id: a.document.id, title: sees(a.document.visibility) ? a.document.title : null }
        : null,
      note: a.note,
      answeredBy: a.answeredBy ? (person.get(a.answeredBy) ?? null) : null,
      createdAt: a.createdAt,
    })),
  }));
  return [
    ...views.filter((v) => v.state !== 'CLOSED'),
    ...views.filter((v) => v.state === 'CLOSED'),
  ];
}
