-- SPE F3b: the organization's invoices read by SPE (decision 4a, off by default), one excise invoice
-- per invoice of a file (decision 3a), and the automatic validation of the OCR reads (ADR-009).

CREATE TYPE "ExciseInvoiceReading" AS ENUM ('LEGACY', 'SPE');

ALTER TABLE "excise_settings" ADD COLUMN "reader" "ExciseInvoiceReading" NOT NULL DEFAULT 'LEGACY';
ALTER TABLE "excise_settings" ADD COLUMN "auto_validate_ocr" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "excise_invoice" ADD COLUMN "document_index" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "excise_invoice" ADD COLUMN "layout_id" TEXT;
ALTER TABLE "excise_invoice" ADD CONSTRAINT "excise_invoice_document_index_check" CHECK ("document_index" >= 0);

DROP INDEX "excise_invoice_org_id_content_hash_key";
CREATE UNIQUE INDEX "excise_invoice_org_id_content_hash_document_index_key" ON "excise_invoice"("org_id", "content_hash", "document_index");
