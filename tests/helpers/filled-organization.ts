/**
 * A2: an organization with at least one row in every table that belongs to an organization. The
 * tables, their columns and links are read from the database, so a new table is filled without
 * adding it here (or the fill fails, and says what it needs). Every text holds the organization's
 * mark: a mark, or an id of these rows, in somebody else's answer is a leak.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';

import type { StorageService } from '../../src/data/storage/storage.service.js';
import type { PrismaClient } from '@prisma/client';

/** A small PDF that opens, with a text of its own: the same text gives the same file. */
export function fileOf(text: string): Buffer {
  const objects = [
    '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
    '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
    '3 0 obj<</Type/Page/MediaBox[0 0 9 9]/Parent 2 0 R>>endobj',
    'trailer<</Root 1 0 R>>',
  ];
  return Buffer.from(['%PDF-1.4', ...objects, `%${text}`].join('\n'));
}

type Column = { name: string; type: string; needed: boolean; parent: string | null };
type Row = Record<string, unknown>;

/** The columns that say whose a row is. */
export const OWNER = ['org_id', 'tenant_id', 'grantor_org_id', 'sender_org_id', 'manager_org_id'];
/** Everything a delegation may cover. */
const GRANT_TYPES = [
  ...['practices', 'documents', 'profile', 'land', 'pac', 'calls', 'waste', 'food_safety'],
  ...['winery', 'excise_refund', 'sector:field_book'],
];
/** Not data of an organization, or made by the setup itself. */
const APART = new Set(['tenant', 'user', '_prisma_migrations', 'platform_audit_log']);
const DAY = '2026-06-01';
const LATER = '2099-01-01T00:00:00Z';
const hex = () => randomBytes(32).toString('hex');
const year = () => 2000 + Math.floor(Math.random() * 100);
const big = () => 1000 + Math.floor(Math.random() * 1e8);
const letters = (n: number) =>
  Array.from(randomBytes(n), (b) => String.fromCharCode(65 + (b % 26))).join('');

export type FilledOrganization = {
  orgId: string;
  adminId: string;
  mark: string;
  /** The first row of each table. */
  rows: Map<string, Row>;
  /** Every id of its rows. */
  ids: Set<string>;
};

export type FillInput = {
  orgId: string;
  adminId: string;
  /** Another organization in relation with it (delegate, member or network) and its person. */
  friendId: string;
  friendAdminId: string;
  network: boolean;
  mark: string;
  storage: StorageService;
};

// The history of the migrations holds no organization, and the application may not read it.
export async function readTables(prisma: PrismaClient): Promise<Map<string, Column[]>> {
  const found = await prisma.$queryRaw<
    Array<{ table: string; name: string; type: string; needed: boolean; parent: string | null }>
  >`
    SELECT c.relname AS "table", a.attname AS name, t.typname AS type,
           (a.attnotnull AND NOT a.atthasdef) AS needed,
           (SELECT p.relname FROM pg_constraint f JOIN pg_class p ON p.oid = f.confrelid
             WHERE f.contype = 'f' AND f.conrelid = c.oid AND a.attnum = ANY (f.conkey)
             ORDER BY array_length(f.conkey, 1) LIMIT 1) AS parent
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      JOIN pg_type t ON t.oid = a.atttypid
     WHERE c.relkind = 'r' AND c.relname <> '_prisma_migrations'
     ORDER BY c.relname, a.attnum`;
  const tables = new Map<string, Column[]>();
  for (const { table, ...column } of found) {
    tables.set(table, [...(tables.get(table) ?? []), column]);
  }
  return tables;
}

