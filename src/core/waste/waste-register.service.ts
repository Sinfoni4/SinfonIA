import { AuditService } from '../../data/services/audit.service.js';
import { parseIsoDate, todayInRome, toIsoDate } from '../compliance/compliance.dates.js';
import { documentWhere } from '../land/land-tenure.js';

import { formReturnDue, storageDue, syncFormDeadline } from './waste-deadlines.js';
import { refreshSite, siteEntries, stockOf } from './waste-stock.js';
import {
  requireWaste,
  WASTE_PHYSICAL_STATE_LABELS,
  WasteError,
  type WasteActor,
} from './waste.service.js';

import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';
import type {
  PrismaClient,
  WasteFormState,
  WasteMovement,
  WastePhysicalState,
  WasteUnit,
} from '@prisma/client';

/**
 * Fase 7B-2 (AGR-09): what happens to the waste of a site.
 *
 * - The register of loads and unloads, numbered by site and year. A line is never changed or
 *   deleted (DB trigger): a wrong one is voided with a reason. Only a type whose EER code a person
 *   confirmed can be written; its code, hazard and physical state are copied on the line.
 * - The stock and the temporary storage, from the register: for a site kept by time, the oldest
 *   waste still in has to leave within 3 months (a deadline in the calendar).
 * - The FIRs as the company writes them (SinfonIA neither issues nor stamps them): checked against
 *   the transporter and the plant on the day of the transport, with warnings a person accepts; the
 *   unload is written in the register, and the fourth copy is awaited within 3 months.
 * - The deliveries without FIR to a collection circuit or centre, with their receipt.
 */

type Db = PrismaClient;

export const WASTE_MOVEMENT_LABELS: Record<WasteMovement, string> = {
  LOAD: 'Carico',
  UNLOAD: 'Scarico',
};

export const WASTE_UNIT_LABELS: Record<WasteUnit, string> = { KG: 'kg', L: 'litri' };

export const WASTE_FORM_STATE_LABELS: Record<WasteFormState, string> = {
  OPEN: 'In attesa della quarta copia',
  RETURNED: 'Quarta copia ricevuta',
  CANCELLED: 'Annullato',
};

const MOVEMENTS = Object.keys(WASTE_MOVEMENT_LABELS) as WasteMovement[];
const UNITS = Object.keys(WASTE_UNIT_LABELS) as WasteUnit[];
const OPERATION = /^(R(1[0-3]|[1-9])|D(1[0-5]|[1-9]))$/;
const HAZARD_CLASS = /^HP(1[0-5]|[1-9])$/;
const MAX_TEXT = 500;
const MAX_NOTE = 2000;
const QUANTITY = /^\d{1,9}(\.\d{1,3})?$/;
/** A storage deadline is shown as near within this many days. */
const NEAR_DAYS = 15;

// --- helpers ------------------------------------------------------------------------------------

function textOf(value: string | null | undefined, label: string, max = MAX_TEXT): string | null {
  const clean = (value ?? '').trim();
  if (clean.length > max) throw new WasteError(`${label}: al massimo ${max} caratteri`);
  return clean || null;
}

function reasonOf(value: string | null | undefined, label: string): string {
  const clean = textOf(value, label, MAX_NOTE);
  if (!clean || clean.length < 3) throw new WasteError(`${label}: scrivi il motivo`);
  return clean;
}

function dayOf(value: string | null | undefined, label: string): Date {
  const day = value ? parseIsoDate(value) : null;
  if (!day) throw new WasteError(`${label}: data non valida`);
  return day;
}

function notInFuture(day: Date, today: string, label: string) {
  if (toIsoDate(day) > today) throw new WasteError(`${label}: la data è nel futuro`);
}

function quantityOf(value: string | number | null | undefined, label = 'Quantità'): string {
  const text = String(value ?? '')
    .trim()
    .replace(',', '.');
  if (!QUANTITY.test(text) || Number(text) <= 0) {
    throw new WasteError(`${label}: scrivi un numero maggiore di zero (al massimo 3 decimali)`);
  }
  return text;
}

function unitOf(value: string | null | undefined): WasteUnit {
  if (!value || !UNITS.includes(value as WasteUnit)) throw new WasteError('Unità non valida');
  return value as WasteUnit;
}

function operationOf(value: string | null | undefined, required: boolean): string | null {
  const op = (value ?? '').trim().toUpperCase();
  if (!op) {
    if (required) throw new WasteError('Scrivi l’operazione di destino (R1…R13, D1…D15)');
    return null;
  }
  if (!OPERATION.test(op)) throw new WasteError(`Operazione di destino non valida: «${op}»`);
  return op;
}

const italian = (d: Date) => toIsoDate(d).split('-').reverse().join('/');
const num = (d: { toString(): string } | string | number) => Number(d.toString());
const fmt = (n: number) => String(Math.round(n * 1000) / 1000);

