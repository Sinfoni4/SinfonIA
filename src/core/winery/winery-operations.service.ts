import { withTransaction } from '../../data/transactions/transaction.js';
import {
  formatItalianDate,
  parseIsoDate,
  todayInRome,
  toIsoDate,
} from '../compliance/compliance.dates.js';
import { documentWhere } from '../land/land-tenure.js';

import { loadLedger, MOVING_KINDS, replayLedger, type CellarLedger } from './winery-balances.js';
import {
  applyOperation,
  centsToLiters,
  contentOf,
  toCents,
  type LedgerMovement,
  type LedgerOperation,
} from './winery-ledger.js';
import {
  activeWineryOf,
  audit,
  litersOf,
  productOf,
  requiredText,
  requireWinery,
  textOf,
  vesselOf,
  wineryOf,
  WineryError,
  type WineryActor,
} from './winery.service.js';

import type { PrismaTx } from '../../data/types/prisma.js';
import type {
  PrismaClient,
  WineDocumentType,
  WineMovementDirection,
  WineOperationKind,
} from '@prisma/client';

/**
 * Fase 7D-2a (AGR-04): the operations of the cellar register, in liters: must or wine bought, a
 * transfer, a blend, an oenological practice (written by the person, never evaluated), an exit and
 * a loss. Each one is numbered per cellar and year, never changes and is only voided whole, once,
 * with a reason (trigger). The balances are replayed from the opening stock and the operations in
 * force (src/core/winery/winery-ledger.ts): the checks warn and a person accepts the warnings
 * before saving; only a product mixed into a vessel that holds another one is refused.
 *
 * Grapes, crushing and bottling come in 7D-2b. SinfonIA sends nothing to the SIAN.
 */

const MAX_SOURCES = 20;
const MAX_LIST = 500;

export const OPERATION_KINDS: readonly WineOperationKind[] = [
  'PURCHASE_IN',
  'TRANSFER',
  'BLEND',
  'PRACTICE',
  'EXIT',
  'LOSS',
];

export type OperationInput = {
  kind: WineOperationKind;
  occurredOn: string;
  /** Purchase, practice, exit, loss: the vessel (none: the packaged stock). */
  vesselId?: string | null;
  /** The product of a purchase, of the packaged stock, or of a blend. */
  productId?: string | null;
  liters?: string | number | null;
  /** Transfer. */
  fromVesselId?: string | null;
  /** Transfer and blend: where the liters go. */
  toVesselId?: string | null;
  /** Blend: the vessels the liters come from. */
  sources?: { vesselId: string; liters: string | number }[] | null;
  /** Practice: the volume grows (IN) or falls (OUT) by `liters`; none when it does not change. */
  practiceDirection?: WineMovementDirection | null;
  practiceSubstance?: string | null;
  practiceQuantity?: string | null;
  counterpartyName?: string | null;
  counterpartyVat?: string | null;
  documentType?: WineDocumentType | null;
  documentNumber?: string | null;
  documentId?: string | null;
  reason?: string | null;
  notes?: string | null;
  /** The person read the warnings and saves anyway. */
  acceptWarnings?: boolean;
};

type Line = Omit<LedgerMovement, 'cents'> & { cents: number };

const label = (o: { number: number; year: number; occurredOn: string }) =>
  `Op. ${o.number}/${o.year} del ${formatItalianDate(new Date(`${o.occurredOn}T00:00:00Z`))}`;

async function lockWinery(tx: PrismaTx, actor: WineryActor, wineryId: string) {
  await tx.$queryRaw`SELECT id FROM winery WHERE id = ${wineryId}::uuid AND org_id = ${actor.orgId}::uuid FOR UPDATE`;
}

