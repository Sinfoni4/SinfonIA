import { createHash } from 'node:crypto';

import { Prisma } from '@prisma/client';

import { detectFileKind } from '../../ai/ocr/text-extraction.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { toIsoDate } from '../compliance/compliance.dates.js';
import { recordUsage } from '../usage/usage.service.js';

import { normalizePlate } from './excise-engine.js';
import { checkInvoice, openBlocking, type CheckIssue } from './excise-invoice-checks.js';
import {
  parseAmount,
  parseInvoice,
  type InvoiceReader,
  type ParsedInvoice,
} from './excise-invoice-parser.js';
import { readInvoicePdf, type InvoiceReaders } from './excise-invoice-reader.js';
import { readWithSpe, type SpeInvoice, type SpeReading } from './excise-invoice-spe.js';
import {
  deniedFuel,
  isEInvoiceFile,
  plateUndecided,
  readXmlInvoices,
  type InvoiceTextView,
  xmlTextView,
} from './excise-invoice-xml.js';
import { ExciseError } from './excise-rates.js';
import { audit, dayOf, textOf, type ExciseActor } from './excise-vehicles.service.js';
import { recordShadow } from './perception/shadow.js';

import type { InvoiceOcr } from '../../ai/ocr/ocr.types.js';
import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';
import type {
  ExciseInvoice,
  ExciseInvoiceLine,
  ExciseInvoiceState,
  ExciseLineProduct,
  PrismaClient,
} from '@prisma/client';

/**
 * Fase ART-A2a (ART-32): the fuel invoices of a company, from the PDF exported by Argo.
 *
 * The file is read (text layer, or OCR for a scan), the lines are found by the reader of the
 * supplier, and the checks run. An invoice that passes them counts at once; one that does not waits
 * for a person, who fixes the lines (every change, with the values before, goes to the activity
 * log), lets a check pass with a reason, validates it or discards it with a reason. Never deleted.
 * The file goes to the archive of the company's documents too.
 */

export const LINE_PRODUCT_LABELS: Record<ExciseLineProduct, string> = {
  DIESEL: 'Gasolio',
  HVO: 'HVO',
  ADBLUE: 'AdBlue',
  FUEL_CONTRIBUTION: 'Contributo carburante',
  UREA_CONTRIBUTION: 'Contributo urea',
  OTHER: 'Altro',
};

export const INVOICE_STATE_LABELS: Record<ExciseInvoiceState, string> = {
  TO_REVIEW: 'Da rivedere',
  VALIDATED: 'Validata',
  DISCARDED: 'Scartata',
};

const READ_BY_LABELS: Record<string, string> = {
  TEXT: 'testo del PDF',
  MISTRAL: 'Mistral OCR',
  TESSERACT: 'OCR sul server',
  XML: 'XML',
};

const MAX_LINES = 400;
const GENERIC_LAYOUT = 'generic.v1';
const MAX_INVOICES_LISTED = 300;

// --- views -----------------------------------------------------------------------------------------

export type InvoiceLineView = {
  id: string;
  position: number;
  block: string | null;
  plate: string | null;
  product: ExciseLineProduct;
  productLabel: string;
  refuelDate: string | null;
  refuelTime: string | null;
  liters: string;
  price: string | null;
  amount: string | null;
  litersDerived: boolean;
  excludedReason: string | null;
  page: number | null;
  sourceText: string;
  edited: boolean;
};

export type InvoiceSummary = {
  id: string;
  number: string | null;
  issueDate: string | null;
  kind: 'INVOICE' | 'CREDIT_NOTE';
  supplier: string | null;
  total: string | null;
  dieselLiters: string;
  state: ExciseInvoiceState;
  stateLabel: string;
  readBy: string;
  readByLabel: string;
  fileName: string;
  /** Blocking checks still open, and warnings. */
  blocking: number;
  warnings: number;
  viaDelegation: boolean;
  createdAt: string;
};

export type InvoiceDetail = InvoiceSummary & {
  supplierVat: string | null;
  taxable: string | null;
  vat: string | null;
  creditOf: { id: string; number: string | null; issueDate: string | null } | null;
  format: string;
  pages: number;
  documentId: string | null;
  discardReason: string | null;
  validatedAt: string | null;
  lines: InvoiceLineView[];
  issues: CheckIssue[];
  /** Invoices a credit note may correct (same company, not credit notes). */
  creditCandidates: Array<{ id: string; number: string | null; issueDate: string | null }>;
  /**
   * ART-A4a: the approved declarations in force that use its lines: a change needs a new version.
   */
  inDeclarations: Array<{ id: string; quarter: string; version: number }>;
  /** SPE F3b: the layout of SPE that read it; null when read by the reader of before. */
  layoutId: string | null;
  /** SPE F3b: its place in the file, and the other invoices of the same file. */
  documentIndex: number;
  sameFile: Array<{ id: string; number: string | null; documentIndex: number }>;
};

export type InvoiceList = {
  invoices: InvoiceSummary[];
  counts: Record<ExciseInvoiceState, number>;
  /** Scanned invoices are read by Mistral OCR: on the server and for this company. */
  cloudOcr: { available: boolean; on: boolean };
  /** SPE F4: electronic invoices (.xml, .xml.p7m) can be uploaded. */
  xml: boolean;
  canManage: boolean;
};

