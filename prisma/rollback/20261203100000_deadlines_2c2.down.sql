-- Rollback of 20261203100000_deadlines_2c2: back to fixed reminder days, no «solleciti», notices
-- on every linked chat. Redeploy the previous release first and take an encrypted backup.
-- The «solleciti» already recorded (compliance_reminder rows with negative days) are removed too.
DELETE FROM "compliance_reminder" WHERE "threshold_days" < 0;
ALTER TABLE "tenant" DROP COLUMN IF EXISTS "overdue_reminder_days",
  DROP COLUMN IF EXISTS "overdue_reminders_from",
  DROP COLUMN IF EXISTS "remind_operators",
  DROP COLUMN IF EXISTS "reminder_days";
ALTER TABLE "user" DROP COLUMN IF EXISTS "notice_channel";
DROP TYPE IF EXISTS "NoticeChannel";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261203100000_deadlines_2c2';
