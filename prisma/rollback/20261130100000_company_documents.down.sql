-- Rollback of 20261130100000_company_documents: removes the archive of company documents.
-- Redeploy the previous release first; take an encrypted backup (the archive records are lost;
-- their files stay in the storage and must be removed by hand if wanted).
DROP TABLE IF EXISTS "company_document_version";
DROP TABLE IF EXISTS "company_document";
DROP TYPE IF EXISTS "DocumentVisibility";
DROP TYPE IF EXISTS "DocumentVerification";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261130100000_company_documents';
