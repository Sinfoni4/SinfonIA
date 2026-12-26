import { completeDraft } from '../../ai/perception/drafts/handoff.js';
import { MACHINE_PLATE_SCHEMA_ID } from '../../ai/perception/schemas/index.js';
import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { parseIsoDate, toIsoDate, todayInRome } from '../compliance/compliance.dates.js';
import { syncEquipmentDeadline } from '../compliance/linked-deadlines.js';

import { ProductError, type CompanyActor } from './products.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { EquipmentKind, PrismaClient } from '@prisma/client';

/**
 * Fase 4A-2 (QD-02): the equipment and the operators of a company, for the field book.
 *
 * - Equipment: name, kind, plate or serial number, the due date of its functional check (a
 *   deadline linked to it, with the reminders of the company), notes.
 * - Operators: a name, the person of the organization if they have an account, and their licence:
 *   an entry «Patentino prodotti fitosanitari» of the register «Abilitazioni e patentini». Its
 *   state (valid until…, expired, none) is read from that entry.
 * - Both are corrected and archived, never deleted; an entry keeps the names of its day.
 */

export const EQUIPMENT_KINDS: readonly EquipmentKind[] = [
  'IRRORATRICE',
  'TRATTRICE',
  'SPANDICONCIME',
  'ALTRO',
];
const LICENSES = 'trade_licenses';
const PLANT_PROTECTION = 'plant_protection';

function text(value: string | null | undefined, label: string, max: number): string | null {
  const clean = (value ?? '').trim().replace(/\s+/g, ' ');
  if (clean.length > max) throw new ProductError(`${label}: al massimo ${max} caratteri`);
  return clean || null;
}

function notesOf(value: string | null | undefined): string | null {
  const clean = (value ?? '').trim();
  if (clean.length > 1000) throw new ProductError('Note: al massimo 1000 caratteri');
  return clean || null;
}

async function log(db: PrismaLike, actor: CompanyActor, eventType: string, name: string) {
  await new AuditService(db).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType,
    payload: { name, ...(actor.actorOrgId ? { byDelegation: true } : {}) },
  });
}

// --- equipment ---------------------------------------------------------------------------------------

export type EquipmentInput = {
  name: string;
  kind: EquipmentKind;
  identifier?: string | null;
  /** ISO day. */
  functionalCheckDue?: string | null;
  notes?: string | null;
};

export type EquipmentView = {
  id: string;
  name: string;
  kind: EquipmentKind;
  identifier: string | null;
  functionalCheckDue: string | null;
  /** The functional check is past its due date today. */
  checkExpired: boolean;
  notes: string | null;
  archivedAt: Date | null;
};

function cleanEquipment(input: EquipmentInput) {
  const name = text(input.name, 'Nome', 120);
  if (!name) throw new ProductError('Nome: obbligatorio');
  if (!EQUIPMENT_KINDS.includes(input.kind)) throw new ProductError('Tipo non valido');
  let due: Date | null = null;
  if (input.functionalCheckDue) {
    due = parseIsoDate(input.functionalCheckDue);
    if (!due) throw new ProductError('Scadenza del controllo funzionale: data non valida');
  }
  return {
    name,
    kind: input.kind,
    identifier: text(input.identifier, 'Targa o matricola', 60),
    functionalCheckDue: due,
    notes: notesOf(input.notes),
  };
}

export async function listEquipment(
  db: PrismaLike,
  orgId: string,
  query: { archived?: boolean } = {},
): Promise<EquipmentView[]> {
  const today = todayInRome();
  const rows = await db.fieldEquipment.findMany({
    where: { orgId, archivedAt: query.archived ? { not: null } : null },
    orderBy: { name: 'asc' },
  });
  return rows.map((e) => {
    const due = e.functionalCheckDue ? toIsoDate(e.functionalCheckDue) : null;
    return {
      id: e.id,
      name: e.name,
      kind: e.kind,
      identifier: e.identifier,
      functionalCheckDue: due,
      checkExpired: due !== null && due < today,
      notes: e.notes,
      archivedAt: e.archivedAt,
    };
  });
}

