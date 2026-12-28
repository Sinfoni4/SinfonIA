import { sectorFeature } from '../../modules/registry.js';
import { toIsoDate, todayInRome } from '../compliance/compliance.dates.js';
import { quarterLabel } from '../excise/excise-refund.service.js';
import { LOT_STATE_LABELS, NC_STATE_LABELS } from '../food-safety/food-safety.catalog.js';
import { REVIEW_STATE_LABELS } from '../sector/register-review.js';
import { personLabel } from '../sector/sector-records.service.js';
import { WASTE_MOVEMENT_LABELS } from '../waste/waste-register.service.js';
import { OPERATION_KIND_LABELS } from '../winery/winery.catalog.js';

import { ARCHIVE, type CollectedAccess, type CollectedModule } from './collected.service.js';

import type {
  DocumentVerification,
  ExciseInvoiceState,
  Prisma,
  PrismaClient,
} from '@prisma/client';

/**
 * M10e-1 (docs/mobile/PIANO_M10E.md): what has arrived, the latest first, from every module the
 * person reads for the whole organization. One line per entry with who wrote it: never totals per
 * person (choice 3a). Nothing is copied: each source is read a page at a time and merged.
 */

export const ARRIVAL_DAYS = [7, 30, 90] as const;
export type ArrivalDays = (typeof ARRIVAL_DAYS)[number];
export const ARRIVALS_LIMIT = 25;

export type ArrivalTone = 'todo' | 'ok' | 'off';

export type Arrival = {
  id: string;
  /** When it was written. */
  at: string;
  /** The day it is about, when it has one of its own. */
  day: string | null;
  module: string;
  moduleLabel: string;
  title: string;
  by: string;
  state: { label: string; tone: ArrivalTone } | null;
  voided: boolean;
  /** Where it came from, only where it is recorded: registers and archive (choice 4a). */
  channel: string | null;
  /** The document to open, for the archive. */
  documentId: string | null;
};

export type ArrivalsQuery = {
  days: ArrivalDays;
  module?: string;
  person?: string;
  /** `<time>|<id>` of the last line shown. */
  before?: string;
};

export type ArrivalsPage = {
  items: Arrival[];
  /** The cursor of the next page, or null at the end. */
  next: string | null;
  modules: CollectedModule[];
  people: Array<{ id: string; label: string }>;
  /** The modules that could not be read: their entries are missing from the list. */
  failed: string[];
};

/** A line before the name of its author is known. */
type Row = Omit<Arrival, 'at' | 'by' | 'moduleLabel' | 'id'> & {
  id: string;
  at: Date;
  userId: string | null;
};

type Cursor = { at: Date; id: string };
type Window = { since: Date; cursor: Cursor | null; person?: string; take: number };

const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\|([0-9a-f-]{36})$/;

export function parseCursor(value: string | undefined): Cursor | null {
  const m = value ? CURSOR.exec(value) : null;
  const at = m ? new Date(m[1]) : null;
  return m && at && !Number.isNaN(at.getTime()) ? { at, id: m[2] } : null;
}

/** The entries written in the window, before the cursor: the same order in every source. */
function written(w: Window) {
  return {
    createdAt: { gte: w.since },
    ...(w.cursor
      ? {
          OR: [
            { createdAt: { lt: w.cursor.at } },
            { createdAt: w.cursor.at, id: { lt: w.cursor.id } },
          ],
        }
      : {}),
  };
}

const LATEST = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];
const VOIDED = { label: 'Annullata', tone: 'off' as const };
const NOTHING = { voided: false, channel: null, documentId: null };

async function fromRegisters(
  db: PrismaClient,
  orgId: string,
  features: string[],
  w: Window,
): Promise<Row[]> {
  if (features.length === 0) return [];
  const rows = await db.sectorRecord.findMany({
    where: {
      orgId,
      feature: { in: features },
      ...(w.person ? { createdBy: w.person } : {}),
      ...written(w),
    },
    orderBy: LATEST,
    take: w.take,
    select: {
      id: true,
      feature: true,
      kind: true,
      title: true,
      occurredOn: true,
      createdBy: true,
      createdAt: true,
      voidedAt: true,
      reviewState: true,
      versions: { where: { version: 1 }, select: { channel: true } },
    },
  });
  return rows.map((r) => {
    const kind = sectorFeature(r.feature)?.records?.find((k) => k.kind === r.kind)?.label ?? r.kind;
    return {
      id: r.id,
      at: r.createdAt,
      userId: r.createdBy,
      day: r.occurredOn ? toIsoDate(r.occurredOn) : null,
      module: r.feature,
      title: r.title === kind ? kind : `${kind}: ${r.title}`,
      state: r.voidedAt
        ? VOIDED
        : r.reviewState
          ? {
              label: REVIEW_STATE_LABELS[r.reviewState],
              tone: r.reviewState === 'APPROVED' ? ('ok' as const) : ('todo' as const),
            }
          : null,
      voided: r.voidedAt !== null,
      channel: r.versions[0]?.channel ?? null,
      documentId: null,
    };
  });
}