type InvoiceRow = ExciseInvoice & {
  lines: ExciseInvoiceLine[];
  supplier: { name: string; reader: string } | null;
  creditOf: { id: string; number: string | null; issueDate: Date | null } | null;
};

const iso = (d: Date | null) => (d ? toIsoDate(d) : null);
const dec = (d: Prisma.Decimal | null) => (d === null ? null : d.toString());

type Accepted = { code: string; ref: string | null; reason: string; by?: string; at?: string };

function acceptedOf(row: ExciseInvoice): Accepted[] {
  return Array.isArray(row.acceptedChecks) ? (row.acceptedChecks as Accepted[]) : [];
}

/** Plates of the vehicles a person confirmed: the others are flagged on the invoice. */
async function contextOf(db: PrismaLike, orgId: string) {
  const vehicles = await db.exciseVehicle.findMany({
    where: { orgId, status: 'CONFIRMED' },
    select: { plate: true },
  });
  return new Set(vehicles.map((v) => v.plate));
}

async function duplicateOf(db: PrismaLike, row: ExciseInvoice) {
  if (!row.number || !row.issueDate || !row.total) return null;
  const other = await db.exciseInvoice.findFirst({
    where: {
      orgId: row.orgId,
      id: { not: row.id },
      state: { not: 'DISCARDED' },
      supplierVat: row.supplierVat,
      number: row.number,
      issueDate: row.issueDate,
      total: row.total,
      createdAt: { lte: row.createdAt },
    },
    select: { number: true, issueDate: true },
  });
  return other ? { number: other.number, issueDate: iso(other.issueDate) } : null;
}

/** The rules the invoice was read by: SPE's layout when SPE read it, else the supplier's. */
function readerOf(row: InvoiceRow): InvoiceReader {
  if (row.layoutId) return row.layoutId === GENERIC_LAYOUT ? 'GENERIC' : 'SAVO';
  return (row.supplier?.reader ?? 'GENERIC') as InvoiceReader;
}

async function issuesOf(db: PrismaLike, row: InvoiceRow, plates?: Set<string>) {
  return checkInvoice(
    {
      kind: row.kind,
      number: row.number,
      issueDate: iso(row.issueDate),
      taxable: dec(row.taxable),
      vat: dec(row.vat),
      total: dec(row.total),
      creditOfId: row.creditOfId,
      customerVatFound: row.customerVatFound,
      supplierKnown: row.supplierId !== null,
      reader: readerOf(row),
      duplicateOf: await duplicateOf(db, row),
    },
    row.lines
      .sort((a, b) => a.position - b.position)
      .map((l) => ({
        id: l.id,
        position: l.position,
        block: l.block,
        plate: l.plate,
        product: l.product,
        refuelDate: iso(l.refuelDate),
        liters: l.liters.toString(),
        price: dec(l.price),
        amount: dec(l.amount),
        litersDerived: l.litersDerived,
        excludedReason: l.excludedReason,
        ...(row.readBy === 'XML'
          ? { productConflict: deniedFuel(l), plateConflict: plateUndecided(l) }
          : {}),
      })),
    { knownPlates: plates ?? (await contextOf(db, row.orgId)), accepted: acceptedOf(row) },
  );
}

function lineView(l: ExciseInvoiceLine): InvoiceLineView {
  return {
    id: l.id,
    position: l.position,
    block: l.block,
    plate: l.plate,
    product: l.product,
    productLabel: LINE_PRODUCT_LABELS[l.product],
    refuelDate: iso(l.refuelDate),
    refuelTime: l.refuelTime,
    liters: l.liters.toString(),
    price: dec(l.price),
    amount: dec(l.amount),
    litersDerived: l.litersDerived,
    excludedReason: l.excludedReason,
    page: l.page,
    sourceText: l.sourceText,
    edited: l.edited,
  };
}

function summaryOf(row: InvoiceRow, issues: CheckIssue[]): InvoiceSummary {
  const diesel = row.lines
    .filter((l) => (l.product === 'DIESEL' || l.product === 'HVO') && !l.excludedReason)
    .reduce((s, l) => s.plus(l.liters), new Prisma.Decimal(0));
  return {
    id: row.id,
    number: row.number,
    issueDate: iso(row.issueDate),
    kind: row.kind,
    supplier: row.supplier?.name ?? null,
    total: dec(row.total),
    dieselLiters: diesel.toFixed(2),
    state: row.state,
    stateLabel: INVOICE_STATE_LABELS[row.state],
    readBy: row.readBy,
    readByLabel: READ_BY_LABELS[row.readBy] ?? row.readBy,
    fileName: row.fileName,
    blocking: row.state === 'DISCARDED' ? 0 : openBlocking(issues).length,
    warnings: issues.filter((i) => i.severity === 'WARNING').length,
    viaDelegation: row.actorOrgId !== null,
    createdAt: row.createdAt.toISOString(),
  };
}

const INCLUDE = {
  lines: true,
  supplier: { select: { name: true, reader: true } },
  creditOf: { select: { id: true, number: true, issueDate: true } },
} as const;

async function rowOf(db: PrismaLike, actor: ExciseActor, id: string): Promise<InvoiceRow> {
  const row = await db.exciseInvoice.findFirst({
    where: { id, orgId: actor.orgId },
    include: INCLUDE,
  });
  if (!row) throw new ExciseError('Fattura non trovata', 'EXCISE_NOT_FOUND', 404);
  return row;
}

