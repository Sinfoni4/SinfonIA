-- Rollback of 20261205100000_usage_2e2: removes the quotas, their warnings and the three new kinds
-- of usage (their events are deleted: a value cannot be dropped from an enum still in use).
-- Redeploy the previous release first and take an encrypted backup.
DROP TABLE IF EXISTS "usage_quota_warning";
DROP TABLE IF EXISTS "usage_quota";
DELETE FROM "usage_event"
  WHERE "kind"::text IN ('NOTIFICATION_SENT', 'COMMUNICATION_SENT', 'MODULE_ACTIVATED');
ALTER TYPE "UsageKind" RENAME TO "UsageKind_2e2";
CREATE TYPE "UsageKind" AS ENUM ('DOCUMENT_RECEIVED', 'OCR_PAGES', 'AI_CALL', 'AI_TOKENS',
  'PRACTICE_OPENED', 'PRACTICE_COMPLETED', 'DOCUMENT_REQUESTED', 'ASSISTANCE_CLOSED');
ALTER TABLE "usage_event" ALTER COLUMN "kind" TYPE "UsageKind" USING "kind"::text::"UsageKind";
DROP TYPE "UsageKind_2e2";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261205100000_usage_2e2';
