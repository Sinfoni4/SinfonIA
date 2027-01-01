/**
 * MF1 — separate PostgreSQL roles (docs/PROGETTO_FASE1_IDENTITA_SICUREZZA.md §6).
 *
 * - <prefix>_owner: owns the schema; used only to run migrations.
 * - <prefix>_app: the application. Reads and writes data; on audit_log only INSERT and SELECT;
 *   no DDL, no TRUNCATE, cannot disable triggers (not owner), no superuser, no BYPASSRLS.
 * - <prefix>_backup: read-only, for pg_dump.
 *
 * Idempotent: running it again re-applies the same state. Needs a superuser connection.
 */
import pg from 'pg';

export type RoleNames = { owner: string; app: string; backup: string };

export function roleNames(prefix: string): RoleNames {
  if (!/^[a-z][a-z0-9_]{0,40}$/.test(prefix)) throw new Error('Invalid role prefix');
  return { owner: `${prefix}_owner`, app: `${prefix}_app`, backup: `${prefix}_backup` };
}

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;
const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** Statements that bring a database to the role model; passwords appear only here. */
export function roleStatements(
  database: string,
  roles: RoleNames,
  passwords: Record<keyof RoleNames, string>,
): string[] {
  const { owner, app, backup } = roles;
  const login = (role: string, password: string) => [
    `DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${literal(role)}) THEN
         CREATE ROLE ${ident(role)};
       END IF;
     END $$`,
    `ALTER ROLE ${ident(role)} WITH LOGIN PASSWORD ${literal(password)}
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT`,
  ];
  return [
    ...login(owner, passwords.owner),
    ...login(app, passwords.app),
    ...login(backup, passwords.backup),

    // Ownership: database, schema and every object in it (tables carry indexes and triggers).
    `ALTER DATABASE ${ident(database)} OWNER TO ${ident(owner)}`,
    `ALTER SCHEMA public OWNER TO ${ident(owner)}`,
    `DO $$ DECLARE r record; BEGIN
       FOR r IN SELECT c.relname, c.relkind FROM pg_class c
                 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p','v','m','S')
       LOOP
         EXECUTE format(CASE r.relkind WHEN 'S' THEN 'ALTER SEQUENCE public.%I OWNER TO %I'
                                       WHEN 'v' THEN 'ALTER VIEW public.%I OWNER TO %I'
                                       WHEN 'm' THEN 'ALTER MATERIALIZED VIEW public.%I OWNER TO %I'
                                       ELSE 'ALTER TABLE public.%I OWNER TO %I' END,
                        r.relname, ${literal(owner)});
       END LOOP;
       FOR r IN SELECT t.typname FROM pg_type t
                 WHERE t.typnamespace = 'public'::regnamespace AND t.typtype = 'e'
       LOOP
         EXECUTE format('ALTER TYPE public.%I OWNER TO %I', r.typname, ${literal(owner)});
       END LOOP;
       FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p
                 WHERE p.pronamespace = 'public'::regnamespace
                   AND NOT EXISTS (SELECT 1 FROM pg_depend d
                                    WHERE d.objid = p.oid AND d.deptype = 'e')
       LOOP
         EXECUTE format('ALTER FUNCTION %s OWNER TO %I', r.sig, ${literal(owner)});
       END LOOP;
     END $$`,

    // Connections: only the three roles (superusers are not affected).
    `REVOKE CONNECT, TEMPORARY ON DATABASE ${ident(database)} FROM PUBLIC`,
    `GRANT CONNECT ON DATABASE ${ident(database)} TO ${ident(owner)}, ${ident(app)}, ${ident(backup)}`,
    `REVOKE CREATE ON SCHEMA public FROM PUBLIC`,
    `GRANT USAGE ON SCHEMA public TO ${ident(app)}, ${ident(backup)}`,

    // Application: data only.
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ident(app)}`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ident(app)}`,
    // The audit log is append-only for the application, not just through the trigger.
    `REVOKE UPDATE, DELETE ON public.audit_log FROM ${ident(app)}`,
    `REVOKE UPDATE, DELETE ON public.platform_audit_log FROM ${ident(app)}`,
    // What the platform read of a company (A3-4): written at each reading, never changed.
    `REVOKE UPDATE, DELETE ON public.platform_access_view FROM ${ident(app)}`,
    // The history of the register entries: written with each change, never changed or deleted.
    `REVOKE UPDATE, DELETE ON public.sector_record_version FROM ${ident(app)}`,
    // Company profiles and their reviews (Fase 1C): written once, never changed or deleted.
    `REVOKE UPDATE, DELETE ON public.company_profile_version FROM ${ident(app)}`,
    `REVOKE UPDATE, DELETE ON public.company_profile_review FROM ${ident(app)}`,
    // Approved crop plans (Fase 3C): written once, never changed or deleted.
    `REVOKE UPDATE, DELETE ON public.crop_plan_version FROM ${ident(app)}`,
    // Label versions of the products (Fase 4A-1): written once, never changed or deleted.
    `REVOKE UPDATE, DELETE ON public.plant_product_label FROM ${ident(app)}`,
    // Proposals of the AI for the field book (Fase 4E-2): written once, never changed or deleted.
    `REVOKE UPDATE, DELETE ON public.field_book_proposal FROM ${ident(app)}`,
    // History of the CAP campaigns (Fase 5A): written once, never changed or deleted.
    `REVOKE UPDATE, DELETE ON public.pac_campaign_event FROM ${ident(app)}`,
    // History of the CAP rules (Fase 5B): written once, never changed or deleted.
    `REVOKE UPDATE, DELETE ON public.pac_rule_event FROM ${ident(app)}`,
    // History of the CAP checklists (Fase 5C): written once, never changed or deleted.
    `REVOKE UPDATE, DELETE ON public.pac_checklist_event FROM ${ident(app)}`,
    // Verifications of the CAP checklists (Fase 5D-2A): never deleted; only cancelled once (trigger).
    `REVOKE DELETE ON public.pac_check FROM ${ident(app)}`,
    // History of the CAP anomaly cases (Fase 5F-2A): written once, never changed or deleted.
    `REVOKE UPDATE, DELETE ON public.pac_anomaly_event FROM ${ident(app)}`,
    // History of the applications for grants and their submitted budgets (Fase 7A-2a).
    `REVOKE UPDATE, DELETE ON public.grant_application_event FROM ${ident(app)}`,
    `REVOKE UPDATE, DELETE ON public.grant_budget_snapshot FROM ${ident(app)}`,
    // Expenses of the applications (Fase 7A-2b): never deleted, only cancelled with a reason.
    `REVOKE DELETE ON public.grant_expense FROM ${ident(app)}`,
    // Screenings of the waste of a site (Fase 7B-1): never deleted; only confirmed once (trigger).
    `REVOKE DELETE ON public.waste_screening FROM ${ident(app)}`,
    // Fase 7B-2: the register, the FIRs and the deliveries are voided or cancelled, never deleted.
    `REVOKE DELETE ON public.waste_register_entry FROM ${ident(app)}`,
    `REVOKE DELETE ON public.waste_form FROM ${ident(app)}`,
    `REVOKE DELETE ON public.waste_delivery FROM ${ident(app)}`,
    // Fase 7C-1: plants and control points are archived; the history of a point never changes.
    `REVOKE DELETE ON public.food_establishment FROM ${ident(app)}`,
    `REVOKE DELETE ON public.food_control_point FROM ${ident(app)}`,
    `REVOKE UPDATE, DELETE ON public.food_control_point_event FROM ${ident(app)}`,
    // Fase 7C-2: readings (voided, not deleted) and non-conformities stay; their history too.
    `REVOKE DELETE ON public.food_reading FROM ${ident(app)}`,
    `REVOKE DELETE ON public.food_non_conformity FROM ${ident(app)}`,
    `REVOKE UPDATE, DELETE ON public.food_nc_event FROM ${ident(app)}`,
    // Fase 7C-3a: lots are closed, their movements voided; the history of a lot never changes.
    `REVOKE DELETE ON public.food_lot FROM ${ident(app)}`,
    `REVOKE DELETE ON public.food_lot_input FROM ${ident(app)}`,
    `REVOKE DELETE ON public.food_lot_output FROM ${ident(app)}`,
    `REVOKE UPDATE, DELETE ON public.food_lot_event FROM ${ident(app)}`,
    // Fase 7C-3b-1: withdrawals and recalls are closed, their rows voided; their history never changes.
    `REVOKE DELETE ON public.food_recall FROM ${ident(app)}`,
    `REVOKE DELETE ON public.food_recall_lot FROM ${ident(app)}`,
    `REVOKE DELETE ON public.food_recall_notice FROM ${ident(app)}`,
    `REVOKE DELETE ON public.food_recall_authority FROM ${ident(app)}`,
    `REVOKE UPDATE, DELETE ON public.food_recall_event FROM ${ident(app)}`,
    // Fase 7C-3b-2: the photos of a reading are only added.
    `REVOKE UPDATE, DELETE ON public.food_reading_photo FROM ${ident(app)}`,
    // Fase 7D-1: cellars, vessels, products and opening stocks are never deleted.
    `REVOKE DELETE ON public.winery, public.wine_vessel, public.wine_product, public.wine_opening_stock FROM ${ident(app)}`,
    `REVOKE DELETE ON public.excise_vehicle FROM ${ident(app)}`,
    `REVOKE DELETE ON public.excise_invoice FROM ${ident(app)}`,
    // Fase 7D-2a: cellar operations are only voided; their movements are only added.
    `REVOKE DELETE ON public.wine_operation FROM ${ident(app)}`,
    `REVOKE UPDATE, DELETE ON public.wine_movement FROM ${ident(app)}`,
    // History of the excise rate tables (Fase ART-A1-2a): written once, never changed or deleted.
    `REVOKE UPDATE, DELETE ON public.excise_rate_table_event FROM ${ident(app)}`,
    // Approved excise declarations (Fase ART-A4a): never deleted; their rows never change either.
    `REVOKE DELETE ON public.excise_declaration FROM ${ident(app)}`,
    `REVOKE UPDATE, DELETE ON public.excise_declaration_row FROM ${ident(app)}`,
    // Notices of the excise refund (Fase ART-A5): written once, so that each goes once.
    `REVOKE UPDATE ON public.excise_notice FROM ${ident(app)}`,
    // SPE F1b: how a file was read and what a person corrected are written once.
    `REVOKE UPDATE, DELETE ON public.perception_read, public.perception_correction FROM ${ident(app)}`,
    // Migration history is for the owner only.
    `REVOKE ALL ON public._prisma_migrations FROM ${ident(app)}`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${ident(owner)} IN SCHEMA public
       GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${ident(app)}`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${ident(owner)} IN SCHEMA public
       GRANT USAGE, SELECT ON SEQUENCES TO ${ident(app)}`,

    // Backup: read everything, write nothing.
    `GRANT pg_read_all_data TO ${ident(backup)}`,
  ];
}

export async function applyRoles(
  adminUrl: string,
  roles: RoleNames,
  passwords: Record<keyof RoleNames, string>,
): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ db: string; su: boolean }>(
      'SELECT current_database() db, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) su',
    );
    if (!rows[0]?.su) throw new Error('A superuser connection is required');
    await client.query('BEGIN');
    for (const sql of roleStatements(rows[0].db, roles, passwords)) await client.query(sql);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await client.end();
  }
}
