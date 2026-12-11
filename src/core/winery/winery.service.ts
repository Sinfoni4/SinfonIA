import { Prisma } from '@prisma/client';

import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { sectorFeatureApplies } from '../../modules/sector-features.js';
import { parseIsoDate, todayInRome, toIsoDate } from '../compliance/compliance.dates.js';

import { ledgerOf } from './winery-balances.js';
import { contentOf } from './winery-ledger.js';
import {
  PRODUCT_CATEGORY_LABELS,
  WINERY_CATALOG,
  WINERY_LIMITS,
  WITH_DENOMINATION,
} from './winery.catalog.js';

import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';
import type { DocumentReach } from '../land/land-tenure.js';
import type { PrismaClient, WineColor, WineProductCategory, WineVesselKind } from '@prisma/client';

/**
 * Fase 7D-1 (AGR-04): the cellar and its registers, first part:
 *
 * - the cellars of the company, with the codes it writes (ICQRF, SIAN) and the day the register
 *   kept in SinfonIA starts from;
 * - the wine vessels of each cellar with their capacity, retired (never deleted) with a reason;
 * - the products (grapes, must, wine, PDO/PGI wine with its denomination);
 * - the opening stock of each vessel (or packaged), recorded once and only voided with a reason
 *   (trigger).
 *
 * SinfonIA prepares the data for the official telematic registers (SIAN) and sends nothing.
 * Operations, balances and registers come in 7D-2 and 7D-3.
 */

export const WINERY_FEATURE = 'winery';

export class WineryError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404 | 409 = 400,
    readonly code = 'WINERY_INVALID',
  ) {
    super(message);
    this.name = 'WineryError';
  }
}

export type WineryActor = {
  orgId: string;
  userId: string;
  /** The organization a delegate acts from (a CAA, a consultant). */
  actorOrgId?: string;
  /** Writes in the cellar (`winery.manage` on the company, or a delegation with UPDATE). */
  canManage?: boolean;
  /** Which documents of the archive can be attached to an operation (Fase 7D-2a). */
  documents?: DocumentReach;
  /**
   * Fase 7D-2b: manages HACCP on the company too (`food_safety.manage`, or a delegation with
   * UPDATE that covers HACCP): may create the HACCP lot of a bottling.
   */
  haccp?: boolean;
};

const MAX_WINERIES = 20;
const MAX_VESSELS = 500;
const MAX_PRODUCTS = 500;
const MAX_VARIETIES = 10;

// --- helpers ---------------------------------------------------------------------------------------

export function textOf(value: string | null | undefined, label: string, max = 300): string | null {
  const clean = (value ?? '').trim();
  if (clean.length > max) throw new WineryError(`${label}: al massimo ${max} caratteri`);
  return clean || null;
}

export function requiredText(value: string | null | undefined, label: string, max = 300): string {
  const clean = textOf(value, label, max);
  if (!clean) throw new WineryError(`${label}: obbligatorio`);
  return clean;
}

export function dayOf(value: string | null | undefined, label: string): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const day = parseIsoDate(value);
  if (!day) throw new WineryError(`${label}: data non valida`);
  return day;
}

/** Liters with at most two decimals, more than zero (a comma is a decimal point). */
export function litersOf(value: string | number | null | undefined, label: string): string {
  const text = String(value ?? '')
    .trim()
    .replace(',', '.');
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(text) || Number(text) <= 0) {
    throw new WineryError(`${label}: numero di litri non valido`);
  }
  return text;
}

const iso = (d: Date | null) => (d ? toIsoDate(d) : null);
const liters = (d: Prisma.Decimal) => d.toFixed(2);
/** «5.000,50 L», «225 L»: for the messages people read. */
function litersText(d: Prisma.Decimal | string): string {
  const [int = '0', dec = '00'] = new Prisma.Decimal(d).toFixed(2).split('.');
  return `${int.replace(/\B(?=(\d{3})+(?!\d))/g, '.')}${dec === '00' ? '' : `,${dec}`} L`;
}

