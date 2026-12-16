-- AlterTable
ALTER TABLE "company_document" ADD COLUMN     "upload_link_id" UUID;

-- CreateTable
CREATE TABLE "upload_link" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "message" TEXT,
    "practice_id" UUID,
    "feature" TEXT,
    "record_id" UUID,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "max_files" INTEGER NOT NULL,
    "files_received" INTEGER NOT NULL DEFAULT 0,
    "last_used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "revoked_by" UUID,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "upload_link_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "upload_link_token_hash_key" ON "upload_link"("token_hash");

-- CreateIndex
CREATE INDEX "upload_link_org_id_created_at_idx" ON "upload_link"("org_id", "created_at");

-- CreateIndex
CREATE INDEX "upload_link_practice_id_idx" ON "upload_link"("practice_id");

-- CreateIndex
CREATE INDEX "upload_link_record_id_idx" ON "upload_link"("record_id");

-- CreateIndex
CREATE INDEX "company_document_upload_link_id_idx" ON "company_document"("upload_link_id");

-- AddForeignKey
ALTER TABLE "company_document" ADD CONSTRAINT "company_document_upload_link_id_fkey" FOREIGN KEY ("upload_link_id") REFERENCES "upload_link"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upload_link" ADD CONSTRAINT "upload_link_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upload_link" ADD CONSTRAINT "upload_link_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upload_link" ADD CONSTRAINT "upload_link_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "practice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upload_link" ADD CONSTRAINT "upload_link_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "sector_record"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One target only: a practice, or an entry of a register (feature and entry together).
ALTER TABLE "upload_link" ADD CONSTRAINT "upload_link_one_target" CHECK (
  ("practice_id" IS NOT NULL AND "feature" IS NULL AND "record_id" IS NULL)
  OR ("practice_id" IS NULL AND "feature" IS NOT NULL AND "record_id" IS NOT NULL)
);
