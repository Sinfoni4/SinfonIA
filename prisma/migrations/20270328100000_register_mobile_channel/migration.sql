-- M10d (docs/mobile/PIANO_M10D.md): an entry written in SinfonIA Mobile says so in its history. Only
-- a wider check of the known channels; no existing data changes.
-- Rollback: prisma/rollback/20270328100000_register_mobile_channel.down.sql
ALTER TABLE "sector_record_version" DROP CONSTRAINT "sector_record_version_channel_known";
ALTER TABLE "sector_record_version" ADD CONSTRAINT "sector_record_version_channel_known"
  CHECK ("channel" IS NULL OR "channel" IN ('dashboard', 'miniapp', 'telegram', 'whatsapp', 'app', 'mobile'));
