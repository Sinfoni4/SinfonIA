-- Rollback of 20261211100000_field_book_review_4b: removes review states, closed periods and the
-- list of exports (all lost). The history rows APPROVED and RETURNED stay (PostgreSQL cannot drop
-- enum values; the previous release ignores them).
-- Redeploy the previous release first and take an encrypted backup.
-- The previous check: every change has a reason. The history is never updated, so approvals
-- without a note stay as they are: the check applies to new rows only (NOT VALID).
ALTER TABLE "sector_record_version" DROP CONSTRAINT "sector_record_version_change_has_reason";
ALTER TABLE "sector_record_version" ADD CONSTRAINT "sector_record_version_change_has_reason"
  CHECK ("action" = 'CREATED' OR "reason" IS NOT NULL) NOT VALID;
DROP TABLE IF EXISTS "register_export";
DROP TABLE IF EXISTS "register_period_close";
ALTER TABLE "sector_record" DROP COLUMN IF EXISTS "review_state",
  DROP COLUMN IF EXISTS "reviewed_by",
  DROP COLUMN IF EXISTS "reviewed_at",
  DROP COLUMN IF EXISTS "review_note";
DROP TYPE IF EXISTS "RecordReviewState";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261211100000_field_book_review_4b';
