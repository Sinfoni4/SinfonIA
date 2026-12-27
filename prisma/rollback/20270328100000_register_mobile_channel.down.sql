-- Rollback of 20270328100000_register_mobile_channel: restores the known channels of the history.
-- Versions written in SinfonIA Mobile stay as they are (the history is never changed), so the old
-- check is restored NOT VALID: it applies to new rows only.
-- Redeploy the previous release first and take an encrypted backup.
ALTER TABLE "sector_record_version" DROP CONSTRAINT IF EXISTS "sector_record_version_channel_known";
ALTER TABLE "sector_record_version" ADD CONSTRAINT "sector_record_version_channel_known"
  CHECK ("channel" IS NULL OR "channel" IN ('dashboard', 'miniapp', 'telegram', 'whatsapp', 'app')) NOT VALID;
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270328100000_register_mobile_channel';
