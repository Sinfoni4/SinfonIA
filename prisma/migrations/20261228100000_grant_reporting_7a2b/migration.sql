-- CreateEnum
CREATE TYPE "GrantPaymentMethod" AS ENUM ('BANK_TRANSFER', 'CARD', 'RIBA', 'SDD', 'CHEQUE', 'CASH', 'OTHER');

-- AlterTable
ALTER TABLE "grant_application" ADD COLUMN     "eligible_from" DATE,
ADD COLUMN     "eligible_to" DATE;

-- CreateTable
CREATE TABLE "grant_expense" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "expense_date" DATE NOT NULL,
    "supplier" TEXT NOT NULL,
    "supplier_vat" TEXT,
    "invoice_number" TEXT,
    "description" TEXT NOT NULL,
    "category_key" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "vat_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "paid_on" DATE,
    "payment_method" "GrantPaymentMethod",
    "invoice_document_id" UUID,
    "payment_document_id" UUID,
    "odoo_ref" TEXT,
    "verified_by" UUID,
    "verified_at" TIMESTAMP(3),
    "verified_note" TEXT,
    "cancelled_by" UUID,
    "cancelled_at" TIMESTAMP(3),
    "cancel_reason" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "grant_expense_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "grant_expense_application_id_expense_date_idx" ON "grant_expense"("application_id", "expense_date");

-- CreateIndex
CREATE INDEX "grant_expense_org_id_invoice_document_id_idx" ON "grant_expense"("org_id", "invoice_document_id");

-- AddForeignKey
ALTER TABLE "grant_expense" ADD CONSTRAINT "grant_expense_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_expense" ADD CONSTRAINT "grant_expense_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "grant_application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_expense" ADD CONSTRAINT "grant_expense_invoice_document_id_fkey" FOREIGN KEY ("invoice_document_id") REFERENCES "company_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_expense" ADD CONSTRAINT "grant_expense_payment_document_id_fkey" FOREIGN KEY ("payment_document_id") REFERENCES "company_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- An expense is never deleted: a wrong one is cancelled with its reason. The application role
-- keeps SELECT, INSERT and UPDATE on it (as scripts/db/roles.ts does at its next run).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name = 'grant_expense'
              AND privilege_type = 'DELETE'
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE DELETE ON public.%I FROM %I', r.table_name, r.grantee);
  END LOOP;
END $$;
