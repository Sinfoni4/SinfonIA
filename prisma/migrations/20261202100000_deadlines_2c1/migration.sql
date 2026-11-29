-- Fase 2C-1: quiet hours of an organization, deadlines that follow an archive document or the
-- «termine di presentazione» of a practice, and the log of the notices sent (never their text).
-- Only additions: no existing row changes.

-- AlterTable
ALTER TABLE "tenant" ADD COLUMN     "quiet_from" SMALLINT NOT NULL DEFAULT 21,
ADD COLUMN     "quiet_hours_enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "quiet_to" SMALLINT NOT NULL DEFAULT 8;

-- AlterTable
ALTER TABLE "compliance_deadline" ADD COLUMN     "company_document_id" UUID,
ADD COLUMN     "practice_id" UUID;

-- CreateTable
CREATE TABLE "notification_log" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "outbox_message_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "user_id" UUID,
    "outcome" TEXT NOT NULL,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_log_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notification_log_tenant_id_created_at_idx" ON "notification_log"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "notification_log_outbox_message_id_idx" ON "notification_log"("outbox_message_id");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_deadline_company_document_id_key" ON "compliance_deadline"("company_document_id");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_deadline_practice_id_key" ON "compliance_deadline"("practice_id");

-- AddForeignKey
ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_company_document_id_fkey" FOREIGN KEY ("company_document_id") REFERENCES "company_document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "practice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_log" ADD CONSTRAINT "notification_log_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

