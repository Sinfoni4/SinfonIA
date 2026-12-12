-- CreateEnum
CREATE TYPE "EmailIntakeStatus" AS ENUM ('IMPORTED', 'PENDING_ORG', 'REJECTED', 'EXPIRED', 'DISCARDED');

-- AlterTable
ALTER TABLE "company_document" ADD COLUMN     "email_intake_id" UUID,
ADD COLUMN     "sorted_at" TIMESTAMP(3),
ADD COLUMN     "sorted_by" UUID;

-- CreateTable
CREATE TABLE "email_intake" (
    "id" UUID NOT NULL,
    "message_hash" TEXT NOT NULL,
    "user_id" UUID,
    "org_id" UUID,
    "status" "EmailIntakeStatus" NOT NULL,
    "reason" TEXT,
    "subject" TEXT,
    "received_at" TIMESTAMP(3),
    "imported" INTEGER NOT NULL DEFAULT 0,
    "refused" JSONB NOT NULL DEFAULT '[]',
    "pending_files" JSONB NOT NULL DEFAULT '[]',
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_intake_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "email_intake_message_hash_key" ON "email_intake"("message_hash");

-- CreateIndex
CREATE INDEX "email_intake_user_id_status_idx" ON "email_intake"("user_id", "status");

-- CreateIndex
CREATE INDEX "email_intake_status_created_at_idx" ON "email_intake"("status", "created_at");

-- CreateIndex
CREATE INDEX "company_document_org_id_source_sorted_at_idx" ON "company_document"("org_id", "source", "sorted_at");

-- AddForeignKey
ALTER TABLE "company_document" ADD CONSTRAINT "company_document_email_intake_id_fkey" FOREIGN KEY ("email_intake_id") REFERENCES "email_intake"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_intake" ADD CONSTRAINT "email_intake_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_intake" ADD CONSTRAINT "email_intake_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

