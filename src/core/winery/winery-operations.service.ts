import { withTransaction } from '../../data/transactions/transaction.js';
import { sectorFeatureApplies } from '../../modules/sector-features.js';
import {
  formatItalianDate,
  parseIsoDate,
  todayInRome,
  toIsoDate,
} from '../compliance/compliance.dates.js';
import { createLotIn } from '../food-safety/food-lots.service.js';
import { documentWhere } from '../land/land-tenure.js';

import { loadLedger, MOVING_KINDS, replayLedger, type CellarLedger } from './winery-balances.js';
import {
  applyOperation,
  centsText,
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
 * Fase 7D-2b: grapes in (kg, from a plot of the company or a grower) in a balance of their own,
 * the crushing or vinification (kg out, liters in, with the yield and the threshold the person
 * wrote), and the bottling (liters out of a vessel into the packaged stock, with containers, size
 * and lot code; the HACCP lot only when the person asks for it).
 *
 * SinfonIA sends nothing to the SIAN.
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
  'GRAPES_IN',
  'VINIFICATION',
  'BOTTLING',
];

const MAX_TARGETS = 10;
/** Containers × liters each may differ from the liters bottled by this much before a warning. */
const BOTTLING_TOLERANCE = 0.005;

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
  /** Fase 7D-2b: grapes in and vinification: the kilograms of grapes. */
  kg?: string | number | null;
  /** Grapes in: the grapes product; vinification: the grapes crushed. */
  grapesProductId?: string | null;
  /** Grapes in from the company: a plot (Terreni) or the vineyard as written. */
  fieldPlotId?: string | null;
  vineyard?: string | null;
  grapeVariety?: string | null;
  sugarContent?: string | null;
  /** Vinification: the vessels the must or wine goes into. */
  targets?: { vesselId: string; liters: string | number }[] | null;
  /** Bottling. */
  containers?: number | null;
  containerLiters?: string | number | null;
  lotCode?: string | null;
  /** Bottling: create the HACCP lot too, in this establishment. */
  haccpEstablishmentId?: string | null;
  /** The person read the warnings and saves anyway. */
  acceptWarnings?: boolean;
};

/** Kilograms with at most two decimals, more than zero (a comma is a decimal point). */
function kgOf(value: string | number | null | undefined, label: string): number {
  const text = String(value ?? '')
    .trim()
    .replace(',', '.');
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(text) || Number(text) <= 0) {
    throw new WineryError(`${label}: numero di chili non valido`);
  }
  return toCents(text);
}

/** Liters of one container (0,75; 1,5; 5): up to three decimals, from 0,05 to 1.000. */
function containerLitersOf(value: string | number | null | undefined): number {
  const text = String(value ?? '')
    .trim()
    .replace(',', '.');
  const n = Number(text);
  if (!/^\d{1,4}(\.\d{1,3})?$/.test(text) || n < 0.05 || n > 1000) {
    throw new WineryError('Formato del contenitore: litri non validi (per esempio 0,75)');
  }
  return n;
}

const LOT_CODE = /^[\p{L}\p{N}][\p{L}\p{N} ./_-]*$/u;

/** «78,5 L/q»: liters per quintal (100 kg) of grapes. */
function yieldOf(literCents: number, kgCents: number): number {
  return kgCents > 0 ? Math.round((literCents / kgCents) * 100 * 100) / 100 : 0;
}

const yieldText = (v: number) => `${String(v).replace('.', ',')} L/q`;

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
    throw new WineryError('Le uve entrano con l’entrata delle uve, in chili');
  }
  return product;
}