export async function audit(tx: PrismaTx, actor: WineryActor, eventType: string, payload: object) {
  await new AuditService(tx).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType,
    payload: actor.actorOrgId ? { ...payload, actorOrgId: actor.actorOrgId } : payload,
  });
}

/** The function must be on, and of the sector of the company. */
export async function requireWinery(db: PrismaLike, orgId: string): Promise<void> {
  const org = await db.tenant.findUnique({
    where: { id: orgId },
    select: { module: true, enabledFeatures: true },
  });
  if (!org) throw new WineryError('Organizzazione non trovata', 404, 'WINERY_NOT_FOUND');
  if (
    !org.enabledFeatures.includes(WINERY_FEATURE) ||
    !sectorFeatureApplies(WINERY_FEATURE, org.module ?? '')
  ) {
    throw new WineryError(
      'La funzione «Cantina e registri vitivinicoli» non è attiva per questa organizzazione',
      403,
      'WINERY_FEATURE_OFF',
    );
  }
}

export async function wineryOf(tx: PrismaLike, actor: WineryActor, id: string) {
  const found = await tx.winery.findFirst({ where: { id, orgId: actor.orgId } });
  if (!found) throw new WineryError('Cantina non trovata', 404, 'WINERY_NOT_FOUND');
  return found;
}

export async function activeWineryOf(tx: PrismaTx, actor: WineryActor, id: string) {
  const found = await wineryOf(tx, actor, id);
  if (found.archivedAt) throw new WineryError('La cantina è archiviata', 409);
  return found;
}

export async function vesselOf(tx: PrismaTx, actor: WineryActor, id: string) {
  const found = await tx.wineVessel.findFirst({ where: { id, orgId: actor.orgId } });
  if (!found) throw new WineryError('Vaso non trovato', 404, 'WINERY_NOT_FOUND');
  return found;
}

export async function productOf(tx: PrismaTx, actor: WineryActor, id: string) {
  const found = await tx.wineProduct.findFirst({ where: { id, orgId: actor.orgId } });
  if (!found) throw new WineryError('Prodotto non trovato', 404, 'WINERY_NOT_FOUND');
  return found;
}

// --- views ---------------------------------------------------------------------------------------

export type OpeningStockView = {
  id: string;
  wineryId: string;
  vesselId: string | null;
  productId: string;
  productName: string;
  liters: string;
  onDate: string;
  notes: string | null;
  /** Recorded by a delegate (a CAA, a consultant). */
  viaDelegation: boolean;
  createdAt: Date;
  voidedAt: Date | null;
  voidReason: string | null;
};

export type VesselView = {
  id: string;
  wineryId: string;
  code: string;
  kind: WineVesselKind;
  material: string | null;
  capacityLiters: string;
  notes: string | null;
  retiredAt: Date | null;
  retiredReason: string | null;
  /** The opening stock in force, if any. */
  opening: OpeningStockView | null;
  warnings: string[];
};

export type WineryView = {
  id: string;
  name: string;
  address: string | null;
  municipality: string | null;
  province: string | null;
  icqrfCode: string | null;
  sianCode: string | null;
  registerStartOn: string | null;
  notes: string | null;
  archivedAt: Date | null;
  vessels: VesselView[];
  /** The packaged opening stock (not in a vessel) in force. */
  packaged: OpeningStockView[];
  /** Every opening stock voided, newest first. */
  voided: OpeningStockView[];
  warnings: string[];
};

export type ProductView = {
  id: string;
  name: string;
  category: WineProductCategory;
  denomination: string | null;
  vintage: number | null;
  varieties: string[];
  color: WineColor | null;
  organic: boolean;
  notes: string | null;
  /** Fase 7D-2b: liters per quintal of grapes the person wrote; a vinification above it warns. */
  yieldThreshold: string | null;
  archivedAt: Date | null;
};