async function audit(tx: PrismaTx, actor: WasteActor, eventType: string, payload: object) {
  await new AuditService(tx).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType,
    payload: actor.actorOrgId ? { ...payload, actorOrgId: actor.actorOrgId } : payload,
  });
}

async function documentOf(
  tx: PrismaTx,
  actor: WasteActor,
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
  if (!found) throw new WasteError('Documento non trovato nell’archivio');
  return found.id;
}

async function siteOf(tx: PrismaLike, actor: WasteActor, id: string | undefined) {
  const site = id ? await tx.wasteSite.findFirst({ where: { id, orgId: actor.orgId } }) : null;
  if (!site) throw new WasteError('Sede non trovata', 404, 'WASTE_SITE_NOT_FOUND');
  if (site.archivedAt) throw new WasteError('La sede è archiviata', 409, 'WASTE_ARCHIVED');
  return site;
}

/** A type of the company, not archived, of this site (or of every site), with a confirmed code. */
async function confirmedTypeOf(
  tx: PrismaLike,
  actor: WasteActor,
  id: string | undefined,
  siteId: string,
) {
  const t = id ? await tx.wasteType.findFirst({ where: { id, orgId: actor.orgId } }) : null;
  if (!t) throw new WasteError('Tipologia non trovata', 404, 'WASTE_TYPE_NOT_FOUND');
  if (t.archivedAt) throw new WasteError('La tipologia è archiviata', 409, 'WASTE_ARCHIVED');
  if (t.siteId && t.siteId !== siteId) {
    throw new WasteError('La tipologia è di un’altra sede');
  }
  if (!t.eerCode || !t.confirmedAt || t.hazardous === null) {
    throw new WasteError(
      'Il codice EER di questa tipologia non è ancora confermato: confermalo prima di scrivere nel registro',
      409,
      'WASTE_TYPE_UNCONFIRMED',
    );
  }
  return t as typeof t & { eerCode: string; hazardous: boolean };
}

/** The next number of the register of a site in a year (the site row is locked first). */
async function nextNumber(tx: PrismaTx, siteId: string, year: number): Promise<number> {
  await tx.$queryRaw`SELECT id FROM waste_site WHERE id = ${siteId}::uuid FOR UPDATE`;
  const last = await tx.wasteRegisterEntry.aggregate({
    where: { siteId, year },
    _max: { number: true },
  });
  return (last._max.number ?? 0) + 1;
}

type EntryWrite = {
  siteId: string;
  type: {
    id: string;
    eerCode: string;
    hazardous: boolean;
    physicalState: WastePhysicalState | null;
  };
  movement: WasteMovement;
  operationOn: Date;
  quantity: string;
  unit: WasteUnit;
  destinationOp?: string | null;
  formId?: string | null;
  deliveryId?: string | null;
  notes?: string | null;
};

async function writeEntry(tx: PrismaTx, actor: WasteActor, e: EntryWrite, now: Date) {
  const year = e.operationOn.getUTCFullYear();
  const number = await nextNumber(tx, e.siteId, year);
  return tx.wasteRegisterEntry.create({
    data: {
      orgId: actor.orgId,
      siteId: e.siteId,
      typeId: e.type.id,
      year,
      number,
      movement: e.movement,
      operationOn: e.operationOn,
      quantity: e.quantity,
      unit: e.unit,
      eerCode: e.type.eerCode,
      hazardous: e.type.hazardous,
      physicalState: e.type.physicalState,
      destinationOp: e.destinationOp ?? null,
      formId: e.formId ?? null,
      deliveryId: e.deliveryId ?? null,
      notes: e.notes ?? null,
      createdBy: actor.userId,
      createdAt: now,
    },
  });
}

// --- stock --------------------------------------------------------------------------------------

export type StockView = {
  siteId: string;
  siteName: string;
  typeId: string;
  typeDescription: string;
  eerCode: string | null;
  hazardous: boolean | null;
  unit: WasteUnit;
  unitLabel: string;
  loaded: string;
  unloaded: string;
  balance: string;
  oldestOn: string | null;
  /** For a site kept by time: when the oldest waste has to leave. */
  leaveBy: string | null;
  warnings: string[];
};

