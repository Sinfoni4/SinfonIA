import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { ExciseError } from './excise-rates.js';

import type { ExciseDateRule, ExcisePlantType, ExciseSupplier, PrismaClient } from '@prisma/client';

/**
 * Fase ART-A1-2a (ART-32): the catalog of the suppliers of diesel, one for the whole platform, kept
 * from the console. A supplier of many companies (a consortium, a network of stations) is entered
 * once. What matters for the refund is the kind of pump: at a road station the day of the
 * refuelling sets the rate; at an automatic pump for private use it is usually the day the fuel
 * reached the pump (e-DAS), as the «informativa» of ADM says. Archived, never deleted: the invoices
 * of Fase ART-A2 point to it.
 */

type Db = PrismaClient;

export type ExciseActor = { userId: string };

export const PLANT_TYPE_LABELS: Record<ExcisePlantType, string> = {
  ROAD: 'Impianto stradale',
  PRIVATE: 'Impianto privato (distribuzione automatica)',
};

/** ART-A2a: how the invoices of a supplier are read. */
export const READER_LABELS: Record<SupplierReader, string> = {
  SAVO: 'Formato SAVO (blocchi «Erogazioni Scheda … Targa …»)',
  GENERIC: 'Generico (righe di gasolio con la targa sulla riga; sempre da rivedere)',
};
export type SupplierReader = 'SAVO' | 'GENERIC';

export const DATE_RULE_LABELS: Record<ExciseDateRule, string> = {
  REFUEL: 'Giorno del rifornimento',
  EDAS: 'Giorno di arrivo del gasolio (e-DAS)',
};

/** Upper case, without spaces, dots or dashes; an Italian number may come with «IT» in front. */
export function normalizeVat(raw: string): string {
  const clean = raw.toUpperCase().replace(/[\s.\-_/]/g, '');
  return /^IT\d{11}$/.test(clean) ? clean.slice(2) : clean;
}

const VAT = /^[A-Z0-9]{8,14}$/;

export const SupplierInput = z
  .object({
    name: z.string().trim().min(2, 'Scrivi il nome del fornitore').max(200),
    vatNumber: z.string().trim().min(1, 'Scrivi la partita IVA').max(30),
    plantType: z.enum(['ROAD', 'PRIVATE']),
    dateRule: z.enum(['REFUEL', 'EDAS']).optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
    reader: z.enum(['SAVO', 'GENERIC']).optional(),
  })
  .strict();
export type SupplierInput = z.infer<typeof SupplierInput>;

export type SupplierView = {
  id: string;
  name: string;
  vatNumber: string;
  plantType: ExcisePlantType;
  plantLabel: string;
  dateRule: ExciseDateRule;
  dateRuleLabel: string;
  notes: string | null;
  reader: SupplierReader;
  readerLabel: string;
  archived: boolean;
  updatedAt: string;
};

function view(s: ExciseSupplier): SupplierView {
  return {
    id: s.id,
    name: s.name,
    vatNumber: s.vatNumber,
    plantType: s.plantType,
    plantLabel: PLANT_TYPE_LABELS[s.plantType],
    dateRule: s.dateRule,
    dateRuleLabel: DATE_RULE_LABELS[s.dateRule],
    notes: s.notes,
    reader: s.reader as SupplierReader,
    readerLabel: READER_LABELS[s.reader as SupplierReader] ?? s.reader,
    archived: s.archivedAt !== null,
    updatedAt: s.updatedAt.toISOString(),
  };
}

/** The values to save, checked: a road station always counts the day of the refuelling. */
function clean(input: SupplierInput) {
  const vatNumber = normalizeVat(input.vatNumber);
  if (!VAT.test(vatNumber)) {
    throw new ExciseError(
      'Partita IVA non valida: 11 cifre, oppure il codice del paese seguito dal numero',
      'EXCISE_SUPPLIER_INVALID',
    );
  }
  if (/^\d+$/.test(vatNumber) && vatNumber.length !== 11) {
    throw new ExciseError('Una partita IVA italiana ha 11 cifre', 'EXCISE_SUPPLIER_INVALID');
  }
  const dateRule: ExciseDateRule =
    input.plantType === 'ROAD' ? 'REFUEL' : (input.dateRule ?? 'EDAS');
  if (input.plantType === 'ROAD' && input.dateRule === 'EDAS') {
    throw new ExciseError(
      'Per un impianto stradale conta il giorno del rifornimento',
      'EXCISE_SUPPLIER_INVALID',
    );
  }
  return {
    name: input.name,
    vatNumber,
    plantType: input.plantType,
    dateRule,
    notes: input.notes?.trim() || null,
    ...(input.reader ? { reader: input.reader } : {}),
  };
}

const duplicate = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
    ? new ExciseError(
        'Esiste già un fornitore con questa partita IVA',
        'EXCISE_SUPPLIER_DUPLICATE',
        409,
      )
    : err;

async function logPlatform(
  db: Db | Prisma.TransactionClient,
  actor: ExciseActor,
  action: string,
  name: string,
) {
  await db.platformAuditLog.create({
    data: { actorUserId: actor.userId, action, orgId: null, payload: { name } },
  });
}

export async function listSuppliers(
  db: Db,
  options: { archived?: boolean } = {},
): Promise<SupplierView[]> {
  const rows = await db.exciseSupplier.findMany({
    where: options.archived ? {} : { archivedAt: null },
    orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { name: 'asc' }],
  });
  return rows.map(view);
}

export async function createSupplier(
  db: Db,
  actor: ExciseActor,
  input: SupplierInput,
): Promise<SupplierView> {
  const data = clean(SupplierInput.parse(input));
  try {
    return await db.$transaction(async (tx) => {
      const created = await tx.exciseSupplier.create({
        data: { ...data, createdBy: actor.userId },
      });
      await logPlatform(tx, actor, 'EXCISE_SUPPLIER_CREATED', created.name);
      return view(created);
    });
  } catch (err: unknown) {
    throw duplicate(err);
  }
}

export async function updateSupplier(
  db: Db,
  actor: ExciseActor,
  id: string,
  input: SupplierInput,
): Promise<SupplierView> {
  const data = clean(SupplierInput.parse(input));
  try {
    return await db.$transaction(async (tx) => {
      const found = await tx.exciseSupplier.findUnique({ where: { id } });
      if (!found) {
        throw new ExciseError('Fornitore non trovato', 'EXCISE_SUPPLIER_NOT_FOUND', 404);
      }
      const updated = await tx.exciseSupplier.update({ where: { id }, data });
      await logPlatform(tx, actor, 'EXCISE_SUPPLIER_UPDATED', updated.name);
      return view(updated);
    });
  } catch (err: unknown) {
    throw duplicate(err);
  }
}

/** Archived suppliers leave the lists but keep their invoices; they can come back. */
export async function setSupplierArchived(
  db: Db,
  actor: ExciseActor,
  id: string,
  archived: boolean,
): Promise<SupplierView> {
  return db.$transaction(async (tx) => {
    const found = await tx.exciseSupplier.findUnique({ where: { id } });
    if (!found) throw new ExciseError('Fornitore non trovato', 'EXCISE_SUPPLIER_NOT_FOUND', 404);
    const updated = await tx.exciseSupplier.update({
      where: { id },
      data: { archivedAt: archived ? (found.archivedAt ?? new Date()) : null },
    });
    await logPlatform(
      tx,
      actor,
      archived ? 'EXCISE_SUPPLIER_ARCHIVED' : 'EXCISE_SUPPLIER_RESTORED',
      updated.name,
    );
    return view(updated);
  });
}
