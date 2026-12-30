import { AuditService } from '../../data/services/audit.service.js';
import { parcelLabel } from '../land/land-label.js';
import { readPracticePayload } from '../practice/practice.payload.js';

import { parseIsoDate } from './compliance.dates.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type {
  ComplianceCategory,
  ComplianceDeadline,
  DeadlineCertainty,
  PracticeStatus,
  TenureKind,
} from '@prisma/client';

/**
 * Fase 2C: deadlines that follow something else, kept in step with it.
 *
 * - An archive document with «scade il»: to be checked while its data were only read by the
 *   system, confirmed once a person verified the document. Archived or rejected, it closes.
 * - The «termine di presentazione» of a practice: open while the practice is open (not a draft),
 *   closed once it is sent, closed or cancelled.
 *
 * One deadline per document or practice. A new date reopens it and its reminders start again; a
 * deadline closed by hand stays closed while the date does not change, and one made informative by
 * hand stays informative.
 */

const MAX_TITLE = 200;

/** The document categories that have a deadline category of their own. */
const DOCUMENT_DEADLINE_CATEGORY: Record<string, ComplianceCategory> = {
  safety: 'SICUREZZA_LAVORO',
};

/** The practice states in which its «termine di presentazione» still matters. */
const PRACTICE_OPEN: readonly PracticeStatus[] = ['CREATED', 'VALIDATED'];

type Desired = {
  tenantId: string;
  title: string;
  category: ComplianceCategory;
  dueDate: Date;
  certainty: Exclude<DeadlineCertainty, 'INFORMATIONAL'>;
  userId: string | null;
  verifiedBy: string | null;
};

type Link =
  | { companyDocumentId: string }
  | { practiceId: string }
  | { landTenureId: string }
  | { equipmentId: string }
  | { pacChecklistItemId: string }
  | { pacReviewItemId: string }
  | { pacActionId: string }
  | { pacCaseId: string };

export type SyncOutcome = 'created' | 'updated' | 'closed' | 'unchanged';