export type WineryOverview = {
  limits: string;
  catalog: typeof WINERY_CATALOG;
  access: { canManage: boolean };
  wineries: WineryView[];
  products: ProductView[];
};

export async function getWineryOverview(
  db: PrismaClient,
  actor: WineryActor,
): Promise<WineryOverview> {
  await requireWinery(db, actor.orgId);
  const [wineries, vessels, products, stocks] = await Promise.all([
    db.winery.findMany({
      where: { orgId: actor.orgId },
      orderBy: [{ archivedAt: { sort: 'desc', nulls: 'first' } }, { name: 'asc' }],
    }),
    db.wineVessel.findMany({
      where: { orgId: actor.orgId },
      orderBy: [{ retiredAt: { sort: 'desc', nulls: 'first' } }, { code: 'asc' }],
    }),
    db.wineProduct.findMany({
      where: { orgId: actor.orgId },
      orderBy: [{ archivedAt: { sort: 'desc', nulls: 'first' } }, { name: 'asc' }],
    }),
    db.wineOpeningStock.findMany({
      where: { orgId: actor.orgId },
      orderBy: { createdAt: 'desc' },
    }),
  ]);
  const names = new Map(products.map((p) => [p.id, p.name]));
  const stockView = (s: (typeof stocks)[number]): OpeningStockView => ({
    id: s.id,
    wineryId: s.wineryId,
    vesselId: s.vesselId,
    productId: s.productId,
    productName: names.get(s.productId) ?? '—',
    liters: liters(s.liters),
    onDate: toIsoDate(s.onDate),
    notes: s.notes,
    viaDelegation: s.actorOrgId !== null,
    createdAt: s.createdAt,
    voidedAt: s.voidedAt,
    voidReason: s.voidReason,
  });

  return {
    limits: WINERY_LIMITS,
    catalog: WINERY_CATALOG,
    access: { canManage: actor.canManage ?? false },
    wineries: wineries.map((w) => {
      const own = stocks.filter((s) => s.wineryId === w.id);
      const live = own.filter((s) => !s.voidedAt);
      const startsOn = iso(w.registerStartOn);
      const warnings: string[] = [];
      if (!w.icqrfCode && !w.sianCode) {
        warnings.push('Manca il codice della cantina (ICQRF o SIAN): scrivilo come nel SIAN.');
      }
      if (!startsOn) warnings.push('Manca la data di inizio del registro.');
      if (startsOn && live.some((s) => toIsoDate(s.onDate) !== startsOn)) {
        warnings.push(
          'Una giacenza iniziale ha una data diversa dall’inizio del registro: controllala.',
        );
      }
      return {
        id: w.id,
        name: w.name,
        address: w.address,
        municipality: w.municipality,
        province: w.province,
        icqrfCode: w.icqrfCode,
        sianCode: w.sianCode,
        registerStartOn: startsOn,
        notes: w.notes,
        archivedAt: w.archivedAt,
        vessels: vessels
          .filter((v) => v.wineryId === w.id)
          .map((v) => {
            const opening = live.find((s) => s.vesselId === v.id) ?? null;
            const vesselWarnings: string[] = [];
            if (opening && opening.liters.greaterThan(v.capacityLiters)) {
              vesselWarnings.push(
                `La giacenza iniziale (${litersText(opening.liters)}) supera la capacità del vaso.`,
              );
            }
            return {
              id: v.id,
              wineryId: v.wineryId,
              code: v.code,
              kind: v.kind,
              material: v.material,
              capacityLiters: liters(v.capacityLiters),
              notes: v.notes,
              retiredAt: v.retiredAt,
              retiredReason: v.retiredReason,
              opening: opening ? stockView(opening) : null,
              warnings: vesselWarnings,
            };
          }),
        packaged: live.filter((s) => s.vesselId === null).map(stockView),
        voided: own.filter((s) => s.voidedAt).map(stockView),
        warnings,
      };
    }),
    products: products.map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category,
      denomination: p.denomination,
      vintage: p.vintage,
      varieties: p.varieties,
      color: p.color,
      organic: p.organic,
      notes: p.notes,
      yieldThreshold: p.yieldThreshold ? p.yieldThreshold.toFixed(2) : null,
      archivedAt: p.archivedAt,
    })),
  };
}