export async function getWasteStock(
  db: Db,
  actor: WasteActor,
  now = new Date(),
): Promise<StockView[]> {
  await requireWaste(db, actor.orgId);
  const today = todayInRome(now);
  const [entries, sites, types] = await Promise.all([
    siteEntries(db, actor.orgId),
    db.wasteSite.findMany({ where: { orgId: actor.orgId } }),
    db.wasteType.findMany({ where: { orgId: actor.orgId } }),
  ]);
  const siteById = new Map(sites.map((s) => [s.id, s]));
  const typeById = new Map(types.map((t) => [t.id, t]));
  return stockOf(entries)
    .filter((l) => Math.abs(l.balance) > 1e-9 || l.loaded > 0)
    .map((l) => {
      const site = siteById.get(l.siteId)!;
      const type = typeById.get(l.typeId)!;
      const warnings: string[] = [];
      let leaveBy: string | null = null;
      if (l.balance < 0) {
        warnings.push('Gli scarichi superano i carichi: manca un carico nel registro');
      }
      if (l.balance > 0 && l.oldestOn && site.storageCriterion === 'TIME') {
        const due = storageDue(l.oldestOn);
        leaveBy = toIsoDate(due);
        const days = Math.round((Date.parse(leaveBy) - Date.parse(today)) / 86_400_000);
        if (leaveBy < today)
          warnings.push(`Deposito temporaneo oltre i 3 mesi dal ${italian(due)}`);
        else if (days <= NEAR_DAYS)
          warnings.push(`Da avviare a recupero o smaltimento entro il ${italian(due)}`);
      }
      return {
        siteId: l.siteId,
        siteName: site.name,
        typeId: l.typeId,
        typeDescription: type.description,
        eerCode: type.eerCode,
        hazardous: type.hazardous,
        unit: l.unit,
        unitLabel: WASTE_UNIT_LABELS[l.unit],
        loaded: fmt(l.loaded),
        unloaded: fmt(l.unloaded),
        balance: fmt(l.balance),
        oldestOn: l.oldestOn ? toIsoDate(l.oldestOn) : null,
        leaveBy,
        warnings,
      };
    })
    .sort(
      (a, b) =>
        a.siteName.localeCompare(b.siteName) || a.typeDescription.localeCompare(b.typeDescription),
    );
}

// --- the register -------------------------------------------------------------------------------

export type RegisterEntryView = {
  id: string;
  siteId: string;
  siteName: string;
  typeId: string;
  typeDescription: string;
  year: number;
  number: number;
  movement: WasteMovement;
  movementLabel: string;
  operationOn: string;
  quantity: string;
  unit: WasteUnit;
  unitLabel: string;
  eerCode: string;
  hazardous: boolean;
  physicalState: WastePhysicalState | null;
  physicalStateLabel: string | null;
  destinationOp: string | null;
  form: { id: string; number: string } | null;
  deliveryId: string | null;
  notes: string | null;
  createdAt: string;
  voided: { at: string; reason: string } | null;
};

export async function listWasteRegister(
  db: Db,
  actor: WasteActor,
  filter: { siteId?: string; year?: number },
): Promise<RegisterEntryView[]> {
  await requireWaste(db, actor.orgId);
  const rows = await db.wasteRegisterEntry.findMany({
    where: {
      orgId: actor.orgId,
      ...(filter.siteId ? { siteId: filter.siteId } : {}),
      ...(filter.year ? { year: filter.year } : {}),
    },
    include: {
      site: { select: { name: true } },
      type: { select: { description: true } },
      form: { select: { id: true, number: true } },
    },
    orderBy: [{ siteId: 'asc' }, { year: 'desc' }, { number: 'desc' }],
    take: 1000,
  });
  return rows.map((r) => ({
    id: r.id,
    siteId: r.siteId,
    siteName: r.site.name,
    typeId: r.typeId,
    typeDescription: r.type.description,
    year: r.year,
    number: r.number,
    movement: r.movement,
    movementLabel: WASTE_MOVEMENT_LABELS[r.movement],
    operationOn: toIsoDate(r.operationOn),
    quantity: fmt(num(r.quantity)),
    unit: r.unit,
    unitLabel: WASTE_UNIT_LABELS[r.unit],
    eerCode: r.eerCode,
    hazardous: r.hazardous,
    physicalState: r.physicalState,
    physicalStateLabel: r.physicalState ? WASTE_PHYSICAL_STATE_LABELS[r.physicalState] : null,
    destinationOp: r.destinationOp,
    form: r.form ? { id: r.form.id, number: r.form.number } : null,
    deliveryId: r.deliveryId,
    notes: r.notes,
    createdAt: r.createdAt.toISOString(),
    voided: r.voidedAt ? { at: r.voidedAt.toISOString(), reason: r.voidReason ?? '' } : null,
  }));
}

export type RegisterEntryInput = {
  siteId?: string;
  typeId?: string;
  movement?: string;
  operationOn?: string;
  quantity?: string | number;
  unit?: string;
  destinationOp?: string | null;
  notes?: string | null;
};

/**
 * A line written by hand: a load (the waste is produced and goes into storage) or an unload that
 * did not go through a FIR or delivery of SinfonIA (with its note).
 */
