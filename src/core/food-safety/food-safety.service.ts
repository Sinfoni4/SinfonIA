import { Prisma } from '@prisma/client';

import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { sectorFeatureApplies } from '../../modules/sector-features.js';
import { parseIsoDate, todayInRome, toIsoDate } from '../compliance/compliance.dates.js';
import { documentWhere, type DocumentReach } from '../land/land-tenure.js';
import { personLabel } from '../sector/sector-records.service.js';

import { pointStatus } from './food-periods.js';
import {
  FOOD_ACTIVITIES,
  FOOD_ACTIVITY_IDS,
  LIMITS_NOTE,
  NC_STATE_LABELS,
  POINT_EXAMPLES,
  POINT_FREQUENCY_LABELS,
  POINT_KIND_LABELS,
  PRODUCT_DECISION_LABELS,
} from './food-safety.catalog.js';

import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';
import type {
  FoodPlanState,
  FoodPointFrequency,
  FoodPointKind,
  PrismaClient,
} from '@prisma/client';

/**
 * Fase 7C-1 (AGR-07): food safety and self-control (HACCP), one function for farms that process
 * food and for food crafts:
 *
 * - the plants (stabilimenti), with their registration or approval number;
 * - the self-control plan of each plant, by versions: SinfonIA keeps the document the responsible
 *   approved, who and when; an approved version never changes (trigger), it is only replaced, and
 *   its review goes to the calendar as an internal deadline;
 * - the control points the responsible defined (CCP or prerequisite) with the limits they wrote,
 *   never proposed by SinfonIA; every change is kept in the history of the point (trigger).
 *
 * Readings, non-conformities and lots come in 7C-2 and 7C-3.
 */

export const FOOD_SAFETY_FEATURE = 'food_safety';

export class FoodSafetyError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404 | 409 = 400,
    readonly code = 'FOOD_SAFETY_INVALID',
  ) {
    super(message);
    this.name = 'FoodSafetyError';
  }
}

export type FoodSafetyActor = {
  orgId: string;
  userId: string;
  documents: DocumentReach;
  /** The organization a delegate acts from (a CAA, a consultant); people are not shown to it. */
  actorOrgId?: string;
  /**
   * Fase 7C-2: manages HACCP on the whole company (`food_safety.manage` there, or a delegation
   * with UPDATE): records every reading and handles the non-conformities.
   */
  canManage?: boolean;
  /**
   * Fase 7C-2: sees every reading and non-conformity; otherwise (a member) only those of the
   * points given to them.
   */
  seesAll?: boolean;
};

const MAX_ESTABLISHMENTS = 50;
const MAX_POINTS = 200;

// --- helpers ---------------------------------------------------------------------------------------

function textOf(value: string | null | undefined, label: string, max = 300): string | null {
  const clean = (value ?? '').trim();
  if (clean.length > max) throw new FoodSafetyError(`${label}: al massimo ${max} caratteri`);
  return clean || null;
}

function requiredText(value: string | null | undefined, label: string, max = 300): string {
  const clean = textOf(value, label, max);
  if (!clean || clean.length < 2) throw new FoodSafetyError(`${label}: obbligatorio`);
  return clean;
}

function dayOf(value: string | null | undefined, label: string): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const day = parseIsoDate(value);
  if (!day) throw new FoodSafetyError(`${label}: data non valida`);
  return day;
}

function limitOf(value: string | number | null | undefined, label: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value).trim().replace(',', '.');
  if (!/^-?\d{1,6}(\.\d{1,2})?$/.test(text))
    throw new FoodSafetyError(`${label}: numero non valido`);
  return text;
}

const iso = (d: Date | null) => (d ? toIsoDate(d) : null);
const decimal = (d: Prisma.Decimal | null) => (d === null ? null : d.toString());
const sameLimit = (a: Prisma.Decimal | null, b: string | null) =>
  a === null || b === null ? a === b : a.equals(new Prisma.Decimal(b));

async function audit(tx: PrismaTx, actor: FoodSafetyActor, eventType: string, payload: object) {
  await new AuditService(tx).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType,
    payload: actor.actorOrgId ? { ...payload, actorOrgId: actor.actorOrgId } : payload,
  });
}

