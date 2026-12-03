import { withTransaction } from '../../data/transactions/transaction.js';
import { parseIsoDate } from '../compliance/compliance.dates.js';
import { headerKey, rowsOf } from '../land/land-import.js';

import {
  addLabelVersion,
  cleanProduct,
  ProductError,
  type PlatformActor,
  type ProductInput,
} from './products.js';

import type { PlantProductKind, PrismaClient } from '@prisma/client';

/**
 * Fase 4A-1: the catalog of the platform from a file (CSV or Excel, our template). The official
 * source is still to be chosen: when it is, a reader of its format feeds the same rows. First a
 * preview row by row, then the import: new products come in «non verificato»; a product already
 * there (same registration number) is updated only if its data changed, and then must be verified
 * again; a label with a new date or source becomes its next version.
 */

export const MAX_PRODUCT_ROWS = 5000;

export const PRODUCT_TEMPLATE_HEADERS = [
  'Numero di registrazione',
  'Nome commerciale',
  'Titolare',
  'Formulazione',
  'Sostanze attive',
  'Tipo (fitosanitario, concime, altro)',
  'Etichetta valida dal',
  'Fonte dell’etichetta',
];

export function productTemplateCsv(): string {
  return (
    String.fromCharCode(0xfeff) +
    [
      PRODUCT_TEMPLATE_HEADERS.join(';'),
      '12345;Prodotto di esempio;Titolare di esempio;WG;Rame (ossicloruro) 35%;fitosanitario;2026-01-15;Decreto di registrazione n. 12345 (esempio: da cancellare)',
    ].join('\r\n') +
    '\r\n'
  );
}

type FileRow = {
  registrationNumber: string;
  name: string;
  holder: string;
  formulation: string;
  activeSubstances: string;
  kind: string;
  labelFrom: string;
  labelSource: string;
};

const COLUMNS: Record<string, keyof FileRow> = {
  numerodiregistrazione: 'registrationNumber',
  numeroregistrazione: 'registrationNumber',
  registrazione: 'registrationNumber',
  nomecommerciale: 'name',
  nome: 'name',
  prodotto: 'name',
  titolare: 'holder',
  impresa: 'holder',
  formulazione: 'formulation',
  sostanzeattive: 'activeSubstances',
  sostanzaattiva: 'activeSubstances',
  tipo: 'kind',
  tipofitosanitarioconcimealtro: 'kind',
  etichettavalidadal: 'labelFrom',
  dataetichetta: 'labelFrom',
  fontedelletichetta: 'labelSource',
  fonteetichetta: 'labelSource',
  fonte: 'labelSource',
};

const KINDS: Record<string, PlantProductKind> = {
  fitosanitario: 'FITOSANITARIO',
  concime: 'CONCIME',
  fertilizzante: 'CONCIME',
  altro: 'ALTRO',
};

export type ProductImportRow = {
  line: number;
  name: string | null;
  registrationNumber: string | null;
  status: 'NEW' | 'UPDATE' | 'UNCHANGED' | 'REPEATED' | 'ERROR';
  /** A new version of the label comes with the row. */
  label: boolean;
  errors: string[];
};

export type ProductImportPreview = {
  rows: ProductImportRow[];
  counts: Record<ProductImportRow['status'], number>;
};

type Parsed = {
  line: number;
  product: ReturnType<typeof cleanProduct> | null;
  label: { validFrom: string | null; source: string } | null;
  errors: string[];
};

function parse(rows: string[][]): Parsed[] {
  if (rows.length === 0) throw new ProductError('Il file è vuoto');
  const header = rows[0].map((h) => COLUMNS[headerKey(h)]);
  if (!header.includes('name')) {
    throw new ProductError('Manca la colonna «Nome commerciale»: usa il modello');
  }
  const body = rows.slice(1).filter((r) => r.some((c) => c.trim() !== ''));
  if (body.length > MAX_PRODUCT_ROWS) {
    throw new ProductError(`Al massimo ${MAX_PRODUCT_ROWS} righe per file`);
  }
  return body.map((cells, i) => {
    const row = {} as FileRow;
    header.forEach((key, c) => {
      if (key) row[key] = (cells[c] ?? '').trim();
    });
    const errors: string[] = [];
    let product: Parsed['product'] = null;
    const kind = KINDS[headerKey(row.kind ?? '')] ?? (row.kind ? null : 'FITOSANITARIO');
    if (!kind) errors.push(`Tipo «${row.kind}»: fitosanitario, concime o altro`);
    try {
      if (kind) {
        product = cleanProduct({
          registrationNumber: row.registrationNumber,
          name: row.name,
          holder: row.holder,
          formulation: row.formulation,
          activeSubstances: row.activeSubstances,
          kind,
        } satisfies ProductInput);
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'Riga non valida');
    }
    let label: Parsed['label'] = null;
    if (row.labelSource || row.labelFrom) {
      if (!row.labelSource) errors.push('Fonte dell’etichetta: obbligatoria se c’è la data');
      else if (row.labelFrom && !parseIsoDate(row.labelFrom)) {
        errors.push('Etichetta valida dal: data non valida (AAAA-MM-GG)');
      } else label = { validFrom: row.labelFrom || null, source: row.labelSource };
    }
    return { line: i + 2, product, label, errors };
  });
}