async function documentOf(tx: PrismaTx, actor: WineryActor, id: string | null | undefined) {
  if (!id) return null;
  const where = documentWhere(actor.documents ?? 'none');
  const found = where
    ? await tx.companyDocument.findFirst({
        where: { ...where, id, orgId: actor.orgId, archivedAt: null },
        select: { id: true },
      })
    : null;
  if (!found) throw new WineryError('Documento non trovato nell’archivio');
  return found.id;
}

async function cellarVessel(tx: PrismaTx, actor: WineryActor, wineryId: string, id: string) {
  const vessel = await vesselOf(tx, actor, id);
  if (vessel.wineryId !== wineryId) throw new WineryError('Il vaso non è di questa cantina');
  if (vessel.retiredAt) throw new WineryError(`Il vaso ${vessel.code} è dismesso`, 409);
  return vessel;
}

async function usableProduct(tx: PrismaTx, actor: WineryActor, id: string | null | undefined) {
  if (!id) throw new WineryError('Prodotto: obbligatorio');
  const product = await productOf(tx, actor, id);
  if (product.archivedAt) throw new WineryError(`Il prodotto ${product.name} è archiviato`, 409);
  if (product.category === 'GRAPES') {
    throw new WineryError('Le uve entrano con la vendemmia (in arrivo), non con queste operazioni');
  }
  return product;
}

function vatOf(value: string | null | undefined): string | null {
  const clean = textOf(value, 'Partita IVA', 30)?.replace(/\s+/g, '').toUpperCase() ?? null;
  if (clean && !/^[A-Z]{0,2}[0-9A-Z]{8,14}$/.test(clean)) {
    throw new WineryError('Partita IVA: non valida');
  }
  return clean;
}

/** The new warnings an operation causes on the operations after it (or the void of one). */
function laterEffects(
  ledger: CellarLedger,
  before: readonly LedgerOperation[],
  after: readonly LedgerOperation[],
  skip: string,
): string[] {
  const was = replayLedger(ledger, before).findings;
  const now = replayLedger(ledger, after).findings;
  const out: string[] = [];
  const ordered = [...after].sort(
    (a, b) => a.occurredOn.localeCompare(b.occurredOn) || a.year - b.year || a.number - b.number,
  );
  for (const op of ordered) {
    if (op.id === skip) continue;
    const old = was.get(op.id);
    const seen = new Set([...(old?.warnings ?? []), ...(old?.mixing ?? [])]);
    const found = now.get(op.id);
    for (const w of [...(found?.warnings ?? []), ...(found?.mixing ?? [])]) {
      if (!seen.has(w)) out.push(`${label(op)}: ${w}`);
    }
  }
  return out;
}

