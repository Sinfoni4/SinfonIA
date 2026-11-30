-- Rollback of 20261204100000_communications_2d: removes the communications of networks, their
-- reading, the answers and the companies' choice about informative ones. Redeploy the previous
-- release first and take an encrypted backup: everything written there is lost.
DROP TABLE IF EXISTS "communication_reply";
DROP TABLE IF EXISTS "communication_recipient";
DROP TABLE IF EXISTS "communication";
DROP TYPE IF EXISTS "CommunicationKind";
ALTER TABLE "organization_relation" DROP COLUMN IF EXISTS "info_communications";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261204100000_communications_2d';