/** What the rules of the database, or the reading of a row, ask of some tables. */
function special(table: string, input: FillInput): Row {
  const { mark, friendId, network } = input;
  const friend = { user_id: input.friendAdminId };
  const cases: Record<string, () => Row> = {
    access_grant: () => ({
      grantee_type: 'ORGANIZATION',
      grantee_org_id: friendId,
      operations: ['READ', 'CREATE', 'UPDATE', 'EXPORT'],
      scope: { types: GRANT_TYPES },
      valid_from: '2026-01-01T00:00:00Z',
      valid_until: LATER,
    }),
    access_grant_beneficiary: () => ({ ...friend, status: 'ACTIVE' }),
    compliance_deadline: () => ({ due_date: '2099-01-01' }),
    crop_plan: () => ({ campaign: 2026 }),
    company_document_version: () => ({ ocr_status: 'FAILED', mime_type: 'application/pdf' }),
    email_intake: () => ({
      status: 'PENDING_ORG',
      org_id: null,
      message_hash: hex(),
      pending_files: [],
    }),
    excise_declaration: () => ({
      quarter: '2026-Q1',
      rates_checked: true,
      fingerprint: hex(),
    }),
    excise_declaration_row: () => ({ line_ids: [randomUUID()] }),
    excise_invoice: () => ({
      state: 'TO_REVIEW',
      read_by: 'TEXT',
    }),
    excise_invoice_shadow: () => ({ origin: 'UPLOAD' }),
    excise_km_quadro: () => ({ quarter: '2026-Q1', quadro: 'A-1' }),
    excise_km_reading: () => ({ quarter: '2026-Q1', start_reading: 1, end_reading: 2 }),
    excise_notice: () => ({ kind: 'KM_REQUEST' }),
    excise_rate_table: () => ({
      quarter: `${year()}-Q1`,
      version: big(),
      state: 'DRAFT',
      rows: [{ a: 1 }],
    }),
    excise_supplier: () => ({
      vat_number: letters(12),
      plant_type: 'ROAD',
      date_rule: 'REFUEL',
    }),
    excise_vehicle: () => ({ plate: letters(7) }),
    field_book_proposal: () => ({ source: 'text', outcome: 'saved' }),
    food_lot_input: () => ({ kind: 'SUPPLIER', supplier_name: `${mark} fornitore` }),
    food_lot_output: () => ({ kind: 'CUSTOMER', customer_name: `${mark} cliente` }),
    food_recall_notice: () => ({ kind: 'CUSTOMER', customer_name: `${mark} cliente` }),
    grant_call_version: () => ({
      state: 'PUBLISHED',
      published_at: new Date().toISOString(),
      source_url: 'https://example.org/bando',
      source_file_name: 'bando.pdf',
      source_mime_type: 'application/pdf',
    }),
    invitation: () => ({ expires_at: LATER, email: `${mark}-invito@a2.local` }),
    // The organization of the mark is the network of the other one, or its member.
    organization_relation: () => ({
      ...(network ? { child_org_id: friendId } : { parent_org_id: friendId }),
      status: 'ACTIVE',
    }),
    org_role: () => ({ base_role: 'OPERATOR', permissions: ['practice.read:tenant'] }),
    outbox_message: () => ({ status: 'PROCESSED' }),
    pac_campaign: () => ({ year: 2026 }),
    pac_check: () => ({ outcome: 'NO_FINDINGS' }),
    pac_nonconformity: () => ({ state: 'OPEN' }),
    pac_rule: () => ({ code: `A2-${letters(12)}` }),
    pac_rule_version: () => ({ state: 'DRAFT', evidence: ['Prova'] }),
    perception_check: () => ({ code: 'PROVA' }),
    perception_media: () => ({
      kind: 'IMAGE',
      mime_type: 'image/jpeg',
    }),
    perception_settings: () => ({ enabled: true }),
    pac_package: () => ({ state: 'APPROVED', approved_at: new Date().toISOString() }),
    plant_product: () => ({ name: `${mark} prodotto` }),
    practice: () => ({ payload: { kind: 'generic', name: `${mark} pratica` } }),
    platform_access: () => ({
      requested_parts: ['practices'],
      requested_hours: 4,
      answer_by: LATER,
    }),
    practice_attachment: () => ({ ocr_status: 'FAILED', mime_type: 'application/pdf' }),
    scheduler_job: () => ({ enabled: false }),
    sector_record: () => ({ feature: 'field_book', kind: 'treatment' }),
    sector_record_attachment: () => ({ mime_type: 'application/pdf' }),
    sector_record_version: () => ({ action: 'CREATED' }),
    upload_link: () => ({ expires_at: LATER, token_hash: hex() }),
    waste_register_entry: () => ({ movement: 'LOAD' }),
  };
  return cases[table]?.() ?? {};
}