export async function addWasteRegisterEntry(
  db: Db,
  actor: WasteActor,
  input: RegisterEntryInput,
  now = new Date(),
): Promise<{ id: string; year: number; number: number }> {
  await requireWaste(db, actor.orgId);
  const today = todayInRome(now);
  if (!input.movement || !MOVEMENTS.includes(input.movement as WasteMovement)) {
    throw new WasteError('Scegli carico o scarico');
  }
  const movement = input.movement as WasteMovement;
  const operationOn = dayOf(input.operationOn, 'Data dell’operazione');
  notInFuture(operationOn, today, 'Data dell’operazione');
  const quantity = quantityOf(input.quantity);
  const unit = unitOf(input.unit);
  const destinationOp = movement === 'UNLOAD' ? operationOf(input.destinationOp, false) : null;
  const notes = textOf(input.notes, 'Annotazioni', MAX_NOTE);
  if (movement === 'UNLOAD' && !notes) {
    throw new WasteError(
      'Uno scarico scritto a mano ha bisogno di un’annotazione (per i trasporti usa il FIR, per i conferimenti senza FIR la scheda «Conferimenti»)',
    );
  }
  return db.$transaction(async (tx) => {
    const site = await siteOf(tx, actor, input.siteId);
    const type = await confirmedTypeOf(tx, actor, input.typeId, site.id);
    const row = await writeEntry(
      tx,
      actor,
      { siteId: site.id, type, movement, operationOn, quantity, unit, destinationOp, notes },
      now,
    );
    await refreshSite(tx, actor, site.id, now);
    await audit(tx, actor, 'WASTE_REGISTER_ENTRY_ADDED', {
      entryId: row.id,
      siteId: site.id,
      movement,
      number: `${row.number}/${row.year}`,
      eerCode: type.eerCode,
      quantity,
      unit,
    });
    return { id: row.id, year: row.year, number: row.number };
  });
}

/** A wrong line is voided with a reason; the lines of a FIR or delivery go with them. */
export async function voidWasteRegisterEntry(
  db: Db,
  actor: WasteActor,
  id: string,
  input: { reason?: string },
  now = new Date(),
): Promise<{ id: string }> {
  await requireWaste(db, actor.orgId);
  const reason = reasonOf(input.reason, 'Annullamento');
  return db.$transaction(async (tx) => {
    const e = await tx.wasteRegisterEntry.findFirst({ where: { id, orgId: actor.orgId } });
    if (!e) throw new WasteError('Riga del registro non trovata', 404, 'WASTE_ENTRY_NOT_FOUND');
    if (e.voidedAt) throw new WasteError('La riga è già annullata', 409, 'WASTE_VOIDED');
    if (e.formId || e.deliveryId) {
      throw new WasteError(
        e.formId
          ? 'Questa riga viene da un FIR: annulla il FIR'
          : 'Questa riga viene da un conferimento: annulla il conferimento',
        409,
        'WASTE_ENTRY_LINKED',
      );
    }
    await tx.wasteRegisterEntry.update({
      where: { id },
      data: { voidedAt: now, voidedBy: actor.userId, voidReason: reason },
    });
    await refreshSite(tx, actor, e.siteId, now);
    await audit(tx, actor, 'WASTE_REGISTER_ENTRY_VOIDED', {
      entryId: id,
      number: `${e.number}/${e.year}`,
      reason,
    });
    return { id };
  });
}

async function voidLinked(
  tx: PrismaTx,
  actor: WasteActor,
  where: { formId: string } | { deliveryId: string },
  reason: string,
  now: Date,
) {
  await tx.wasteRegisterEntry.updateMany({
    where: { ...where, orgId: actor.orgId, voidedAt: null },
    data: { voidedAt: now, voidedBy: actor.userId, voidReason: reason },
  });
}

// --- FIR ----------------------------------------------------------------------------------------

export type WasteFormView = {
  id: string;
  siteId: string;
  siteName: string;
  typeId: string;
  typeDescription: string;
  number: string;
  transportOn: string;
  quantity: string;
  unit: WasteUnit;
  unitLabel: string;
  estimated: boolean;
  eerCode: string;
  hazardous: boolean;
  physicalStateLabel: string | null;
  hazardClasses: string[];
  destinationOp: string;
  transporter: { id: string; name: string } | null;
  ownTransport: boolean;
  plant: { id: string; name: string };
  intermediary: { id: string; name: string } | null;
  vehiclePlate: string | null;
  warnings: string[];
  state: WasteFormState;
  stateLabel: string;
  returnDueOn: string;
  returnedOn: string | null;
  acceptedQuantity: string | null;
  /** The quantity accepted by the plant differs from the one written. */
  quantityDiffers: boolean;
  overdue: boolean;
  document: { id: string; title: string } | null;
  returnDocument: { id: string; title: string } | null;
  notes: string | null;
  cancelReason: string | null;
  createdAt: string;
};

