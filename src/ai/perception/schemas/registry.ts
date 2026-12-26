import { z } from 'zod';

import type { EInvoice } from '../documents/e-invoice.js';
import type { ReadEngine } from '../documents/router.js';
import type {
  CheckResult,
  Clarification,
  Conflict,
  Evidence,
  FIELD_SOURCES,
} from '../drafts/contracts.js';
import type { CopiedValue, CopyField } from '../extract/copied-fields.js';
import type { PhotoCode } from '../vision/codes.js';
import type { PerceptionChannel } from '@prisma/client';

/**
 * SPE F2a: the registry of the schemas (ADR-005: schemas in JSON, checked with Zod when they are
 * registered, so a wrong file stops the start and never a job). A schema says which fields a draft
 * has; its extractor reads them from the text of the files, each with its evidence, and returns
 * the checks. The engine's own schemas register here; from F2b the domain modules register theirs
 * (ADR-002: SPE never imports a module).
 */

export const SCHEMA_ID = /^[a-z]+(\.[a-z_]+)+\.v\d+$/;

export const SchemaField = z
  .object({
    name: z.string().regex(/^[a-z][a-zA-Z0-9]*$/),
    label: z.string().min(1),
    type: z.enum(['string', 'date', 'amount', 'vat_number', 'enum']),
    required: z.boolean(),
    values: z.array(z.string().min(1)).min(1).optional(),
  })
  .strict()
  .refine((f) => (f.type === 'enum') === (f.values !== undefined), {
    message: 'Solo un campo enum ha i valori, e li deve avere',
  });

export const SchemaDefinition = z
  .object({
    id: z.string().regex(SCHEMA_ID, 'Schema come «dominio.nome.v1»'),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    title: z.string().min(1),
    reviewPolicy: z.enum(['always', 'on_issues']),
    fields: z.array(SchemaField).min(1),
    /** SPE F2b: the lines of the document (a fuel invoice has one per refuelling). */
    lines: z
      .object({ label: z.string().min(1), fields: z.array(SchemaField).min(1) })
      .strict()
      .optional(),
  })
  .strict()
  .refine((s) => new Set(s.fields.map((f) => f.name)).size === s.fields.length, {
    message: 'Due campi con lo stesso nome',
  })
  .refine(
    (s) => !s.lines || new Set(s.lines.fields.map((f) => f.name)).size === s.lines.fields.length,
    {
      message: 'Due campi delle righe con lo stesso nome',
    },
  )
  .refine((s) => !s.lines || !s.fields.some((f) => f.name === 'lines'), {
    message: 'Il campo «lines» è riservato alle righe',
  });
export type SchemaDefinition = z.infer<typeof SchemaDefinition>;

/** The text of one file of the job, page by page, as the router read it. */
export type DocumentText = {
  mediaId: string;
  readBy: ReadEngine;
  pages: string[];
  /** SPE F4: the invoices of an XML file, field by field; `pages` is then the text of each. */
  invoices?: EInvoice[];
  /** SPE F5b: the pieces copied for the fields, from a voice message or from a label. */
  copied?: { from: 'voice' | 'label'; values: CopiedValue[] };
  /** SPE F6a: the barcodes, QR and DataMatrix on a photo. An address in them is never opened. */
  codes?: readonly PhotoCode[];
};

export type FieldResult = {
  value: string | null;
  confidence: number | null;
  source: (typeof FIELD_SOURCES)[number];
  evidence: Evidence[];
  resolution?: {
    status: 'matched' | 'ambiguous' | 'not_found';
    /** The id of what was matched in the catalog or in the lists of the company. */
    ref?: string;
    candidates?: string[];
  };
};

/** One document found in the files: a PDF may hold several invoices (SPE F2b), one draft each. */
export type Extraction = {
  data: Record<string, FieldResult>;
  /** The lines, when the schema has them, each a record of fields. */
  lines?: Array<Record<string, FieldResult>>;
  checks: CheckResult[];
  /** SPE F5b: two sources that say different things, and what to ask the person. */
  conflicts?: Conflict[];
  clarifications?: Clarification[];
  /** How it was read: never the content (layout, how the supplier was recognized). */
  meta?: { layoutId: string; layoutKind: LayoutKind; supplierInCatalog: boolean };
};

/** `supplier`: rules of one supplier; `print`: a print used by many (SdI, AssoSoftware). */
export type LayoutKind = 'supplier' | 'print' | 'generic';

/** A supplier of the catalog of a domain, by VAT number, with its layout if it has one. */
export type SupplierMatch = { vatNumber: string; layoutId: string | null };

