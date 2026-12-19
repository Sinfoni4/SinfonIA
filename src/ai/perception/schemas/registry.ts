import { z } from 'zod';

import type { ReadEngine } from '../documents/router.js';
import type { CheckResult, Evidence, FIELD_SOURCES } from '../drafts/contracts.js';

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
  })
  .strict()
  .refine((s) => new Set(s.fields.map((f) => f.name)).size === s.fields.length, {
    message: 'Due campi con lo stesso nome',
  });
export type SchemaDefinition = z.infer<typeof SchemaDefinition>;

/** The text of one file of the job, page by page, as the router read it. */
export type DocumentText = { mediaId: string; readBy: ReadEngine; pages: string[] };

export type FieldResult = {
  value: string | null;
  confidence: number | null;
  source: (typeof FIELD_SOURCES)[number];
  evidence: Evidence[];
  resolution?: {
    status: 'matched' | 'ambiguous' | 'not_found';
    candidates?: string[];
  };
};

export type Extraction = {
  data: Record<string, FieldResult>;
  checks: CheckResult[];
};

export type Extractor = (docs: readonly DocumentText[], schema: SchemaDefinition) => Extraction;

type Registered = { schema: SchemaDefinition; extract: Extractor };

const registry = new Map<string, Registered>();

export function registerSchema(raw: unknown, extract: Extractor): SchemaDefinition {
  const schema = SchemaDefinition.parse(raw);
  if (registry.has(schema.id)) throw new Error(`Schema già registrato: ${schema.id}`);
  registry.set(schema.id, { schema, extract });
  return schema;
}

export function findSchema(id: string): Registered | null {
  return registry.get(id) ?? null;
}

export function schemaIds(): string[] {
  return [...registry.keys()].sort();
}