export async function listWasteForms(
  db: Db,
  actor: WasteActor,
  now = new Date(),
): Promise<WasteFormView[]> {
  await requireWaste(db, actor.orgId);
  const today = todayInRome(now);
  const rows = await db.wasteForm.findMany({
    where: { orgId: actor.orgId },
    include: {
      site: { select: { name: true } },
      type: { select: { description: true } },
      transporter: { select: { id: true, name: true } },
      plant: { select: { id: true, name: true } },
      intermediary: { select: { id: true, name: true } },
      document: { select: { id: true, title: true } },
      returnDocument: { select: { id: true, title: true } },
    },
    orderBy: [{ transportOn: 'desc' }, { createdAt: 'desc' }],
    take: 500,
  });
  return rows.map((f) => {
    const accepted = f.acceptedQuantity === null ? null : num(f.acceptedQuantity);
    return {
      id: f.id,
      siteId: f.siteId,
      siteName: f.site.name,
      typeId: f.typeId,
      typeDescription: f.type.description,
      number: f.number,
      transportOn: toIsoDate(f.transportOn),
      quantity: fmt(num(f.quantity)),
      unit: f.unit,
      unitLabel: WASTE_UNIT_LABELS[f.unit],
      estimated: f.estimated,
      eerCode: f.eerCode,
      hazardous: f.hazardous,
      physicalStateLabel: f.physicalState ? WASTE_PHYSICAL_STATE_LABELS[f.physicalState] : null,
      hazardClasses: f.hazardClasses,
      destinationOp: f.destinationOp,
      transporter: f.transporter,
      ownTransport: f.ownTransport,
      plant: f.plant,
      intermediary: f.intermediary,
      vehiclePlate: f.vehiclePlate,
      warnings: f.warnings,
      state: f.state,
      stateLabel: WASTE_FORM_STATE_LABELS[f.state],
      returnDueOn: toIsoDate(f.returnDueOn),
      returnedOn: f.returnedOn ? toIsoDate(f.returnedOn) : null,
      acceptedQuantity: accepted === null ? null : fmt(accepted),
      quantityDiffers: accepted !== null && Math.abs(accepted - num(f.quantity)) > 1e-9,
      overdue: f.state === 'OPEN' && toIsoDate(f.returnDueOn) < today,
      document: f.document,
      returnDocument: f.returnDocument,
      notes: f.notes,
      cancelReason: f.cancelReason,
      createdAt: f.createdAt.toISOString(),
    };
  });
}

export type WasteFormInput = {
  siteId?: string;
  typeId?: string;
  number?: string;
  transportOn?: string;
  quantity?: string | number;
  unit?: string;
  estimated?: boolean;
  hazardClasses?: string[];
  destinationOp?: string;
  transporterId?: string | null;
  ownTransport?: boolean;
  plantId?: string;
  intermediaryId?: string | null;
  vehiclePlate?: string | null;
  documentId?: string | null;
  notes?: string | null;
  /** The person read the warnings and saves anyway. */
  acceptWarnings?: boolean;
};

const after = (expires: Date | null, on: Date) =>
  expires !== null && expires.getTime() < on.getTime();

/**
 * A FIR as written by the company. Checked on the day of the transport: the transporter (Albo,
 * category 5 for hazardous waste), the plant (authorization, codes accepted, operation) and the
 * stock. The warnings stop the saving until a person accepts them; the unload goes in the register.
 */