/** Serializes the changes to one invoice. */
async function lockInvoice(tx: PrismaTx, actor: ExciseActor, id: string): Promise<InvoiceRow> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM excise_invoice WHERE id = ${id}::uuid AND org_id = ${actor.orgId}::uuid FOR UPDATE`;
  if (rows.length === 0) throw new ExciseError('Fattura non trovata', 'EXCISE_NOT_FOUND', 404);
  return rowOf(tx, actor, id);
}

function requireReview(row: ExciseInvoice) {
  if (row.state === 'VALIDATED') {
    throw new ExciseError(
      'La fattura è validata: riaprila per cambiarla',
      'EXCISE_INVOICE_STATE',
      409,
    );
  }
  if (row.state === 'DISCARDED') {
    throw new ExciseError(
      'La fattura è scartata: ripristinala per cambiarla',
      'EXCISE_INVOICE_STATE',
      409,
    );
  }
}

export async function getInvoice(
  db: PrismaLike,
  actor: ExciseActor,
  id: string,
): Promise<InvoiceDetail> {
  const row = await rowOf(db, actor, id);
  const issues = await issuesOf(db, row);
  const candidates =
    row.kind === 'CREDIT_NOTE'
      ? await db.exciseInvoice.findMany({
          where: { orgId: actor.orgId, kind: 'INVOICE', id: { not: row.id } },
          orderBy: [{ issueDate: 'desc' }, { createdAt: 'desc' }],
          take: 100,
          select: { id: true, number: true, issueDate: true },
        })
      : [];
  const declarations = await db.exciseDeclaration.findMany({
    where: {
      orgId: actor.orgId,
      supersededAt: null,
      rows: { some: { lineIds: { hasSome: row.lines.map((l) => l.id) } } },
    },
    select: { id: true, quarter: true, version: true },
    orderBy: { quarter: 'asc' },
  });
  const sameFile = await db.exciseInvoice.findMany({
    where: { orgId: actor.orgId, contentHash: row.contentHash, id: { not: row.id } },
    orderBy: { documentIndex: 'asc' },
    select: { id: true, number: true, documentIndex: true },
  });
  return {
    ...summaryOf(row, issues),
    supplierVat: row.supplierVat,
    taxable: dec(row.taxable),
    vat: dec(row.vat),
    creditOf: row.creditOf
      ? { id: row.creditOf.id, number: row.creditOf.number, issueDate: iso(row.creditOf.issueDate) }
      : null,
    format: row.format,
    pages: row.pages,
    documentId: row.documentId,
    discardReason: row.discardReason,
    validatedAt: row.validatedAt?.toISOString() ?? null,
    lines: row.lines.sort((a, b) => a.position - b.position).map(lineView),
    issues,
    creditCandidates: candidates.map((c) => ({
      id: c.id,
      number: c.number,
      issueDate: iso(c.issueDate),
    })),
    inDeclarations: row.lines.length > 0 ? declarations : [],
    layoutId: row.layoutId,
    documentIndex: row.documentIndex,
    sameFile,
  };
}

export async function listInvoices(
  db: PrismaLike,
  actor: ExciseActor & { canManage: boolean },
  options: { state?: ExciseInvoiceState; cloudOcrAvailable: boolean; xmlAvailable?: boolean },
): Promise<InvoiceList> {
  const [rows, grouped, settings, plates] = await Promise.all([
    db.exciseInvoice.findMany({
      where: { orgId: actor.orgId, ...(options.state ? { state: options.state } : {}) },
      include: INCLUDE,
      orderBy: [{ createdAt: 'desc' }],
      take: MAX_INVOICES_LISTED,
    }),
    db.exciseInvoice.groupBy({
      by: ['state'],
      where: { orgId: actor.orgId },
      _count: { _all: true },
    }),
    db.exciseSettings.findUnique({ where: { orgId: actor.orgId } }),
    contextOf(db, actor.orgId),
  ]);
  const invoices: InvoiceSummary[] = [];
  for (const row of rows) invoices.push(summaryOf(row, await issuesOf(db, row, plates)));
  const counts = { TO_REVIEW: 0, VALIDATED: 0, DISCARDED: 0 };
  for (const g of grouped) counts[g.state] = g._count._all;
  return {
    invoices,
    counts,
    cloudOcr: { available: options.cloudOcrAvailable, on: settings?.cloudOcr ?? true },
    xml: options.xmlAvailable ?? false,
    canManage: actor.canManage,
  };
}

/** SPE F4: an invoice read from its XML, as a text; `file` gives the file kept in the archive. */
export async function getInvoiceText(
  db: PrismaLike,
  actor: ExciseActor,
  id: string,
  file: (documentId: string) => Promise<Buffer>,
): Promise<InvoiceTextView> {
  const row = await rowOf(db, actor, id);
  if (row.format !== 'XML' || !row.documentId) {
    throw new ExciseError('File non trovato', 'EXCISE_NOT_FOUND', 404);
  }
  return xmlTextView(await file(row.documentId), row.documentIndex);
}

// --- upload ----------------------------------------------------------------------------------------

export type InvoiceFile = { fileName: string; content: Buffer };

export type UploadOptions = {
  readers: InvoiceReaders;
  /**
   * Puts the file in the archive of the company's documents, with what was read as its proposal;
   * returns the document. Null: the archive is not used (tests).
   */
  archive: ((ocr: InvoiceOcr) => Promise<string | null>) | null;
  /** SPE F3a: SPE reads the same pages too and the differences are kept (EXCISE_SPE_SHADOW). */
  shadow?: boolean;
  /** SPE F4: the electronic invoices too, .xml and .xml.p7m (EXCISE_XML). */
  xml?: boolean;
};

/**
 * Today's reading: the supplier is known by a VAT number of the catalog on the document, and its
 * reader is used. Shared by the upload and by the shadow comparison of the invoices uploaded before.
 */
export async function readWithToday(db: PrismaClient, pages: readonly string[]) {
  const found = parseInvoice(pages, 'GENERIC').vatNumbers;
  const supplier = found.length
    ? await db.exciseSupplier.findFirst({
        where: { vatNumber: { in: found } },
        select: { id: true, name: true, vatNumber: true, reader: true },
      })
    : null;
  const reader = (supplier?.reader ?? 'GENERIC') as InvoiceReader;
  return { supplier, reader, parsed: parseInvoice(pages, reader) };
}

const vatOf = (v: string | null | undefined) => {
  const digits = (v ?? '').replace(/\D/g, '');
  return digits.length === 11 ? digits : null;
};

/** What was read, as the proposal of the archive (a fuel invoice, to be checked there). */
function archiveProposal(
  parsed: ReturnType<typeof parseInvoice>,
  supplier: { name: string; vatNumber: string } | null,
  text: { readBy: string; format: string; totalPages: number },
): InvoiceOcr {
  return {
    documentType: 'invoice',
    supplierName: supplier?.name ?? null,
    supplierVat: supplier?.vatNumber ?? null,
    documentDate: parsed.issueDate,
    documentNumber: parsed.number,
    taxableAmount: parsed.taxable ? Math.abs(Number(parsed.taxable)) : null,
    vatRate: null,
    vatAmount: parsed.vat ? Math.abs(Number(parsed.vat)) : null,
    totalAmount: parsed.total ? Math.abs(Number(parsed.total)) : null,
    currency: 'EUR',
    items: [],
    missingFields: [],
    warnings: [],
    reviewRequired: true,
    extraction: {
      source:
        text.format === 'XML' ? 'plain_text' : text.format === 'PDF_TEXT' ? 'pdf_text' : 'ocr_pdf',
      pages: text.totalPages,
      confidence: null,
    },
  };
}

export async function uploadInvoice(
  db: PrismaClient,
  actor: ExciseActor,
  file: InvoiceFile,
  options: UploadOptions,
): Promise<InvoiceDetail> {
  const isXml = options.xml === true && isEInvoiceFile(file.content);
  if (!isXml && detectFileKind(file.content) !== 'pdf') {
    throw new ExciseError(
      options.xml
        ? 'Carica il PDF della fattura, oppure la fattura elettronica (.xml o .xml.p7m)'
        : 'Carica il PDF della fattura, come esportato da Argo',
      'EXCISE_INVALID_FILE',
    );
  }
  const contentHash = createHash('sha256').update(file.content).digest('hex');
  const same = await db.exciseInvoice.findFirst({
    where: { orgId: actor.orgId, contentHash },
    orderBy: { documentIndex: 'asc' },
    select: { number: true, createdAt: true },
  });
  if (same) {
    throw new ExciseError(
      `Questo file è già stato caricato il ${same.createdAt.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' })}${same.number ? ` (fattura n. ${same.number})` : ''}`,
      'EXCISE_DUPLICATE',
      409,
    );
  }
  const [settings, org] = await Promise.all([
    db.exciseSettings.findUnique({ where: { orgId: actor.orgId } }),
    db.tenant.findUnique({ where: { id: actor.orgId }, select: { vatNumber: true } }),
  ]);
  const cloudOcr = settings?.cloudOcr ?? true;
  const orgVat = vatOf(org?.vatNumber);
  // SPE F4 (decision 3a): an XML is read by SPE for every organization; a PDF by its own reader.
  const reading = isXml
    ? await catalogued(db, readXmlInvoices(file.content))
    : settings?.reader === 'SPE'
      ? await catalogued(db, await readWithSpe(db, file.content, options.readers, { cloudOcr }))
      : await todayReading(db, file.content, options.readers, cloudOcr);
  const { text } = reading;
  for (const doc of reading.invoices) {
    if (doc.parsed.lines.length > MAX_LINES) {
      throw new ExciseError(`Al massimo ${MAX_LINES} righe per fattura`, 'EXCISE_INVALID');
    }
  }

  let documentId: string | null = null;
  if (options.archive) {
    const first = reading.invoices[0];
    documentId = await options.archive(archiveProposal(first.parsed, first.supplier, text));
  }

  const ids = await withTransaction(db, async (tx) => {
    const created: string[] = [];
    for (const [documentIndex, doc] of reading.invoices.entries()) {
      const { parsed, supplier } = doc;
      const supplierVat =
        supplier?.vatNumber ??
        doc.supplierVat ??
        // In an XML the supplier has a field of its own: not there, not guessed.
        (isXml ? null : (parsed.vatNumbers.find((v) => v !== orgVat) ?? null));
      const invoice = await tx.exciseInvoice.create({
        data: {
          orgId: actor.orgId,
          supplierId: supplier?.id ?? null,
          supplierVat,
          number: parsed.number,
          issueDate: parsed.issueDate ? dayOf(parsed.issueDate, 'Data') : null,
          kind: parsed.kind,
          taxable: parsed.taxable,
          vat: parsed.vat,
          total: parsed.total,
          customerVatFound: orgVat ? parsed.vatNumbers.includes(orgVat) : null,
          format: text.format,
          readBy: text.readBy,
          pages: text.totalPages,
          fileName: file.fileName.slice(0, 200),
          contentHash,
          documentIndex,
          layoutId: doc.layoutId,
          documentId,
          uploadedBy: actor.userId,
          actorOrgId: actor.actorOrgId ?? null,
          lines: {
            create: parsed.lines.map((l) => ({
              orgId: actor.orgId,
              position: l.position,
              block: l.block,
              plate: l.plate,
              product: l.product,
              refuelDate: l.refuelDate ? dayOf(l.refuelDate, 'Data') : null,
              refuelTime: l.refuelTime,
              // Not read: kept as 0, and the checks ask a person to write them.
              liters: l.liters ?? '0',
              price: l.price,
              amount: l.amount,
              litersDerived: l.litersDerived,
              page: l.page,
              sourceText: l.sourceText,
            })),
          },
        },
        include: INCLUDE,
      });
      const plates = await addNewPlates(tx, actor, invoice.lines, invoice.id);
      const issues = await issuesOf(tx, invoice, plates);
      const clean = openBlocking(issues).length === 0;
      const auto =
        clean && autoValidates(reading.spe, text, doc, settings?.autoValidateOcr ?? false);
      const row = auto
        ? await tx.exciseInvoice.update({
            where: { id: invoice.id },
            data: { state: 'VALIDATED', validatedAt: new Date() },
            include: INCLUDE,
          })
        : invoice;
      await audit(tx, actor, 'excise.invoice.uploaded', {
        invoiceId: row.id,
        number: row.number,
        format: row.format,
        readBy: row.readBy,
        lines: row.lines.length,
        state: row.state,
        blocking: openBlocking(issues).map((i) => i.code),
        ...(reading.spe
          ? {
              reader: 'SPE',
              layoutId: doc.layoutId,
              documentIndex,
              documents: reading.invoices.length,
            }
          : {}),
      });
      if (auto && reading.spe) {
        await audit(tx, actor, 'excise.invoice.auto_validated', {
          invoiceId: row.id,
          readBy: row.readBy,
          layoutId: doc.layoutId,
        });
      }
      created.push(row.id);
    }
    // Mistral OCR pages, once per file (ADR-010).
    await recordUsage(tx, [
      {
        key: `excise.ocr.pages:${contentHash}`,
        tenantId: actor.orgId,
        kind: 'OCR_PAGES',
        quantity: reading.cloudPages,
        actorOrgId: actor.actorOrgId ?? null,
        userId: actor.userId,
      },
    ]);
    return created;
  });
  if (options.shadow && !reading.spe) {
    const today = reading.invoices[0];
    await recordShadow(db, { id: ids[0], orgId: actor.orgId }, 'UPLOAD', {
      pages: text.pages,
      readBy: text.readBy,
      reader: today.reader,
      supplierKnown: today.supplier !== null,
      parsed: today.parsed,
    });
  }
  return getInvoice(db, actor, ids[0]);
}

