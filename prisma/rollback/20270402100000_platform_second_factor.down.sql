-- Rollback of 20270402100000_platform_second_factor: whoever had it sets it up again later.
ALTER TABLE "session" DROP COLUMN IF EXISTS "second_factor_at";
DROP TABLE IF EXISTS "platform_recovery_code";
DROP TABLE IF EXISTS "platform_second_factor";