async function grapesOf(tx: PrismaTx, actor: WineryActor, id: string | null | undefined) {
  if (!id) throw new WineryError('Uve: scegli il prodotto');
  const product = await productOf(tx, actor, id);
  if (product.archivedAt) throw new WineryError(`Il prodotto ${product.name} è archiviato`, 409);
  if (product.category !== 'GRAPES') {
    throw new WineryError(`${product.name} non è un prodotto di categoria «Uve»`);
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
      fieldPlotId?: string | null;
      vineyard?: string | null;
      grapeVariety?: string | null;
      sugarContent?: string | null;
      containers?: number | null;
      containerLiters?: string | null;
      lotCode?: string | null;
    } = {};
    const extra: string[] = [];
    /** Bottling: the HACCP lot to create once the warnings are accepted. */
    let haccpLot: { establishmentId: string; product: string; liters: string } | null = null;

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
      case 'GRAPES_IN': {
        const grapes = await grapesOf(tx, actor, input.grapesProductId ?? input.productId);
        const cents = kgOf(input.kg, 'Uve');
        data.grapeVariety = textOf(input.grapeVariety, 'Vitigno', 120);
        data.sugarContent = textOf(input.sugarContent, 'Grado zuccherino', 60);
        const grower = textOf(input.counterpartyName, 'Conferitore', 200);
        if (grower) {
          data.counterpartyName = grower;
          data.counterpartyVat = vatOf(input.counterpartyVat);
          if (input.documentType === 'DIRECT_SALE') {
            throw new WineryError('Un’entrata non è una vendita diretta: scegli il documento');
          }
          data.documentType = input.documentType ?? null;
          data.documentNumber = textOf(input.documentNumber, 'Numero del documento', 60);
          data.documentId = await documentOf(tx, actor, input.documentId);
        } else if (input.fieldPlotId) {
          const plot = await tx.fieldPlot.findFirst({
            where: { id: input.fieldPlotId, orgId: actor.orgId },
            select: { id: true, archivedAt: true },
          });
          if (!plot) throw new WineryError('Appezzamento non trovato', 404, 'WINERY_NOT_FOUND');
          if (plot.archivedAt) throw new WineryError('L’appezzamento è archiviato', 409);
          data.fieldPlotId = plot.id;
        } else {
          data.vineyard = requiredText(
            input.vineyard,
            'Vigneto (o l’appezzamento, o il conferitore)',
            200,
          );
        }
        lines.push({ direction: 'IN', vesselId: null, productId: grapes.id, cents, unit: 'KG' });
        break;
      }
      case 'VINIFICATION': {
        const grapes = await grapesOf(tx, actor, input.grapesProductId);
        const kg = kgOf(input.kg, 'Uve lavorate');
        const product = await usableProduct(tx, actor, input.productId);
        const targets = input.targets ?? [];
        if (targets.length < 1 || targets.length > MAX_TARGETS) {
          throw new WineryError(`Vinificazione: da 1 a ${MAX_TARGETS} vasi`);
        }
        if (new Set(targets.map((t) => t.vesselId)).size !== targets.length) {
          throw new WineryError('Vinificazione: ogni vaso una volta sola');
        }
        lines.push({
          direction: 'OUT',
          vesselId: null,
          productId: grapes.id,
          cents: kg,
          unit: 'KG',
        });
        let total = 0;
        for (const t of targets) {
          const to = await cellarVessel(tx, actor, wineryId, t.vesselId);
          const cents = toCents(litersOf(t.liters, `Litri nel vaso ${to.code}`));
          total += cents;
          lines.push({ direction: 'IN', vesselId: to.id, productId: product.id, cents });
        }
        const resa = yieldOf(total, kg);
        if (product.yieldThreshold && resa > Number(product.yieldThreshold.toString())) {
          extra.push(
            `Resa ${yieldText(resa)} oltre la soglia scritta di ${yieldText(Number(product.yieldThreshold.toString()))} per ${product.name}.`,
          );
        }
        break;
      }
      case 'BOTTLING': {
        if (!input.vesselId) throw new WineryError('Scegli il vaso da cui imbottigli');
        const vessel = await cellarVessel(tx, actor, wineryId, input.vesselId);
        const product = await usableProduct(tx, actor, input.productId);
        const liters = litersOf(input.liters, 'Litri imbottigliati');
        const cents = toCents(liters);
        const containers = Number(input.containers);
        if (!Number.isInteger(containers) || containers < 1 || containers > 10_000_000) {
          throw new WineryError('Numero di contenitori non valido');
        }
        const size = containerLitersOf(input.containerLiters);
        const lotCode = requiredText(input.lotCode, 'Codice del lotto', 60);
        if (!LOT_CODE.test(lotCode)) {
          throw new WineryError('Codice del lotto: lettere, cifre, spazi e . / _ - soltanto');
        }
        data.containers = containers;
        data.containerLiters = String(size);
        data.lotCode = lotCode;
        const filled = Math.round(containers * size * 100);
        if (Math.abs(filled - cents) > cents * BOTTLING_TOLERANCE) {
          extra.push(
            `${containers} contenitori da ${String(size).replace('.', ',')} L fanno ${centsText(filled)}, non ${centsText(cents)}.`,
          );
        }
        lines.push({
          direction: 'OUT',
          vesselId: vessel.id,
          productId: await productIn(vessel.id, product.id),
          cents,
        });
        lines.push({ direction: 'IN', vesselId: null, productId: product.id, cents });
        if (input.haccpEstablishmentId) {
          if (!actor.haccp) {
            throw new WineryError(
              'Il lotto HACCP lo crea chi gestisce l’HACCP dell’azienda',
              403,
              'WINERY_HACCP_DENIED',
            );
          }
          haccpLot = { establishmentId: input.haccpEstablishmentId, product: product.name, liters };
        }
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
      ...extra,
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

    const foodLot = haccpLot
      ? await createLotIn(
          tx,
          {
            orgId: actor.orgId,
            userId: actor.userId,
            documents: actor.documents ?? 'none',
            actorOrgId: actor.actorOrgId,
            canManage: true,
          },
          {
            establishmentId: haccpLot.establishmentId,
            code: data.lotCode ?? '',
            product: haccpLot.product,
            producedOn: occurredOn,
            quantity: haccpLot.liters,
            unit: 'L',
          },
          now,
        )
      : null;
    const created = await tx.wineOperation.create({
      data: {
        orgId: actor.orgId,
        foodLotId: foodLot?.id ?? null,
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
            unit: l.unit ?? 'L',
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
      ...(foodLot ? { foodLotId: foodLot.id } : {}),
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
    if (fresh.foodLotId) {
      const lot = await tx.foodLot.findUnique({
        where: { id: fresh.foodLotId },
        select: { code: true },
      });
      warnings.push(
        `Il lotto HACCP «${lot?.code ?? fresh.lotCode ?? ''}» resta: gestiscilo nella pagina HACCP.`,
      );
    }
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
  /** Liters, or kilograms for grapes. */
  liters: string;
  unit: 'L' | 'KG';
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
  /** Fase 7D-2b: grapes in. */
  fieldPlotId: string | null;
  fieldPlotName: string | null;
  vineyard: string | null;
  grapeVariety: string | null;
  sugarContent: string | null;
  /** Vinification: liters per quintal of grapes. */
  yieldPerQuintal: string | null;
  /** Bottling. */
  containers: number | null;
  containerLiters: string | null;
  lotCode: string | null;
  foodLotId: string | null;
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
  /** Fase 7D-2b: grapes received and not crushed yet, in kilograms. */
  grapes: { productId: string; productName: string; kg: string }[];
};

/** Fase 7D-2b: what the forms offer: plots of «Terreni», HACCP establishments. */
export type LedgerOptions = {
  plots: { id: string; name: string }[] | null;
  establishments: { id: string; name: string }[] | null;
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
  options: LedgerOptions;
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
  const stocks = (prefix: 'pk:' | 'gr:') =>
    [...state.entries()]
      .filter(([key, c]) => key.startsWith(prefix) && c.cents !== 0)
      .map(([key, c]) => {
        const productId = key.slice(3);
        return { productId, productName: ledger.productName(productId), amount: c.cents };
      })
      .sort((a, b) => a.productName.localeCompare(b.productName, 'it'));
  const packaged = stocks('pk:').map(({ amount, ...p }) => ({
    ...p,
    liters: centsToLiters(amount),
  }));
  const grapes = stocks('gr:').map(({ amount, ...p }) => ({ ...p, kg: centsToLiters(amount) }));
  const options = await optionsOf(db, actor);
  const plotIds = [...new Set(operations.map((o) => o.fieldPlotId).filter(Boolean))] as string[];
  const plotNames = new Map(
    (plotIds.length > 0
      ? await db.fieldPlot.findMany({
          where: { orgId: actor.orgId, id: { in: plotIds } },
          select: { id: true, name: true },
        })
      : []
    ).map((p) => [p.id, p.name]),
  );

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
      grapes,
    },
    options,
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
        fieldPlotId: o.fieldPlotId,
        fieldPlotName: o.fieldPlotId ? (plotNames.get(o.fieldPlotId) ?? null) : null,
        vineyard: o.vineyard,
        grapeVariety: o.grapeVariety,
        sugarContent: o.sugarContent,
        yieldPerQuintal: o.kind === 'VINIFICATION' ? yieldView(o.movements) : null,
        containers: o.containers,
        containerLiters: o.containerLiters ? o.containerLiters.toString() : null,
        lotCode: o.lotCode,
        foodLotId: o.foodLotId,
        acceptedWarnings: o.warnings,
        warnings: o.voidedAt ? [] : [...(found?.warnings ?? []), ...(found?.mixing ?? [])],
        movements: o.movements.map((m) => ({
          direction: m.direction,
          vesselId: m.vesselId,
          vesselCode: m.vesselId ? (codes.get(m.vesselId) ?? '?') : null,
          productId: m.productId,
          productName: ledger.productName(m.productId),
          liters: m.liters.toFixed(2),
          unit: m.unit,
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

function yieldView(
  movements: {
    direction: WineMovementDirection;
    unit: 'L' | 'KG';
    liters: { toString(): string };
  }[],
): string {
  const sum = (pick: (m: (typeof movements)[number]) => boolean) =>
    movements.filter(pick).reduce((t, m) => t + toCents(m.liters), 0);
  return yieldOf(
    sum((m) => m.direction === 'IN' && m.unit === 'L'),
    sum((m) => m.direction === 'OUT' && m.unit === 'KG'),
  ).toFixed(2);
}

/** The plots of «Terreni» when it is on; the HACCP establishments when the person may use them. */
async function optionsOf(db: PrismaClient, actor: WineryActor): Promise<LedgerOptions> {
  const org = await db.tenant.findUnique({
    where: { id: actor.orgId },
    select: { module: true, enabledFeatures: true },
  });
  const on = (feature: string) =>
    !!org &&
    org.enabledFeatures.includes(feature) &&
    sectorFeatureApplies(feature, org.module ?? '');
  const [plots, establishments] = await Promise.all([
    on('land')
      ? db.fieldPlot.findMany({
          where: { orgId: actor.orgId, archivedAt: null },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        })
      : null,
    on('food_safety') && actor.haccp && actor.canManage
      ? db.foodEstablishment.findMany({
          where: { orgId: actor.orgId, archivedAt: null },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        })
      : null,
  ]);
  return { plots, establishments };
}