type ReadSupplier = { id: string; name: string; vatNumber: string; reader: string } | null;
type ReadInvoice = {
  parsed: ParsedInvoice;
  supplier: ReadSupplier;
  supplierVat: string | null;
  reader: InvoiceReader;
  layoutId: string | null;
  layoutKind: SpeInvoice['layoutKind'];
};
type Reading = {
  spe: boolean;
  text: Awaited<ReturnType<typeof readInvoicePdf>>;
  cloudPages: number;
  invoices: ReadInvoice[];
};

/** The reader of before: one invoice per file, the rules of the supplier of the catalog. */
async function todayReading(
  db: PrismaClient,
  content: Buffer,
  readers: InvoiceReaders,
  cloudOcr: boolean,
): Promise<Reading> {
  const text = await readInvoicePdf(content, readers, { cloudOcr });
  const { supplier, reader, parsed } = await readWithToday(db, text.pages);
  return {
    spe: false,
    text,
    // As before: the excise module does not count the pages of Mistral OCR.
    cloudPages: 0,
    invoices: [{ parsed, supplier, supplierVat: null, reader, layoutId: null, layoutKind: null }],
  };
}

/** SPE F3b: read by SPE, one invoice for each in the file (decision 3a), with its supplier. */
async function catalogued(db: PrismaClient, read: SpeReading): Promise<Reading> {
  const vats = [...new Set(read.invoices.map((d) => d.supplierVat).filter((v) => v !== null))];
  const suppliers = vats.length
    ? await db.exciseSupplier.findMany({
        where: { vatNumber: { in: vats } },
        select: { id: true, name: true, vatNumber: true, reader: true },
      })
    : [];
  return {
    spe: true,
    text: read.text,
    cloudPages: read.cloudPages,
    invoices: read.invoices.map((d) => ({
      parsed: d.parsed,
      supplier: suppliers.find((s) => s.vatNumber === d.supplierVat) ?? null,
      supplierVat: d.supplierVat,
      reader: d.layoutKind === 'generic' || !d.layoutKind ? 'GENERIC' : 'SAVO',
      layoutId: d.layoutId,
      layoutKind: d.layoutKind,
    })),
  };
}

