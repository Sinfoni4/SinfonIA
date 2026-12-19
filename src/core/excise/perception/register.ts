import { extractFuelInvoice } from '../../../ai/perception/layouts/index.js';
import {
  findSchema,
  registerChecks,
  registerSchema,
  registerSupplierCatalog,
  type Extraction,
  type SupplierCatalog,
} from '../../../ai/perception/schemas/index.js';
import { checkInvoice, type CheckInvoice, type CheckLine } from '../excise-invoice-checks.js';

import fuelInvoiceSchema from './artigianato.fuel_invoice.v1.json' with { type: 'json' };

import type { CheckResult } from '../../../ai/perception/drafts/contracts.js';
import type { PrismaClient } from '@prisma/client';

/**
 * SPE F2b: what the excise module gives the perception engine (ADR-002: the module calls SPE, never
 * the other way). The schema of the fuel invoice, read with the layouts of SPE; the checks of the
 * excise invoices, the same codes and messages as today (excise-invoice-checks.ts); the catalog of
 * the suppliers, with the layout of those that have rules of their own.
 *
 * The checks that need the company (its VAT number, its vehicles, its other invoices, the invoice a
 * credit note corrects) run when the draft reaches the excise flow (F3), not here.
 */

export const FUEL_INVOICE_SCHEMA_ID = 'artigianato.fuel_invoice.v1';

/** The reader of the catalog (excise_supplier.reader) → the layout of SPE. */
const LAYOUT_OF_READER: Readonly<Record<string, string>> = { SAVO: 'savo.v1' };

/** Need the company: done in the excise flow (F3). */
const COMPANY_CHECKS = new Set(['NEW_PLATE', 'CREDIT_NOTE_LINK']);

type Line = NonNullable<Extraction['lines']>[number];

export function fuelInvoiceChecks(doc: Extraction): CheckResult[] {
  const value = (k: string) => doc.data[k]?.value ?? null;
  const at = (line: Line, k: string) => line[k]?.value ?? null;
  const lines: CheckLine[] = (doc.lines ?? []).map((line, i) => ({
    id: `line:${i + 1}`,
    position: i + 1,
    block: at(line, 'block'),
    plate: at(line, 'plate'),
    product: (at(line, 'product') ?? 'OTHER') as CheckLine['product'],
    refuelDate: at(line, 'refuelDate'),
    liters: at(line, 'liters'),
    price: at(line, 'price'),
    amount: at(line, 'amount'),
    litersDerived: at(line, 'litersDerived') === 'true',
    excludedReason: null,
  }));
  const invoice: CheckInvoice = {
    kind: value('documentKind') === 'credit_note' ? 'CREDIT_NOTE' : 'INVOICE',
    number: value('documentNumber'),
    issueDate: value('documentDate'),
    taxable: value('taxable'),
    vat: value('vat'),
    total: value('total'),
    creditOfId: null,
    customerVatFound: null,
    supplierKnown: doc.meta?.supplierInCatalog ?? false,
    // A supplier's own rules or a known print: the blocks and their contributions are checked.
    reader: doc.meta?.layoutKind === 'generic' || !doc.meta ? 'GENERIC' : 'SAVO',
    duplicateOf: null,
  };
  return checkInvoice(invoice, lines, { knownPlates: new Set(), accepted: [] })
    .filter((issue) => !COMPANY_CHECKS.has(issue.code))
    .map((issue) => ({
      code: issue.code,
      severity: issue.severity,
      message: issue.message,
      ref: issue.ref,
      acceptable: issue.acceptable,
      accepted: null,
    }));
}

export const exciseSupplierCatalog: SupplierCatalog = async (db, vatNumbers) => {
  const rows = await (db as Pick<PrismaClient, 'exciseSupplier'>).exciseSupplier.findMany({
    where: { vatNumber: { in: [...vatNumbers] }, archivedAt: null },
    select: { vatNumber: true, reader: true },
  });
  return rows.map((r) => ({
    vatNumber: r.vatNumber,
    layoutId: LAYOUT_OF_READER[r.reader] ?? null,
  }));
};

/** At the start of the server (and in the tests); calling it again changes nothing. */
export function registerExcisePerception(): void {
  if (!findSchema(FUEL_INVOICE_SCHEMA_ID)) registerSchema(fuelInvoiceSchema, extractFuelInvoice);
  registerChecks(FUEL_INVOICE_SCHEMA_ID, fuelInvoiceChecks);
  registerSupplierCatalog(exciseSupplierCatalog);
}