// --- cellars ---------------------------------------------------------------------------------------

export type WineryInput = {
  name: string;
  address?: string | null;
  municipality?: string | null;
  province?: string | null;
  icqrfCode?: string | null;
  sianCode?: string | null;
  registerStartOn?: string | null;
  notes?: string | null;
};

function wineryData(input: WineryInput, now: Date) {
  const registerStartOn = dayOf(input.registerStartOn, 'Inizio del registro');
  if (registerStartOn && toIsoDate(registerStartOn) > todayInRome(now)) {
    throw new WineryError('Inizio del registro: la data non può essere nel futuro');
  }
  return {
    name: requiredText(input.name, 'Nome della cantina', 120),
    address: textOf(input.address, 'Indirizzo', 200),
    municipality: textOf(input.municipality, 'Comune', 100),
    province: textOf(input.province, 'Provincia', 2)?.toUpperCase() ?? null,
    icqrfCode: textOf(input.icqrfCode, 'Codice ICQRF', 40),
    sianCode: textOf(input.sianCode, 'Codice SIAN', 40),
    registerStartOn,
    notes: textOf(input.notes, 'Note', 2000),
  };
}

export async function createWinery(
  db: PrismaClient,
  actor: WineryActor,
  input: WineryInput,
  now = new Date(),
): Promise<{ id: string }> {
  await requireWinery(db, actor.orgId);
  const data = wineryData(input, now);
  return withTransaction(db, async (tx) => {
    const count = await tx.winery.count({ where: { orgId: actor.orgId, archivedAt: null } });
    if (count >= MAX_WINERIES) throw new WineryError(`Al massimo ${MAX_WINERIES} cantine`);
    const created = await tx.winery.create({
      data: { ...data, orgId: actor.orgId, createdBy: actor.userId },
      select: { id: true },
    });
    await audit(tx, actor, 'winery.created', { wineryId: created.id });
    return created;
  });
}

export async function updateWinery(
  db: PrismaClient,
  actor: WineryActor,
  id: string,
  input: WineryInput,
  now = new Date(),
): Promise<{ id: string }> {
  await requireWinery(db, actor.orgId);
  const data = wineryData(input, now);
  return withTransaction(db, async (tx) => {
    await activeWineryOf(tx, actor, id);
    await tx.winery.update({ where: { id }, data });
    await audit(tx, actor, 'winery.updated', { wineryId: id });
    return { id };
  });
}

export async function archiveWinery(
  db: PrismaClient,
  actor: WineryActor,
  id: string,
  now = new Date(),
): Promise<{ id: string }> {
  await requireWinery(db, actor.orgId);
  return withTransaction(db, async (tx) => {
    const found = await wineryOf(tx, actor, id);
    if (found.archivedAt) return { id };
    await tx.winery.update({ where: { id }, data: { archivedAt: now } });
    await audit(tx, actor, 'winery.archived', { wineryId: id });
    return { id };
  });
}

// --- vessels ---------------------------------------------------------------------------------------

export type VesselInput = {
  code: string;
  kind: WineVesselKind;
  material?: string | null;
  capacityLiters: string | number;
  notes?: string | null;
};

function vesselData(input: VesselInput) {
  return {
    code: requiredText(input.code, 'Codice del vaso', 40),
    kind: input.kind,
    material: textOf(input.material, 'Materiale', 80),
    capacityLiters: litersOf(input.capacityLiters, 'Capacità'),
    notes: textOf(input.notes, 'Note', 2000),
  };
}

