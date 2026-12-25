import { completeDraft } from '../../ai/perception/drafts/handoff.js';
import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { parseIsoDate, todayInRome, toIsoDate } from '../compliance/compliance.dates.js';

import { authorizationProblem, authorizationText, authorizedWhere } from './authorization.js';
import { PRODUCT_LABEL_SCHEMA_ID } from './perception/schema-ids.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { PlantProductKind, Prisma, PrismaClient, ProductVerification } from '@prisma/client';

/**
 * Fase 4A-1 (QD-02): the catalog of products for the field book.
 *
 * - The catalog of the platform: managed from the console, by hand or from a file: these come
 *   in «non verificato»; only the platform marks a product «verificato», with who and when. A
 *   change of its data or a new label makes it «non verificato» again. The open data of the
 *   Ministry (official-catalog.ts, SPE F6b) come in «verificato», with their authorization.
 * - The products of a company: written by the company when the catalog does not have them, seen
 *   only by it, never verified.
 * - Labels: versions with the day they apply from and where they are read; never changed.
 * - Nothing is inferred: no authorized crops, doses or safety intervals.
 */

export const PRODUCT_KINDS: readonly PlantProductKind[] = ['FITOSANITARIO', 'CONCIME', 'ALTRO'];
const PAGE_SIZE = 50;
const CHOICES = 20;

export class ProductError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404 | 409 = 400,
    readonly code = 'PRODUCT_INVALID',
  ) {
    super(message);
    this.name = 'ProductError';
  }
}

export type ProductInput = {
  registrationNumber?: string | null;
  name: string;
  holder?: string | null;
  formulation?: string | null;
  activeSubstances?: string | null;
  kind: PlantProductKind;
  source?: string | null;
};

export type LabelInput = { validFrom?: string | null; source: string; notes?: string | null };

export type LabelView = {
  version: number;
  validFrom: string | null;
  source: string;
  notes: string | null;
  createdAt: Date;
};

export type ProductView = {
  id: string;
  /** In the catalog of the platform, or of the company only. */
  scope: 'catalog' | 'company';
  registrationNumber: string | null;
  name: string;
  holder: string | null;
  formulation: string | null;
  activeSubstances: string | null;
  kind: PlantProductKind;
  source: string | null;
  verification: ProductVerification;
  verifiedAt: Date | null;
  /** SPE F6b: the authorization as the Ministry publishes it; null for any other product. */
  authorization: {
    state: string;
    expiresOn: string | null;
    revokedOn: string | null;
    /** What is wrong with it today, in Italian; null when nothing is. */
    problem: string | null;
  } | null;
  /** The latest version of its label, if any. */
  label: LabelView | null;
  archivedAt: Date | null;
};

export type ProductDetail = ProductView & { labels: LabelView[] };

/** A product to choose in an entry of the field book. */
export type ProductChoice = {
  id: string;
  name: string;
  registrationNumber: string | null;
  kind: PlantProductKind;
  verified: boolean;
  own: boolean;
  /** SPE F6b: «autorizzazione scaduta il …», today; null when nothing is wrong. */
  problem: string | null;
};

type Text = string | null | undefined;

function text(value: Text, label: string, max: number): string | null {
  const clean = (value ?? '').trim().replace(/\s+/g, ' ');
  if (clean.length > max) throw new ProductError(`${label}: al massimo ${max} caratteri`);
  return clean || null;
}

/** The values of a product as stored. */
export function cleanProduct(input: ProductInput) {
  const name = text(input.name, 'Nome commerciale', 160);
  if (!name) throw new ProductError('Nome commerciale: obbligatorio');
  if (!PRODUCT_KINDS.includes(input.kind)) throw new ProductError('Tipo di prodotto non valido');
  const registration = text(input.registrationNumber, 'Numero di registrazione', 40);
  if (registration && !/^[\p{L}\p{N} ./-]+$/u.test(registration)) {
    throw new ProductError('Numero di registrazione: solo lettere, cifre, spazi, punti e trattini');
  }
  return {
    name,
    kind: input.kind,
    registrationNumber: registration,
    holder: text(input.holder, 'Titolare', 160),
    formulation: text(input.formulation, 'Formulazione', 80),
    activeSubstances: text(input.activeSubstances, 'Sostanze attive', 500),
    source: text(input.source, 'Fonte', 300),
  };
}

