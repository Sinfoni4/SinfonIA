-- Rollback of 20261223100000_photo_metadata_5f1: forgets the metadata read from photos, the
-- reference points of the plots and the distance of the company (the files stay as they are), then
-- forgets the migration. Redeploy the previous release first and take an encrypted backup.
BEGIN;
ALTER TABLE "tenant" DROP COLUMN IF EXISTS "photo_distance_m";
ALTER TABLE "field_plot" DROP COLUMN IF EXISTS "ref_lon";
ALTER TABLE "field_plot" DROP COLUMN IF EXISTS "ref_lat";
ALTER TABLE "company_document_version" DROP COLUMN IF EXISTS "image_meta";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261223100000_photo_metadata_5f1';
COMMIT;