export async function createEquipment(
  prisma: PrismaClient,
  actor: CompanyActor,
  input: EquipmentInput,
  /** SPE F8a: the plate the form was filled in from; saved, it is closed with the equipment. */
  perceptionDraftId?: string,
): Promise<{ id: string }> {
  const data = cleanEquipment(input);
  return withTransaction(prisma, async (tx) => {
    const created = await tx.fieldEquipment.create({
      data: { ...data, orgId: actor.orgId, createdBy: actor.userId },
      select: { id: true },
    });
    await log(tx, actor, 'FIELD_EQUIPMENT_CREATED', data.name);
    await syncEquipmentDeadline(tx, {
      orgId: actor.orgId,
      equipmentId: created.id,
      actorUserId: actor.userId,
    });
    if (perceptionDraftId) {
      await completeDraft(
        tx,
        { orgId: actor.orgId, userId: actor.userId, readAll: true },
        {
          draftId: perceptionDraftId,
          schemaIds: [MACHINE_PLATE_SCHEMA_ID],
          target: { type: 'field_equipment', id: created.id },
          final: { serialNumber: data.identifier },
        },
      );
    }
    return created;
  });
}

export async function updateEquipment(
  prisma: PrismaClient,
  actor: CompanyActor,
  id: string,
  input: EquipmentInput,
): Promise<{ id: string }> {
  const data = cleanEquipment(input);
  return withTransaction(prisma, async (tx) => {
    const done = await tx.fieldEquipment.updateMany({
      where: { id, orgId: actor.orgId, archivedAt: null },
      data,
    });
    if (done.count === 0) throw new NotFoundError('Equipment not found');
    await log(tx, actor, 'FIELD_EQUIPMENT_UPDATED', data.name);
    await syncEquipmentDeadline(tx, {
      orgId: actor.orgId,
      equipmentId: id,
      actorUserId: actor.userId,
    });
    return { id };
  });
}

/** Archives a piece of equipment: its functional check is no longer reminded. */
export async function archiveEquipment(
  prisma: PrismaClient,
  actor: CompanyActor,
  id: string,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const e = await tx.fieldEquipment.findFirst({
      where: { id, orgId: actor.orgId, archivedAt: null },
      select: { name: true },
    });
    if (!e) throw new NotFoundError('Equipment not found');
    await tx.fieldEquipment.update({ where: { id }, data: { archivedAt: new Date() } });
    await log(tx, actor, 'FIELD_EQUIPMENT_ARCHIVED', e.name);
    await syncEquipmentDeadline(tx, {
      orgId: actor.orgId,
      equipmentId: id,
      actorUserId: actor.userId,
    });
    return { id };
  });
}

// --- operators -------------------------------------------------------------------------------------

export type OperatorInput = {
  name: string;
  userId?: string | null;
  licenseRecordId?: string | null;
  notes?: string | null;
};

export type LicenseState = 'VALID' | 'EXPIRED' | 'NONE';

export type LicenseChoice = { id: string; title: string; expiresOn: string | null };

export type OperatorView = {
  id: string;
  name: string;
  userId: string | null;
  license: (LicenseChoice & { state: Exclude<LicenseState, 'NONE'> }) | null;
  licenseState: LicenseState;
  notes: string | null;
  archivedAt: Date | null;
};

/** The licences an operator may have: plant protection licences of the register, not voided. */
export async function licenseChoices(db: PrismaLike, orgId: string): Promise<LicenseChoice[]> {
  const rows = await db.sectorRecord.findMany({
    where: {
      orgId,
      feature: LICENSES,
      kind: 'license',
      voidedAt: null,
      data: { path: ['licenseType'], equals: PLANT_PROTECTION },
    },
    orderBy: [{ dueDate: 'desc' }],
    select: { id: true, title: true, dueDate: true },
    take: 500,
  });
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    expiresOn: r.dueDate ? toIsoDate(r.dueDate) : null,
  }));
}

/** Whether a licence is in force on a day (no expiry: in force). */
export function licenseValidOn(expiresOn: string | null, day: string): boolean {
  return expiresOn === null || day <= expiresOn;
}