function cleanLabel(input: LabelInput) {
  const source = text(input.source, 'Fonte dell’etichetta', 300);
  if (!source) throw new ProductError('Fonte dell’etichetta: obbligatoria (link o riferimento)');
  let validFrom: Date | null = null;
  if (input.validFrom) {
    validFrom = parseIsoDate(input.validFrom);
    if (!validFrom) throw new ProductError('Valida dal: data non valida');
  }
  const notes = (input.notes ?? '').trim();
  if (notes.length > 1000) throw new ProductError('Note: al massimo 1000 caratteri');
  return { source, validFrom, notes: notes || null };
}

type Row = Prisma.PlantProductGetPayload<{ include: { labels: true } }>;

function labelView(l: Row['labels'][number]): LabelView {
  return {
    version: l.version,
    validFrom: l.validFrom ? toIsoDate(l.validFrom) : null,
    source: l.source,
    notes: l.notes,
    createdAt: l.createdAt,
  };
}

function problemToday(p: Row | Prisma.PlantProductGetPayload<object>): string | null {
  const problem = authorizationProblem(p, todayInRome());
  return problem && authorizationText(problem);
}

function view(p: Row): ProductView {
  const latest = [...p.labels].sort((a, b) => b.version - a.version)[0];
  return {
    id: p.id,
    scope: p.orgId ? 'company' : 'catalog',
    registrationNumber: p.registrationNumber,
    name: p.name,
    holder: p.holder,
    formulation: p.formulation,
    activeSubstances: p.activeSubstances,
    kind: p.kind,
    source: p.source,
    verification: p.verification,
    verifiedAt: p.verifiedAt,
    authorization: p.authorization
      ? {
          state: p.authorizationState ?? '',
          expiresOn: p.authorizationExpiresOn ? toIsoDate(p.authorizationExpiresOn) : null,
          revokedOn: p.revokedOn ? toIsoDate(p.revokedOn) : null,
          problem: problemToday(p),
        }
      : null,
    label: latest ? labelView(latest) : null,
    archivedAt: p.archivedAt,
  };
}

function detail(p: Row): ProductDetail {
  return {
    ...view(p),
    labels: [...p.labels].sort((a, b) => b.version - a.version).map(labelView),
  };
}

/** «%» and «_» as they are written, not as wildcards. */
const literal = (text: string) => text.replace(/[\\%_]/g, '\\$&');

function searchWhere(search?: string): Prisma.PlantProductWhereInput {
  const q = literal((search ?? '').trim());
  if (!q) return {};
  return {
    OR: [
      { name: { contains: q, mode: 'insensitive' } },
      { registrationNumber: { contains: q, mode: 'insensitive' } },
      { activeSubstances: { contains: q, mode: 'insensitive' } },
    ],
  };
}

/** What a company sees: the verified products of the catalog and its own. */
function companyWhere(orgId: string): Prisma.PlantProductWhereInput {
  return {
    archivedAt: null,
    OR: [{ orgId: null, verification: 'VERIFIED' }, { orgId }],
  };
}

// --- a company ----------------------------------------------------------------------------------

export type CompanyActor = { orgId: string; userId: string; actorOrgId?: string };

async function logCompany(db: PrismaLike, actor: CompanyActor, eventType: string, payload: object) {
  await new AuditService(db).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType,
    payload: { ...payload, ...(actor.actorOrgId ? { byDelegation: true } : {}) },
  });
}

