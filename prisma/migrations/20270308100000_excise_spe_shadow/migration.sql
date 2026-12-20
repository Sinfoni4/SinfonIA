-- SPE F3a: the shadow comparison of the excise invoices (what SPE read against the reader of today).
-- Only field names and kinds of difference; never values, plates or VAT numbers.

CREATE TYPE "ExciseShadowOutcome" AS ENUM ('SAME', 'SPE_BETTER', 'SPE_WORSE', 'DOCUMENTS', 'FAILED');

CREATE TABLE "excise_invoice_shadow" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "origin" TEXT NOT NULL,
    "today_reader" TEXT NOT NULL,
    "layout_id" TEXT,
    "documents" INTEGER NOT NULL,
    "outcome" "ExciseShadowOutcome" NOT NULL,
    "differences" JSONB NOT NULL DEFAULT '[]',
    "error_code" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "excise_invoice_shadow_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "excise_invoice_shadow_origin_check" CHECK ("origin" IN ('UPLOAD', 'BACKFILL')),
    CONSTRAINT "excise_invoice_shadow_documents_check" CHECK ("documents" >= 0)
);

CREATE UNIQUE INDEX "excise_invoice_shadow_invoice_id_key" ON "excise_invoice_shadow"("invoice_id");
CREATE INDEX "excise_invoice_shadow_org_id_outcome_idx" ON "excise_invoice_shadow"("org_id", "outcome");

ALTER TABLE "excise_invoice_shadow" ADD CONSTRAINT "excise_invoice_shadow_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "excise_invoice_shadow" ADD CONSTRAINT "excise_invoice_shadow_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "excise_invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