export type ExtractContext = {
  /** The suppliers of the catalogs whose VAT number is in the files. */
  suppliers: readonly SupplierMatch[];
  /** When the files were made: «oggi» and «ieri» count from here (SPE F5b). */
  capturedAt?: Date;
  /** What the domain loaded for this job (`SchemaOptions.load`). */
  domain?: unknown;
};

export type Extractor = (
  docs: readonly DocumentText[],
  schema: SchemaDefinition,
  context: ExtractContext,
) => Extraction[];

/** SPE F5b: what a voice message may say for a schema. */
export type VoiceCopy = {
  fields: readonly CopyField[];
  /** What the text is, for the model. */
  what: string;
  /** Fixed rules on the whole sentence, the only moment it exists: what the model left out. */
  complete?: (values: readonly CopiedValue[], sentence: string) => CopiedValue[];
  /** Words that help the transcription: public terms only, never data of the company. */
  hints?: (db: unknown) => Promise<string[]>;
};

/** SPE F5b: what is read on the photo of a label. */
export type LabelCopy = {
  fields: readonly CopyField[];
  what: string;
  rule?: string;
  /** Fixed rules on the text of the label: they win over the model, and work without it. */
  read?: (text: string) => CopiedValue[];
};

export type SchemaOptions = {
  voice?: VoiceCopy;
  label?: LabelCopy;
  /** What the extractor needs of the company (plots, products): read once per job. */
  load?: (db: unknown, input: { orgId: string; docs: readonly DocumentText[] }) => Promise<unknown>;
  /**
   * Throws when the person may not use the module, on the channel the files come from; asked before
   * anything is read and at every change of a draft (SPE F8a).
   */
  authorize?: (db: unknown, principal: unknown, channel: PerceptionChannel) => Promise<void>;
  /** SPE F8a: what else a value written by a person says (a number names a product). */
  settle?: Settle;
};

/** SPE F8a: a value a person gave for a field, with the row they chose, if they chose one. */
export type Given = { field: string; value: string; ref?: string };

/** The fields that follow from it, and the checks that take the place of those of `codes`. */
export type Settled = {
  data: Record<string, Pick<FieldResult, 'value' | 'resolution'>>;
  codes: readonly string[];
  checks: CheckResult[];
};

export type Settle = (
  db: unknown,
  input: { orgId: string; given: Given; data: Record<string, FieldResult>; capturedAt: Date },
) => Promise<Settled | null>;

type Registered = { schema: SchemaDefinition; extract: Extractor; options: SchemaOptions };

const registry = new Map<string, Registered>();

export function registerSchema(
  raw: unknown,
  extract: Extractor,
  options: SchemaOptions = {},
): SchemaDefinition {
  const schema = SchemaDefinition.parse(raw);
  if (registry.has(schema.id)) throw new Error(`Schema già registrato: ${schema.id}`);
  registry.set(schema.id, { schema, extract, options });
  return schema;
}

// --- what the domain modules register (ADR-002: they call SPE, never the other way) -------------

/** Checks of a domain on a document read: pure, no database (the company's data come in F3). */
export type DomainChecks = (doc: Extraction) => CheckResult[];

/** The suppliers of a domain catalog among the VAT numbers found; read once per job. */
export type SupplierCatalog = (
  db: unknown,
  vatNumbers: readonly string[],
) => Promise<SupplierMatch[]>;

const domainChecks = new Map<string, DomainChecks[]>();
const catalogs: SupplierCatalog[] = [];

/** Registering the same function twice is harmless (a module may register at every start). */
export function registerChecks(schemaId: string, checks: DomainChecks): void {
  const list = domainChecks.get(schemaId) ?? [];
  if (!list.includes(checks)) domainChecks.set(schemaId, [...list, checks]);
}

export function checksOf(schemaId: string): readonly DomainChecks[] {
  return domainChecks.get(schemaId) ?? [];
}

export function registerSupplierCatalog(catalog: SupplierCatalog): void {
  if (!catalogs.includes(catalog)) catalogs.push(catalog);
}

/** Every catalog's suppliers among the VAT numbers, the first catalog winning on a repeat. */
export async function suppliersOf(
  db: unknown,
  vatNumbers: readonly string[],
): Promise<SupplierMatch[]> {
  if (vatNumbers.length === 0) return [];
  const found = new Map<string, SupplierMatch>();
  for (const catalog of catalogs) {
    for (const match of await catalog(db, vatNumbers)) {
      if (!found.has(match.vatNumber)) found.set(match.vatNumber, match);
    }
  }
  return [...found.values()];
}

/** Only for tests: forget what the domains registered. */
export function resetDomainRegistrations(): void {
  domainChecks.clear();
  catalogs.length = 0;
}

export function findSchema(id: string): Registered | null {
  return registry.get(id) ?? null;
}

export function schemaIds(): string[] {
  return [...registry.keys()].sort();
}