/** SPE F6b: without `all`, only what is authorized today (or not of the official catalog). */
export async function listCompanyProducts(
  db: PrismaLike,
  orgId: string,
  query: { search?: string; kind?: PlantProductKind; page?: number; all?: boolean } = {},
): Promise<{ items: ProductView[]; total: number; page: number; totalPages: number }> {
  const where: Prisma.PlantProductWhereInput = {
    AND: [
      companyWhere(orgId),
      searchWhere(query.search),
      query.kind ? { kind: query.kind } : {},
      query.all ? {} : authorizedWhere(todayInRome()),
    ],
  };
  const page = Math.max(query.page ?? 1, 1);
  const [total, rows] = await Promise.all([
    db.plantProduct.count({ where }),
    db.plantProduct.findMany({
      where,
      include: { labels: true },
      orderBy: [{ name: 'asc' }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
  ]);
  return {
    items: rows.map(view),
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
  };
}

/** The ways a registration number is written: with and without the zeros in front. */
function numberForms(text: string): string[] {
  const number = text.trim();
  if (!/^\d{1,6}$/.test(number)) return [];
  const short = number.replace(/^0+/, '');
  return short ? [number, ...[0, 4, 5, 6].map((n) => short.padStart(n, '0'))] : [];
}

/**
 * Products to choose in an entry, by name, registration number or active substance. The catalog has
 * thousands of them and only some are given: first the one with that very name or number, then what
 * is authorized today, then the rest (an entry may be of a past day).
 */
export async function productChoices(
  db: PrismaLike,
  orgId: string,
  query: { q?: string; kinds?: PlantProductKind[] },
): Promise<ProductChoice[]> {
  const q = (query.q ?? '').trim();
  const authorized = authorizedWhere(todayInRome());
  const steps: Prisma.PlantProductWhereInput[] = [
    ...(q
      ? [
          {
            OR: [
              { name: { equals: literal(q), mode: 'insensitive' as const } },
              { registrationNumber: { in: numberForms(q) } },
            ],
          },
        ]
      : []),
    { AND: [searchWhere(q), authorized] },
    { AND: [searchWhere(q), { NOT: authorized }] },
  ];
  const rows: Array<Prisma.PlantProductGetPayload<object>> = [];
  for (const step of steps) {
    if (rows.length >= CHOICES) break;
    rows.push(
      ...(await db.plantProduct.findMany({
        where: {
          AND: [
            companyWhere(orgId),
            step,
            query.kinds?.length ? { kind: { in: query.kinds } } : {},
            { id: { notIn: rows.map((r) => r.id) } },
          ],
        },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: CHOICES - rows.length,
      })),
    );
  }
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    registrationNumber: p.registrationNumber,
    kind: p.kind,
    verified: p.verification === 'VERIFIED',
    own: p.orgId !== null,
    problem: problemToday(p),
  }));
}

export async function getCompanyProduct(
  db: PrismaLike,
  orgId: string,
  id: string,
): Promise<ProductDetail> {
  const p = await db.plantProduct.findFirst({
    where: { id, OR: [{ orgId: null, verification: 'VERIFIED' }, { orgId }] },
    include: { labels: true },
  });
  if (!p) throw new NotFoundError('Product not found');
  return detail(p);
}

/**
 * The product an entry of the field book names: of the catalog (not archived) or of the company.
 * An entry already naming it keeps it even if it was archived since.
 */
export async function productForEntry(
  db: PrismaLike,
  orgId: string,
  id: string,
  already: boolean,
): Promise<{ name: string; registrationNumber: string | null; kind: PlantProductKind } | null> {
  const p = await db.plantProduct.findFirst({
    where: { id, OR: [{ orgId: null }, { orgId }], ...(already ? {} : { archivedAt: null }) },
    select: { name: true, registrationNumber: true, kind: true },
  });
  return p;
}

export async function createOwnProduct(
  prisma: PrismaClient,
  actor: CompanyActor,
  input: ProductInput,
  /** SPE F8a: the label the form was filled in from; saved, it is closed with the product. */
  perceptionDraftId?: string,
): Promise<{ id: string }> {
  const data = cleanProduct(input);
  return withTransaction(prisma, async (tx) => {
    const created = await tx.plantProduct.create({
      data: {
        ...data,
        orgId: actor.orgId,
        source: data.source ?? 'Inserito dall’azienda',
        createdBy: actor.userId,
      },
      select: { id: true },
    });
    await logCompany(tx, actor, 'PLANT_PRODUCT_CREATED', { name: data.name });
    if (perceptionDraftId) {
      await completeDraft(
        tx,
        { orgId: actor.orgId, userId: actor.userId, readAll: true },
        {
          draftId: perceptionDraftId,
          schemaIds: [PRODUCT_LABEL_SCHEMA_ID],
          target: { type: 'plant_product', id: created.id },
          final: {
            product: data.name,
            registrationNumber: data.registrationNumber,
            holder: data.holder,
            activeSubstances: data.activeSubstances,
          },
        },
      );
    }
    return created;
  });
}