export async function recordOperation(
  db: PrismaClient,
  actor: WineryActor,
  wineryId: string,
  input: OperationInput,
  now = new Date(),
): Promise<{ id: string; number: number; year: number; warnings: string[] }> {
  await requireWinery(db, actor.orgId);
  if (!OPERATION_KINDS.includes(input.kind)) throw new WineryError('Tipo di operazione non valido');
  const day = input.occurredOn ? parseIsoDate(input.occurredOn) : null;
  if (!day) throw new WineryError('Data dell’operazione: obbligatoria');
  const occurredOn = toIsoDate(day);
  if (occurredOn > todayInRome(now)) {
    throw new WineryError('Data dell’operazione: non può essere nel futuro');
  }
  const notes = textOf(input.notes, 'Note', 2000);
  const kind = input.kind;

  return withTransaction(db, async (tx) => {
    await lockWinery(tx, actor, wineryId);
    const winery = await activeWineryOf(tx, actor, wineryId);
    if (!winery.registerStartOn) {
      throw new WineryError('Scrivi prima la data di inizio del registro della cantina', 409);
    }
    const startsOn = toIsoDate(winery.registerStartOn);
    if (occurredOn < startsOn) {
      throw new WineryError(
        `Data dell’operazione: il registro della cantina parte dal ${formatItalianDate(winery.registerStartOn)}`,
      );
    }

    const ledger = await loadLedger(tx, actor.orgId, wineryId);
    const { state } = replayLedger(ledger, ledger.operations, occurredOn);
    /** The product a vessel holds on the day, or the one the person chose for an empty vessel. */
    const productIn = async (vesselId: string, chosen?: string | null) => {
      const held = contentOf(state, vesselId);
      if (held.cents > 0 && held.productId) return held.productId;
      return (await usableProduct(tx, actor, chosen)).id;
    };

    const lines: Line[] = [];
    const data: {
      counterpartyName?: string | null;
      counterpartyVat?: string | null;
      documentType?: WineDocumentType | null;
      documentNumber?: string | null;
      documentId?: string | null;
      practiceVesselId?: string | null;
      practiceSubstance?: string | null;
      practiceQuantity?: string | null;
      reason?: string | null;
    } = {};

    const single = async (direction: WineMovementDirection) => {
      const cents = toCents(litersOf(input.liters, 'Quantità'));
      if (input.vesselId) {
        const vessel = await cellarVessel(tx, actor, wineryId, input.vesselId);
        const productId =
          direction === 'IN'
            ? (await usableProduct(tx, actor, input.productId)).id
            : await productIn(vessel.id, input.productId);
        lines.push({ direction, vesselId: vessel.id, productId, cents });
      } else {
        const product = await usableProduct(tx, actor, input.productId);
        lines.push({ direction, vesselId: null, productId: product.id, cents });
      }
    };

    switch (kind) {
      case 'PURCHASE_IN': {
        await single('IN');
        if (input.documentType === 'DIRECT_SALE') {
          throw new WineryError('Un’entrata non è una vendita diretta: scegli il documento');
        }
        data.counterpartyName = requiredText(input.counterpartyName, 'Fornitore', 200);
        data.counterpartyVat = vatOf(input.counterpartyVat);
        if (!input.documentType) throw new WineryError('Tipo di documento: obbligatorio');
        data.documentType = input.documentType;
        data.documentNumber = requiredText(input.documentNumber, 'Numero del documento', 60);
        data.documentId = await documentOf(tx, actor, input.documentId);
        break;
      }
      case 'TRANSFER': {
        if (!input.fromVesselId || !input.toVesselId) {
          throw new WineryError('Scegli il vaso da cui parte e quello in cui arriva il travaso');
        }
        if (input.fromVesselId === input.toVesselId) {
          throw new WineryError('Il travaso va da un vaso a un altro');
        }
        const from = await cellarVessel(tx, actor, wineryId, input.fromVesselId);
        const to = await cellarVessel(tx, actor, wineryId, input.toVesselId);
        const cents = toCents(litersOf(input.liters, 'Quantità'));
        const productId = await productIn(from.id, input.productId);
        lines.push({ direction: 'OUT', vesselId: from.id, productId, cents });
        lines.push({ direction: 'IN', vesselId: to.id, productId, cents });
        break;
      }
      case 'BLEND': {
        const sources = input.sources ?? [];
        if (sources.length < 1 || sources.length > MAX_SOURCES) {
          throw new WineryError(`Taglio: da 1 a ${MAX_SOURCES} vasi di partenza`);
        }
        if (new Set(sources.map((s) => s.vesselId)).size !== sources.length) {
          throw new WineryError('Taglio: ogni vaso di partenza una volta sola');
        }
        if (!input.toVesselId) throw new WineryError('Scegli il vaso del taglio');
        const to = await cellarVessel(tx, actor, wineryId, input.toVesselId);
        const product = await usableProduct(tx, actor, input.productId);
        let total = 0;
        for (const s of sources) {
          const from = await cellarVessel(tx, actor, wineryId, s.vesselId);
          const cents = toCents(litersOf(s.liters, `Quantità dal vaso ${from.code}`));
          total += cents;
          const held = contentOf(state, from.id);
          lines.push({
            direction: 'OUT',
            vesselId: from.id,
            productId: held.cents > 0 && held.productId ? held.productId : product.id,
            cents,
          });
        }
        lines.push({ direction: 'IN', vesselId: to.id, productId: product.id, cents: total });
        break;
      }
      case 'PRACTICE': {
        if (!input.vesselId) throw new WineryError('Scegli il vaso della pratica');
        const vessel = await cellarVessel(tx, actor, wineryId, input.vesselId);
        data.practiceVesselId = vessel.id;
        data.practiceSubstance = requiredText(
          input.practiceSubstance,
          'Pratica o sostanza usata',
          200,
        );
        data.practiceQuantity = textOf(input.practiceQuantity, 'Quantità usata', 100);
        if (input.practiceDirection) {
          const held = contentOf(state, vessel.id);
          if (held.cents <= 0 || !held.productId) {
            throw new WineryError(`Il vaso ${vessel.code} è vuoto a quella data`, 409);
          }
          lines.push({
            direction: input.practiceDirection,
            vesselId: vessel.id,
            productId: held.productId,
            cents: toCents(litersOf(input.liters, 'Variazione di volume')),
          });
        }
        break;
      }
      case 'EXIT': {
        await single('OUT');
        if (!input.documentType) throw new WineryError('Tipo di documento: obbligatorio');
        data.documentType = input.documentType;
        if (input.documentType === 'DIRECT_SALE') {
          data.counterpartyName = textOf(input.counterpartyName, 'Destinatario', 200);
          data.counterpartyVat = vatOf(input.counterpartyVat);
          data.documentNumber = textOf(input.documentNumber, 'Numero del documento', 60);
          const line = lines[0];
          const same = await tx.wineOperation.count({
            where: {
              wineryId,
              kind: 'EXIT',
              documentType: 'DIRECT_SALE',
              occurredOn: day,
              voidedAt: null,
              movements: { some: { vesselId: line.vesselId, productId: line.productId } },
            },
          });
          if (same > 0) {
            throw new WineryError(
              'La vendita diretta di quel giorno è già registrata: una riga per giorno (annullala per riscriverla)',
              409,
            );
          }
        } else {
          data.counterpartyName = requiredText(input.counterpartyName, 'Destinatario', 200);
          data.counterpartyVat = vatOf(input.counterpartyVat);
          data.documentNumber = requiredText(input.documentNumber, 'Numero del documento', 60);
        }
        data.documentId = await documentOf(tx, actor, input.documentId);
        break;
      }
      case 'LOSS': {
        await single('OUT');
        data.reason = requiredText(input.reason, 'Motivo del calo', 500);
        break;
      }
    }

    const year = Number(occurredOn.slice(0, 4));
    const last = await tx.wineOperation.aggregate({
      where: { wineryId, year },
      _max: { number: true },
    });
    const number = (last._max.number ?? 0) + 1;
    const draft: LedgerOperation = {
      id: 'new',
      occurredOn,
      year,
      number,
      moves: MOVING_KINDS.includes(kind),
      movements: lines,
    };
    const own = applyOperation(new Map(state), draft, ledger.vessels, ledger.productName);
    if (own.mixing.length > 0) throw new WineryError(own.mixing.join(' '), 409);
    const warnings = [
      ...own.warnings,
      ...laterEffects(ledger, ledger.operations, [...ledger.operations, draft], draft.id),
    ];
    if (warnings.length > 0 && !input.acceptWarnings) {
      throw new WineryError(
        `Controlla prima di salvare: ${warnings.join(' · ')}`,
        409,
        'WINERY_OPERATION_WARNINGS',
      );
    }

    const created = await tx.wineOperation.create({
      data: {
        orgId: actor.orgId,
        wineryId,
        year,
        number,
        kind,
        occurredOn: day,
        ...data,
        notes,
        warnings,
        recordedBy: actor.userId,
        actorOrgId: actor.actorOrgId ?? null,
        createdAt: now,
        movements: {
          create: lines.map((l, position) => ({
            orgId: actor.orgId,
            vesselId: l.vesselId,
            productId: l.productId,
            direction: l.direction,
            liters: centsToLiters(l.cents),
            position,
          })),
        },
      },
      select: { id: true },
    });
    await audit(tx, actor, 'winery.operation.recorded', {
      wineryId,
      operationId: created.id,
      kind,
      number: `${number}/${year}`,
      occurredOn,
      warnings: warnings.length,
    });
    return { id: created.id, number, year, warnings };
  });
}