/** The function must be on, and of the sector of the company. */
export async function requireFoodSafety(db: PrismaLike, orgId: string): Promise<void> {
  const org = await db.tenant.findUnique({
    where: { id: orgId },
    select: { module: true, enabledFeatures: true },
  });
  if (!org) throw new FoodSafetyError('Organizzazione non trovata', 404, 'FOOD_SAFETY_NOT_FOUND');
  if (
    !org.enabledFeatures.includes(FOOD_SAFETY_FEATURE) ||
    !sectorFeatureApplies(FOOD_SAFETY_FEATURE, org.module ?? '')
  ) {
    throw new FoodSafetyError(
      'La funzione «HACCP e autocontrollo» non è attiva per questa organizzazione',
      403,
      'FOOD_SAFETY_FEATURE_OFF',
    );
  }
}

/** A document of the archive the person reaches, or null when none is given. */
export async function documentOf(
  tx: PrismaTx,
  actor: FoodSafetyActor,
  id: string | null | undefined,
): Promise<string | null> {
  if (!id) return null;
  const where = documentWhere(actor.documents);
  const found = where
    ? await tx.companyDocument.findFirst({
        where: { ...where, id, orgId: actor.orgId, archivedAt: null },
        select: { id: true },
      })
    : null;
  if (!found) throw new FoodSafetyError('Documento non trovato nell’archivio');
  return found.id;
}

async function assigneeOf(
  tx: PrismaTx,
  actor: FoodSafetyActor,
  userId: string | null | undefined,
): Promise<string | null> {
  if (!userId) return null;
  // Who works through a delegation does not see the people of the company.
  if (actor.actorOrgId) {
    throw new FoodSafetyError('Con una delega non si sceglie chi fa il controllo');
  }
  const member = await tx.membership.findFirst({
    where: { orgId: actor.orgId, userId, status: 'ACTIVE' },
    select: { userId: true },
  });
  if (!member) throw new FoodSafetyError('La persona non è nell’azienda');
  return userId;
}

async function establishmentOf(tx: PrismaTx, actor: FoodSafetyActor, id: string) {
  const found = await tx.foodEstablishment.findFirst({
    where: { id, orgId: actor.orgId },
  });
  if (!found) throw new FoodSafetyError('Stabilimento non trovato', 404, 'FOOD_SAFETY_NOT_FOUND');
  return found;
}

function activitiesOf(values: readonly string[] | undefined): string[] {
  const out = [...new Set(values ?? [])];
  const bad = out.find((v) => !FOOD_ACTIVITY_IDS.has(v));
  if (bad) throw new FoodSafetyError(`Attività non valida: «${bad}»`);
  return out;
}

// --- the review of the plan in the calendar -------------------------------------------------------

/**
 * The review of an approved plan, as an internal deadline («Scadenze», category HACCP): created or
 * moved while the plan is the approved one with a review date; closed when it is replaced.
 */
async function syncPlanDeadline(
  tx: PrismaTx,
  actor: FoodSafetyActor,
  plan: { id: string; version: number; state: FoodPlanState; reviewDueOn: Date | null },
  establishmentName: string,
  now: Date,
): Promise<void> {
  const existing = await tx.complianceDeadline.findUnique({
    where: { foodPlanId: plan.id },
    select: { id: true, status: true },
  });
  const wanted = plan.state === 'APPROVED' ? plan.reviewDueOn : null;
  if (!wanted) {
    if (existing?.status === 'OPEN') {
      await tx.complianceDeadline.update({
        where: { id: existing.id },
        data: {
          status: 'CLOSED',
          closedAt: now,
          notes: 'Chiusa: il piano è stato sostituito da una versione più recente.',
        },
      });
    }
    return;
  }
  const title = `Revisione del piano di autocontrollo – ${establishmentName}`.slice(0, 200);
  const notes = 'Scadenza interna, scelta dal responsabile del piano: non è una scadenza di legge.';
  if (!existing) {
    await tx.complianceDeadline.create({
      data: {
        tenantId: actor.orgId,
        createdBy: actor.userId,
        foodPlanId: plan.id,
        category: 'HACCP',
        title,
        dueDate: wanted,
        notes,
        certainty: 'CONFIRMED',
      },
    });
  }
}

// --- the view ------------------------------------------------------------------------------------

export type FoodPlanView = {
  id: string;
  version: number;
  state: FoodPlanState;
  document: { id: string; title: string } | null;
  responsibleName: string | null;
  responsibleRole: string | null;
  approvedOn: string | null;
  reviewDueOn: string | null;
  notes: string | null;
  recordedAt: Date | null;
  createdAt: Date;
};

