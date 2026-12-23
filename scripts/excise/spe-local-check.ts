/**
 * SPE F3c: how SPE reads the fuel invoices of a folder, on this computer only. The same invoice in
 * more than one form (the AssoSoftware and SdI prints, and since F4 its XML, also .p7m), paired by
 * number and date, must give the same header and rows. The XML is the exact one: each print is
 * compared with it when it is there.
 * Prints counts and names of fields, never a value, a plate, a name or a file name; writes nothing;
 * no database, no OCR, no external service. The files stay outside the repository.
 *
 * Usage: npm run spe:local-check -- <folder> [--hold 2024-02,2025-07] [--only 2024-02,2025-07]
 * `--hold` leaves out the invoices of those months (kept for the final check), `--only` reads them.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DocumentWorker } from '../../src/ai/ocr/document-worker.js';
import { readEInvoices } from '../../src/ai/perception/documents/e-invoice.js';
import { EInvoiceError } from '../../src/ai/perception/documents/xml-tree.js';
import { XML_LAYOUT_ID } from '../../src/ai/perception/layouts/fuel-invoice-xml.js';
import { extractFuelInvoice } from '../../src/ai/perception/layouts/index.js';
import { findSchema, type Extraction } from '../../src/ai/perception/schemas/index.js';
import {
  FUEL_INVOICE_SCHEMA_ID,
  fuelInvoiceChecks,
  registerExcisePerception,
} from '../../src/core/excise/perception/register.js';

const HEADER = ['documentNumber', 'documentDate', 'taxable', 'vat', 'total', 'supplierVat'];
const ROW = ['product', 'plate', 'refuelDate', 'refuelTime', 'liters', 'price', 'amount'];
const NUMERIC = new Set(['taxable', 'vat', 'total', 'liters', 'price', 'amount']);
const FUEL = new Set(['DIESEL', 'HVO', 'ADBLUE']);

const months = (name: string) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? null : new Set((process.argv[i + 1] ?? '').split(','));
};
const same = (field: string, a: string | null, b: string | null) =>
  a === b || (NUMERIC.has(field) && a !== null && b !== null && Number(a) === Number(b));
const tally = (names: string[]) => {
  const n = new Map<string, number>();
  for (const x of names) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].map(([k, v]) => `${k} ${v}`).join(', ') || 'nessuno';
};

async function main() {
  const folder = process.argv[2];
  if (!folder || folder.startsWith('--')) throw new Error('Indica la cartella delle fatture');
  const hold = months('--hold');
  const only = months('--only');
  registerExcisePerception();
  const { schema } = findSchema(FUEL_INVOICE_SCHEMA_ID)!;
  const worker = new DocumentWorker();
  const docs: Extraction[] = [];
  let scans = 0;
  let refused = 0;
  try {
    for (const name of readdirSync(folder).filter((f) => /\.pdf$/i.test(f))) {
      const layer = await worker.extract(readFileSync(join(folder, name)), {
        maxPages: 0,
        minTextChars: 200,
      });
      if (layer.text === null) {
        scans += 1;
        continue;
      }
      const pages = layer.pageTexts ?? [layer.text];
      docs.push(
        ...extractFuelInvoice([{ mediaId: 'local', readBy: 'text', pages }], schema, {
          suppliers: [],
        }),
      );
    }
  } finally {
    await worker.terminate();
  }
  for (const name of readdirSync(folder).filter((f) => /\.(xml|p7m)$/i.test(f))) {
    try {
      const invoices = readEInvoices(readFileSync(join(folder, name)));
      const pages = invoices.map((i) => i.text.join('\n'));
      docs.push(
        ...extractFuelInvoice([{ mediaId: 'local', readBy: 'xml', pages, invoices }], schema, {
          suppliers: [],
        }),
      );
    } catch (err: unknown) {
      if (!(err instanceof EInvoiceError)) throw err;
      refused += 1;
    }
  }
  const head = (d: Extraction, f: string) => d.data[f]?.value ?? null;
  const month = (d: Extraction) => (head(d, 'documentDate') ?? '').slice(0, 7);
  const kept = docs.filter((d) => !hold?.has(month(d)) && (!only || only.has(month(d))));
  console.log(
    `Fatture lette: ${kept.length} (PDF senza testo: ${scans}, XML non leggibili: ${refused})`,
  );

  const byLayout = new Map<string, Extraction[]>();
  for (const d of kept) {
    const id = d.meta?.layoutId ?? '-';
    byLayout.set(id, [...(byLayout.get(id) ?? []), d]);
  }
  for (const [id, list] of byLayout) {
    const fuel = list.filter((d) => d.lines?.some((l) => FUEL.has(l.product?.value ?? '')));
    const codes = (d: Extraction) =>
      new Set(
        fuelInvoiceChecks(d)
          .filter((c) => c.severity === 'BLOCKING')
          .map((c) => c.code),
      );
    const clean = fuel.filter((d) => codes(d).size === 0).length;
    console.log(`${id}: ${list.length} fatture, con carburante ${fuel.length}, pulite ${clean}`);
    console.log(`  bloccanti (con carburante): ${tally(fuel.flatMap((d) => [...codes(d)]))}`);
    for (const d of fuel.filter((x) => codes(x).size > 0)) {
      console.log(`    ${month(d) || 'senza data'}: ${[...codes(d)].join(', ')}`);
    }
  }

  const key = (d: Extraction) => `${head(d, 'documentNumber')}|${head(d, 'documentDate')}`;
  const pairs = new Map<string, Extraction[]>();
  for (const d of kept) pairs.set(key(d), [...(pairs.get(key(d)) ?? []), d]);
  const xmlFirst = (a: Extraction, b: Extraction) =>
    Number(b.meta?.layoutId === XML_LAYOUT_ID) - Number(a.meta?.layoutId === XML_LAYOUT_ID);
  const twice = [...pairs.values()]
    .map((p) => p.sort(xmlFirst))
    .flatMap(([first, ...others]) => others.map((o) => [first, o] as const));
  const differences: string[] = [];
  let equal = 0;
  let rows = 0;
  for (const [a, b] of twice) {
    const before = differences.length;
    for (const f of HEADER) if (!same(f, head(a, f), head(b, f))) differences.push(f);
    const la = a.lines ?? [];
    const lb = b.lines ?? [];
    if (la.length !== lb.length) differences.push('numero di righe');
    else {
      rows += la.length;
      la.forEach((l, i) => {
        for (const f of ROW) {
          if (!same(f, l[f]?.value ?? null, lb[i][f]?.value ?? null)) differences.push(`riga.${f}`);
        }
      });
    }
    if (differences.length === before) equal += 1;
  }
  console.log(
    `Confronti tra forme della stessa fattura: ${twice.length}, uguali ${equal} (${rows} righe confrontate); fatture in una sola forma ${[...pairs.values()].filter((p) => p.length === 1).length}`,
  );
  console.log(`  differenze: ${tally(differences)}`);
}

main().catch((err: unknown) => {
  // The name only: a message could hold text of a document.
  console.error(err instanceof Error ? err.name : 'errore');
  process.exit(1);
});