export async function updateOwnProduct(
  prisma: PrismaClient,
  actor: CompanyActor,
  id: string,
  input: ProductInput,
): Promise<{ id: string }> {
  const data = cleanProduct(input);
  return withTransaction(prisma, async (tx) => {
    const done = await tx.plantProduct.updateMany({
      where: { id, orgId: actor.orgId, archivedAt: null },
      data: { ...data, source: data.source ?? 'Inserito dall’azienda' },
    });
    if (done.count === 0) throw new NotFoundError('Product not found');
    await logCompany(tx, actor, 'PLANT_PRODUCT_UPDATED', { name: data.name });
    return { id };
  });
}

export async function archiveOwnProduct(
  prisma: PrismaClient,
  actor: CompanyActor,
  id: string,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const p = await tx.plantProduct.findFirst({
      where: { id, orgId: actor.orgId, archivedAt: null },
      select: { name: true },
    });
    if (!p) throw new NotFoundError('Product not found');
    await tx.plantProduct.update({ where: { id }, data: { archivedAt: new Date() } });
    await logCompany(tx, actor, 'PLANT_PRODUCT_ARCHIVED', { name: p.name });
    return { id };
  });
}

async function nextLabel(
  tx: PrismaLike,
  productId: string,
  input: LabelInput,
  userId: string,
): Promise<number> {
  const data = cleanLabel(input);
  const last = await tx.plantProductLabel.findFirst({
    where: { productId },
    orderBy: { version: 'desc' },
    select: { version: true },
  });
  const version = (last?.version ?? 0) + 1;
  await tx.plantProductLabel.create({ data: { productId, version, ...data, createdBy: userId } });
  return version;
}

export async function addOwnLabel(
  prisma: PrismaClient,
  actor: CompanyActor,
  id: string,
  input: LabelInput,
): Promise<{ version: number }> {
  return withTransaction(prisma, async (tx) => {
    const p = await tx.plantProduct.findFirst({
      where: { id, orgId: actor.orgId, archivedAt: null },
      select: { name: true },
    });
    if (!p) throw new NotFoundError('Product not found');
    const version = await nextLabel(tx, id, input, actor.userId);
    await logCompany(tx, actor, 'PLANT_PRODUCT_LABEL_ADDED', { name: p.name, version });
    return { version };
  });
}

// --- the platform ---------------------------------------------------------------------------------

export type PlatformActor = { userId: string };

async function logPlatform(
  db: PrismaLike,
  actor: PlatformActor,
  action: string,
  payload: Prisma.InputJsonValue,
) {
  await db.platformAuditLog.create({
    data: { actorUserId: actor.userId, action, orgId: null, payload },
  });
}