async function cleanOperator(db: PrismaLike, orgId: string, input: OperatorInput) {
  const name = text(input.name, 'Nome', 120);
  if (!name) throw new ProductError('Nome: obbligatorio');
  if (input.userId) {
    const member = await db.membership.findFirst({
      where: { orgId, userId: input.userId, status: 'ACTIVE' },
      select: { id: true },
    });
    if (!member) throw new ProductError('La persona non è tra le persone dell’azienda');
  }
  if (input.licenseRecordId) {
    const ok = (await licenseChoices(db, orgId)).some((l) => l.id === input.licenseRecordId);
    if (!ok) throw new ProductError('Patentino non trovato nel registro dell’azienda');
  }
  return {
    name,
    userId: input.userId ?? null,
    licenseRecordId: input.licenseRecordId ?? null,
    notes: notesOf(input.notes),
  };
}

export async function listOperators(
  db: PrismaLike,
  orgId: string,
  query: { archived?: boolean } = {},
): Promise<OperatorView[]> {
  const today = todayInRome();
  const rows = await db.fieldOperator.findMany({
    where: { orgId, archivedAt: query.archived ? { not: null } : null },
    orderBy: { name: 'asc' },
    include: {
      licenseRecord: { select: { id: true, title: true, dueDate: true, voidedAt: true } },
    },
  });
  return rows.map((o) => {
    const l = o.licenseRecord && !o.licenseRecord.voidedAt ? o.licenseRecord : null;
    const expiresOn = l?.dueDate ? toIsoDate(l.dueDate) : null;
    const state: LicenseState = !l
      ? 'NONE'
      : licenseValidOn(expiresOn, today)
        ? 'VALID'
        : 'EXPIRED';
    return {
      id: o.id,
      name: o.name,
      userId: o.userId,
      license: l && state !== 'NONE' ? { id: l.id, title: l.title, expiresOn, state } : null,
      licenseState: state,
      notes: o.notes,
      archivedAt: o.archivedAt,
    };
  });
}

export async function createOperator(
  prisma: PrismaClient,
  actor: CompanyActor,
  input: OperatorInput,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const data = await cleanOperator(tx, actor.orgId, input);
    const created = await tx.fieldOperator.create({
      data: { ...data, orgId: actor.orgId, createdBy: actor.userId },
      select: { id: true },
    });
    await log(tx, actor, 'FIELD_OPERATOR_CREATED', data.name);
    return created;
  });
}

export async function updateOperator(
  prisma: PrismaClient,
  actor: CompanyActor,
  id: string,
  input: OperatorInput,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const data = await cleanOperator(tx, actor.orgId, input);
    const done = await tx.fieldOperator.updateMany({
      where: { id, orgId: actor.orgId, archivedAt: null },
      data,
    });
    if (done.count === 0) throw new NotFoundError('Operator not found');
    await log(tx, actor, 'FIELD_OPERATOR_UPDATED', data.name);
    return { id };
  });
}

export async function archiveOperator(
  prisma: PrismaClient,
  actor: CompanyActor,
  id: string,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const o = await tx.fieldOperator.findFirst({
      where: { id, orgId: actor.orgId, archivedAt: null },
      select: { name: true },
    });
    if (!o) throw new NotFoundError('Operator not found');
    await tx.fieldOperator.update({ where: { id }, data: { archivedAt: new Date() } });
    await log(tx, actor, 'FIELD_OPERATOR_ARCHIVED', o.name);
    return { id };
  });
}

// --- for the entries of the field book ------------------------------------------------------------

export type RegistryChoice = { id: string; name: string };

/** The equipment and operators an entry may name (not archived). */
export async function registryChoices(
  db: PrismaLike,
  orgId: string,
): Promise<{ equipment: RegistryChoice[]; operators: RegistryChoice[] }> {
  const [equipment, operators] = await Promise.all([
    db.fieldEquipment.findMany({
      where: { orgId, archivedAt: null },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }),
    db.fieldOperator.findMany({
      where: { orgId, archivedAt: null },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }),
  ]);
  return { equipment, operators };
}

/**
 * The equipment or operator an entry names: of the organization; an archived one only if the
 * entry already named it.
 */
export async function registryForEntry(
  db: PrismaLike,
  orgId: string,
  what: 'equipment' | 'operator',
  id: string,
  already: boolean,
): Promise<{ name: string } | null> {
  const where = { id, orgId, ...(already ? {} : { archivedAt: null }) };
  return what === 'equipment'
    ? db.fieldEquipment.findFirst({ where, select: { name: true } })
    : db.fieldOperator.findFirst({ where, select: { name: true } });
}