function sameCode(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

export async function createVessel(
  db: PrismaClient,
  actor: WineryActor,
  wineryId: string,
  input: VesselInput,
): Promise<{ id: string }> {
  await requireWinery(db, actor.orgId);
  const data = vesselData(input);
  try {
    return await withTransaction(db, async (tx) => {
      await activeWineryOf(tx, actor, wineryId);
      const count = await tx.wineVessel.count({ where: { orgId: actor.orgId, retiredAt: null } });
      if (count >= MAX_VESSELS) throw new WineryError(`Al massimo ${MAX_VESSELS} vasi`);
      const created = await tx.wineVessel.create({
        data: { ...data, orgId: actor.orgId, wineryId, createdBy: actor.userId },
        select: { id: true },
      });
      await audit(tx, actor, 'winery.vessel.created', { wineryId, vesselId: created.id });
      return created;
    });
  } catch (err: unknown) {
    if (sameCode(err))
      throw new WineryError('C’è già un vaso con questo codice nella cantina', 409);
    throw err;
  }
}

export async function updateVessel(
  db: PrismaClient,
  actor: WineryActor,
  id: string,
  input: VesselInput,
): Promise<{ id: string }> {
  await requireWinery(db, actor.orgId);
  const data = vesselData(input);
  try {
    return await withTransaction(db, async (tx) => {
      const found = await vesselOf(tx, actor, id);
      if (found.retiredAt) throw new WineryError('Il vaso è dismesso', 409);
      await activeWineryOf(tx, actor, found.wineryId);
      await tx.wineVessel.update({ where: { id }, data });
      await audit(tx, actor, 'winery.vessel.updated', {
        vesselId: id,
        ...(found.capacityLiters.equals(new Prisma.Decimal(data.capacityLiters))
          ? {}
          : { capacityFrom: liters(found.capacityLiters), capacityTo: data.capacityLiters }),
      });
      return { id };
    });
  } catch (err: unknown) {
    if (sameCode(err))
      throw new WineryError('C’è già un vaso con questo codice nella cantina', 409);
    throw err;
  }
}

export async function retireVessel(
  db: PrismaClient,
  actor: WineryActor,
  id: string,
  reason: string,
  now = new Date(),
): Promise<{ id: string }> {
  await requireWinery(db, actor.orgId);
  const why = requiredText(reason, 'Motivo della dismissione', 500);
  return withTransaction(db, async (tx) => {
    const found = await vesselOf(tx, actor, id);
    if (found.retiredAt) return { id };
    const { state } = await ledgerOf(tx, actor.orgId, found.wineryId);
    if (contentOf(state, id).cents !== 0) {
      throw new WineryError(
        'Il vaso non è vuoto nel registro: svuotalo (o annulla la giacenza) prima di dismetterlo',
        409,
      );
    }
    await tx.wineVessel.update({
      where: { id },
      data: { retiredAt: now, retiredReason: why },
    });
    await audit(tx, actor, 'winery.vessel.retired', { vesselId: id, reason: why });
    return { id };
  });
}

// --- products --------------------------------------------------------------------------------------

export type ProductInput = {
  name: string;
  category: WineProductCategory;
  denomination?: string | null;
  vintage?: number | null;
  varieties?: string[];
  color?: WineColor | null;
  organic?: boolean;
  notes?: string | null;
  /** Liters per quintal (not for grapes). */
  yieldThreshold?: string | number | null;
};

function productData(input: ProductInput, now: Date) {
  const needsName = WITH_DENOMINATION.includes(input.category);
  const denomination = textOf(input.denomination, 'Denominazione', 120);
  if (needsName && !denomination) {
    throw new WineryError(
      `Denominazione: obbligatoria per un ${PRODUCT_CATEGORY_LABELS[input.category]}`,
    );
  }
  const year = Number(todayInRome(now).slice(0, 4));
  const vintage = input.vintage ?? null;
  if (vintage !== null && (!Number.isInteger(vintage) || vintage < 1900 || vintage > year + 1)) {
    throw new WineryError('Annata non valida');
  }
  const varieties = [
    ...new Set((input.varieties ?? []).map((v) => textOf(v, 'Vitigno', 60)).filter(Boolean)),
  ] as string[];
  if (varieties.length > MAX_VARIETIES) {
    throw new WineryError(`Al massimo ${MAX_VARIETIES} vitigni`);
  }
  return {
    name: requiredText(input.name, 'Nome del prodotto', 120),
    category: input.category,
    denomination: needsName ? denomination : null,
    vintage,
    varieties,
    color: input.color ?? null,
    organic: input.organic ?? false,
    notes: textOf(input.notes, 'Note', 2000),
    yieldThreshold:
      input.category === 'GRAPES' ||
      input.yieldThreshold === null ||
      input.yieldThreshold === undefined ||
      String(input.yieldThreshold).trim() === ''
        ? null
        : thresholdOf(input.yieldThreshold),
  };
}

/** A yield threshold in liters per quintal: more than zero, at most 100 (100 kg give ≤ 100 L). */
function thresholdOf(value: string | number): string {
  const text = String(value).trim().replace(',', '.');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text) || Number(text) <= 0 || Number(text) > 100) {
    throw new WineryError('Soglia di resa: litri per quintale non validi (da 0,01 a 100)');
  }
  return text;
}

