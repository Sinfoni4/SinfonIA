-- Fase 4E-1: the guided entry of the field book in chat remembers where the person is (the kind,
-- the answers so far, when it expires), like a file waiting for its practice. Only an addition:
-- a nullable column, and a wider check of the channels of the history; no existing data changes.
-- Rollback: prisma/rollback/20261212100000_chat_field_book_4e.down.sql
ALTER TABLE "conversation_state" ADD COLUMN "pending_entry" JSONB;

-- An entry written in chat says so in its history: the known channels now include the chats.
ALTER TABLE "sector_record_version" DROP CONSTRAINT "sector_record_version_channel_known";
ALTER TABLE "sector_record_version" ADD CONSTRAINT "sector_record_version_channel_known"
  CHECK ("channel" IS NULL OR "channel" IN ('dashboard', 'miniapp', 'telegram', 'whatsapp', 'app'));
