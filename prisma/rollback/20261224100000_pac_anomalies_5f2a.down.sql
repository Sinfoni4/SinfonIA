-- Rollback of 20261224100000_pac_anomalies_5f2a: drops the anomaly cases of the CAP campaigns, their
-- plots, parcels, evidence and history, and their deadlines (the documents of the archive and the
-- requests stay), then forgets the migration. Redeploy the previous release first and take an
-- encrypted backup.
BEGIN;
DELETE FROM "compliance_deadline" WHERE "pac_case_id" IS NOT NULL;
ALTER TABLE "compliance_deadline" DROP COLUMN IF EXISTS "pac_case_id";
ALTER TABLE "pac_campaign_request" DROP COLUMN IF EXISTS "case_id";
DROP TABLE IF EXISTS "pac_anomaly_event";
DROP FUNCTION IF EXISTS pac_anomaly_event_deny_update();
DROP TABLE IF EXISTS "pac_anomaly_evidence";
DROP TABLE IF EXISTS "pac_anomaly_case_parcel";
DROP TABLE IF EXISTS "pac_anomaly_case_plot";
DROP TABLE IF EXISTS "pac_anomaly_case";
DROP TYPE IF EXISTS "PacEvidenceQuality";
DROP TYPE IF EXISTS "PacAnomalyState";
DROP TYPE IF EXISTS "PacAnomalySeverity";
DROP TYPE IF EXISTS "PacAnomalyKind";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261224100000_pac_anomalies_5f2a';
COMMIT;
