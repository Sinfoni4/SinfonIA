-- Rollback of 20270216100000_excise_vehicles: drops the vehicles of the excise refund with their
-- possession and km readings, then forgets the migration. Redeploy the previous release first and
-- take an encrypted backup.
BEGIN;
-- Fails while an organization still has the function on: turn it off from the console first.
ALTER TABLE "tenant" DROP CONSTRAINT "tenant_enabled_features_known";
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_enabled_features_known" CHECK (
  "enabled_features" <@ ARRAY['risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification', 'training_safety', 'trade_licenses', 'land', 'pac_campaign', 'grants', 'business_startup', 'waste_records', 'food_safety', 'winery']::TEXT[]
);
ALTER TABLE "tenant" DROP CONSTRAINT "tenant_miniapp_features_known";
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_miniapp_features_known" CHECK (
  "miniapp_features" <@ ARRAY['risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification', 'training_safety', 'trade_licenses', 'land', 'pac_campaign', 'grants', 'business_startup', 'waste_records', 'food_safety', 'winery']::TEXT[]
);
DROP TABLE IF EXISTS "excise_km_reading";
DROP TABLE IF EXISTS "excise_vehicle_possession";
DROP TABLE IF EXISTS "excise_vehicle";
DROP TYPE IF EXISTS "ExciseMeterUnit";
DROP TYPE IF EXISTS "ExciseEligibility";
DROP TYPE IF EXISTS "ExciseVehicleStatus";
DROP TYPE IF EXISTS "ExciseVehicleKind";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270216100000_excise_vehicles';
COMMIT;