export type FoodPointView = {
  id: string;
  code: string | null;
  name: string;
  kind: FoodPointKind;
  ccp: boolean;
  hazard: string | null;
  minValue: string | null;
  maxValue: string | null;
  unit: string | null;
  frequency: FoodPointFrequency;
  correctiveAction: string | null;
  assignee: { id: string; label: string } | null;
  notes: string | null;
  version: number;
  archivedAt: Date | null;
  updatedAt: Date;
  /** Fase 7C-2: the last valid reading (about the last 40 days). */
  lastReading: { measuredAt: Date; conform: boolean; late: boolean } | null;
  /** Fase 7C-2: a reading is still awaited in the current period (never for «a ogni lotto»). */
  due: boolean;
  /** Fase 7C-2: the person may record its readings (who manages HACCP, or its assignee). */
  canRecord: boolean;
};

export type FoodEstablishmentView = {
  id: string;
  name: string;
  address: string | null;
  municipality: string | null;
  province: string | null;
  registrationNumber: string | null;
  approvalNumber: string | null;
  activities: string[];
  notes: string | null;
  archivedAt: Date | null;
  /** The approved plan in force, if any. */
  currentPlan: FoodPlanView | null;
  /** The draft being written, if any. */
  draftPlan: FoodPlanView | null;
  /** Every version, newest first. */
  plans: FoodPlanView[];
  points: FoodPointView[];
  /** What is still missing, in words. */
  warnings: string[];
  /** Fase 7C-2: the non-conformities not closed yet. */
  openNonConformities: number;
};

export type FoodSafetyOverview = {
  establishments: FoodEstablishmentView[];
  /** The people of the company a control point can be given to (empty for a delegate). */
  people: Array<{ id: string; label: string }>;
  catalog: {
    activities: typeof FOOD_ACTIVITIES;
    kinds: typeof POINT_KIND_LABELS;
    frequencies: typeof POINT_FREQUENCY_LABELS;
    examples: typeof POINT_EXAMPLES;
    ncStates: typeof NC_STATE_LABELS;
    productDecisions: typeof PRODUCT_DECISION_LABELS;
  };
  limits: string;
  /** Fase 7C-2: what the person may do. */
  access: { canManage: boolean; seesAll: boolean };
};