/**
 * Whether an invoice with no blocking check counts at once. Before SPE: always, as today. With SPE
 * (ADR-009): the text of the PDF read by the rules of a supplier or a known print; Mistral OCR with
 * such a layout only when the platform turned it on; Tesseract and the generic reader never. An XML
 * always goes to a person until it is proven on real files (SPE F4, decision 4a).
 */
function autoValidates(
  spe: boolean,
  text: Reading['text'],
  doc: ReadInvoice,
  autoValidateOcr: boolean,
): boolean {
  if (!spe) return true;
  if (doc.layoutKind !== 'supplier' && doc.layoutKind !== 'print') return false;
  if (text.readBy === 'TEXT') return true;
  if (text.readBy === 'MISTRAL') return autoValidateOcr;
  return false;
}

/**
 * A plate of the invoice not among the vehicles becomes a vehicle «da confermare»: the person
 * completes Euro class and mass in the tab Mezzi. Returns the plates of the confirmed vehicles.
 */
async function addNewPlates(
  tx: PrismaTx,
  actor: ExciseActor,
  lines: ReadonlyArray<Pick<ExciseInvoiceLine, 'plate' | 'product'>>,
  invoiceId: string,
): Promise<Set<string>> {
  const all = await tx.exciseVehicle.findMany({
    where: { orgId: actor.orgId },
    select: { plate: true },
  });
  const known = new Set(all.map((v) => v.plate));
  const fresh = [
    ...new Set(
      lines
        .filter((l) => (l.product === 'DIESEL' || l.product === 'HVO') && l.plate)
        .map((l) => l.plate!)
        .filter((p) => /^[A-Z]{2}\d{3}[A-Z]{2}$/.test(p) && !known.has(p)),
    ),
  ];
  for (const plate of fresh) {
    const created = await tx.exciseVehicle.createMany({
      data: [
        {
          orgId: actor.orgId,
          plate,
          kind: 'OTHER',
          notes: 'Aggiunto da una fattura: completa tipo, classe Euro e massa.',
          createdBy: actor.userId,
        },
      ],
      skipDuplicates: true,
    });
    if (created.count > 0) {
      await audit(tx, actor, 'excise.vehicle.created', { plate, fromInvoiceId: invoiceId });
    }
  }
  return contextOf(tx, actor.orgId);
}