export async function createWasteForm(
  db: Db,
  actor: WasteActor,
  input: WasteFormInput,
  now = new Date(),
): Promise<{ id: string; entryId: string; warnings: string[] }> {
  await requireWaste(db, actor.orgId);
  const today = todayInRome(now);
  const number = textOf(input.number, 'Numero del FIR', 60);
  if (!number) throw new WasteError('Scrivi il numero del FIR');
  const transportOn = dayOf(input.transportOn, 'Data del trasporto');
  notInFuture(transportOn, today, 'Data del trasporto');
  const quantity = quantityOf(input.quantity);
  const unit = unitOf(input.unit);
  const destinationOp = operationOf(input.destinationOp, true)!;
  const ownTransport = input.ownTransport === true;
  const vehiclePlate = textOf(input.vehiclePlate, 'Targa', 20);
  const notes = textOf(input.notes, 'Note', MAX_NOTE);
  const hazardClasses = [
    ...new Set((input.hazardClasses ?? []).map((c) => c.trim().toUpperCase()).filter(Boolean)),
  ];
  const badClass = hazardClasses.find((c) => !HAZARD_CLASS.test(c));
  if (badClass) throw new WasteError(`Caratteristica di pericolo non valida: «${badClass}»`);
  if (!ownTransport && !input.transporterId) {
    throw new WasteError('Scegli il trasportatore, o indica il trasporto in conto proprio');
  }
  return db.$transaction(async (tx) => {
    const site = await siteOf(tx, actor, input.siteId);
    const type = await confirmedTypeOf(tx, actor, input.typeId, site.id);
    if (hazardClasses.length > 0 && !type.hazardous) {
      throw new WasteError('Le caratteristiche di pericolo valgono solo per un rifiuto pericoloso');
    }
    const partner = async (id: string | null | undefined, kind: string, label: string) => {
      if (!id) return null;
      const p = await tx.wastePartner.findFirst({ where: { id, orgId: actor.orgId } });
      if (!p || p.kind !== kind) throw new WasteError(`${label} non trovato`);
      if (p.archivedAt) throw new WasteError(`${label} archiviato`, 409, 'WASTE_ARCHIVED');
      return p;
    };
    const plant = await partner(input.plantId, 'PLANT', 'Impianto di destinazione');
    if (!plant) throw new WasteError('Scegli l’impianto di destinazione');
    const transporter = ownTransport
      ? null
      : await partner(input.transporterId, 'TRANSPORTER', 'Trasportatore');
    const intermediary = await partner(input.intermediaryId, 'INTERMEDIARY', 'Intermediario');
    const duplicate = await tx.wasteForm.findFirst({
      where: { orgId: actor.orgId, number },
      select: { id: true },
    });
    if (duplicate) throw new WasteError(`C’è già un FIR n. ${number}`, 409, 'WASTE_FORM_EXISTS');

    const warnings: string[] = [];
    const on = italian(transportOn);
    if (transporter) {
      if (!transporter.alboNumber) {
        warnings.push(`${transporter.name}: manca il numero di iscrizione all’Albo`);
      }
      if (after(transporter.alboExpiresOn, transportOn)) {
        warnings.push(
          `${transporter.name}: iscrizione all’Albo scaduta il ${italian(transporter.alboExpiresOn!)} (trasporto del ${on})`,
        );
      }
      if (type.hazardous && !transporter.alboCategories.some((c) => c.startsWith('5'))) {
        warnings.push(
          `${transporter.name}: per un rifiuto pericoloso serve la categoria 5 dell’Albo`,
        );
      }
    } else {
      warnings.push(
        'Trasporto in conto proprio: verifica l’iscrizione all’Albo (categoria 2-bis) e i limiti di quantità',
      );
    }
    if (!plant.authorizationNumber) {
      warnings.push(`${plant.name}: manca il numero dell’autorizzazione`);
    }
    if (after(plant.authorizationExpiresOn, transportOn)) {
      warnings.push(
        `${plant.name}: autorizzazione scaduta il ${italian(plant.authorizationExpiresOn!)} (trasporto del ${on})`,
      );
    }
    if (plant.acceptedEer.length > 0 && !plant.acceptedEer.includes(type.eerCode)) {
      warnings.push(`${plant.name}: il codice ${type.eerCode} non è tra quelli accettati`);
    }
    if (plant.operations.length > 0 && !plant.operations.includes(destinationOp)) {
      warnings.push(`${plant.name}: l’operazione ${destinationOp} non è tra quelle autorizzate`);
    }
    if (intermediary && after(intermediary.alboExpiresOn, transportOn)) {
      warnings.push(
        `${intermediary.name}: iscrizione all’Albo scaduta il ${italian(intermediary.alboExpiresOn!)}`,
      );
    }
    const stock = stockOf(await siteEntries(tx, actor.orgId, site.id)).find(
      (l) => l.typeId === type.id && l.unit === unit,
    );
    if ((stock?.balance ?? 0) < Number(quantity)) {
      warnings.push(
        `La quantità supera la giacenza registrata (${fmt(stock?.balance ?? 0)} ${WASTE_UNIT_LABELS[unit]}): manca un carico nel registro?`,
      );
    }
    if (warnings.length > 0 && input.acceptWarnings !== true) {
      throw new WasteError(
        `Controlla prima di salvare: ${warnings.join('; ')}`,
        409,
        'WASTE_FORM_WARNINGS',
      );
    }
    const documentId = await documentOf(tx, actor, input.documentId);
    const form = await tx.wasteForm.create({
      data: {
        orgId: actor.orgId,
        siteId: site.id,
        typeId: type.id,
        number,
        transportOn,
        quantity,
        unit,
        estimated: input.estimated === true,
        eerCode: type.eerCode,
        hazardous: type.hazardous,
        physicalState: type.physicalState,
        hazardClasses,
        destinationOp,
        transporterId: transporter?.id ?? null,
        ownTransport,
        plantId: plant.id,
        intermediaryId: intermediary?.id ?? null,
        vehiclePlate,
        warnings,
        returnDueOn: formReturnDue(transportOn),
        documentId,
        notes,
        createdBy: actor.userId,
        createdAt: now,
      },
    });
    const entry = await writeEntry(
      tx,
      actor,
      {
        siteId: site.id,
        type,
        movement: 'UNLOAD',
        operationOn: transportOn,
        quantity,
        unit,
        destinationOp,
        formId: form.id,
        notes: `FIR n. ${number}`,
      },
      now,
    );
    await syncFormDeadline(tx, actor, form, now);
    await refreshSite(tx, actor, site.id, now);
    await audit(tx, actor, 'WASTE_FORM_CREATED', {
      formId: form.id,
      number,
      siteId: site.id,
      eerCode: type.eerCode,
      quantity,
      unit,
      warnings: warnings.length,
    });
    return { id: form.id, entryId: entry.id, warnings };
  });
}

