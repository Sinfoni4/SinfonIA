-- AlterEnum
ALTER TYPE "ComplianceCategory" ADD VALUE 'ACCISE';

-- AlterTable
ALTER TABLE "compliance_deadline" ADD COLUMN     "excise_key" TEXT;

-- CreateTable
CREATE TABLE "excise_notice" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "excise_notice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "excise_notice_org_id_kind_key_key" ON "excise_notice"("org_id", "kind", "key");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_deadline_tenant_id_excise_key_key" ON "compliance_deadline"("tenant_id", "excise_key");

-- AddForeignKey
ALTER TABLE "excise_notice" ADD CONSTRAINT "excise_notice_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ART-A5: what an excise deadline follows, and the notices sent once.
ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_excise_key_format" CHECK ("excise_key" IS NULL OR "excise_key" ~ '^(WINDOW:[0-9]{4}-Q[1-4]|CREDIT_(FROM|UNTIL):[0-9a-f-]{36})$');
ALTER TABLE "excise_notice" ADD CONSTRAINT "excise_notice_kind" CHECK ("kind" IN ('INVOICE_TO_REVIEW', 'KM_REQUEST'));
ALTER TABLE "excise_notice" ADD CONSTRAINT "excise_notice_key_length" CHECK (length("key") BETWEEN 1 AND 80);
