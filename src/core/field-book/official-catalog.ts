import { randomUUID } from 'node:crypto';

import { parseCsv } from '../../shared/table-file.js';
import { parseItalianDate, toIsoDate } from '../compliance/compliance.dates.js';

import { AUTHORIZATION_SELECT } from './authorization.js';
import { cleanProduct, ProductError, type PlatformActor } from './products.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { PlantProductAuthorization, Prisma, PrismaClient } from '@prisma/client';

/**
 * SPE F6b (decision 4a of F6): the catalog from the open data of the Ministry of Health
 * (https://www.dati.salute.gov.it/it/dataset/fitosanitari/, licence IODL 2.0), with the state of
 * each authorization. The platform uploads the file as published, sees what would change, and
 * confirms.
 *
 * - All the products come in, the revoked ones too: an entry or a label may name one of them.
 * - A product is the same when its registration number is, with or without the zeros in front.
 * - The source is the official one: what comes in is «verificato», by who confirms.
 * - A product no longer in the file is counted and left as it is. One archived stays archived.
 */

export const OFFICIAL_IMPORT_ACTION = 'PLANT_PRODUCTS_OFFICIAL_IMPORTED';
export const MAX_OFFICIAL_BYTES = 8 * 1024 * 1024;
const MAX_ROWS = 40_000;
const BATCH = 1000;
const SAMPLE = 50;
const IMPORT_TIMEOUT_MS = 120_000;

/** The columns used, as the Ministry writes them: any other is ignored. */
const COLUMNS = [
  'num_registrazione',
  'denominazione_prodotto',
  'ragione_sociale',
  'data_scadenza_autorizzazione',
  'descrizione_formulazione',
  'sostanze_attive',
  'contenuto_per_100g_di_prodotto',
  'stato_amministrativo',
  'data_decorrenza_revoca',
] as const;
type Column = (typeof COLUMNS)[number];

type OfficialProduct = {
  registrationNumber: string;
  name: string;
  holder: string | null;
  formulation: string | null;
  activeSubstances: string | null;
  authorization: PlantProductAuthorization;
  authorizationState: string;
  /** ISO days. */
  authorizationExpiresOn: string | null;
  revokedOn: string | null;
};

export type OfficialRowStatus = 'NEW' | 'UPDATE' | 'UNCHANGED' | 'ERROR';
export type OfficialPreview = {
  /** The day of the file, from its name. */
  fileDate: string;
  /** The day of the last file imported, when it is after this one. */
  newerImported: string | null;
  counts: Record<OfficialRowStatus, number>;
  /** How many products of the file are authorized, revoked…, as the Ministry says. */
  authorizations: Record<PlantProductAuthorization, number>;
  /** Products of an earlier file that are not in this one; null when a row cannot be read. */
  missing: number | null;
  /** The errors first, then some of what changes: the file has thousands of rows. */
  sample: Array<{
    line: number;
    registrationNumber: string | null;
    name: string | null;
    status: OfficialRowStatus;
    note: string | null;
  }>;
};

/** What the Ministry writes, by how it starts; null for one never seen: the row is an error. */
export function authorizationOf(state: string): PlantProductAuthorization | null {
  const s = state.toLowerCase();
  if (s.startsWith('revocat')) return 'REVOKED';
  if (s.startsWith('scadut')) return 'EXPIRED';
  if (s.startsWith('sospes')) return 'SUSPENDED';
  return /^(autorizzat|ri-?registrat|rinnovat)/.test(s) ? 'AUTHORIZED' : null;
}

const FILE_NAME = /(?:^|_)(\d{4})(\d{2})(\d{2})\.csv$/i;

function fileDateOf(fileName: string): string {
  const m = FILE_NAME.exec(fileName.trim());
  const date = m ? parseItalianDate(`${m[3]}/${m[2]}/${m[1]}`) : null;
  if (!date) {
    throw new ProductError(
      'Carica il file del Ministero con il suo nome, che contiene la data (PROD_FTS_…_AAAAMMGG.csv)',
    );
  }
  return toIsoDate(date);
}

/** «MCPA 25.0 g + 2,4-D 29.0 g (per 100 g)»; only the names when the amounts do not pair. */
function substances(names: string, amounts: string): string | null {
  const list = names.split('|').map((n) => n.trim());
  const each = amounts.split('|').map((a) => a.trim());
  if (!names) return null;
  if (!amounts || list.length !== each.length || each.some((a) => !a)) return list.join(' + ');
  return `${list.map((n, i) => `${n} ${each[i]}`).join(' + ')} (per 100 g)`;
}

type Parsed = {
  line: number;
  product: OfficialProduct | null;
  name: string | null;
  error?: string;
};

