-- Rollback of 20270330100000_session_code_verified. The sessions stay open.
ALTER TABLE "session" DROP COLUMN "code_verified_at";
