-- Rollback of 20261220100000_caa_6a2: drops the choice about informative communications of a
-- CAA and the overdue reminders to delegates, then forgets the migration. Redeploy the previous
-- release first and take an encrypted backup.
BEGIN;
DROP TABLE IF EXISTS "communication_preference";
ALTER TABLE "access_grant" DROP COLUMN IF EXISTS "remind_overdue";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261220100000_caa_6a2';
COMMIT;
