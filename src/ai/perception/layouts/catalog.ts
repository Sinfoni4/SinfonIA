import assosoftware from './fuel_invoice/assosoftware.v1.json' with { type: 'json' };
import fatturapaSdi from './fuel_invoice/fatturapa_sdi.v1.json' with { type: 'json' };
import generic from './fuel_invoice/generic.v1.json' with { type: 'json' };
import savo from './fuel_invoice/savo.v1.json' with { type: 'json' };
import { LayoutDefinition } from './layout.js';

/**
 * SPE F2b: the layouts of the fuel invoices, checked with Zod when the module is loaded (a wrong
 * file stops the start, never a job). `generic.v1` reads the invoices of a supplier with no rules
 * of its own (decision 3 of F2); the prints (SdI, AssoSoftware) are recognized by their text,
 * whoever the supplier.
 */

const layouts = new Map<string, LayoutDefinition>();

export function registerLayout(raw: unknown): LayoutDefinition {
  const layout = LayoutDefinition.parse(raw);
  if (layouts.has(layout.id)) throw new Error(`Layout già registrato: ${layout.id}`);
  layouts.set(layout.id, layout);
  return layout;
}

export function findLayout(id: string): LayoutDefinition | null {
  return layouts.get(id) ?? null;
}

export function layoutsOf(kind: LayoutDefinition['kind']): LayoutDefinition[] {
  return [...layouts.values()].filter((l) => l.kind === kind);
}

export const GENERIC_LAYOUT_ID = 'generic.v1';

for (const raw of [generic, savo, assosoftware, fatturapaSdi]) {
  if (!layouts.has((raw as { id: string }).id)) registerLayout(raw);
}