export async function getFoodSafetyOverview(
  db: PrismaLike,
  actor: FoodSafetyActor,
  now = new Date(),
): Promise<FoodSafetyOverview> {
  await requireFoodSafety(db, actor.orgId);
  const today = todayInRome(now);
  const rows = await db.foodEstablishment.findMany({
    where: { orgId: actor.orgId },
    orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { name: 'asc' }],
    include: {
      plans: { orderBy: { version: 'desc' } },
      points: { orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { name: 'asc' }] },
    },
  });
  const docIds = rows.flatMap((r) => r.plans.map((p) => p.documentId));
  const titles = await titlesOf(db, actor, docIds);
  const people = actor.actorOrgId
    ? []
    : (
        await db.membership.findMany({
          where: { orgId: actor.orgId, status: 'ACTIVE' },
          select: { user: { select: { id: true, email: true } } },
        })
      )
        .map((m) => ({ id: m.user.id, label: personLabel(m.user) }))
        .sort((a, b) => a.label.localeCompare(b.label, 'it'));
  const labels = new Map(people.map((p) => [p.id, p.label]));
  const status = await pointStatus(
    db,
    actor.orgId,
    rows.flatMap((r) => r.points.filter((p) => !p.archivedAt)),
    now,
  );
  const open = await db.foodNonConformity.groupBy({
    by: ['establishmentId'],
    where: {
      orgId: actor.orgId,
      state: { not: 'CLOSED' },
      ...(actor.seesAll ? {} : { point: { assigneeId: actor.userId } }),
    },
    _count: { _all: true },
  });
  const openBy = new Map(open.map((o) => [o.establishmentId, o._count._all]));

  const planView = (p: (typeof rows)[number]['plans'][number]): FoodPlanView => ({
    id: p.id,
    version: p.version,
    state: p.state,
    document:
      p.documentId && titles.has(p.documentId)
        ? { id: p.documentId, title: titles.get(p.documentId) as string }
        : null,
    responsibleName: p.responsibleName,
    responsibleRole: p.responsibleRole,
    approvedOn: iso(p.approvedOn),
    reviewDueOn: iso(p.reviewDueOn),
    notes: p.notes,
    recordedAt: p.recordedAt,
    createdAt: p.createdAt,
  });

  return {
    establishments: rows.map((r) => {
      const plans = r.plans.map(planView);
      const currentPlan = plans.find((p) => p.state === 'APPROVED') ?? null;
      const active = r.points.filter((p) => !p.archivedAt);
      const warnings: string[] = [];
      if (!r.archivedAt) {
        if (!r.registrationNumber && !r.approvalNumber) {
          warnings.push('Manca il numero di registrazione o di riconoscimento dello stabilimento.');
        }
        if (!currentPlan) warnings.push('Nessun piano di autocontrollo approvato registrato.');
        else if (currentPlan.reviewDueOn && currentPlan.reviewDueOn < today) {
          warnings.push('La revisione del piano è scaduta.');
        }
        if (active.length === 0) warnings.push('Nessun punto di controllo definito.');
      }
      return {
        id: r.id,
        name: r.name,
        address: r.address,
        municipality: r.municipality,
        province: r.province,
        registrationNumber: r.registrationNumber,
        approvalNumber: r.approvalNumber,
        activities: r.activities,
        notes: r.notes,
        archivedAt: r.archivedAt,
        currentPlan,
        draftPlan: plans.find((p) => p.state === 'DRAFT') ?? null,
        plans,
        points: r.points.map((p) => ({
          id: p.id,
          code: p.code,
          name: p.name,
          kind: p.kind,
          ccp: p.ccp,
          hazard: p.hazard,
          minValue: decimal(p.minValue),
          maxValue: decimal(p.maxValue),
          unit: p.unit,
          frequency: p.frequency,
          correctiveAction: p.correctiveAction,
          assignee:
            p.assigneeId && labels.has(p.assigneeId)
              ? { id: p.assigneeId, label: labels.get(p.assigneeId) as string }
              : null,
          notes: p.notes,
          version: p.version,
          archivedAt: p.archivedAt,
          updatedAt: p.updatedAt,
          lastReading: status.get(p.id)?.last ?? null,
          due: !p.archivedAt && !r.archivedAt && (status.get(p.id)?.due ?? false),
          canRecord:
            !p.archivedAt &&
            !r.archivedAt &&
            (Boolean(actor.canManage) || p.assigneeId === actor.userId),
        })),
        warnings,
        openNonConformities: openBy.get(r.id) ?? 0,
      };
    }),
    people,
    catalog: {
      activities: FOOD_ACTIVITIES,
      kinds: POINT_KIND_LABELS,
      frequencies: POINT_FREQUENCY_LABELS,
      examples: POINT_EXAMPLES,
      ncStates: NC_STATE_LABELS,
      productDecisions: PRODUCT_DECISION_LABELS,
    },
    limits: LIMITS_NOTE,
    access: { canManage: Boolean(actor.canManage), seesAll: Boolean(actor.seesAll) },
  };
}

async function titlesOf(
  db: PrismaLike,
  actor: FoodSafetyActor,
  ids: Array<string | null>,
): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((i): i is string => Boolean(i)))];
  const where = documentWhere(actor.documents);
  if (wanted.length === 0 || !where) return new Map();
  const docs = await db.companyDocument.findMany({
    where: { ...where, id: { in: wanted }, orgId: actor.orgId },
    select: { id: true, title: true },
  });
  return new Map(docs.map((d) => [d.id, d.title]));
}

// --- plants --------------------------------------------------------------------------------------

export type EstablishmentInput = {
  name: string;
  address?: string | null;
  municipality?: string | null;
  province?: string | null;
  registrationNumber?: string | null;
  approvalNumber?: string | null;
  activities?: string[];
  notes?: string | null;
};

function establishmentData(input: EstablishmentInput) {
  const province = textOf(input.province, 'Provincia', 2)?.toUpperCase() ?? null;
  return {
    name: requiredText(input.name, 'Nome dello stabilimento', 120),
    address: textOf(input.address, 'Indirizzo', 200),
    municipality: textOf(input.municipality, 'Comune', 100),
    province,
    registrationNumber: textOf(input.registrationNumber, 'Numero di registrazione', 60),
    approvalNumber: textOf(input.approvalNumber, 'Numero di riconoscimento', 60),
    activities: activitiesOf(input.activities),
    notes: textOf(input.notes, 'Note', 2000),
  };
}

