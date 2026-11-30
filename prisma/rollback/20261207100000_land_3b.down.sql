-- Rollback of 20261207100000_land_3b: removes the conduct titles of parcels (all lost) and the
-- deadlines that followed their end.
-- Redeploy the previous release first and take an encrypted backup.
DELETE FROM "compliance_deadline" WHERE "land_tenure_id" IS NOT NULL;
ALTER TABLE "compliance_deadline" DROP CONSTRAINT IF EXISTS "compliance_deadline_land_tenure_id_fkey";
DROP INDEX IF EXISTS "compliance_deadline_land_tenure_id_key";
ALTER TABLE "compliance_deadline" DROP COLUMN IF EXISTS "land_tenure_id";
DROP TABLE IF EXISTS "land_tenure";
DROP TYPE IF EXISTS "TenureKind";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261207100000_land_3b';
