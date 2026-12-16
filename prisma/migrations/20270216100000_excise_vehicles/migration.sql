-- Fase ART-A1-2b (ART-32): the vehicles of a haulier, the periods they were the company's and the
-- start and end readings of each quarter, for the refund of the excise on commercial diesel.

-- CreateEnum
CREATE TYPE "ExciseVehicleKind" AS ENUM ('TRACTOR', 'TRUCK', 'SPECIAL_TRAILER', 'OTHER');

-- CreateEnum
CREATE TYPE "ExciseVehicleStatus" AS ENUM ('TO_CONFIRM', 'CONFIRMED');

-- CreateEnum
CREATE TYPE "ExciseEligibility" AS ENUM ('ELIGIBLE', 'EXCLUDED');

-- CreateEnum
CREATE TYPE "ExciseMeterUnit" AS ENUM ('KM', 'HOURS');

-- CreateTable
CREATE TABLE "excise_vehicle" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "plate" TEXT NOT NULL,
    "kind" "ExciseVehicleKind" NOT NULL,
    "euro_class" INTEGER,
    "max_mass_kg" INTEGER,
    "special" BOOLEAN NOT NULL DEFAULT false,
    "eligibility" "ExciseEligibility",
    "eligibility_reason" TEXT,
    "status" "ExciseVehicleStatus" NOT NULL DEFAULT 'TO_CONFIRM',
    "confirmed_by" UUID,
    "confirmed_at" TIMESTAMP(3),
    "notes" TEXT,
    "archived_at" TIMESTAMP(3),
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "excise_vehicle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "excise_vehicle_possession" (
    "id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "from_date" DATE NOT NULL,
    "to_date" DATE,
    "basis" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "excise_vehicle_possession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "excise_km_reading" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "quarter" TEXT NOT NULL,
    "start_reading" DECIMAL(12,1) NOT NULL,
    "end_reading" DECIMAL(12,1) NOT NULL,
    "unit" "ExciseMeterUnit" NOT NULL,
    "source" TEXT,
    "entered_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "excise_km_reading_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "excise_vehicle_org_id_idx" ON "excise_vehicle"("org_id");

-- CreateIndex
CREATE UNIQUE INDEX "excise_vehicle_org_id_plate_key" ON "excise_vehicle"("org_id", "plate");

-- CreateIndex
CREATE INDEX "excise_vehicle_possession_vehicle_id_idx" ON "excise_vehicle_possession"("vehicle_id");

-- CreateIndex
CREATE INDEX "excise_km_reading_org_id_quarter_idx" ON "excise_km_reading"("org_id", "quarter");

-- CreateIndex
CREATE UNIQUE INDEX "excise_km_reading_vehicle_id_quarter_key" ON "excise_km_reading"("vehicle_id", "quarter");

-- AddForeignKey
ALTER TABLE "excise_vehicle" ADD CONSTRAINT "excise_vehicle_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "excise_vehicle_possession" ADD CONSTRAINT "excise_vehicle_possession_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "excise_vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "excise_km_reading" ADD CONSTRAINT "excise_km_reading_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "excise_km_reading" ADD CONSTRAINT "excise_km_reading_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "excise_vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The new sector function «excise_refund» (Rimborso accise gasolio).
ALTER TABLE "tenant" DROP CONSTRAINT "tenant_enabled_features_known";
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_enabled_features_known" CHECK (
  "enabled_features" <@ ARRAY['risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification', 'training_safety', 'trade_licenses', 'land', 'pac_campaign', 'grants', 'business_startup', 'waste_records', 'food_safety', 'winery', 'excise_refund']::TEXT[]
);
ALTER TABLE "tenant" DROP CONSTRAINT "tenant_miniapp_features_known";
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_miniapp_features_known" CHECK (
  "miniapp_features" <@ ARRAY['risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification', 'training_safety', 'trade_licenses', 'land', 'pac_campaign', 'grants', 'business_startup', 'waste_records', 'food_safety', 'winery', 'excise_refund']::TEXT[]
);

-- A plate is stored normalized: upper case letters and digits only.
ALTER TABLE "excise_vehicle" ADD CONSTRAINT "excise_vehicle_plate_check"
  CHECK ("plate" ~ '^[A-Z0-9]{4,12}$');
ALTER TABLE "excise_vehicle" ADD CONSTRAINT "excise_vehicle_euro_class_check"
  CHECK ("euro_class" IS NULL OR "euro_class" BETWEEN 0 AND 7);
ALTER TABLE "excise_vehicle" ADD CONSTRAINT "excise_vehicle_max_mass_check"
  CHECK ("max_mass_kg" IS NULL OR "max_mass_kg" BETWEEN 500 AND 100000);
-- The office decides the eligibility only with its reason; a confirmed vehicle says who confirmed it.
ALTER TABLE "excise_vehicle" ADD CONSTRAINT "excise_vehicle_eligibility_reason_check"
  CHECK ("eligibility" IS NULL OR length(btrim(coalesce("eligibility_reason", ''))) >= 3);
ALTER TABLE "excise_vehicle" ADD CONSTRAINT "excise_vehicle_confirmed_check"
  CHECK ("status" <> 'CONFIRMED' OR ("confirmed_by" IS NOT NULL AND "confirmed_at" IS NOT NULL));

ALTER TABLE "excise_vehicle_possession" ADD CONSTRAINT "excise_vehicle_possession_dates_check"
  CHECK ("to_date" IS NULL OR "to_date" >= "from_date");

ALTER TABLE "excise_km_reading" ADD CONSTRAINT "excise_km_reading_quarter_check"
  CHECK ("quarter" ~ '^[0-9]{4}-Q[1-4]$');
ALTER TABLE "excise_km_reading" ADD CONSTRAINT "excise_km_reading_values_check"
  CHECK ("start_reading" >= 0 AND "end_reading" >= "start_reading");

-- Vehicles are archived, never deleted by the application (as scripts/db/roles.ts does at its
-- next run): the declarations point to them.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name, privilege_type FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name IN ('excise_vehicle')
              AND privilege_type = 'DELETE'
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE %s ON public.%I FROM %I', r.privilege_type, r.table_name, r.grantee);
  END LOOP;
END $$;