export async function voidOperation(
  db: PrismaClient,
  actor: WineryActor,
  id: string,
  reason: string,
  now = new Date(),
): Promise<{ id: string; warnings: string[] }> {
  await requireWinery(db, actor.orgId);
  const why = requiredText(reason, 'Motivo dell’annullamento', 500);
  return withTransaction(db, async (tx) => {
    const found = await tx.wineOperation.findFirst({ where: { id, orgId: actor.orgId } });
    if (!found) throw new WineryError('Operazione non trovata', 404, 'WINERY_NOT_FOUND');
    await lockWinery(tx, actor, found.wineryId);
    const fresh = await tx.wineOperation.findUniqueOrThrow({ where: { id } });
    if (fresh.voidedAt) throw new WineryError('L’operazione è già annullata', 409);
    const ledger = await loadLedger(tx, actor.orgId, found.wineryId);
    const warnings = laterEffects(
      ledger,
      ledger.operations,
      ledger.operations.filter((o) => o.id !== id),
      id,
    );
    await tx.wineOperation.update({
      where: { id },
      data: { voidedAt: now, voidReason: why, voidedBy: actor.userId },
    });
    await audit(tx, actor, 'winery.operation.voided', {
      wineryId: found.wineryId,
      operationId: id,
      number: `${found.number}/${found.year}`,
      reason: why,
    });
    return { id, warnings };
  });
}

