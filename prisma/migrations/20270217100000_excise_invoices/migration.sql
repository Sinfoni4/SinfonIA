-- ART-A2a: fuel invoices of the excise refund, their lines, and the choices of a company.

-- CreateEnum
CREATE TYPE "ExciseInvoiceState" AS ENUM ('TO_REVIEW', 'VALIDATED', 'DISCARDED');

-- CreateEnum
CREATE TYPE "ExciseInvoiceFormat" AS ENUM ('XML', 'PDF_TEXT', 'PDF_IMAGE');

-- CreateEnum
CREATE TYPE "ExciseInvoiceKind" AS ENUM ('INVOICE', 'CREDIT_NOTE');

-- CreateEnum
CREATE TYPE "ExciseLineProduct" AS ENUM ('DIESEL', 'HVO', 'ADBLUE', 'FUEL_CONTRIBUTION', 'UREA_CONTRIBUTION', 'OTHER');

-- AlterTable
ALTER TABLE "excise_supplier" ADD COLUMN     "reader" TEXT NOT NULL DEFAULT 'GENERIC';

-- CreateTable
CREATE TABLE "excise_invoice" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "supplier_id" UUID,
    "supplier_vat" TEXT,
    "number" TEXT,
    "issue_date" DATE,
    "kind" "ExciseInvoiceKind" NOT NULL DEFAULT 'INVOICE',
    "credit_of_id" UUID,
    "taxable" DECIMAL(12,2),
    "vat" DECIMAL(12,2),
    "total" DECIMAL(12,2),
    "customer_vat_found" BOOLEAN,
    "format" "ExciseInvoiceFormat" NOT NULL,
    "read_by" TEXT NOT NULL,
    "pages" INTEGER NOT NULL,
    "file_name" TEXT NOT NULL,
    "content_hash" TEXT NOT NULL,
    "document_id" UUID,
    "state" "ExciseInvoiceState" NOT NULL DEFAULT 'TO_REVIEW',
    "accepted_checks" JSONB NOT NULL DEFAULT '[]',
    "discard_reason" TEXT,
    "validated_by" UUID,
    "validated_at" TIMESTAMP(3),
    "uploaded_by" UUID,
    "actor_org_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "excise_invoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "excise_invoice_line" (
    "id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "block" TEXT,
    "plate" TEXT,
    "product" "ExciseLineProduct" NOT NULL,
    "refuel_date" DATE,
    "refuel_time" TEXT,
    "liters" DECIMAL(12,2) NOT NULL,
    "price" DECIMAL(10,4),
    "amount" DECIMAL(12,2),
    "liters_derived" BOOLEAN NOT NULL DEFAULT false,
    "excluded_reason" TEXT,
    "page" INTEGER,
    "source_text" TEXT NOT NULL,
    "edited" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "excise_invoice_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "excise_settings" (
    "org_id" UUID NOT NULL,
    "cloud_ocr" BOOLEAN NOT NULL DEFAULT true,
    "updated_by" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "excise_settings_pkey" PRIMARY KEY ("org_id")
);

-- CreateIndex
CREATE INDEX "excise_invoice_org_id_state_idx" ON "excise_invoice"("org_id", "state");

-- CreateIndex
CREATE INDEX "excise_invoice_org_id_issue_date_idx" ON "excise_invoice"("org_id", "issue_date");

-- CreateIndex
CREATE UNIQUE INDEX "excise_invoice_org_id_content_hash_key" ON "excise_invoice"("org_id", "content_hash");

-- CreateIndex
CREATE INDEX "excise_invoice_line_invoice_id_position_idx" ON "excise_invoice_line"("invoice_id", "position");

-- CreateIndex
CREATE INDEX "excise_invoice_line_org_id_plate_idx" ON "excise_invoice_line"("org_id", "plate");

-- AddForeignKey
ALTER TABLE "excise_invoice" ADD CONSTRAINT "excise_invoice_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "excise_invoice" ADD CONSTRAINT "excise_invoice_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "excise_supplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "excise_invoice" ADD CONSTRAINT "excise_invoice_credit_of_id_fkey" FOREIGN KEY ("credit_of_id") REFERENCES "excise_invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "excise_invoice_line" ADD CONSTRAINT "excise_invoice_line_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "excise_invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "excise_settings" ADD CONSTRAINT "excise_settings_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Checks the application also makes: the database refuses what should never be stored.
ALTER TABLE "excise_supplier" ADD CONSTRAINT "excise_supplier_reader_known" CHECK ("reader" IN ('SAVO', 'GENERIC'));
ALTER TABLE "excise_invoice" ADD CONSTRAINT "excise_invoice_read_by_known" CHECK ("read_by" IN ('TEXT', 'MISTRAL', 'TESSERACT', 'XML'));
ALTER TABLE "excise_invoice" ADD CONSTRAINT "excise_invoice_hash_sha256" CHECK ("content_hash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "excise_invoice" ADD CONSTRAINT "excise_invoice_pages_positive" CHECK ("pages" >= 0);
ALTER TABLE "excise_invoice" ADD CONSTRAINT "excise_invoice_discard_reason" CHECK (("state" = 'DISCARDED') = ("discard_reason" IS NOT NULL));
ALTER TABLE "excise_invoice" ADD CONSTRAINT "excise_invoice_validated_by" CHECK ("state" <> 'VALIDATED' OR ("validated_by" IS NOT NULL OR "validated_at" IS NOT NULL));
ALTER TABLE "excise_invoice" ADD CONSTRAINT "excise_invoice_credit_of_credit_note" CHECK ("credit_of_id" IS NULL OR "kind" = 'CREDIT_NOTE');
ALTER TABLE "excise_invoice" ADD CONSTRAINT "excise_invoice_accepted_checks_array" CHECK (jsonb_typeof("accepted_checks") = 'array');
ALTER TABLE "excise_invoice_line" ADD CONSTRAINT "excise_invoice_line_plate_format" CHECK ("plate" IS NULL OR "plate" ~ '^[A-Z0-9]{4,12}$');
ALTER TABLE "excise_invoice_line" ADD CONSTRAINT "excise_invoice_line_time_format" CHECK ("refuel_time" IS NULL OR "refuel_time" ~ '^[0-2][0-9]:[0-5][0-9]$');
ALTER TABLE "excise_invoice_line" ADD CONSTRAINT "excise_invoice_line_excluded_reason" CHECK ("excluded_reason" IS NULL OR length(btrim("excluded_reason")) >= 3);

-- Invoices are set aside, never deleted by the application (as scripts/db/roles.ts does at its
-- next run): they are the proof of the refund.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name, privilege_type FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name IN ('excise_invoice')
              AND privilege_type = 'DELETE'
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE %s ON public.%I FROM %I', r.privilege_type, r.table_name, r.grantee);
  END LOOP;
END $$;