async function formOf(tx: PrismaLike, actor: WasteActor, id: string) {
  const f = await tx.wasteForm.findFirst({ where: { id, orgId: actor.orgId } });
  if (!f) throw new WasteError('FIR non trovato', 404, 'WASTE_FORM_NOT_FOUND');
  return f;
}

export type ReturnFormInput = {
  returnedOn?: string;
  acceptedQuantity?: string | number | null;
  documentId?: string | null;
};

/** The fourth copy is back: the date, the quantity accepted by the plant and the copy itself. */
export async function returnWasteForm(
  db: Db,
  actor: WasteActor,
  id: string,
  input: ReturnFormInput,
  now = new Date(),
): Promise<{ id: string; quantityDiffers: boolean }> {
  await requireWaste(db, actor.orgId);
  const today = todayInRome(now);
  const returnedOn = dayOf(input.returnedOn, 'Data di ritorno della quarta copia');
  notInFuture(returnedOn, today, 'Data di ritorno della quarta copia');
  const accepted =
    input.acceptedQuantity === null ||
    input.acceptedQuantity === undefined ||
    input.acceptedQuantity === ''
      ? null
      : quantityOf(input.acceptedQuantity, 'Quantità accettata');
  return db.$transaction(async (tx) => {
    const f = await formOf(tx, actor, id);
    if (f.state !== 'OPEN') {
      throw new WasteError(
        `Il FIR è già «${WASTE_FORM_STATE_LABELS[f.state]}»`,
        409,
        'WASTE_FORM_CLOSED',
      );
    }
    if (returnedOn.getTime() < f.transportOn.getTime()) {
      throw new WasteError('La quarta copia non può tornare prima del trasporto');
    }
    const returnDocumentId = await documentOf(tx, actor, input.documentId);
    const updated = await tx.wasteForm.update({
      where: { id },
      data: { state: 'RETURNED', returnedOn, acceptedQuantity: accepted, returnDocumentId },
    });
    await syncFormDeadline(tx, actor, updated, now);
    const quantityDiffers =
      accepted !== null && Math.abs(Number(accepted) - num(f.quantity)) > 1e-9;
    await audit(tx, actor, 'WASTE_FORM_RETURNED', {
      formId: id,
      number: f.number,
      late: toIsoDate(returnedOn) > toIsoDate(f.returnDueOn),
      quantityDiffers,
    });
    return { id, quantityDiffers };
  });
}

/** A FIR of a transport that did not happen: cancelled with a reason, its unload voided. */
export async function cancelWasteForm(
  db: Db,
  actor: WasteActor,
  id: string,
  input: { reason?: string },
  now = new Date(),
): Promise<{ id: string }> {
  await requireWaste(db, actor.orgId);
  const reason = reasonOf(input.reason, 'Annullamento del FIR');
  return db.$transaction(async (tx) => {
    const f = await formOf(tx, actor, id);
    if (f.state !== 'OPEN') {
      throw new WasteError(
        `Il FIR è già «${WASTE_FORM_STATE_LABELS[f.state]}»`,
        409,
        'WASTE_FORM_CLOSED',
      );
    }
    const updated = await tx.wasteForm.update({
      where: { id },
      data: { state: 'CANCELLED', cancelReason: reason },
    });
    await voidLinked(tx, actor, { formId: id }, `FIR annullato: ${reason}`, now);
    await syncFormDeadline(tx, actor, updated, now);
    await refreshSite(tx, actor, f.siteId, now);
    await audit(tx, actor, 'WASTE_FORM_CANCELLED', { formId: id, number: f.number, reason });
    return { id };
  });
}

// --- deliveries without FIR ---------------------------------------------------------------------

export type WasteDeliveryView = {
  id: string;
  siteId: string;
  siteName: string;
  typeId: string;
  typeDescription: string;
  eerCode: string | null;
  partner: { id: string; name: string; kind: string };
  deliveredOn: string;
  quantity: string;
  unit: WasteUnit;
  unitLabel: string;
  receiptNumber: string | null;
  document: { id: string; title: string } | null;
  notes: string | null;
  cancelled: { at: string; reason: string } | null;
  createdAt: string;
};