// --- views ---------------------------------------------------------------------------------------

export type MovementView = {
  direction: WineMovementDirection;
  vesselId: string | null;
  vesselCode: string | null;
  productId: string;
  productName: string;
  liters: string;
};

export type OperationView = {
  id: string;
  number: number;
  year: number;
  kind: WineOperationKind;
  occurredOn: string;
  counterpartyName: string | null;
  counterpartyVat: string | null;
  documentType: WineDocumentType | null;
  documentNumber: string | null;
  documentId: string | null;
  practiceVesselId: string | null;
  practiceSubstance: string | null;
  practiceQuantity: string | null;
  reason: string | null;
  notes: string | null;
  /** The warnings accepted when it was saved. */
  acceptedWarnings: string[];
  /** The warnings as things stand now (after later operations and voids). */
  warnings: string[];
  movements: MovementView[];
  viaDelegation: boolean;
  createdAt: Date;
  /** Recorded on a day other than the one it happened. */
  recordedOn: string | null;
  voidedAt: Date | null;
  voidReason: string | null;
};

export type BalanceView = {
  vessels: {
    vesselId: string;
    code: string;
    capacityLiters: string;
    retired: boolean;
    productId: string | null;
    productName: string | null;
    liters: string;
  }[];
  packaged: { productId: string; productName: string; liters: string }[];
};

export type LedgerFilters = {
  from?: string | null;
  to?: string | null;
  vesselId?: string | null;
  kind?: WineOperationKind | null;
};

export type WineryLedgerView = {
  winery: { id: string; name: string; registerStartOn: string | null };
  balances: BalanceView;
  operations: OperationView[];
  /** More operations match than those shown. */
  truncated: boolean;
};