// --- review ----------------------------------------------------------------------------------------

export type InvoiceHeaderInput = {
  number?: string | null;
  issueDate?: string | null;
  taxable?: string | null;
  vat?: string | null;
  total?: string | null;
  kind?: 'INVOICE' | 'CREDIT_NOTE';
  creditOfId?: string | null;
};

function amountOf(value: string | null | undefined, label: string): string | null {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const parsed = parseAmount(String(value));
  if (parsed === null || Math.abs(Number(parsed)) >= 1e9) {
    throw new ExciseError(`${label}: importo non valido`, 'EXCISE_INVALID');
  }
  return parsed;
}

const headerSnapshot = (r: ExciseInvoice) => ({
  number: r.number,
  issueDate: iso(r.issueDate),
  taxable: dec(r.taxable),
  vat: dec(r.vat),
  total: dec(r.total),
  kind: r.kind,
  creditOfId: r.creditOfId,
});

export async function updateInvoiceHeader(
  db: PrismaClient,
  actor: ExciseActor,
  id: string,
  input: InvoiceHeaderInput,
): Promise<InvoiceDetail> {
  await withTransaction(db, async (tx) => {
    const row = await lockInvoice(tx, actor, id);
    requireReview(row);
    const data: Prisma.ExciseInvoiceUncheckedUpdateInput = {};
    if (input.number !== undefined) data.number = textOf(input.number, 'Numero', 40);
    if (input.issueDate !== undefined) {
      data.issueDate = input.issueDate ? dayOf(input.issueDate, 'Data della fattura') : null;
    }
    if (input.taxable !== undefined) data.taxable = amountOf(input.taxable, 'Imponibile');
    if (input.vat !== undefined) data.vat = amountOf(input.vat, 'IVA');
    if (input.total !== undefined) data.total = amountOf(input.total, 'Totale');
    const kind = input.kind ?? row.kind;
    if (input.kind !== undefined) data.kind = input.kind;
    if (input.creditOfId !== undefined || kind === 'INVOICE') {
      const target = kind === 'INVOICE' ? null : (input.creditOfId ?? row.creditOfId);
      if (target) {
        const origin = await tx.exciseInvoice.findFirst({
          where: { id: target, orgId: actor.orgId, kind: 'INVOICE' },
          select: { id: true },
        });
        if (!origin || origin.id === row.id) {
          throw new ExciseError('Fattura da correggere non trovata', 'EXCISE_INVALID');
        }
      }
      data.creditOfId = target;
    }
    const updated = await tx.exciseInvoice.update({ where: { id }, data });
    await audit(tx, actor, 'excise.invoice.edited', {
      invoiceId: id,
      before: headerSnapshot(row),
      after: headerSnapshot(updated),
    });
  });
  return getInvoice(db, actor, id);
}