export async function createProduct(
  db: PrismaClient,
  actor: WineryActor,
  input: ProductInput,
  now = new Date(),
): Promise<{ id: string }> {
  await requireWinery(db, actor.orgId);
  const data = productData(input, now);
  return withTransaction(db, async (tx) => {
    const count = await tx.wineProduct.count({ where: { orgId: actor.orgId, archivedAt: null } });
    if (count >= MAX_PRODUCTS) throw new WineryError(`Al massimo ${MAX_PRODUCTS} prodotti`);
    const created = await tx.wineProduct.create({
      data: { ...data, orgId: actor.orgId, createdBy: actor.userId },
      select: { id: true },
    });
    await audit(tx, actor, 'winery.product.created', { productId: created.id });
    return created;
  });
}

export async function updateProduct(
  db: PrismaClient,
  actor: WineryActor,
  id: string,
  input: ProductInput,
  now = new Date(),
): Promise<{ id: string }> {
  await requireWinery(db, actor.orgId);
  const data = productData(input, now);
  return withTransaction(db, async (tx) => {
    const found = await productOf(tx, actor, id);
    if (found.archivedAt) throw new WineryError('Il prodotto è archiviato', 409);
    if (data.category === 'GRAPES' && found.category !== 'GRAPES') {
      const stock = await tx.wineOpeningStock.count({ where: { productId: id, voidedAt: null } });
      if (stock > 0) {
        throw new WineryError('Il prodotto ha una giacenza iniziale: non può diventare «Uve»', 409);
      }
    }
    await tx.wineProduct.update({ where: { id }, data });
    await audit(tx, actor, 'winery.product.updated', { productId: id });
    return { id };
  });
}

export async function archiveProduct(
  db: PrismaClient,
  actor: WineryActor,
  id: string,
  now = new Date(),
): Promise<{ id: string }> {
  await requireWinery(db, actor.orgId);
  return withTransaction(db, async (tx) => {
    const found = await productOf(tx, actor, id);
    if (found.archivedAt) return { id };
    await tx.wineProduct.update({ where: { id }, data: { archivedAt: now } });
    await audit(tx, actor, 'winery.product.archived', { productId: id });
    return { id };
  });
}

// --- opening stock ---------------------------------------------------------------------------------