function clip(title: string): string {
  return title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}…` : title;
}

async function syncLinked(
  db: PrismaLike,
  link: Link,
  tenantId: string,
  desired: Desired | null,
  now: Date,
  actorUserId: string | null,
  /** Fase 5C: the source was taken up again by a person (an item back to «da fare»). */
  reopen = false,
): Promise<SyncOutcome> {
  const existing = await db.complianceDeadline.findUnique({
    where: link as { companyDocumentId: string } & { practiceId: string } & {
      landTenureId: string;
    } & { equipmentId: string } & { pacChecklistItemId: string } & {
      pacReviewItemId: string;
    } & { pacActionId: string } & { pacCaseId: string },
    select: {
      id: true,
      tenantId: true,
      title: true,
      category: true,
      dueDate: true,
      status: true,
      certainty: true,
      userId: true,
    },
  });
  if (existing && existing.tenantId !== tenantId) return 'unchanged';
  const source =
    'companyDocumentId' in link
      ? 'document'
      : 'practiceId' in link
        ? 'practice'
        : 'landTenureId' in link
          ? 'tenure'
          : 'equipmentId' in link
            ? 'equipment'
            : 'pacReviewItemId' in link
              ? 'pac_review'
              : 'pacActionId' in link
                ? 'pac_action'
                : 'pacCaseId' in link
                  ? 'pac_case'
                  : 'pac';

  if (!desired) {
    if (!existing || existing.status !== 'OPEN') return 'unchanged';
    await db.complianceDeadline.update({
      where: { id: existing.id },
      data: { status: 'CLOSED', closedAt: now },
    });
    await new AuditService(db).logEvent({
      tenantId,
      userId: actorUserId,
      eventType: 'COMPLIANCE_DEADLINE_CLOSED',
      payload: { deadlineId: existing.id, source },
    });
    return 'closed';
  }

  if (!existing) {
    const created = await db.complianceDeadline.create({
      data: {
        tenantId,
        userId: desired.userId,
        createdBy: actorUserId,
        category: desired.category,
        title: desired.title,
        dueDate: desired.dueDate,
        certainty: desired.certainty,
        ...(desired.certainty === 'CONFIRMED' && desired.verifiedBy
          ? { verifiedAt: now, verifiedBy: desired.verifiedBy }
          : {}),
        ...link,
      },
      select: { id: true },
    });
    await new AuditService(db).logEvent({
      tenantId,
      userId: actorUserId,
      eventType: 'COMPLIANCE_DEADLINE_CREATED',
      payload: { deadlineId: created.id, source },
    });
    return 'created';
  }

  const dateChanged = existing.dueDate.getTime() !== desired.dueDate.getTime();
  const data: {
    title?: string;
    category?: ComplianceCategory;
    userId?: string | null;
    dueDate?: Date;
    status?: 'OPEN';
    closedAt?: null;
    certainty?: DeadlineCertainty;
    verifiedAt?: Date | null;
    verifiedBy?: string | null;
  } = {};
  if (existing.title !== desired.title) data.title = desired.title;
  if (existing.category !== desired.category) data.category = desired.category;
  if (existing.userId !== desired.userId) data.userId = desired.userId;
  if (dateChanged) {
    data.dueDate = desired.dueDate;
    data.status = 'OPEN';
    data.closedAt = null;
  } else if (reopen && existing.status !== 'OPEN') {
    data.status = 'OPEN';
    data.closedAt = null;
  }
  // How sure: never over an «informativa» chosen by a person. A new date takes the certainty of
  // its source; a verified document confirms a deadline that was to be checked. A CAP rule
  // (Fase 5C) always says how sure it is: a rule no longer confirmed makes it «da verificare».
  if (existing.certainty !== 'INFORMATIONAL' && existing.certainty !== desired.certainty) {
    // An anomaly case (Fase 5F-2A) is confirmed only while its official document is linked.
    if (
      dateChanged ||
      desired.certainty === 'CONFIRMED' ||
      source === 'pac' ||
      source === 'pac_case'
    ) {
      data.certainty = desired.certainty;
      data.verifiedAt = desired.certainty === 'CONFIRMED' ? now : null;
      data.verifiedBy = desired.certainty === 'CONFIRMED' ? desired.verifiedBy : null;
    }
  }
  if (Object.keys(data).length === 0) return 'unchanged';
  await db.complianceDeadline.update({ where: { id: existing.id }, data });
  if (dateChanged) {
    // The reminders start again for the new date.
    await db.complianceReminder.deleteMany({ where: { deadlineId: existing.id } });
  }
  if (data.certainty) {
    await new AuditService(db).logEvent({
      tenantId,
      userId: actorUserId,
      eventType: 'COMPLIANCE_DEADLINE_CERTAINTY_CHANGED',
      payload: { deadlineId: existing.id, from: existing.certainty, to: data.certainty, source },
    });
  }
  if (dateChanged) {
    await new AuditService(db).logEvent({
      tenantId,
      userId: actorUserId,
      eventType: 'COMPLIANCE_DEADLINE_DATE_CHANGED',
      payload: { deadlineId: existing.id, source },
    });
  }
  return 'updated';
}

/** Brings the deadline of an archive document in step with it. */
export async function syncDocumentDeadline(
  db: PrismaLike,
  input: { orgId: string; documentId: string; now?: Date; actorUserId?: string | null },
): Promise<SyncOutcome> {
  const doc = await db.companyDocument.findFirst({
    where: { id: input.documentId, orgId: input.orgId },
    select: {
      title: true,
      category: true,
      expiresOn: true,
      verification: true,
      verifiedBy: true,
      visibility: true,
      archivedAt: true,
    },
  });
  const desired: Desired | null =
    doc && doc.expiresOn && !doc.archivedAt && doc.verification !== 'REJECTED'
      ? {
          tenantId: input.orgId,
          // A document for administrators only does not tell its title to who reads deadlines.
          title: clip(
            doc.visibility === 'ADMINS'
              ? 'Scadenza di un documento riservato'
              : `Scadenza del documento: ${doc.title}`,
          ),
          category: DOCUMENT_DEADLINE_CATEGORY[doc.category] ?? 'ALTRO',
          dueDate: doc.expiresOn,
          certainty: doc.verification === 'VERIFIED' ? 'CONFIRMED' : 'TO_VERIFY',
          userId: null,
          verifiedBy: doc.verification === 'VERIFIED' ? doc.verifiedBy : null,
        }
      : null;
  return syncLinked(
    db,
    { companyDocumentId: input.documentId },
    input.orgId,
    desired,
    input.now ?? new Date(),
    input.actorUserId ?? null,
  );
}

/** The kinds of conduct title in Italian, lower case («affitto»). */
export const TENURE_KIND_LABELS: Record<TenureKind, string> = {
  PROPRIETA: 'proprietà',
  AFFITTO: 'affitto',
  COMODATO: 'comodato',
  USUFRUTTO: 'usufrutto',
  ENFITEUSI: 'enfiteusi',
  ALTRO: 'altro titolo',
};

/**
 * Fase 3B: brings the deadline of a conduct title's end in step with it. Ownership has no end to
 * remind; a title withdrawn, without an end or on an archived parcel has no deadline.
 */
export async function syncTenureDeadline(
  db: PrismaLike,
  input: { orgId: string; tenureId: string; now?: Date; actorUserId?: string | null },
): Promise<SyncOutcome> {
  const tenure = await db.landTenure.findFirst({
    where: { id: input.tenureId, orgId: input.orgId },
    select: {
      kind: true,
      validTo: true,
      archivedAt: true,
      parcel: {
        select: { municipality: true, sheet: true, number: true, sub: true, archivedAt: true },
      },
    },
  });
  const desired: Desired | null =
    tenure &&
    tenure.validTo &&
    tenure.kind !== 'PROPRIETA' &&
    !tenure.archivedAt &&
    !tenure.parcel.archivedAt
      ? {
          tenantId: input.orgId,
          title: clip(
            `Fine del titolo di conduzione: ${TENURE_KIND_LABELS[tenure.kind]}, ${parcelLabel(tenure.parcel)}`,
          ),
          category: 'ALTRO',
          dueDate: tenure.validTo,
          // A date written by a person from the contract.
          certainty: 'CONFIRMED',
          userId: null,
          verifiedBy: null,
        }
      : null;
  return syncLinked(
    db,
    { landTenureId: input.tenureId },
    input.orgId,
    desired,
    input.now ?? new Date(),
    input.actorUserId ?? null,
  );
}

/**
 * Fase 4A-2: brings the deadline of the functional check of a piece of equipment in step with it.
 * Archived, or without a date, it has no deadline.
 */
export async function syncEquipmentDeadline(
  db: PrismaLike,
  input: { orgId: string; equipmentId: string; now?: Date; actorUserId?: string | null },
): Promise<SyncOutcome> {
  const equipment = await db.fieldEquipment.findFirst({
    where: { id: input.equipmentId, orgId: input.orgId },
    select: { name: true, functionalCheckDue: true, archivedAt: true },
  });
  const desired: Desired | null =
    equipment && equipment.functionalCheckDue && !equipment.archivedAt
      ? {
          tenantId: input.orgId,
          title: clip(`Controllo funzionale: ${equipment.name}`),
          category: 'ALTRO',
          dueDate: equipment.functionalCheckDue,
          // A date written by a person from the last check.
          certainty: 'CONFIRMED',
          userId: null,
          verifiedBy: null,
        }
      : null;
  return syncLinked(
    db,
    { equipmentId: input.equipmentId },
    input.orgId,
    desired,
    input.now ?? new Date(),
    input.actorUserId ?? null,
  );
}

/**
 * Whether `syncPacDeadline` would leave a deadline as it is: who checks many items reads their
 * deadlines together and brings in step only the others. In doubt it says no.
 */
export function pacDeadlineInStep(
  existing:
    | Pick<
        ComplianceDeadline,
        'tenantId' | 'title' | 'category' | 'dueDate' | 'status' | 'certainty' | 'userId'
      >
    | undefined,
  orgId: string,
  desired: { title: string; dueDate: Date; certainty: 'CONFIRMED' | 'TO_VERIFY' } | null,
): boolean {
  if (!desired) return !existing || existing.status !== 'OPEN';
  return (
    existing?.tenantId === orgId &&
    existing.title === clip(desired.title) &&
    existing.category === 'PAC' &&
    existing.userId === null &&
    existing.dueDate.getTime() === desired.dueDate.getTime() &&
    (existing.certainty === desired.certainty || existing.certainty === 'INFORMATIONAL')
  );
}

/**
 * Fase 5C: brings the deadline of an item of a CAP checklist in step with it (the item computes
 * what it wants: src/core/pac/pac-checklist.service.ts).
 */
export async function syncPacDeadline(
  db: PrismaLike,
  input: {
    orgId: string;
    itemId: string;
    desired: { title: string; dueDate: Date; certainty: 'CONFIRMED' | 'TO_VERIFY' } | null;
    now?: Date;
    actorUserId?: string | null;
    /** A person took the item up again: a deadline closed (by hand too) opens again. */
    reopen?: boolean;
  },
): Promise<SyncOutcome> {
  return syncLinked(
    db,
    { pacChecklistItemId: input.itemId },
    input.orgId,
    input.desired
      ? {
          tenantId: input.orgId,
          title: clip(input.desired.title),
          category: 'PAC',
          dueDate: input.desired.dueDate,
          certainty: input.desired.certainty,
          userId: null,
          verifiedBy: null,
        }
      : null,
    input.now ?? new Date(),
    input.actorUserId ?? null,
    input.reopen ?? false,
  );
}

/**
 * Fase 5D-2A: an internal deadline of a CAP campaign (the next periodic verification of an item,
 * or a corrective action), computed by src/core/pac/pac-controls.service.ts. A date the company
 * set itself: confirmed, so the usual reminders go out, and written as internal in its title.
 */
export async function syncPacInternalDeadline(
  db: PrismaLike,
  input: {
    orgId: string;
    link: { pacReviewItemId: string } | { pacActionId: string };
    desired: { title: string; dueDate: Date; userId?: string | null } | null;
    now?: Date;
    actorUserId?: string | null;
    /** Taken up again (a non-conformity reopened…): a deadline closed opens again. */
    reopen?: boolean;
  },
): Promise<SyncOutcome> {
  return syncLinked(
    db,
    input.link,
    input.orgId,
    input.desired
      ? {
          tenantId: input.orgId,
          title: clip(input.desired.title),
          category: 'PAC',
          dueDate: input.desired.dueDate,
          certainty: 'CONFIRMED',
          userId: input.desired.userId ?? null,
          verifiedBy: null,
        }
      : null,
    input.now ?? new Date(),
    input.actorUserId ?? null,
    input.reopen ?? false,
  );
}

/**
 * Fase 5F-2A: the deadline of an anomaly case of a CAP campaign, as a person wrote it: confirmed
 * only while an official document is linked, «da verificare» otherwise; closed with the case.
 */
export async function syncPacCaseDeadline(
  db: PrismaLike,
  input: {
    orgId: string;
    caseId: string;
    desired: { title: string; dueDate: Date; userId: string | null; confirmed: boolean } | null;
    actorUserId: string | null;
    now?: Date;
    reopen?: boolean;
  },
): Promise<SyncOutcome> {
  return syncLinked(
    db,
    { pacCaseId: input.caseId },
    input.orgId,
    input.desired
      ? {
          tenantId: input.orgId,
          title: clip(input.desired.title),
          category: 'PAC',
          dueDate: input.desired.dueDate,
          certainty: input.desired.confirmed ? 'CONFIRMED' : 'TO_VERIFY',
          userId: input.desired.userId,
          verifiedBy: input.desired.confirmed ? input.actorUserId : null,
        }
      : null,
    input.now ?? new Date(),
    input.actorUserId,
    input.reopen ?? false,
  );
}

/** The «termine di presentazione» of a practice, when it has one (an ISO date). */
export function practiceDueDate(payload: unknown): Date | null {
  const value = readPracticePayload(payload).fields.dueDate;
  return typeof value === 'string' ? parseIsoDate(value) : null;
}

/** Brings the deadline of a practice's «termine di presentazione» in step with it. */
export async function syncPracticeDeadline(
  db: PrismaLike,
  input: { tenantId: string; practiceId: string; now?: Date; actorUserId?: string | null },
): Promise<SyncOutcome> {
  const practice = await db.practice.findFirst({
    where: { id: input.practiceId, tenantId: input.tenantId },
    select: { status: true, payload: true, userId: true, holderUserId: true },
  });
  const dueDate = practice ? practiceDueDate(practice.payload) : null;
  const desired: Desired | null =
    practice && dueDate && PRACTICE_OPEN.includes(practice.status)
      ? {
          tenantId: input.tenantId,
          title: clip(`Termine di presentazione: ${readPracticePayload(practice.payload).name}`),
          category: 'ALTRO',
          dueDate,
          // A date written by a person when the practice was opened.
          certainty: 'CONFIRMED',
          // The person the practice is for (its holder, or who opened it) is reminded too.
          userId: practice.holderUserId ?? practice.userId,
          verifiedBy: null,
        }
      : null;
  return syncLinked(
    db,
    { practiceId: input.practiceId },
    input.tenantId,
    desired,
    input.now ?? new Date(),
    input.actorUserId ?? null,
  );
}

/**
 * Brings every linked deadline of an organization up to date: run by the daily check, so a change
 * missed on the way (or made before Fase 2C) is caught within a day.
 */
export async function reconcileLinkedDeadlines(
  db: PrismaLike,
  tenantId: string,
  now = new Date(),
): Promise<Record<SyncOutcome, number>> {
  const counts: Record<SyncOutcome, number> = { created: 0, updated: 0, closed: 0, unchanged: 0 };
  const linked = await db.complianceDeadline.findMany({
    where: {
      tenantId,
      OR: [
        { companyDocumentId: { not: null } },
        { practiceId: { not: null } },
        { landTenureId: { not: null } },
        { equipmentId: { not: null } },
      ],
    },
    select: { companyDocumentId: true, practiceId: true, landTenureId: true, equipmentId: true },
  });
  const docs = new Set(linked.map((l) => l.companyDocumentId).filter((x): x is string => !!x));
  const practices = new Set(linked.map((l) => l.practiceId).filter((x): x is string => !!x));
  const tenures = new Set(linked.map((l) => l.landTenureId).filter((x): x is string => !!x));
  const equipment = new Set(linked.map((l) => l.equipmentId).filter((x): x is string => !!x));

  const withExpiry = await db.companyDocument.findMany({
    where: { orgId: tenantId, expiresOn: { not: null }, archivedAt: null },
    select: { id: true },
  });
  for (const d of withExpiry) docs.add(d.id);
  const withTerm = await db.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "practice"
    WHERE "tenant_id" = ${tenantId}::uuid
      AND "status"::text IN ('CREATED', 'VALIDATED')
      AND "payload"->'fields'->>'dueDate' IS NOT NULL`;
  for (const p of withTerm) practices.add(p.id);

  for (const documentId of docs) {
    counts[await syncDocumentDeadline(db, { orgId: tenantId, documentId, now })]++;
  }
  const withEnd = await db.landTenure.findMany({
    where: {
      orgId: tenantId,
      validTo: { not: null },
      archivedAt: null,
      kind: { not: 'PROPRIETA' },
    },
    select: { id: true },
  });
  for (const t of withEnd) tenures.add(t.id);
  for (const tenureId of tenures) {
    counts[await syncTenureDeadline(db, { orgId: tenantId, tenureId, now })]++;
  }
  for (const practiceId of practices) {
    counts[await syncPracticeDeadline(db, { tenantId, practiceId, now })]++;
  }
  const withCheck = await db.fieldEquipment.findMany({
    where: { orgId: tenantId, functionalCheckDue: { not: null }, archivedAt: null },
    select: { id: true },
  });
  for (const e of withCheck) equipment.add(e.id);
  for (const equipmentId of equipment) {
    counts[await syncEquipmentDeadline(db, { orgId: tenantId, equipmentId, now })]++;
  }
  return counts;
}