export type InvoiceLineInput = {
  plate?: string | null;
  product?: ExciseLineProduct;
  refuelDate?: string | null;
  refuelTime?: string | null;
  liters?: string | null;
  price?: string | null;
  amount?: string | null;
};

function lineData(input: InvoiceLineInput, sign: 1 | -1) {
  const data: Prisma.ExciseInvoiceLineUncheckedUpdateInput = {};
  if (input.plate !== undefined) {
    const plate = normalizePlate(input.plate ?? '');
    if (plate && !/^[A-Z0-9]{4,12}$/.test(plate)) {
      throw new ExciseError('Targa: da 4 a 12 lettere e cifre', 'EXCISE_INVALID');
    }
    data.plate = plate || null;
  }
  if (input.product !== undefined) data.product = input.product;
  if (input.refuelDate !== undefined) {
    data.refuelDate = input.refuelDate ? dayOf(input.refuelDate, 'Data del rifornimento') : null;
  }
  if (input.refuelTime !== undefined) {
    const time = (input.refuelTime ?? '').trim();
    if (time && !/^[0-2]\d:[0-5]\d$/.test(time)) {
      throw new ExciseError('Ora: nel formato HH:MM', 'EXCISE_INVALID');
    }
    data.refuelTime = time || null;
  }
  const signed = (v: string | null) =>
    v === null ? null : sign === -1 && !v.startsWith('-') && Number(v) !== 0 ? `-${v}` : v;
  if (input.liters !== undefined) {
    const liters = amountOf(input.liters, 'Litri');
    if (liters === null) throw new ExciseError('Litri: scrivili', 'EXCISE_INVALID');
    data.liters = signed(liters)!;
    data.litersDerived = false;
  }
  if (input.price !== undefined) data.price = amountOf(input.price, 'Prezzo');
  if (input.amount !== undefined) data.amount = signed(amountOf(input.amount, 'Importo'));
  return data;
}

const lineSnapshot = (l: ExciseInvoiceLine) => ({
  plate: l.plate,
  product: l.product,
  refuelDate: iso(l.refuelDate),
  refuelTime: l.refuelTime,
  liters: l.liters.toString(),
  price: dec(l.price),
  amount: dec(l.amount),
});

export async function updateInvoiceLine(
  db: PrismaClient,
  actor: ExciseActor,
  id: string,
  lineId: string,
  input: InvoiceLineInput,
): Promise<InvoiceDetail> {
  await withTransaction(db, async (tx) => {
    const row = await lockInvoice(tx, actor, id);
    requireReview(row);
    const line = row.lines.find((l) => l.id === lineId);
    if (!line) throw new ExciseError('Riga non trovata', 'EXCISE_NOT_FOUND', 404);
    const updated = await tx.exciseInvoiceLine.update({
      where: { id: lineId },
      data: { ...lineData(input, row.kind === 'CREDIT_NOTE' ? -1 : 1), edited: true },
    });
    await addNewPlates(tx, actor, [updated], id);
    await audit(tx, actor, 'excise.invoice.line.edited', {
      invoiceId: id,
      lineId,
      position: line.position,
      before: lineSnapshot(line),
      after: lineSnapshot(updated),
    });
  });
  return getInvoice(db, actor, id);
}

/** A line the reading missed, written by a person. */
export async function addInvoiceLine(
  db: PrismaClient,
  actor: ExciseActor,
  id: string,
  input: InvoiceLineInput,
): Promise<InvoiceDetail> {
  await withTransaction(db, async (tx) => {
    const row = await lockInvoice(tx, actor, id);
    requireReview(row);
    if (row.lines.length >= MAX_LINES) {
      throw new ExciseError(`Al massimo ${MAX_LINES} righe per fattura`, 'EXCISE_INVALID');
    }
    const data = lineData(
      { product: 'DIESEL', ...input },
      row.kind === 'CREDIT_NOTE' ? -1 : 1,
    ) as Prisma.ExciseInvoiceLineUncheckedCreateInput;
    if (data.liters === undefined) throw new ExciseError('Litri: scrivili', 'EXCISE_INVALID');
    const position = Math.max(0, ...row.lines.map((l) => l.position)) + 1;
    const created = await tx.exciseInvoiceLine.create({
      data: {
        ...data,
        invoiceId: id,
        orgId: actor.orgId,
        position,
        sourceText: 'Aggiunta a mano',
        edited: true,
      },
    });
    await addNewPlates(tx, actor, [created], id);
    await audit(tx, actor, 'excise.invoice.line.added', {
      invoiceId: id,
      lineId: created.id,
      position,
      after: lineSnapshot(created),
    });
  });
  return getInvoice(db, actor, id);
}

/** Left out of the calculation with the reason, or counted again (reason null). */
export async function setInvoiceLineExcluded(
  db: PrismaClient,
  actor: ExciseActor,
  id: string,
  lineId: string,
  reasonInput: string | null,
): Promise<InvoiceDetail> {
  const reason = reasonInput === null ? null : textOf(reasonInput, 'Motivo', 300);
  if (reasonInput !== null && (!reason || reason.length < 3)) {
    throw new ExciseError('Scrivi il motivo (almeno 3 caratteri)', 'EXCISE_INVALID');
  }
  await withTransaction(db, async (tx) => {
    const row = await lockInvoice(tx, actor, id);
    requireReview(row);
    const line = row.lines.find((l) => l.id === lineId);
    if (!line) throw new ExciseError('Riga non trovata', 'EXCISE_NOT_FOUND', 404);
    await tx.exciseInvoiceLine.update({ where: { id: lineId }, data: { excludedReason: reason } });
    await audit(
      tx,
      actor,
      reason ? 'excise.invoice.line.excluded' : 'excise.invoice.line.included',
      {
        invoiceId: id,
        lineId,
        position: line.position,
        ...(reason ? { reason } : {}),
      },
    );
  });
  return getInvoice(db, actor, id);
}

