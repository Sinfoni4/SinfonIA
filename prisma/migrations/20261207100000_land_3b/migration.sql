-- Fase 3B: conduct titles of parcels (ownership, lease, loan for use…) and the deadline that follows
-- the end of each. Additions only; share in hundredths of a percent, area in square metres.

-- CreateEnum
CREATE TYPE "TenureKind" AS ENUM ('PROPRIETA', 'AFFITTO', 'COMODATO', 'USUFRUTTO', 'ENFITEUSI', 'ALTRO');

-- AlterTable
ALTER TABLE "compliance_deadline" ADD COLUMN     "land_tenure_id" UUID;

-- CreateTable
CREATE TABLE "land_tenure" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "parcel_id" UUID NOT NULL,
    "kind" "TenureKind" NOT NULL,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "share" INTEGER,
    "area" INTEGER,
    "grantor" TEXT,
    "company_document_id" UUID,
    "notes" TEXT,
    "created_by" UUID,
    "archived_at" TIMESTAMP(3),
    "archived_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "land_tenure_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "land_tenure_org_id_archived_at_idx" ON "land_tenure"("org_id", "archived_at");

-- CreateIndex
CREATE INDEX "land_tenure_parcel_id_idx" ON "land_tenure"("parcel_id");

-- CreateIndex
CREATE INDEX "land_tenure_company_document_id_idx" ON "land_tenure"("company_document_id");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_deadline_land_tenure_id_key" ON "compliance_deadline"("land_tenure_id");

-- AddForeignKey
ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_land_tenure_id_fkey" FOREIGN KEY ("land_tenure_id") REFERENCES "land_tenure"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "land_tenure" ADD CONSTRAINT "land_tenure_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "land_tenure" ADD CONSTRAINT "land_tenure_parcel_id_fkey" FOREIGN KEY ("parcel_id") REFERENCES "land_parcel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "land_tenure" ADD CONSTRAINT "land_tenure_company_document_id_fkey" FOREIGN KEY ("company_document_id") REFERENCES "company_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