function parseRow(of: (c: Column) => string): OfficialProduct {
  const day = (column: Column, label: string) => {
    const text = of(column);
    if (!text) return null;
    const date = parseItalianDate(text);
    if (!date) throw new ProductError(`${label}: data non valida`);
    return toIsoDate(date);
  };
  const registration = of('num_registrazione');
  if (!/^\d{1,6}$/.test(registration)) {
    throw new ProductError('Numero di registrazione non valido');
  }
  const state = of('stato_amministrativo').slice(0, 120);
  const authorization = authorizationOf(state);
  if (!authorization) throw new ProductError(`Stato «${state}» non riconosciuto`);
  const clean = cleanProduct({
    registrationNumber: registration,
    name: of('denominazione_prodotto'),
    holder: of('ragione_sociale'),
    formulation: of('descrizione_formulazione'),
    activeSubstances: substances(of('sostanze_attive'), of('contenuto_per_100g_di_prodotto')),
    kind: 'FITOSANITARIO',
  });
  return {
    registrationNumber: registration,
    name: clean.name,
    holder: clean.holder,
    formulation: clean.formulation,
    activeSubstances: clean.activeSubstances,
    authorization,
    authorizationState: state,
    authorizationExpiresOn: day('data_scadenza_autorizzazione', 'Scadenza'),
    revokedOn: day('data_decorrenza_revoca', 'Decorrenza della revoca'),
  };
}

const digits = (number: string) => number.replace(/^0+/, '');

function parse(content: Buffer): Parsed[] {
  if (content.length > MAX_OFFICIAL_BYTES) {
    throw new ProductError('File troppo grande (massimo 8 MB)');
  }
  const [header, ...body] = parseCsv(content.toString('utf8'));
  const at = new Map((header ?? []).map((h, i) => [String(h).trim().toLowerCase(), i]));
  const lost = COLUMNS.filter((c) => !at.has(c));
  if (lost.length > 0) {
    throw new ProductError(
      `Non è il file dei prodotti fitosanitari del Ministero, o il formato è cambiato: mancano le colonne ${lost.join(', ')}`,
    );
  }
  if (body.length === 0) throw new ProductError('Il file non ha prodotti');
  if (body.length > MAX_ROWS) throw new ProductError(`Al massimo ${MAX_ROWS} righe per file`);
  const seen = new Set<string>();
  return body.map((cells, i) => {
    // The Ministry writes «-» for what it does not say.
    const of = (c: Column) => {
      const text = String(cells[at.get(c)!] ?? '').trim();
      return text === '-' ? '' : text;
    };
    const line = i + 2;
    const name = of('denominazione_prodotto').slice(0, 160) || null;
    try {
      if (cells.length !== header.length) throw new ProductError('Numero di colonne diverso');
      const product = parseRow(of);
      const key = digits(product.registrationNumber);
      if (seen.has(key)) throw new ProductError('Numero di registrazione ripetuto nel file');
      seen.add(key);
      return { line, product, name };
    } catch (err) {
      if (!(err instanceof ProductError)) throw err;
      return { line, product: null, name, error: err.message };
    }
  });
}

type Compared = Parsed & { status: OfficialRowStatus; id: string | null };

const isoOrNull = (d: Date | null) => (d ? toIsoDate(d) : null);

async function compare(db: PrismaLike, parsed: Parsed[]) {
  const existing = await db.plantProduct.findMany({
    where: { orgId: null, kind: 'FITOSANITARIO', registrationNumber: { not: null } },
    select: {
      id: true,
      registrationNumber: true,
      name: true,
      holder: true,
      formulation: true,
      activeSubstances: true,
      verification: true,
      ...AUTHORIZATION_SELECT,
    },
  });
  const byNumber = new Map<string, typeof existing>();
  for (const e of existing) {
    if (!/^\d+$/.test(e.registrationNumber!)) continue;
    const key = digits(e.registrationNumber!);
    byNumber.set(key, [...(byNumber.get(key) ?? []), e]);
  }
  const rows = parsed.map((row): Compared => {
    const p = row.product;
    if (!p) return { ...row, status: 'ERROR', id: null };
    const found = byNumber.get(digits(p.registrationNumber)) ?? [];
    if (found.length > 1) {
      const error = 'Più prodotti del catalogo hanno questo numero: archivia o correggi i doppioni';
      return { ...row, product: null, error, status: 'ERROR', id: null };
    }
    if (found.length === 0) return { ...row, status: 'NEW', id: null };
    const e = found[0];
    const same =
      e.verification === 'VERIFIED' &&
      e.registrationNumber === p.registrationNumber &&
      e.name === p.name &&
      e.holder === p.holder &&
      e.formulation === p.formulation &&
      e.activeSubstances === p.activeSubstances &&
      e.authorization === p.authorization &&
      e.authorizationState === p.authorizationState &&
      isoOrNull(e.authorizationExpiresOn) === p.authorizationExpiresOn &&
      isoOrNull(e.revokedOn) === p.revokedOn;
    return { ...row, status: same ? 'UNCHANGED' : 'UPDATE', id: e.id };
  });
  const inFile = new Set(rows.flatMap((r) => (r.id ? [r.id] : [])));
  const failed = rows.some((r) => r.status === 'ERROR');
  const missing = failed
    ? null
    : existing.filter((e) => e.authorization && !inFile.has(e.id)).length;
  return { rows, missing };
}