/** A person lets a check pass, with the reason; or takes that back (reason null). */
export async function acceptInvoiceCheck(
  db: PrismaClient,
  actor: ExciseActor,
  id: string,
  input: { code: string; ref: string | null; reason: string | null },
): Promise<InvoiceDetail> {
  const reason = input.reason === null ? null : textOf(input.reason, 'Motivo', 300);
  if (input.reason !== null && (!reason || reason.length < 3)) {
    throw new ExciseError('Scrivi il motivo (almeno 3 caratteri)', 'EXCISE_INVALID');
  }
  await withTransaction(db, async (tx) => {
    const row = await lockInvoice(tx, actor, id);
    requireReview(row);
    const accepted = acceptedOf(row).filter(
      (a) => !(a.code === input.code && (a.ref ?? null) === (input.ref ?? null)),
    );
    if (reason) {
      const issue = (await issuesOf(tx, row)).find(
        (i) => i.code === input.code && i.ref === (input.ref ?? null),
      );
      if (!issue || !issue.acceptable) {
        throw new ExciseError(
          'Questo controllo non si può lasciar passare: correggi la fattura',
          'EXCISE_INVALID',
        );
      }
      accepted.push({
        code: input.code,
        ref: input.ref ?? null,
        reason,
        by: actor.userId,
        at: new Date().toISOString(),
      });
    }
    await tx.exciseInvoice.update({
      where: { id },
      data: { acceptedChecks: accepted },
    });
    await audit(
      tx,
      actor,
      reason ? 'excise.invoice.check.accepted' : 'excise.invoice.check.reopened',
      {
        invoiceId: id,
        code: input.code,
        ref: input.ref ?? null,
        ...(reason ? { reason } : {}),
      },
    );
  });
  return getInvoice(db, actor, id);
}

export async function validateInvoice(
  db: PrismaClient,
  actor: ExciseActor,
  id: string,
): Promise<InvoiceDetail> {
  await withTransaction(db, async (tx) => {
    const row = await lockInvoice(tx, actor, id);
    requireReview(row);
    const open = openBlocking(await issuesOf(tx, row));
    if (open.length > 0) {
      throw new ExciseError(
        `Restano ${open.length === 1 ? '1 controllo' : `${open.length} controlli`} da risolvere: ${open
          .slice(0, 3)
          .map((i) => i.message)
          .join(' ')}`,
        'EXCISE_CHECKS_OPEN',
        409,
      );
    }
    await tx.exciseInvoice.update({
      where: { id },
      data: { state: 'VALIDATED', validatedBy: actor.userId, validatedAt: new Date() },
    });
    await audit(tx, actor, 'excise.invoice.validated', { invoiceId: id, number: row.number });
  });
  return getInvoice(db, actor, id);
}

/** Back to review: a validated invoice to change, or a discarded one taken back. */
export async function reopenInvoice(
  db: PrismaClient,
  actor: ExciseActor,
  id: string,
): Promise<InvoiceDetail> {
  await withTransaction(db, async (tx) => {
    const row = await lockInvoice(tx, actor, id);
    if (row.state === 'TO_REVIEW') return;
    await tx.exciseInvoice.update({
      where: { id },
      data: { state: 'TO_REVIEW', validatedBy: null, validatedAt: null, discardReason: null },
    });
    await audit(tx, actor, 'excise.invoice.reopened', { invoiceId: id, from: row.state });
  });
  return getInvoice(db, actor, id);
}

export async function discardInvoice(
  db: PrismaClient,
  actor: ExciseActor,
  id: string,
  reasonInput: string,
): Promise<InvoiceDetail> {
  const reason = textOf(reasonInput, 'Motivo', 300);
  if (!reason || reason.length < 3) {
    throw new ExciseError('Scrivi il motivo (almeno 3 caratteri)', 'EXCISE_INVALID');
  }
  await withTransaction(db, async (tx) => {
    const row = await lockInvoice(tx, actor, id);
    if (row.state === 'DISCARDED') return;
    await tx.exciseInvoice.update({
      where: { id },
      data: { state: 'DISCARDED', discardReason: reason, validatedBy: null, validatedAt: null },
    });
    await audit(tx, actor, 'excise.invoice.discarded', { invoiceId: id, reason, from: row.state });
  });
  return getInvoice(db, actor, id);
}

export async function setCloudOcr(
  db: PrismaClient,
  actor: ExciseActor,
  on: boolean,
): Promise<{ on: boolean }> {
  await withTransaction(db, async (tx) => {
    await tx.exciseSettings.upsert({
      where: { orgId: actor.orgId },
      create: { orgId: actor.orgId, cloudOcr: on, updatedBy: actor.userId },
      update: { cloudOcr: on, updatedBy: actor.userId },
    });
    await audit(tx, actor, 'excise.settings.cloud_ocr', { on });
  });
  return { on };
}