/** Links that may be missing, filled because the row means nothing without them. */
const ALSO_LINKED: Record<string, string[]> = {
  upload_link: ['practice_id'],
  pac_record_document: ['check_id'],
  food_non_conformity: ['point_id', 'reading_id'],
  email_intake: ['user_id'],
  excise_invoice: ['document_id'],
  grant_call_version: ['source_storage_path'],
  perception_media: ['storage_key'],
  wine_movement: ['vessel_id'],
};
/** Who made an object, even where the database does not ask for it. */
const AUTHOR = /^(created|uploaded|recorded|entered)_by$|^(author|user)_id$/;
/** Optional texts worth filling: where people write. */
const WRITTEN = new Set(['notes', 'note', 'description', 'address', 'municipality', 'subject']);

export async function fillOrganization(
  prisma: PrismaClient,
  tables: Map<string, Column[]>,
  input: FillInput,
): Promise<FilledOrganization> {
  const { orgId, adminId, mark } = input;
  const rows = new Map<string, Row>();
  const ids = new Set<string>([orgId, adminId]);
  const running = new Set<string>();

  const value = async (table: string, column: Column): Promise<unknown> => {
    const { name, type, parent } = column;
    if (OWNER.includes(name)) return orgId;
    if (parent === 'user') return adminId;
    if (parent === 'tenant') return orgId;
    if (parent) return (await row(parent)).id;
    if (name === 'document_id') return (await row('company_document')).id;
    if (type === 'uuid')
      return name === 'id' ? randomUUID() : /_org_id$/.test(name) ? orgId : adminId;
    if (name.endsWith('storage_path') || name === 'storage_key') {
      const saved = await input.storage.save(orgId, 'prova.pdf', fileOf(mark));
      return saved.storagePath;
    }
    // Every file of the setup has the same content, so its fingerprint is the right one.
    if (/(sha256|content_hash)$/.test(name))
      return createHash('sha256').update(fileOf(mark)).digest('hex');
    if (type === 'text' || type === 'varchar') return `${mark} ${table} ${name}`;
    if (type === 'date') return DAY;
    if (type.startsWith('timestamp')) return new Date().toISOString();
    if (type === 'bool') return false;
    if (type === 'jsonb') return name === 'lines' || name === 'rows' ? [] : {};
    if (type === 'bytea') return `\\x${fileOf(mark).toString('hex')}`;
    if (type.startsWith('_')) return [];
    if (/^(int|numeric|float)/.test(type)) return 1;
    const labels = await prisma.$queryRaw<Array<{ label: string }>>`
      SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
       WHERE t.typname = ${type} ORDER BY e.enumsortorder LIMIT 1`;
    return labels[0]?.label;
  };

  const row = async (table: string): Promise<Row> => {
    const known = rows.get(table);
    if (known) return known;
    if (running.has(table)) throw new Error(`A2: ${table} needs itself`);
    running.add(table);
    const columns = tables.get(table);
    if (!columns) throw new Error(`A2: no table ${table}`);
    const fixed = special(table, input);
    const made: Row = {};
    for (const column of columns) {
      if (column.name in fixed) made[column.name] = fixed[column.name];
      else if (
        column.needed ||
        ALSO_LINKED[table]?.includes(column.name) ||
        OWNER.includes(column.name) ||
        AUTHOR.test(column.name) ||
        column.name === 'owner_org_id' ||
        column.name === 'id' ||
        (WRITTEN.has(column.name) && column.type === 'text')
      ) {
        made[column.name] = await value(table, column);
      }
    }
    const names = Object.keys(made)
      .map((n) => `"${n}"`)
      .join(', ');
    try {
      await prisma.$executeRawUnsafe(
        `INSERT INTO "${table}" (${names}) SELECT ${names} FROM json_populate_record(null::"${table}", $1::json)`,
        JSON.stringify(made),
      );
    } catch (error) {
      throw new Error(`A2: ${table} cannot be filled: ${String(error)}`, { cause: error });
    }
    if (table === 'perception_job') {
      // A job starts queued: taken away at once, before the worker of another test finds it.
      for (const status of ['PROCESSING', 'READ'] as const)
        await prisma.perceptionJob.update({ where: { id: String(made.id) }, data: { status } });
    }
    rows.set(table, made);
    if (typeof made.id === 'string') ids.add(made.id);
    return made;
  };

  rows.set('tenant', { id: orgId });
  rows.set('user', { id: adminId });
  const membership = await prisma.membership.findFirstOrThrow({
    where: { orgId, userId: adminId },
  });
  rows.set('membership', { id: membership.id });
  for (const table of tables.keys()) if (!APART.has(table)) await row(table);
  return { orgId, adminId, mark, rows, ids };
}
