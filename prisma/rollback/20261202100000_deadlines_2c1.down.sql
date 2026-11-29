-- Rollback of 20261202100000_deadlines_2c1: removes quiet hours, linked deadlines and the send log.
-- Redeploy the previous release first and take an encrypted backup (the send log is lost).
-- A deadline that follows a document or a practice would lose its link and keep being reminded
-- on its own: the check below stops the rollback while any exists (close or unlink them first).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "compliance_deadline"
    WHERE "company_document_id" IS NOT NULL OR "practice_id" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Some deadlines follow a document or a practice: unlink them before rolling back';
  END IF;
END $$;
DROP TABLE IF EXISTS "notification_log";
ALTER TABLE "compliance_deadline" DROP CONSTRAINT IF EXISTS "compliance_deadline_company_document_id_fkey",
  DROP CONSTRAINT IF EXISTS "compliance_deadline_practice_id_fkey";
DROP INDEX IF EXISTS "compliance_deadline_company_document_id_key";
DROP INDEX IF EXISTS "compliance_deadline_practice_id_key";
ALTER TABLE "compliance_deadline" DROP COLUMN IF EXISTS "company_document_id",
  DROP COLUMN IF EXISTS "practice_id";
ALTER TABLE "tenant" DROP COLUMN IF EXISTS "quiet_hours_enabled",
  DROP COLUMN IF EXISTS "quiet_from",
  DROP COLUMN IF EXISTS "quiet_to";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261202100000_deadlines_2c1';
