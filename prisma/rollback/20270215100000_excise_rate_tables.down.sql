-- Rollback of 20270215100000_excise_rate_tables: drops the tables of the excise refund rates with
-- their history and the catalog of the fuel suppliers, then forgets the migration. Redeploy the
-- previous release first and take an encrypted backup.
BEGIN;
DROP TABLE IF EXISTS "excise_rate_table_event";
DROP FUNCTION IF EXISTS excise_rate_table_event_deny_update();
DROP TABLE IF EXISTS "excise_rate_table";
DROP FUNCTION IF EXISTS excise_rate_table_guard();
DROP TABLE IF EXISTS "excise_supplier";
DROP TYPE IF EXISTS "ExciseDateRule";
DROP TYPE IF EXISTS "ExcisePlantType";
DROP TYPE IF EXISTS "ExciseRateState";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270215100000_excise_rate_tables';
COMMIT;