export async function createEstablishment(
  db: PrismaClient,
  actor: FoodSafetyActor,
  input: EstablishmentInput,
): Promise<{ id: string }> {
  await requireFoodSafety(db, actor.orgId);
  const data = establishmentData(input);
  return withTransaction(db, async (tx) => {
    const count = await tx.foodEstablishment.count({
      where: { orgId: actor.orgId, archivedAt: null },
    });
    if (count >= MAX_ESTABLISHMENTS) {
      throw new FoodSafetyError(`Al massimo ${MAX_ESTABLISHMENTS} stabilimenti`);
    }
    const created = await tx.foodEstablishment.create({
      data: { ...data, orgId: actor.orgId, createdBy: actor.userId },
      select: { id: true },
    });
    await audit(tx, actor, 'food_safety.establishment.created', { establishmentId: created.id });
    return created;
  });
}

export async function updateEstablishment(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  input: EstablishmentInput,
): Promise<{ id: string }> {
  await requireFoodSafety(db, actor.orgId);
  const data = establishmentData(input);
  return withTransaction(db, async (tx) => {
    const found = await establishmentOf(tx, actor, id);
    if (found.archivedAt) throw new FoodSafetyError('Lo stabilimento è archiviato', 409);
    await tx.foodEstablishment.update({ where: { id }, data });
    await audit(tx, actor, 'food_safety.establishment.updated', { establishmentId: id });
    return { id };
  });
}

export async function archiveEstablishment(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  now = new Date(),
): Promise<{ id: string }> {
  await requireFoodSafety(db, actor.orgId);
  return withTransaction(db, async (tx) => {
    const found = await establishmentOf(tx, actor, id);
    if (found.archivedAt) return { id };
    await tx.foodEstablishment.update({ where: { id }, data: { archivedAt: now } });
    // Its review is no longer awaited.
    await tx.complianceDeadline.updateMany({
      where: { tenantId: actor.orgId, status: 'OPEN', foodPlan: { establishmentId: id } },
      data: { status: 'CLOSED', closedAt: now, notes: 'Chiusa: lo stabilimento è archiviato.' },
    });
    await audit(tx, actor, 'food_safety.establishment.archived', { establishmentId: id });
    return { id };
  });
}

// --- the self-control plan -----------------------------------------------------------------------

export type PlanInput = {
  documentId?: string | null;
  responsibleName?: string | null;
  responsibleRole?: string | null;
  approvedOn?: string | null;
  reviewDueOn?: string | null;
  notes?: string | null;
};

async function planData(tx: PrismaTx, actor: FoodSafetyActor, input: PlanInput) {
  return {
    documentId: await documentOf(tx, actor, input.documentId),
    responsibleName: textOf(input.responsibleName, 'Responsabile', 120),
    responsibleRole: textOf(input.responsibleRole, 'Ruolo del responsabile', 120),
    approvedOn: dayOf(input.approvedOn, 'Data di approvazione'),
    reviewDueOn: dayOf(input.reviewDueOn, 'Prossima revisione'),
    notes: textOf(input.notes, 'Note', 2000),
  };
}

/** A new draft of the plan of a plant: the next version. Only one draft at a time. */
export async function createPlanDraft(
  db: PrismaClient,
  actor: FoodSafetyActor,
  establishmentId: string,
  input: PlanInput,
): Promise<{ id: string; version: number }> {
  await requireFoodSafety(db, actor.orgId);
  return withTransaction(db, async (tx) => {
    const est = await establishmentOf(tx, actor, establishmentId);
    if (est.archivedAt) throw new FoodSafetyError('Lo stabilimento è archiviato', 409);
    const last = await tx.foodSafetyPlan.findFirst({
      where: { establishmentId },
      orderBy: { version: 'desc' },
      select: { version: true, state: true },
    });
    const draft = await tx.foodSafetyPlan.findFirst({
      where: { establishmentId, state: 'DRAFT' },
      select: { id: true },
    });
    if (draft) {
      throw new FoodSafetyError(
        'C’è già una bozza del piano: completala o eliminala',
        409,
        'FOOD_PLAN_DRAFT_EXISTS',
      );
    }
    const data = await planData(tx, actor, input);
    const created = await tx.foodSafetyPlan.create({
      data: {
        ...data,
        orgId: actor.orgId,
        establishmentId,
        version: (last?.version ?? 0) + 1,
        createdBy: actor.userId,
      },
      select: { id: true, version: true },
    });
    await audit(tx, actor, 'food_safety.plan.drafted', {
      establishmentId,
      planId: created.id,
      version: created.version,
    });
    return created;
  });
}

