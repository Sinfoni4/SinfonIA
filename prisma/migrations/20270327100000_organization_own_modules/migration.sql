-- SinfonIA Mobile M10b-2 (docs/mobile/PIANO_M10B.md): the administrator of an organization turns
-- its own functions on and off, among those the platform allows. The two lists only say who may
-- change what: what is on stays in enabled_features, miniapp_features and disabled_features.
ALTER TABLE "tenant"
  ADD COLUMN "available_features" TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN "locked_features" TEXT[] NOT NULL DEFAULT '{}';

-- At the start: a function of a sector on somewhere is available, a common one off is locked, so
-- nothing changes for anyone and nobody turns on what the platform had turned off.
UPDATE "tenant"
SET "available_features" = ARRAY(
      SELECT DISTINCT f FROM unnest("enabled_features" || "miniapp_features") AS f ORDER BY f
    ),
    "locked_features" = "disabled_features"
WHERE cardinality("enabled_features" || "miniapp_features" || "disabled_features") > 0;

-- Only known names, like the other lists.
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_available_features_known" CHECK (
  "available_features" <@ ARRAY['risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification', 'training_safety', 'trade_licenses', 'land', 'pac_campaign', 'grants', 'business_startup', 'waste_records', 'food_safety', 'winery', 'excise_refund']::TEXT[]
);
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_locked_features_known" CHECK (
  "locked_features" <@ ARRAY['ai_chat', 'documents', 'deadlines', 'assistance', 'exports', 'delegations', 'network_stats']::TEXT[]
);
