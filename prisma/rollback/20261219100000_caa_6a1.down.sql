-- Rollback of 20261219100000_caa_6a1: the CAA organizations become «Altro» (their delegations stay),
-- then the value leaves the enum (a value cannot be dropped while in use). Then forgets the
-- migration. Redeploy the previous release first and take an encrypted backup.
BEGIN;
UPDATE "tenant" SET "type" = 'OTHER' WHERE "type"::text = 'CAA';
ALTER TABLE "tenant" ALTER COLUMN "type" DROP DEFAULT;
ALTER TYPE "OrganizationType" RENAME TO "OrganizationType_6a1";
CREATE TYPE "OrganizationType" AS ENUM ('COMPANY', 'NETWORK', 'CONSORTIUM', 'TRADE_ASSOCIATION',
  'ASSOCIATION', 'PROFESSIONAL_FIRM', 'OTHER', 'COOPERATIVE');
ALTER TABLE "tenant" ALTER COLUMN "type" TYPE "OrganizationType" USING "type"::text::"OrganizationType";
ALTER TABLE "tenant" ALTER COLUMN "type" SET DEFAULT 'COMPANY';
DROP TYPE "OrganizationType_6a1";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261219100000_caa_6a1';
COMMIT;
