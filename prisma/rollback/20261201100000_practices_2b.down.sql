-- Rollback of 20261201100000_practices_2b: removes drafts, cancellation, priority and comments.
-- Redeploy the previous release first and take an encrypted backup (comments are lost).
-- PostgreSQL cannot drop an enum value: the type is rebuilt, which works only when no practice
-- is a draft or cancelled. The check below stops the rollback otherwise.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "practice" WHERE "status"::text IN ('DRAFT', 'CANCELLED')) THEN
    RAISE EXCEPTION 'Some practices are drafts or cancelled: move them before rolling back';
  END IF;
END $$;
DROP TABLE IF EXISTS "practice_comment";
ALTER TABLE "practice" DROP COLUMN IF EXISTS "priority",
  DROP COLUMN IF EXISTS "cancelled_at",
  DROP COLUMN IF EXISTS "cancelled_by",
  DROP COLUMN IF EXISTS "cancel_reason";
DROP TYPE IF EXISTS "PracticePriority";
ALTER TYPE "PracticeStatus" RENAME TO "PracticeStatus_2b";
CREATE TYPE "PracticeStatus" AS ENUM ('CREATED', 'VALIDATED', 'SUBMITTED', 'FAILED', 'COMPLETED');
ALTER TABLE "practice" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "practice" ALTER COLUMN "status" TYPE "PracticeStatus" USING "status"::text::"PracticeStatus";
ALTER TABLE "practice" ALTER COLUMN "status" SET DEFAULT 'CREATED';
DROP TYPE "PracticeStatus_2b";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261201100000_practices_2b';