type Existing = {
  id: string;
  name: string;
  holder: string | null;
  formulation: string | null;
  activeSubstances: string | null;
  kind: PlantProductKind;
  labels: Array<{ version: number; validFrom: Date | null; source: string }>;
};

async function checked(
  prisma: PrismaClient,
  parsed: Parsed[],
): Promise<
  Array<
    Parsed & { status: ProductImportRow['status']; existing: Existing | null; newLabel: boolean }
  >
> {
  const numbers = parsed.map((p) => p.product?.registrationNumber).filter((n): n is string => !!n);
  const existing = await prisma.plantProduct.findMany({
    where: { orgId: null, registrationNumber: { in: numbers } },
    select: {
      id: true,
      registrationNumber: true,
      name: true,
      holder: true,
      formulation: true,
      activeSubstances: true,
      kind: true,
      labels: {
        orderBy: { version: 'desc' },
        take: 1,
        select: { version: true, validFrom: true, source: true },
      },
    },
  });
  const byNumber = new Map(existing.map((e) => [e.registrationNumber!.toUpperCase(), e]));
  const seen = new Set<string>();
  return parsed.map((p) => {
    if (p.errors.length > 0 || !p.product) {
      return { ...p, status: 'ERROR' as const, existing: null, newLabel: false };
    }
    if (!p.product.registrationNumber) {
      return {
        ...p,
        errors: ['Numero di registrazione: obbligatorio nell’import'],
        status: 'ERROR' as const,
        existing: null,
        newLabel: false,
      };
    }
    const key = p.product.registrationNumber.toUpperCase();
    if (seen.has(key))
      return { ...p, status: 'REPEATED' as const, existing: null, newLabel: false };
    seen.add(key);
    const found = byNumber.get(key) ?? null;
    const last = found?.labels[0];
    const newLabel =
      !!p.label &&
      (!last ||
        last.source !== p.label.source ||
        (last.validFrom ? last.validFrom.toISOString().slice(0, 10) : null) !== p.label.validFrom);
    if (!found) return { ...p, status: 'NEW' as const, existing: null, newLabel: !!p.label };
    const changed =
      found.name !== p.product.name ||
      found.holder !== p.product.holder ||
      found.formulation !== p.product.formulation ||
      found.activeSubstances !== p.product.activeSubstances ||
      found.kind !== p.product.kind;
    return {
      ...p,
      status: changed || newLabel ? ('UPDATE' as const) : ('UNCHANGED' as const),
      existing: found,
      newLabel,
    };
  });
}

function summary(
  rows: Array<Parsed & { status: ProductImportRow['status']; newLabel: boolean }>,
): ProductImportPreview {
  const counts = { NEW: 0, UPDATE: 0, UNCHANGED: 0, REPEATED: 0, ERROR: 0 };
  for (const r of rows) counts[r.status]++;
  return {
    rows: rows.map((r) => ({
      line: r.line,
      name: r.product?.name ?? null,
      registrationNumber: r.product?.registrationNumber ?? null,
      status: r.status,
      label: r.newLabel,
      errors: r.errors,
    })),
    counts,
  };
}

export async function previewProductImport(
  prisma: PrismaClient,
  file: { fileName: string; content: Buffer },
): Promise<ProductImportPreview> {
  return summary(await checked(prisma, parse(await rowsOf(file))));
}

/** Imports the new and changed rows; rows with errors are left out. */
export async function commitProductImport(
  prisma: PrismaClient,
  actor: PlatformActor,
  file: { fileName: string; content: Buffer },
): Promise<ProductImportPreview> {
  const rows = await checked(prisma, parse(await rowsOf(file)));
  const source = `Import del file «${file.fileName.slice(0, 120)}»`;
  await withTransaction(prisma, async (tx) => {
    for (const r of rows) {
      if (!r.product || (r.status !== 'NEW' && r.status !== 'UPDATE')) continue;
      let id: string;
      if (r.status === 'NEW') {
        id = (
          await tx.plantProduct.create({
            data: { ...r.product, source, createdBy: actor.userId },
            select: { id: true },
          })
        ).id;
      } else {
        id = r.existing!.id;
        await tx.plantProduct.update({
          where: { id },
          data: {
            ...r.product,
            source,
            verification: 'UNVERIFIED',
            verifiedAt: null,
            verifiedBy: null,
          },
        });
      }
      if (r.newLabel && r.label) await addLabelVersion(tx, id, r.label, actor.userId);
    }
    const preview = summary(rows);
    await tx.platformAuditLog.create({
      data: {
        actorUserId: actor.userId,
        action: 'PLANT_PRODUCTS_IMPORTED',
        orgId: null,
        payload: {
          fileName: file.fileName.slice(0, 120),
          rows: preview.counts.NEW + preview.counts.UPDATE,
        },
      },
    });
  });
  return summary(rows);
}
