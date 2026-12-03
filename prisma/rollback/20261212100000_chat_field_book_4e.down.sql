-- Rollback of 20261212100000_chat_field_book_4e: drops the guided entries in progress in chat
-- (nothing saved is lost: entries are in sector_record) and restores the known channels of the
-- history. Versions written in chat stay as they are (the history is never changed), so the old
-- check is restored NOT VALID: it applies to new rows only.
-- Redeploy the previous release first and take an encrypted backup.
ALTER TABLE "conversation_state" DROP COLUMN IF EXISTS "pending_entry";
ALTER TABLE "sector_record_version" DROP CONSTRAINT IF EXISTS "sector_record_version_channel_known";
ALTER TABLE "sector_record_version" ADD CONSTRAINT "sector_record_version_channel_known"
  CHECK ("channel" IS NULL OR "channel" IN ('dashboard', 'miniapp')) NOT VALID;
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261212100000_chat_field_book_4e';
