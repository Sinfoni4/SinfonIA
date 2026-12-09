-- Fase 7A-1 (AGR-11): calls for grants with their versions, the companies that follow them, the
-- notices sent once, and the closing date among the deadlines of a company.
-- CreateEnum
CREATE TYPE "GrantCallState" AS ENUM ('DRAFT', 'PUBLISHED', 'SUPERSEDED', 'WITHDRAWN');

-- AlterEnum
ALTER TYPE "ComplianceCategory" ADD VALUE 'BANDO';

-- AlterTable
ALTER TABLE "compliance_deadline" ADD COLUMN     "grant_interest_id" UUID;

-- CreateTable
CREATE TABLE "grant_call" (
    "id" UUID NOT NULL,
    "owner_org_id" UUID,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "grant_call_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grant_call_version" (
    "id" UUID NOT NULL,
    "call_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "state" "GrantCallState" NOT NULL DEFAULT 'DRAFT',
    "title" TEXT NOT NULL,
    "funder" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "region" TEXT,
    "sectors" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "opens_on" DATE,
    "closes_on" DATE,
    "total_budget" DECIMAL(14,2),
    "rate_percent" DECIMAL(5,2),
    "max_grant" DECIMAL(12,2),
    "expense_categories" JSONB NOT NULL DEFAULT '[]',
    "documents" JSONB NOT NULL DEFAULT '[]',
    "requirements" JSONB NOT NULL DEFAULT '[]',
    "source_url" TEXT NOT NULL DEFAULT '',
    "source_file_name" TEXT,
    "source_storage_path" TEXT,
    "source_sha256" TEXT,
    "source_mime_type" TEXT,
    "source_size" INTEGER,
    "author_id" UUID,
    "published_by" UUID,
    "published_at" TIMESTAMP(3),
    "withdrawn_by" UUID,
    "withdrawn_at" TIMESTAMP(3),
    "withdraw_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "grant_call_version_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grant_interest" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "call_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "grant_interest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grant_call_notice" (
    "org_id" UUID NOT NULL,
    "call_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "grant_call_notice_pkey" PRIMARY KEY ("org_id","call_id")
);

-- CreateIndex
CREATE INDEX "grant_call_owner_org_id_idx" ON "grant_call"("owner_org_id");

-- CreateIndex
CREATE INDEX "grant_call_version_state_idx" ON "grant_call_version"("state");

-- CreateIndex
CREATE UNIQUE INDEX "grant_call_version_call_id_version_key" ON "grant_call_version"("call_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "grant_interest_org_id_call_id_key" ON "grant_interest"("org_id", "call_id");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_deadline_grant_interest_id_key" ON "compliance_deadline"("grant_interest_id");

-- AddForeignKey
ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_grant_interest_id_fkey" FOREIGN KEY ("grant_interest_id") REFERENCES "grant_interest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_call" ADD CONSTRAINT "grant_call_owner_org_id_fkey" FOREIGN KEY ("owner_org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_call_version" ADD CONSTRAINT "grant_call_version_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "grant_call"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_interest" ADD CONSTRAINT "grant_interest_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_interest" ADD CONSTRAINT "grant_interest_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "grant_call"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_interest" ADD CONSTRAINT "grant_interest_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "grant_call_version"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_call_notice" ADD CONSTRAINT "grant_call_notice_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_call_notice" ADD CONSTRAINT "grant_call_notice_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "grant_call"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Only a draft changes: once published, what a version of a call says stays as it was, and only
-- its state (and who published or withdrew it, when) moves. A correction is a new version.
CREATE OR REPLACE FUNCTION grant_call_version_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.state <> 'DRAFT' AND (
    NEW.call_id, NEW.version, NEW.title, NEW.funder, NEW.summary, NEW.region, NEW.sectors,
    NEW.opens_on, NEW.closes_on, NEW.total_budget, NEW.rate_percent, NEW.max_grant,
    NEW.expense_categories, NEW.documents, NEW.requirements, NEW.source_url, NEW.source_file_name,
    NEW.source_storage_path, NEW.source_sha256, NEW.source_mime_type, NEW.source_size,
    NEW.author_id
  ) IS DISTINCT FROM (
    OLD.call_id, OLD.version, OLD.title, OLD.funder, OLD.summary, OLD.region, OLD.sectors,
    OLD.opens_on, OLD.closes_on, OLD.total_budget, OLD.rate_percent, OLD.max_grant,
    OLD.expense_categories, OLD.documents, OLD.requirements, OLD.source_url, OLD.source_file_name,
    OLD.source_storage_path, OLD.source_sha256, OLD.source_mime_type, OLD.source_size,
    OLD.author_id
  ) THEN
    RAISE EXCEPTION '%: updates are not allowed outside a draft (version of a call for grants)', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER grant_call_version_locked
  BEFORE UPDATE ON "grant_call_version"
  FOR EACH ROW
  EXECUTE PROCEDURE grant_call_version_guard();