async function draftOf(tx: PrismaTx, actor: FoodSafetyActor, id: string) {
  const plan = await tx.foodSafetyPlan.findFirst({
    where: { id, orgId: actor.orgId },
    include: { establishment: { select: { name: true, archivedAt: true } } },
  });
  if (!plan) throw new FoodSafetyError('Piano non trovato', 404, 'FOOD_SAFETY_NOT_FOUND');
  if (plan.state !== 'DRAFT') {
    throw new FoodSafetyError(
      'Un piano approvato non si modifica: prepara una nuova versione',
      409,
      'FOOD_PLAN_FROZEN',
    );
  }
  return plan;
}

export async function updatePlanDraft(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  input: PlanInput,
): Promise<{ id: string }> {
  await requireFoodSafety(db, actor.orgId);
  return withTransaction(db, async (tx) => {
    await draftOf(tx, actor, id);
    await tx.foodSafetyPlan.update({ where: { id }, data: await planData(tx, actor, input) });
    await audit(tx, actor, 'food_safety.plan.updated', { planId: id });
    return { id };
  });
}

export async function deletePlanDraft(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
): Promise<{ id: string }> {
  await requireFoodSafety(db, actor.orgId);
  return withTransaction(db, async (tx) => {
    const plan = await draftOf(tx, actor, id);
    await tx.foodSafetyPlan.delete({ where: { id } });
    await audit(tx, actor, 'food_safety.plan.draft_deleted', {
      planId: id,
      version: plan.version,
    });
    return { id };
  });
}

/**
 * Records that the responsible approved the draft: it needs the document, who approved it (name
 * and role) and when. The approved version in force before is replaced; from now on it never
 * changes. SinfonIA records the approval, it does not give it.
 */
export async function approvePlan(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  now = new Date(),
): Promise<{ id: string; version: number }> {
  await requireFoodSafety(db, actor.orgId);
  return withTransaction(db, async (tx) => {
    const plan = await draftOf(tx, actor, id);
    if (plan.establishment.archivedAt) {
      throw new FoodSafetyError('Lo stabilimento è archiviato', 409);
    }
    const missing: string[] = [];
    if (!plan.documentId) missing.push('il documento del piano');
    if (!plan.responsibleName) missing.push('il nome del responsabile');
    if (!plan.responsibleRole) missing.push('il ruolo del responsabile');
    if (!plan.approvedOn) missing.push('la data di approvazione');
    if (missing.length > 0) {
      throw new FoodSafetyError(`Per registrare l’approvazione manca ${missing.join(', ')}`);
    }
    // The document must still be in the archive and reachable.
    await documentOf(tx, actor, plan.documentId);
    const today = parseIsoDate(todayInRome(now)) as Date;
    if ((plan.approvedOn as Date).getTime() > today.getTime()) {
      throw new FoodSafetyError('La data di approvazione non può essere nel futuro');
    }
    if (plan.reviewDueOn && plan.reviewDueOn.getTime() <= (plan.approvedOn as Date).getTime()) {
      throw new FoodSafetyError('La prossima revisione deve essere dopo l’approvazione');
    }
    const previous = await tx.foodSafetyPlan.findMany({
      where: { establishmentId: plan.establishmentId, state: 'APPROVED' },
      select: { id: true, version: true, reviewDueOn: true },
    });
    for (const p of previous) {
      await tx.foodSafetyPlan.update({ where: { id: p.id }, data: { state: 'SUPERSEDED' } });
      await syncPlanDeadline(
        tx,
        actor,
        { ...p, state: 'SUPERSEDED' },
        plan.establishment.name,
        now,
      );
    }
    await tx.foodSafetyPlan.update({
      where: { id },
      data: { state: 'APPROVED', recordedBy: actor.userId, recordedAt: now },
    });
    await syncPlanDeadline(
      tx,
      actor,
      { id, version: plan.version, state: 'APPROVED', reviewDueOn: plan.reviewDueOn },
      plan.establishment.name,
      now,
    );
    await audit(tx, actor, 'food_safety.plan.approved', {
      establishmentId: plan.establishmentId,
      planId: id,
      version: plan.version,
      replaced: previous.map((p) => p.id),
    });
    return { id, version: plan.version };
  });
}

