-- Rollback of 20261222100000_pac_requests_5e2: drops the requests on the CAP campaigns and their
-- answers (the documents of the archive stay), then forgets the migration. Redeploy the previous
-- release first and take an encrypted backup.
BEGIN;
DROP TABLE IF EXISTS "pac_campaign_request_answer";
DROP TABLE IF EXISTS "pac_campaign_request";
DROP TYPE IF EXISTS "PacCampaignRequestState";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261222100000_pac_requests_5e2';
COMMIT;
