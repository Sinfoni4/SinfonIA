-- Rollback of 20261208100000_crop_plan_3c: removes crop plans, their draft lines and their
-- approved versions (all lost).
-- Redeploy the previous release first and take an encrypted backup.
DROP TABLE IF EXISTS "crop_plan_version";
DROP FUNCTION IF EXISTS crop_plan_version_deny_update();
DROP TABLE IF EXISTS "crop_plan_line";
DROP TABLE IF EXISTS "crop_plan";
DROP TYPE IF EXISTS "CropStart";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261208100000_crop_plan_3c';
