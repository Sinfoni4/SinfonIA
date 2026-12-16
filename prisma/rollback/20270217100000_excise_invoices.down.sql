-- Rollback of 20270217100000_excise_invoices: drops the fuel invoices of the excise refund with
-- their lines and the choices of the companies, then forgets the migration. Redeploy the previous
-- release first and take an encrypted backup.
BEGIN;
DROP TABLE IF EXISTS "excise_invoice_line";
DROP TABLE IF EXISTS "excise_invoice";
DROP TABLE IF EXISTS "excise_settings";
ALTER TABLE "excise_supplier" DROP CONSTRAINT IF EXISTS "excise_supplier_reader_known";
ALTER TABLE "excise_supplier" DROP COLUMN IF EXISTS "reader";
DROP TYPE IF EXISTS "ExciseLineProduct";
DROP TYPE IF EXISTS "ExciseInvoiceKind";
DROP TYPE IF EXISTS "ExciseInvoiceFormat";
DROP TYPE IF EXISTS "ExciseInvoiceState";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270217100000_excise_invoices';
COMMIT;
