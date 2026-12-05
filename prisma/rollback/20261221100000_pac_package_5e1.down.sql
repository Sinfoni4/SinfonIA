-- Rollback of 20261221100000_pac_package_5e1: drops the delivery packages of the CAP campaigns
-- (their ZIP files stay in the storage) and the receipt as proof of a delivery, then forgets the
-- migration. Redeploy the previous release first and take an encrypted backup.
BEGIN;
ALTER TABLE "pac_campaign_event" DROP COLUMN IF EXISTS "package_id";
ALTER TABLE "pac_campaign" DROP COLUMN IF EXISTS "delivery_package_id";
DROP TABLE IF EXISTS "pac_package";
DROP TYPE IF EXISTS "PacPackageState";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261221100000_pac_package_5e1';
COMMIT;