export async function listCatalog(
  db: PrismaLike,
  query: {
    search?: string;
    kind?: PlantProductKind;
    verification?: ProductVerification;
    archived?: boolean;
    page?: number;
  } = {},
): Promise<{ items: ProductView[]; total: number; page: number; totalPages: number }> {
  const where: Prisma.PlantProductWhereInput = {
    AND: [
      { orgId: null, archivedAt: query.archived ? { not: null } : null },
      searchWhere(query.search),
      query.kind ? { kind: query.kind } : {},
      query.verification ? { verification: query.verification } : {},
    ],
  };
  const page = Math.max(query.page ?? 1, 1);
  const [total, rows] = await Promise.all([
    db.plantProduct.count({ where }),
    db.plantProduct.findMany({
      where,
      include: { labels: true },
      orderBy: [{ name: 'asc' }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
  ]);
  return {
    items: rows.map(view),
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
  };
}

export async function getCatalogProduct(db: PrismaLike, id: string): Promise<ProductDetail> {
  const p = await db.plantProduct.findFirst({
    where: { id, orgId: null },
    include: { labels: true },
  });
  if (!p) throw new NotFoundError('Product not found');
  return detail(p);
}

async function sameRegistration(db: PrismaLike, registration: string | null, except?: string) {
  if (!registration) return;
  const other = await db.plantProduct.findFirst({
    where: {
      orgId: null,
      registrationNumber: { equals: registration, mode: 'insensitive' },
      ...(except ? { id: { not: except } } : {}),
    },
    select: { name: true },
  });
  if (other) {
    throw new ProductError(
      `C'è già nel catalogo un prodotto con questo numero di registrazione: «${other.name}»`,
      409,
      'PRODUCT_EXISTS',
    );
  }
}

export async function createCatalogProduct(
  prisma: PrismaClient,
  actor: PlatformActor,
  input: ProductInput,
): Promise<{ id: string }> {
  const data = cleanProduct(input);
  return withTransaction(prisma, async (tx) => {
    await sameRegistration(tx, data.registrationNumber);
    const created = await tx.plantProduct.create({
      data: {
        ...data,
        source: data.source ?? 'Inserito dalla piattaforma',
        createdBy: actor.userId,
      },
      select: { id: true },
    });
    await logPlatform(tx, actor, 'PLANT_PRODUCT_CREATED', {
      productId: created.id,
      name: data.name,
    });
    return created;
  });
}

/** A change of the data of a catalog product: it must be verified again. */
export async function updateCatalogProduct(
  prisma: PrismaClient,
  actor: PlatformActor,
  id: string,
  input: ProductInput,
): Promise<{ id: string }> {
  const data = cleanProduct(input);
  return withTransaction(prisma, async (tx) => {
    await sameRegistration(tx, data.registrationNumber, id);
    const before = await tx.plantProduct.findFirst({
      where: { id, orgId: null },
      select: { registrationNumber: true },
    });
    const done = await tx.plantProduct.updateMany({
      where: { id, orgId: null, archivedAt: null },
      data: {
        ...data,
        source: data.source ?? 'Inserito dalla piattaforma',
        // Another number is another product: the authorization was of the first one.
        ...(before && before.registrationNumber !== data.registrationNumber
          ? {
              authorization: null,
              authorizationState: null,
              authorizationExpiresOn: null,
              revokedOn: null,
            }
          : {}),
        verification: 'UNVERIFIED',
        verifiedAt: null,
        verifiedBy: null,
      },
    });
    if (done.count === 0) throw new NotFoundError('Product not found');
    await logPlatform(tx, actor, 'PLANT_PRODUCT_UPDATED', { productId: id, name: data.name });
    return { id };
  });
}

/** Marks catalog products as checked against an authoritative source: who and when. */
export async function verifyCatalogProducts(
  prisma: PrismaClient,
  actor: PlatformActor,
  ids: string[],
): Promise<{ verified: number }> {
  if (ids.length === 0) throw new ProductError('Nessun prodotto scelto');
  return withTransaction(prisma, async (tx) => {
    const done = await tx.plantProduct.updateMany({
      where: { id: { in: ids }, orgId: null, archivedAt: null, verification: 'UNVERIFIED' },
      data: { verification: 'VERIFIED', verifiedAt: new Date(), verifiedBy: actor.userId },
    });
    await logPlatform(tx, actor, 'PLANT_PRODUCTS_VERIFIED', { rows: done.count });
    return { verified: done.count };
  });
}

export async function archiveCatalogProduct(
  prisma: PrismaClient,
  actor: PlatformActor,
  id: string,
): Promise<{ id: string }> {
  return withTransaction(prisma, async (tx) => {
    const p = await tx.plantProduct.findFirst({
      where: { id, orgId: null, archivedAt: null },
      select: { name: true },
    });
    if (!p) throw new NotFoundError('Product not found');
    await tx.plantProduct.update({ where: { id }, data: { archivedAt: new Date() } });
    await logPlatform(tx, actor, 'PLANT_PRODUCT_ARCHIVED', { productId: id, name: p.name });
    return { id };
  });
}

/** A new version of the label of a catalog product: it must be verified again. */
export async function addCatalogLabel(
  prisma: PrismaClient,
  actor: PlatformActor,
  id: string,
  input: LabelInput,
): Promise<{ version: number }> {
  return withTransaction(prisma, async (tx) => {
    const p = await tx.plantProduct.findFirst({
      where: { id, orgId: null, archivedAt: null },
      select: { name: true },
    });
    if (!p) throw new NotFoundError('Product not found');
    const version = await nextLabel(tx, id, input, actor.userId);
    await tx.plantProduct.update({
      where: { id },
      data: { verification: 'UNVERIFIED', verifiedAt: null, verifiedBy: null },
    });
    await logPlatform(tx, actor, 'PLANT_PRODUCT_LABEL_ADDED', {
      productId: id,
      name: p.name,
      version,
    });
    return { version };
  });
}

export { nextLabel as addLabelVersion };