// --- control points ------------------------------------------------------------------------------

export type PointInput = {
  establishmentId?: string;
  code?: string | null;
  name: string;
  kind: FoodPointKind;
  ccp?: boolean;
  hazard?: string | null;
  minValue?: string | number | null;
  maxValue?: string | number | null;
  unit?: string | null;
  frequency: FoodPointFrequency;
  correctiveAction?: string | null;
  assigneeId?: string | null;
  notes?: string | null;
  /** Why it changes (kept in the history). */
  reason?: string | null;
};

async function pointData(tx: PrismaTx, actor: FoodSafetyActor, input: PointInput) {
  const minValue = limitOf(input.minValue, 'Limite minimo');
  const maxValue = limitOf(input.maxValue, 'Limite massimo');
  const unit = textOf(input.unit, 'Unità', 20);
  if (minValue !== null && maxValue !== null && Number(minValue) > Number(maxValue)) {
    throw new FoodSafetyError('Il limite minimo è più alto del massimo');
  }
  if (input.kind === 'TEMPERATURE') {
    if (minValue === null && maxValue === null) {
      throw new FoodSafetyError('Per una temperatura scrivi almeno un limite, come da piano');
    }
    if (!unit) throw new FoodSafetyError('Per una temperatura scrivi l’unità (es. °C)');
  }
  if ((minValue !== null || maxValue !== null) && !unit) {
    throw new FoodSafetyError('Con un limite scrivi anche l’unità');
  }
  const ccp = input.ccp === true;
  const correctiveAction = textOf(input.correctiveAction, 'Azione correttiva', 2000);
  if (ccp && !correctiveAction) {
    throw new FoodSafetyError('Per un CCP scrivi l’azione correttiva prevista dal piano');
  }
  return {
    code: textOf(input.code, 'Codice', 20),
    name: requiredText(input.name, 'Nome del punto di controllo', 160),
    kind: input.kind,
    ccp,
    hazard: textOf(input.hazard, 'Pericolo', 500),
    minValue,
    maxValue,
    // A unit only means something next to a limit: without limits it is not kept.
    unit: minValue === null && maxValue === null ? null : unit,
    frequency: input.frequency,
    correctiveAction,
    assigneeId: await assigneeOf(tx, actor, input.assigneeId),
    notes: textOf(input.notes, 'Note', 2000),
  };
}

function snapshotOf(data: Awaited<ReturnType<typeof pointData>>): Prisma.InputJsonObject {
  return { ...data };
}

export async function createControlPoint(
  db: PrismaClient,
  actor: FoodSafetyActor,
  input: PointInput,
): Promise<{ id: string }> {
  await requireFoodSafety(db, actor.orgId);
  return withTransaction(db, async (tx) => {
    if (!input.establishmentId) throw new FoodSafetyError('Scegli lo stabilimento');
    const est = await establishmentOf(tx, actor, input.establishmentId);
    if (est.archivedAt) throw new FoodSafetyError('Lo stabilimento è archiviato', 409);
    const count = await tx.foodControlPoint.count({
      where: { establishmentId: est.id, archivedAt: null },
    });
    if (count >= MAX_POINTS) throw new FoodSafetyError(`Al massimo ${MAX_POINTS} punti`);
    const data = await pointData(tx, actor, input);
    const created = await tx.foodControlPoint.create({
      data: { ...data, orgId: actor.orgId, establishmentId: est.id, createdBy: actor.userId },
      select: { id: true },
    });
    await tx.foodControlPointEvent.create({
      data: {
        orgId: actor.orgId,
        pointId: created.id,
        version: 1,
        eventType: 'CREATED',
        snapshot: snapshotOf(data),
        reason: textOf(input.reason, 'Motivo', 2000),
        userId: actor.userId,
        actorOrgId: actor.actorOrgId ?? null,
      },
    });
    await audit(tx, actor, 'food_safety.point.created', {
      establishmentId: est.id,
      pointId: created.id,
    });
    return created;
  });
}

