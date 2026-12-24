import invoiceHeader from './common.invoice_header.v1.json' with { type: 'json' };
import { extractInvoiceHeader } from './invoice-header.js';
import { findSchema, registerSchema } from './registry.js';

export {
  checksOf,
  findSchema,
  registerChecks,
  registerSchema,
  registerSupplierCatalog,
  resetDomainRegistrations,
  schemaIds,
  suppliersOf,
} from './registry.js';
export type {
  DocumentText,
  DomainChecks,
  ExtractContext,
  Extraction,
  FieldResult,
  LabelCopy,
  SchemaDefinition,
  SupplierCatalog,
  SchemaOptions,
  SupplierMatch,
  VoiceCopy,
} from './registry.js';

/** SPE F2a: the schema of a job sent without one, until the engine recognizes documents. */
export const DEFAULT_SCHEMA_ID = 'common.invoice_header.v1';

// The engine's own schemas, registered once when the module is loaded.
if (!findSchema(DEFAULT_SCHEMA_ID)) {
  registerSchema(invoiceHeader, (docs, schema) => [extractInvoiceHeader(docs, schema)]);
}