async function fromFood(db: PrismaClient, orgId: string, w: Window): Promise<Row[]> {
  const base = { ...NOTHING, module: 'food_safety' };
  const [readings, cases, lots] = await Promise.all([
    db.foodReading.findMany({
      where: { orgId, ...(w.person ? { recordedBy: w.person } : {}), ...written(w) },
      orderBy: LATEST,
      take: w.take,
      include: { point: { select: { name: true } } },
    }),
    // Those opened by a reading are told by the reading itself.
    db.foodNonConformity.findMany({
      where: {
        orgId,
        readingId: null,
        openedAt: { gte: w.since },
        ...(w.person ? { openedBy: w.person } : {}),
        ...(w.cursor
          ? {
              OR: [
                { openedAt: { lt: w.cursor.at } },
                { openedAt: w.cursor.at, id: { lt: w.cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ openedAt: 'desc' }, { id: 'desc' }],
      take: w.take,
    }),
    db.foodLot.findMany({
      where: { orgId, ...(w.person ? { createdBy: w.person } : {}), ...written(w) },
      orderBy: LATEST,
      take: w.take,
    }),
  ]);
  return [
    ...readings.map((r) => ({
      ...base,
      id: r.id,
      at: r.createdAt,
      userId: r.recordedBy,
      day: todayInRome(r.measuredAt),
      title: `Controllo: ${r.point.name}${r.value === null ? '' : `, ${r.value.toString().replace('.', ',')}${r.unit ? ` ${r.unit}` : ''}`}`,
      state: r.voidedAt
        ? VOIDED
        : r.conform
          ? { label: 'Conforme', tone: 'ok' as const }
          : { label: 'Non conforme', tone: 'todo' as const },
      voided: r.voidedAt !== null,
    })),
    ...cases.map((c) => ({
      ...base,
      id: c.id,
      at: c.openedAt,
      userId: c.openedBy,
      day: null,
      title: `Non conformità ${c.number}/${c.year}`,
      state: {
        label: NC_STATE_LABELS[c.state],
        tone: c.state === 'CLOSED' ? ('ok' as const) : ('todo' as const),
      },
    })),
    ...lots.map((l) => ({
      ...base,
      id: l.id,
      at: l.createdAt,
      userId: l.createdBy,
      day: toIsoDate(l.producedOn),
      title: `Lotto ${l.code}: ${l.product}`,
      state: {
        label: LOT_STATE_LABELS[l.state],
        tone: l.state === 'BLOCKED' ? ('todo' as const) : ('ok' as const),
      },
    })),
  ];
}

async function fromWaste(db: PrismaClient, orgId: string, w: Window): Promise<Row[]> {
  const rows = await db.wasteRegisterEntry.findMany({
    where: { orgId, ...(w.person ? { createdBy: w.person } : {}), ...written(w) },
    orderBy: LATEST,
    take: w.take,
  });
  return rows.map((r) => ({
    ...NOTHING,
    id: r.id,
    at: r.createdAt,
    userId: r.createdBy,
    day: toIsoDate(r.operationOn),
    module: 'waste_records',
    title: `${WASTE_MOVEMENT_LABELS[r.movement]} n. ${r.number}/${r.year}: EER ${r.eerCode}, ${r.quantity.toString().replace('.', ',')} ${r.unit === 'KG' ? 'kg' : 'l'}`,
    state: r.voidedAt ? VOIDED : null,
    voided: r.voidedAt !== null,
  }));
}

const INVOICE_STATES: Record<ExciseInvoiceState, { label: string; tone: ArrivalTone }> = {
  TO_REVIEW: { label: 'Da rivedere', tone: 'todo' },
  VALIDATED: { label: 'Validata', tone: 'ok' },
  DISCARDED: { label: 'Scartata', tone: 'off' },
};

async function fromExcise(db: PrismaClient, orgId: string, w: Window): Promise<Row[]> {
  const base = { ...NOTHING, module: 'excise_refund' };
  const [invoices, km] = await Promise.all([
    db.exciseInvoice.findMany({
      where: { orgId, ...(w.person ? { uploadedBy: w.person } : {}), ...written(w) },
      orderBy: LATEST,
      take: w.take,
      select: {
        id: true,
        number: true,
        kind: true,
        fileName: true,
        issueDate: true,
        state: true,
        uploadedBy: true,
        createdAt: true,
      },
    }),
    db.exciseKmReading.findMany({
      where: { orgId, ...(w.person ? { enteredBy: w.person } : {}), ...written(w) },
      orderBy: LATEST,
      take: w.take,
      include: { vehicle: { select: { plate: true } } },
    }),
  ]);
  return [
    ...invoices.map((i) => ({
      ...base,
      id: i.id,
      at: i.createdAt,
      userId: i.uploadedBy,
      day: i.issueDate ? toIsoDate(i.issueDate) : null,
      title: `${i.kind === 'CREDIT_NOTE' ? 'Nota di credito' : 'Fattura'} ${i.number ? `n. ${i.number}` : `dal file ${i.fileName}`}`,
      state: INVOICE_STATES[i.state],
      voided: i.state === 'DISCARDED',
    })),
    ...km.map((k) => ({
      ...base,
      id: k.id,
      at: k.createdAt,
      userId: k.enteredBy,
      day: null,
      title: `${k.unit === 'HOURS' ? 'Ore' : 'Km'} di ${k.vehicle.plate}, ${quarterLabel(k.quarter)}`,
      state: null,
    })),
  ];
}

async function fromWinery(db: PrismaClient, orgId: string, w: Window): Promise<Row[]> {
  const rows = await db.wineOperation.findMany({
    where: { orgId, ...(w.person ? { recordedBy: w.person } : {}), ...written(w) },
    orderBy: LATEST,
    take: w.take,
  });
  return rows.map((r) => ({
    ...NOTHING,
    id: r.id,
    at: r.createdAt,
    userId: r.recordedBy,
    day: toIsoDate(r.occurredOn),
    module: 'winery',
    title: `${OPERATION_KIND_LABELS[r.kind]} n. ${r.number}/${r.year}`,
    state: r.voidedAt ? VOIDED : null,
    voided: r.voidedAt !== null,
  }));
}

const DOCUMENT_STATES: Record<DocumentVerification, { label: string; tone: ArrivalTone }> = {
  TO_REVIEW: { label: 'Da verificare', tone: 'todo' },
  VERIFIED: { label: 'Verificato', tone: 'ok' },
  REJECTED: { label: 'Rifiutato', tone: 'off' },
};

/**
 * The documents of the archive. `without`: the files already told by their own module (the photos
 * of the HACCP readings, the excise invoices) are not told twice.
 */
async function fromArchive(
  db: PrismaClient,
  access: CollectedAccess,
  without: { food: boolean; excise: boolean },
  w: Window,
): Promise<Row[]> {
  const out: Row[] = [];
  let cursor = w.cursor;
  for (;;) {
    const where: Prisma.CompanyDocumentWhereInput = {
      orgId: access.orgId,
      ...(access.confidential ? {} : { visibility: 'ORGANIZATION' }),
      ...(w.person ? { uploadedBy: w.person } : {}),
      ...(without.food ? { foodReadingPhotos: { none: {} } } : {}),
      ...written({ ...w, cursor }),
    };
    const rows = await db.companyDocument.findMany({
      where,
      orderBy: LATEST,
      take: w.take,
      select: {
        id: true,
        title: true,
        documentDate: true,
        source: true,
        uploadedBy: true,
        verification: true,
        archivedAt: true,
        createdAt: true,
      },
    });
    const invoices = without.excise
      ? await db.exciseInvoice.findMany({
          where: { orgId: access.orgId, documentId: { in: rows.map((r) => r.id) } },
          select: { documentId: true },
        })
      : [];
    const told = new Set(invoices.map((i) => i.documentId));
    for (const r of rows) {
      if (told.has(r.id)) continue;
      out.push({
        id: r.id,
        at: r.createdAt,
        userId: r.uploadedBy,
        day: r.documentDate ? toIsoDate(r.documentDate) : null,
        module: ARCHIVE,
        title: r.title,
        state: r.archivedAt
          ? { label: 'Tolto dall’archivio', tone: 'off' }
          : DOCUMENT_STATES[r.verification],
        voided: r.archivedAt !== null,
        channel: r.source,
        documentId: r.id,
      });
    }
    const last = rows.at(-1);
    if (!last || rows.length < w.take || out.length >= w.take) return out;
    cursor = { at: last.createdAt, id: last.id };
  }
}

/** The latest first; two entries of the same instant by id, as in the queries. */
function byLatest(a: Row, b: Row): number {
  return b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : -1);
}

/** Outside the organization: a delegate, or an external person who sent a file. */
function outsider(row: Row): string {
  if (row.channel === 'link' || row.channel === 'email') return 'Persona esterna';
  return row.userId ? 'Tramite delega' : 'Persona non più presente';
}

/** Every place an entry can come from, with the modules it tells about. */
function sourcesOf(
  db: PrismaClient,
  access: CollectedAccess,
  wanted: (id: string) => boolean,
  without: { food: boolean; excise: boolean },
  w: Window,
): Array<[string[], () => Promise<Row[]>]> {
  const registers = access.modules
    .map((m) => m.id)
    .filter((id) => wanted(id) && (sectorFeature(id)?.records?.length ?? 0) > 0);
  const sources: Array<[string[], () => Promise<Row[]>]> = [
    [registers, () => fromRegisters(db, access.orgId, registers, w)],
    [['food_safety'], () => fromFood(db, access.orgId, w)],
    [['waste_records'], () => fromWaste(db, access.orgId, w)],
    [['excise_refund'], () => fromExcise(db, access.orgId, w)],
    [['winery'], () => fromWinery(db, access.orgId, w)],
    [[ARCHIVE], () => fromArchive(db, access, without, w)],
  ];
  return sources.filter(([ids]) => ids.some(wanted));
}

/**
 * M10e-2: when something last arrived and in which module, for who follows the company: neither
 * what it is nor who wrote it. A file told by its own module counts too: it is the same arrival.
 */
export async function latestArrival(
  db: PrismaClient,
  access: CollectedAccess,
  onError: (module: string, err: unknown) => void = () => undefined,
): Promise<{ at: string; moduleLabel: string } | null> {
  const w: Window = { since: new Date(0), cursor: null, take: 1 };
  const has = (id: string) => access.modules.some((m) => m.id === id);
  const found = await Promise.all(
    sourcesOf(db, access, has, { food: false, excise: false }, w).map(async ([ids, read]) => {
      try {
        return await read();
      } catch (err: unknown) {
        onError(ids.join(','), err);
        return [];
      }
    }),
  );
  const last = found.flat().sort(byLatest)[0];
  if (!last) return null;
  return {
    at: last.at.toISOString(),
    moduleLabel: access.modules.find((m) => m.id === last.module)?.label ?? last.module,
  };
}

export async function listArrivals(
  db: PrismaClient,
  access: CollectedAccess,
  query: ArrivalsQuery,
  onError: (module: string, err: unknown) => void = () => undefined,
  now = new Date(),
): Promise<ArrivalsPage> {
  const has = (id: string) => access.modules.some((m) => m.id === id);
  const wanted = (id: string) => has(id) && (!query.module || query.module === id);
  const w: Window = {
    since: new Date(now.getTime() - query.days * 86_400_000),
    cursor: parseCursor(query.before),
    person: query.person,
    take: ARRIVALS_LIMIT + 1,
  };
  const sources = sourcesOf(
    db,
    access,
    wanted,
    // Asked for the archive alone, everything in it is listed.
    { food: wanted('food_safety'), excise: wanted('excise_refund') },
    w,
  );
  const label = (id: string) => access.modules.find((m) => m.id === id)?.label ?? id;
  const failed: string[] = [];
  const found = await Promise.all(
    sources.map(async ([ids, read]) => {
      try {
        return await read();
      } catch (err: unknown) {
        for (const id of ids) failed.push(label(id));
        onError(ids.join(','), err);
        return [];
      }
    }),
  );
  const rows = found.flat().sort(byLatest);
  const page = rows.slice(0, ARRIVALS_LIMIT);

  // Everyone who is or was a member; anyone else acted from outside and is not named.
  const members = await db.membership.findMany({
    where: { orgId: access.orgId },
    select: { user: { select: { id: true, email: true } } },
  });
  const names = new Map(members.map((m) => [m.user.id, personLabel(m.user)]));
  const last = page.at(-1);
  return {
    items: page.map(({ userId, ...r }) => ({
      ...r,
      at: r.at.toISOString(),
      moduleLabel: label(r.module),
      by: (userId && names.get(userId)) || outsider({ userId, ...r }),
    })),
    next: rows.length > ARRIVALS_LIMIT && last ? `${last.at.toISOString()}|${last.id}` : null,
    modules: access.modules.filter(
      (m) => !['land', 'pac_campaign', 'grants', 'business_startup'].includes(m.id),
    ),
    people: [...names]
      .map(([id, l]) => ({ id, label: l }))
      .sort((a, b) => a.label.localeCompare(b.label, 'it')),
    failed: failed.sort((a, b) => a.localeCompare(b, 'it')),
  };
}
