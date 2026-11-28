-- Archive of company documents (Fase 2A): documents with or without a practice, and their file
-- versions. Only additions: no existing table changes.
-- Rollback: prisma/rollback/20261130100000_company_documents.down.sql

-- CreateEnum
CREATE TYPE "DocumentVerification" AS ENUM ('TO_REVIEW', 'VERIFIED', 'REJECTED');

-- CreateEnum
CREATE TYPE "DocumentVisibility" AS ENUM ('ORGANIZATION', 'ADMINS');

-- CreateTable
CREATE TABLE "company_document" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "document_date" DATE,
    "expires_on" DATE,
    "source" TEXT NOT NULL,
    "uploaded_by" UUID,
    "actor_org_id" UUID,
    "verification" "DocumentVerification" NOT NULL DEFAULT 'TO_REVIEW',
    "verified_at" TIMESTAMP(3),
    "verified_by" UUID,
    "rejection_reason" TEXT,
    "visibility" "DocumentVisibility" NOT NULL DEFAULT 'ORGANIZATION',
    "retain_until" DATE,
    "practice_id" UUID,
    "notes" TEXT,
    "current_version" INTEGER NOT NULL DEFAULT 1,
    "archived_at" TIMESTAMP(3),
    "archived_by" UUID,
    "archive_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "company_document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "company_document_version" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "storage_path" TEXT NOT NULL,
    "content_hash" TEXT NOT NULL,
    "ocr_status" "OcrStatus" NOT NULL DEFAULT 'PENDING',
    "ocr_result" JSONB,
    "ocr_confidence" DOUBLE PRECISION,
    "validated_data" JSONB,
    "validated_at" TIMESTAMP(3),
    "validated_by" UUID,
    "uploaded_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_document_version_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "company_document_org_id_archived_at_created_at_idx" ON "company_document"("org_id", "archived_at", "created_at");

-- CreateIndex
CREATE INDEX "company_document_org_id_category_idx" ON "company_document"("org_id", "category");

-- CreateIndex
CREATE INDEX "company_document_org_id_expires_on_idx" ON "company_document"("org_id", "expires_on");

-- CreateIndex
CREATE INDEX "company_document_org_id_uploaded_by_idx" ON "company_document"("org_id", "uploaded_by");

-- CreateIndex
CREATE INDEX "company_document_version_org_id_content_hash_idx" ON "company_document_version"("org_id", "content_hash");

-- CreateIndex
CREATE INDEX "company_document_version_org_id_ocr_status_idx" ON "company_document_version"("org_id", "ocr_status");

-- CreateIndex
CREATE UNIQUE INDEX "company_document_version_document_id_version_key" ON "company_document_version"("document_id", "version");

-- AddForeignKey
ALTER TABLE "company_document" ADD CONSTRAINT "company_document_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_document" ADD CONSTRAINT "company_document_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_document" ADD CONSTRAINT "company_document_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "practice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_document_version" ADD CONSTRAINT "company_document_version_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_document_version" ADD CONSTRAINT "company_document_version_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "company_document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

