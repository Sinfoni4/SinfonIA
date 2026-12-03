-- Fase 4B: review of the entries of the field book, closed periods and exports with their SHA-256.

-- CreateEnum
CREATE TYPE "RecordReviewState" AS ENUM ('DRAFT', 'INCOMPLETE', 'IN_REVIEW', 'APPROVED', 'CORRECTED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "SectorRecordAction" ADD VALUE IF NOT EXISTS 'APPROVED';
ALTER TYPE "SectorRecordAction" ADD VALUE IF NOT EXISTS 'RETURNED';

-- AlterTable
ALTER TABLE "sector_record" ADD COLUMN     "review_note" TEXT,
ADD COLUMN     "review_state" "RecordReviewState",
ADD COLUMN     "reviewed_at" TIMESTAMP(3),
ADD COLUMN     "reviewed_by" UUID;

-- CreateTable
CREATE TABLE "register_period_close" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "feature" TEXT NOT NULL,
    "closed_until" DATE NOT NULL,
    "note" TEXT,
    "closed_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reopened_at" TIMESTAMP(3),
    "reopened_by" UUID,
    "reopen_reason" TEXT,

    CONSTRAINT "register_period_close_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "register_export" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "feature" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "rows" INTEGER NOT NULL,
    "filters" JSONB NOT NULL DEFAULT '{}',
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "register_export_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "register_period_close_org_id_feature_idx" ON "register_period_close"("org_id", "feature");

-- CreateIndex
CREATE INDEX "register_export_org_id_feature_created_at_idx" ON "register_export"("org_id", "feature", "created_at");

-- CreateIndex
CREATE INDEX "register_export_sha256_idx" ON "register_export"("sha256");

-- AddForeignKey
ALTER TABLE "register_period_close" ADD CONSTRAINT "register_period_close_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "register_export" ADD CONSTRAINT "register_export_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The entries already in the field book wait for a review: incomplete when the product was not
-- chosen from the catalog or quantity and unit do not go together; none is approved by itself.
UPDATE "sector_record"
SET "review_state" = CASE
  WHEN "kind" IN ('treatment', 'fertilization')
       AND COALESCE("data"->>'product', '') <> ''
       AND "data"->>'productId' IS NULL THEN 'INCOMPLETE'::"RecordReviewState"
  WHEN ("data" ? 'quantity') <> ("data" ? 'unit') THEN 'INCOMPLETE'::"RecordReviewState"
  ELSE 'IN_REVIEW'::"RecordReviewState"
END
WHERE "feature" = 'field_book' AND "kind" IN ('treatment', 'fertilization', 'harvest');

-- An approval may have no note (its version row has no reason); every other change keeps one.
-- Compared as text: the new enum values cannot be used in the transaction that adds them.
ALTER TABLE "sector_record_version" DROP CONSTRAINT "sector_record_version_change_has_reason";
ALTER TABLE "sector_record_version" ADD CONSTRAINT "sector_record_version_change_has_reason"
  CHECK ("action"::text IN ('CREATED', 'APPROVED') OR "reason" IS NOT NULL);
