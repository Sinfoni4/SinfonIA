-- Rollback of 20261206100000_land_3a: removes parcels, plots and their links (all lost) and
-- «Terreni» from the functions turned on.
-- Redeploy the previous release first and take an encrypted backup.
UPDATE "tenant" SET "enabled_features" = array_remove("enabled_features", 'land'),
  "miniapp_features" = array_remove("miniapp_features", 'land');
ALTER TABLE "tenant" DROP CONSTRAINT IF EXISTS "tenant_enabled_features_known";
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_enabled_features_known" CHECK (
  "enabled_features" <@ ARRAY['risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification', 'training_safety', 'trade_licenses', 'grants', 'business_startup', 'waste_records']::TEXT[]
);
ALTER TABLE "tenant" DROP CONSTRAINT IF EXISTS "tenant_miniapp_features_known";
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_miniapp_features_known" CHECK (
  "miniapp_features" <@ ARRAY['risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification', 'training_safety', 'trade_licenses', 'grants', 'business_startup', 'waste_records']::TEXT[]
);
DROP TABLE IF EXISTS "plot_parcel_link";
DROP TABLE IF EXISTS "field_plot";
DROP TABLE IF EXISTS "land_parcel";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261206100000_land_3a';