async function preview(
  db: PrismaLike,
  file: { fileName: string; content: Buffer },
): Promise<{ rows: Compared[]; preview: OfficialPreview }> {
  const fileDate = fileDateOf(file.fileName);
  const { rows, missing } = await compare(db, parse(file.content));
  const last = await db.platformAuditLog.findFirst({
    where: { action: OFFICIAL_IMPORT_ACTION },
    orderBy: { createdAt: 'desc' },
    select: { payload: true },
  });
  const lastDate = (last?.payload as { fileDate?: string } | null)?.fileDate ?? null;
  const counts = { NEW: 0, UPDATE: 0, UNCHANGED: 0, ERROR: 0 };
  const authorizations = { AUTHORIZED: 0, EXPIRED: 0, REVOKED: 0, SUSPENDED: 0 };
  for (const r of rows) {
    counts[r.status]++;
    if (r.product) authorizations[r.product.authorization]++;
  }
  const some = (status: OfficialRowStatus) => rows.filter((r) => r.status === status);
  return {
    rows,
    preview: {
      fileDate,
      newerImported: lastDate && lastDate > fileDate ? lastDate : null,
      counts,
      authorizations,
      missing,
      sample: (['ERROR', 'UPDATE', 'NEW'] as const).flatMap((status) =>
        some(status)
          .slice(0, SAMPLE)
          .map((r) => ({
            line: r.line,
            registrationNumber: r.product?.registrationNumber ?? null,
            name: r.name,
            status,
            note: r.error ?? r.product?.authorizationState ?? null,
          })),
      ),
    },
  };
}

export async function previewOfficialImport(
  prisma: PrismaClient,
  file: { fileName: string; content: Buffer },
): Promise<OfficialPreview> {
  return (await preview(prisma, file)).preview;
}

function* batches<T>(rows: readonly T[]) {
  for (let i = 0; i < rows.length; i += BATCH) yield rows.slice(i, i + BATCH);
}

/** Imports the new and changed products, all or none; rows with errors are left out. */
export async function commitOfficialImport(
  prisma: PrismaClient,
  actor: PlatformActor,
  file: { fileName: string; content: Buffer },
): Promise<OfficialPreview> {
  return prisma.$transaction(
    async (tx) => {
      // Two confirmations at once: the second one sees what the first wrote.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('plant_products_official'))`;
      const { rows, preview: result } = await preview(tx, file);
      const source = `Open data del Ministero della Salute, file del ${result.fileDate.split('-').reverse().join('/')}`;
      const now = new Date();
      const date = (iso: string | null) => (iso ? new Date(`${iso}T00:00:00Z`) : null);

      for (const some of batches(rows.filter((r) => r.status === 'NEW'))) {
        await tx.plantProduct.createMany({
          data: some.map(({ product }): Prisma.PlantProductCreateManyInput => ({
            ...product!,
            id: randomUUID(),
            authorizationExpiresOn: date(product!.authorizationExpiresOn),
            revokedOn: date(product!.revokedOn),
            kind: 'FITOSANITARIO',
            source,
            verification: 'VERIFIED',
            verifiedAt: now,
            verifiedBy: actor.userId,
            createdBy: actor.userId,
          })),
        });
      }
      // One statement for many rows: a change of format may touch them all.
      for (const some of batches(rows.filter((r) => r.status === 'UPDATE'))) {
        const data = JSON.stringify(some.map((r) => ({ id: r.id, ...r.product! })));
        await tx.$executeRaw`
          UPDATE plant_product p SET
            registration_number = x."registrationNumber",
            name = x.name,
            holder = x.holder,
            formulation = x.formulation,
            active_substances = x."activeSubstances",
            "authorization" = x."authorization"::"PlantProductAuthorization",
            authorization_state = x."authorizationState",
            authorization_expires_on = x."authorizationExpiresOn",
            revoked_on = x."revokedOn",
            source = ${source},
            verification = 'VERIFIED',
            verified_at = ${now},
            verified_by = ${actor.userId}::uuid,
            updated_at = ${now}
          FROM jsonb_to_recordset(${data}::jsonb) AS x(
            id uuid, "registrationNumber" text, name text, holder text, formulation text,
            "activeSubstances" text, "authorization" text, "authorizationState" text,
            "authorizationExpiresOn" date, "revokedOn" date
          )
          WHERE p.id = x.id AND p.org_id IS NULL`;
      }
      await tx.platformAuditLog.create({
        data: {
          actorUserId: actor.userId,
          action: OFFICIAL_IMPORT_ACTION,
          orgId: null,
          payload: { fileDate: result.fileDate, ...result.counts, missing: result.missing },
        },
      });
      return result;
    },
    { timeout: IMPORT_TIMEOUT_MS, maxWait: 10_000 },
  );
}