async function pointOf(tx: PrismaTx, actor: FoodSafetyActor, id: string) {
  const found = await tx.foodControlPoint.findFirst({ where: { id, orgId: actor.orgId } });
  if (!found) {
    throw new FoodSafetyError('Punto di controllo non trovato', 404, 'FOOD_SAFETY_NOT_FOUND');
  }
  if (found.archivedAt) throw new FoodSafetyError('Il punto di controllo è archiviato', 409);
  return found;
}

/** A change of a control point: a new version, kept in its history with the reason. */
export async function updateControlPoint(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  input: PointInput,
): Promise<{ id: string; version: number }> {
  await requireFoodSafety(db, actor.orgId);
  return withTransaction(db, async (tx) => {
    const point = await pointOf(tx, actor, id);
    // Through a delegation the person in charge stays the one the company chose.
    const data = await pointData(tx, actor, {
      ...input,
      assigneeId: actor.actorOrgId ? null : input.assigneeId,
    });
    const keep = actor.actorOrgId ? { assigneeId: point.assigneeId } : {};
    const reason = textOf(input.reason, 'Motivo', 2000);
    const limitsChanged =
      !sameLimit(point.minValue, data.minValue) ||
      !sameLimit(point.maxValue, data.maxValue) ||
      point.unit !== data.unit;
    if (limitsChanged && !reason) {
      throw new FoodSafetyError(
        'Per cambiare i limiti scrivi il motivo (es. nuova versione del piano)',
      );
    }
    const version = point.version + 1;
    await tx.foodControlPoint.update({ where: { id }, data: { ...data, ...keep, version } });
    await tx.foodControlPointEvent.create({
      data: {
        orgId: actor.orgId,
        pointId: id,
        version,
        eventType: 'UPDATED',
        snapshot: snapshotOf({ ...data, ...keep }),
        reason,
        userId: actor.userId,
        actorOrgId: actor.actorOrgId ?? null,
      },
    });
    await audit(tx, actor, 'food_safety.point.updated', { pointId: id, version });
    return { id, version };
  });
}

export async function archiveControlPoint(
  db: PrismaClient,
  actor: FoodSafetyActor,
  id: string,
  reason: string,
  now = new Date(),
): Promise<{ id: string }> {
  await requireFoodSafety(db, actor.orgId);
  const why = requiredText(reason, 'Motivo', 2000);
  return withTransaction(db, async (tx) => {
    const point = await pointOf(tx, actor, id);
    const version = point.version + 1;
    await tx.foodControlPoint.update({ where: { id }, data: { archivedAt: now, version } });
    await tx.foodControlPointEvent.create({
      data: {
        orgId: actor.orgId,
        pointId: id,
        version,
        eventType: 'ARCHIVED',
        snapshot: {},
        reason: why,
        userId: actor.userId,
        actorOrgId: actor.actorOrgId ?? null,
      },
    });
    await audit(tx, actor, 'food_safety.point.archived', { pointId: id, version });
    return { id };
  });
}

export type PointEventView = {
  version: number;
  eventType: string;
  snapshot: unknown;
  reason: string | null;
  /** Who changed it; null for a delegate or when the people are not shown. */
  by: string | null;
  viaDelegation: boolean;
  createdAt: Date;
};

export async function listPointHistory(
  db: PrismaLike,
  actor: FoodSafetyActor,
  id: string,
): Promise<PointEventView[]> {
  await requireFoodSafety(db, actor.orgId);
  const point = await db.foodControlPoint.findFirst({
    where: { id, orgId: actor.orgId },
    select: { id: true },
  });
  if (!point) {
    throw new FoodSafetyError('Punto di controllo non trovato', 404, 'FOOD_SAFETY_NOT_FOUND');
  }
  const events = await db.foodControlPointEvent.findMany({
    where: { pointId: id, orgId: actor.orgId },
    orderBy: { version: 'desc' },
  });
  const ids = actor.actorOrgId
    ? []
    : [...new Set(events.map((e) => e.userId).filter((u): u is string => Boolean(u)))];
  const users = ids.length
    ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } })
    : [];
  const labels = new Map(users.map((u) => [u.id, personLabel(u)]));
  return events.map((e) => ({
    version: e.version,
    eventType: e.eventType,
    snapshot: e.snapshot,
    reason: e.reason,
    by: e.userId ? (labels.get(e.userId) ?? null) : null,
    viaDelegation: Boolean(e.actorOrgId),
    createdAt: e.createdAt,
  }));
}