export async function listWasteDeliveries(db: Db, actor: WasteActor): Promise<WasteDeliveryView[]> {
  await requireWaste(db, actor.orgId);
  const rows = await db.wasteDelivery.findMany({
    where: { orgId: actor.orgId },
    include: {
      site: { select: { name: true } },
      type: { select: { description: true, eerCode: true } },
      partner: { select: { id: true, name: true, kind: true } },
      document: { select: { id: true, title: true } },
    },
    orderBy: [{ deliveredOn: 'desc' }, { createdAt: 'desc' }],
    take: 500,
  });
  return rows.map((d) => ({
    id: d.id,
    siteId: d.siteId,
    siteName: d.site.name,
    typeId: d.typeId,
    typeDescription: d.type.description,
    eerCode: d.type.eerCode,
    partner: d.partner,
    deliveredOn: toIsoDate(d.deliveredOn),
    quantity: fmt(num(d.quantity)),
    unit: d.unit,
    unitLabel: WASTE_UNIT_LABELS[d.unit],
    receiptNumber: d.receiptNumber,
    document: d.document,
    notes: d.notes,
    cancelled: d.cancelledAt
      ? { at: d.cancelledAt.toISOString(), reason: d.cancelReason ?? '' }
      : null,
    createdAt: d.createdAt.toISOString(),
  }));
}

export type WasteDeliveryInput = {
  siteId?: string;
  typeId?: string;
  partnerId?: string;
  deliveredOn?: string;
  quantity?: string | number;
  unit?: string;
  receiptNumber?: string | null;
  documentId?: string | null;
  notes?: string | null;
};

/** A delivery to a collection circuit or centre, with its receipt: the unload goes in the register. */
export async function createWasteDelivery(
  db: Db,
  actor: WasteActor,
  input: WasteDeliveryInput,
  now = new Date(),
): Promise<{ id: string; entryId: string }> {
  await requireWaste(db, actor.orgId);
  const today = todayInRome(now);
  const deliveredOn = dayOf(input.deliveredOn, 'Data del conferimento');
  notInFuture(deliveredOn, today, 'Data del conferimento');
  const quantity = quantityOf(input.quantity);
  const unit = unitOf(input.unit);
  const receiptNumber = textOf(input.receiptNumber, 'Numero della ricevuta', 60);
  const notes = textOf(input.notes, 'Note', MAX_NOTE);
  return db.$transaction(async (tx) => {
    const site = await siteOf(tx, actor, input.siteId);
    const type = await confirmedTypeOf(tx, actor, input.typeId, site.id);
    const partner = input.partnerId
      ? await tx.wastePartner.findFirst({ where: { id: input.partnerId, orgId: actor.orgId } })
      : null;
    if (!partner || !['CIRCUIT', 'COLLECTION_CENTER'].includes(partner.kind)) {
      throw new WasteError('Scegli un circuito organizzato di raccolta o un centro di raccolta');
    }
    if (partner.archivedAt) throw new WasteError('Il soggetto è archiviato', 409, 'WASTE_ARCHIVED');
    const documentId = await documentOf(tx, actor, input.documentId);
    const delivery = await tx.wasteDelivery.create({
      data: {
        orgId: actor.orgId,
        siteId: site.id,
        typeId: type.id,
        partnerId: partner.id,
        deliveredOn,
        quantity,
        unit,
        receiptNumber,
        documentId,
        notes,
        createdBy: actor.userId,
        createdAt: now,
      },
    });
    const entry = await writeEntry(
      tx,
      actor,
      {
        siteId: site.id,
        type,
        movement: 'UNLOAD',
        operationOn: deliveredOn,
        quantity,
        unit,
        deliveryId: delivery.id,
        notes:
          `Conferimento a ${partner.name}${receiptNumber ? `, ricevuta n. ${receiptNumber}` : ''}`.slice(
            0,
            MAX_NOTE,
          ),
      },
      now,
    );
    await refreshSite(tx, actor, site.id, now);
    await audit(tx, actor, 'WASTE_DELIVERY_CREATED', {
      deliveryId: delivery.id,
      siteId: site.id,
      partner: partner.name,
      eerCode: type.eerCode,
      quantity,
      unit,
    });
    return { id: delivery.id, entryId: entry.id };
  });
}

export async function cancelWasteDelivery(
  db: Db,
  actor: WasteActor,
  id: string,
  input: { reason?: string },
  now = new Date(),
): Promise<{ id: string }> {
  await requireWaste(db, actor.orgId);
  const reason = reasonOf(input.reason, 'Annullamento del conferimento');
  return db.$transaction(async (tx) => {
    const d = await tx.wasteDelivery.findFirst({ where: { id, orgId: actor.orgId } });
    if (!d) throw new WasteError('Conferimento non trovato', 404, 'WASTE_DELIVERY_NOT_FOUND');
    if (d.cancelledAt) throw new WasteError('Il conferimento è già annullato', 409, 'WASTE_VOIDED');
    await tx.wasteDelivery.update({
      where: { id },
      data: { cancelledAt: now, cancelReason: reason },
    });
    await voidLinked(tx, actor, { deliveryId: id }, `Conferimento annullato: ${reason}`, now);
    await refreshSite(tx, actor, d.siteId, now);
    await audit(tx, actor, 'WASTE_DELIVERY_CANCELLED', { deliveryId: id, reason });
    return { id };
  });
}
