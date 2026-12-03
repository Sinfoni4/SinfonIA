-- Rollback of 20261214100000_pac_campaign_5a: drops the CAP campaigns (with their interventions,
-- surfaces and history) and the catalog of interventions, removes «Campagne PAC» from the functions
-- of the organizations and restores the old lists, and forgets the migration.
UPDATE "tenant" SET "enabled_features" = array_remove("enabled_features", 'pac_campaign'),
                    "miniapp_features" = array_remove("miniapp_features", 'pac_campaign');
ALTER TABLE "tenant" DROP CONSTRAINT "tenant_enabled_features_known";
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_enabled_features_known" CHECK (
  "enabled_features" <@ ARRAY['risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification', 'training_safety', 'trade_licenses', 'land', 'grants', 'business_startup', 'waste_records']::TEXT[]
);
ALTER TABLE "tenant" DROP CONSTRAINT "tenant_miniapp_features_known";
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_miniapp_features_known" CHECK (
  "miniapp_features" <@ ARRAY['risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification', 'training_safety', 'trade_licenses', 'land', 'grants', 'business_startup', 'waste_records']::TEXT[]
);
DROP TABLE IF EXISTS "pac_campaign_event";
DROP TABLE IF EXISTS "pac_campaign_surface";
DROP TABLE IF EXISTS "pac_campaign_intervention";
DROP TABLE IF EXISTS "pac_campaign";
DROP TABLE IF EXISTS "pac_intervention";
DROP FUNCTION IF EXISTS pac_campaign_event_deny_update();
DROP TYPE IF EXISTS "PacRequestStatus";
DROP TYPE IF EXISTS "PacCampaignState";
DROP TYPE IF EXISTS "PacInterventionType";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261214100000_pac_campaign_5a';