export type OpeningStockInput = {
  /** The vessel; none for packaged product (bottles, bag-in-box). */
  vesselId?: string | null;
  productId: string;
  liters: string | number;
  onDate: string;
  notes?: string | null;
};

export async function recordOpeningStock(
  db: PrismaClient,
  actor: WineryActor,
  wineryId: string,
  input: OpeningStockInput,
  now = new Date(),
): Promise<{ id: string; warnings: string[] }> {
  await requireWinery(db, actor.orgId);
  const amount = litersOf(input.liters, 'Giacenza');
  const onDate = dayOf(input.onDate, 'Data della giacenza');
  if (!onDate) throw new WineryError('Data della giacenza: obbligatoria');
  if (toIsoDate(onDate) > todayInRome(now)) {
    throw new WineryError('Data della giacenza: non può essere nel futuro');
  }
  const notes = textOf(input.notes, 'Note', 2000);
  try {
    return await withTransaction(db, async (tx) => {
      const winery = await activeWineryOf(tx, actor, wineryId);
      const product = await productOf(tx, actor, input.productId);
      if (product.archivedAt) throw new WineryError('Il prodotto è archiviato', 409);
      if (product.category === 'GRAPES') {
        throw new WineryError('Le uve non hanno una giacenza iniziale in litri');
      }
      const warnings: string[] = [];
      let vesselId: string | null = null;
      if (input.vesselId) {
        const vessel = await vesselOf(tx, actor, input.vesselId);
        if (vessel.wineryId !== wineryId) {
          throw new WineryError('Il vaso non è di questa cantina');
        }
        if (vessel.retiredAt) throw new WineryError('Il vaso è dismesso', 409);
        if (new Prisma.Decimal(amount).greaterThan(vessel.capacityLiters)) {
          warnings.push(
            `La giacenza supera la capacità del vaso (${litersText(vessel.capacityLiters)}).`,
          );
        }
        vesselId = vessel.id;
      }
      if (winery.registerStartOn && toIsoDate(winery.registerStartOn) !== toIsoDate(onDate)) {
        warnings.push('La data è diversa dall’inizio del registro della cantina.');
      }
      const created = await tx.wineOpeningStock.create({
        data: {
          orgId: actor.orgId,
          wineryId,
          vesselId,
          productId: product.id,
          liters: amount,
          onDate,
          notes,
          recordedBy: actor.userId,
          actorOrgId: actor.actorOrgId ?? null,
        },
        select: { id: true },
      });
      await audit(tx, actor, 'winery.opening_stock.recorded', {
        wineryId,
        openingStockId: created.id,
        vesselId,
        productId: product.id,
        liters: amount,
      });
      return { id: created.id, warnings };
    });
  } catch (err: unknown) {
    if (sameCode(err)) {
      throw new WineryError(
        input.vesselId
          ? 'Il vaso ha già una giacenza iniziale: annullala per scriverne un’altra'
          : 'Il prodotto ha già una giacenza iniziale confezionata in questa cantina',
        409,
      );
    }
    throw err;
  }
}

export async function voidOpeningStock(
  db: PrismaClient,
  actor: WineryActor,
  id: string,
  reason: string,
  now = new Date(),
): Promise<{ id: string }> {
  await requireWinery(db, actor.orgId);
  const why = requiredText(reason, 'Motivo dell’annullamento', 500);
  return withTransaction(db, async (tx) => {
    const found = await tx.wineOpeningStock.findFirst({ where: { id, orgId: actor.orgId } });
    if (!found) throw new WineryError('Giacenza non trovata', 404, 'WINERY_NOT_FOUND');
    if (found.voidedAt) throw new WineryError('La giacenza è già annullata', 409);
    await tx.wineOpeningStock.update({
      where: { id },
      data: { voidedAt: now, voidReason: why, voidedBy: actor.userId },
    });
    await audit(tx, actor, 'winery.opening_stock.voided', { openingStockId: id, reason: why });
    return { id };
  });
}