export async function getWineryLedger(
  db: PrismaClient,
  actor: WineryActor,
  wineryId: string,
  filters: LedgerFilters = {},
): Promise<WineryLedgerView> {
  await requireWinery(db, actor.orgId);
  const winery = await wineryOf(db, actor, wineryId);
  const from = filters.from ? parseIsoDate(filters.from) : null;
  const to = filters.to ? parseIsoDate(filters.to) : null;
  if ((filters.from && !from) || (filters.to && !to)) throw new WineryError('Periodo non valido');
  const ledger = await loadLedger(db, actor.orgId, wineryId);
  const { state, findings } = replayLedger(ledger);
  const [vessels, operations] = await Promise.all([
    db.wineVessel.findMany({
      where: { orgId: actor.orgId, wineryId },
      orderBy: [{ retiredAt: { sort: 'desc', nulls: 'first' } }, { code: 'asc' }],
    }),
    db.wineOperation.findMany({
      where: {
        orgId: actor.orgId,
        wineryId,
        ...(filters.kind ? { kind: filters.kind } : {}),
        ...(from || to
          ? { occurredOn: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }
          : {}),
        ...(filters.vesselId
          ? {
              OR: [
                { practiceVesselId: filters.vesselId },
                { movements: { some: { vesselId: filters.vesselId } } },
              ],
            }
          : {}),
      },
      include: { movements: { orderBy: { position: 'asc' } } },
      orderBy: [{ occurredOn: 'desc' }, { year: 'desc' }, { number: 'desc' }],
      take: MAX_LIST + 1,
    }),
  ]);
  const codes = new Map(vessels.map((v) => [v.id, v.code]));
  const packaged = [...state.entries()]
    .filter(([key, c]) => key.startsWith('pk:') && c.cents !== 0)
    .map(([key, c]) => {
      const productId = key.slice(3);
      return {
        productId,
        productName: ledger.productName(productId),
        liters: centsToLiters(c.cents),
      };
    })
    .sort((a, b) => a.productName.localeCompare(b.productName, 'it'));

  return {
    winery: {
      id: winery.id,
      name: winery.name,
      registerStartOn: winery.registerStartOn ? toIsoDate(winery.registerStartOn) : null,
    },
    balances: {
      vessels: vessels.map((v) => {
        const held = contentOf(state, v.id);
        return {
          vesselId: v.id,
          code: v.code,
          capacityLiters: v.capacityLiters.toFixed(2),
          retired: v.retiredAt !== null,
          productId: held.productId,
          productName: held.productId ? ledger.productName(held.productId) : null,
          liters: centsToLiters(held.cents),
        };
      }),
      packaged,
    },
    operations: operations.slice(0, MAX_LIST).map((o) => {
      const found = findings.get(o.id);
      const recordedOn = todayInRome(o.createdAt);
      return {
        id: o.id,
        number: o.number,
        year: o.year,
        kind: o.kind,
        occurredOn: toIsoDate(o.occurredOn),
        counterpartyName: o.counterpartyName,
        counterpartyVat: o.counterpartyVat,
        documentType: o.documentType,
        documentNumber: o.documentNumber,
        documentId: o.documentId,
        practiceVesselId: o.practiceVesselId,
        practiceSubstance: o.practiceSubstance,
        practiceQuantity: o.practiceQuantity,
        reason: o.reason,
        notes: o.notes,
        acceptedWarnings: o.warnings,
        warnings: o.voidedAt ? [] : [...(found?.warnings ?? []), ...(found?.mixing ?? [])],
        movements: o.movements.map((m) => ({
          direction: m.direction,
          vesselId: m.vesselId,
          vesselCode: m.vesselId ? (codes.get(m.vesselId) ?? '?') : null,
          productId: m.productId,
          productName: ledger.productName(m.productId),
          liters: m.liters.toFixed(2),
        })),
        viaDelegation: o.actorOrgId !== null,
        createdAt: o.createdAt,
        recordedOn: recordedOn !== toIsoDate(o.occurredOn) ? recordedOn : null,
        voidedAt: o.voidedAt,
        voidReason: o.voidReason,
      };
    }),
    truncated: operations.length > MAX_LIST,
  };
}
