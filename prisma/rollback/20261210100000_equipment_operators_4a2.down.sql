-- Rollback of 20261210100000_equipment_operators_4a2: removes equipment and operators (all lost)
-- and the deadlines of the functional checks. Entries of the field book keep the names they were
-- written with.
-- Redeploy the previous release first and take an encrypted backup.
DELETE FROM "compliance_deadline" WHERE "equipment_id" IS NOT NULL;
ALTER TABLE "compliance_deadline" DROP CONSTRAINT IF EXISTS "compliance_deadline_equipment_id_fkey";
DROP INDEX IF EXISTS "compliance_deadline_equipment_id_key";
ALTER TABLE "compliance_deadline" DROP COLUMN IF EXISTS "equipment_id";
DROP TABLE IF EXISTS "field_operator";
DROP TABLE IF EXISTS "field_equipment";
DROP TYPE IF EXISTS "EquipmentKind";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261210100000_equipment_operators_4a2';
