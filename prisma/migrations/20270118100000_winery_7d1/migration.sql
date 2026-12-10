-- CreateEnum
CREATE TYPE "WineVesselKind" AS ENUM ('TANK', 'BARREL', 'BARRIQUE', 'AUTOCLAVE', 'AMPHORA', 'OTHER');

-- CreateEnum
CREATE TYPE "WineProductCategory" AS ENUM ('GRAPES', 'MUST', 'WINE', 'WINE_PDO', 'WINE_PGI', 'OTHER');

-- CreateEnum
CREATE TYPE "WineColor" AS ENUM ('RED', 'WHITE', 'ROSE');

-- CreateTable
CREATE TABLE "winery" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "municipality" TEXT,
    "province" TEXT,
    "icqrf_code" TEXT,
    "sian_code" TEXT,
    "register_start_on" DATE,
    "notes" TEXT,
    "archived_at" TIMESTAMP(3),
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "winery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wine_vessel" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "winery_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "kind" "WineVesselKind" NOT NULL,
    "material" TEXT,
    "capacity_liters" DECIMAL(12,2) NOT NULL,
    "notes" TEXT,
    "retired_at" TIMESTAMP(3),
    "retired_reason" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wine_vessel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wine_product" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "category" "WineProductCategory" NOT NULL,
    "denomination" TEXT,
    "vintage" INTEGER,
    "varieties" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "color" "WineColor",
    "organic" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "archived_at" TIMESTAMP(3),
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wine_product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wine_opening_stock" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "winery_id" UUID NOT NULL,
    "vessel_id" UUID,
    "product_id" UUID NOT NULL,
    "liters" DECIMAL(12,2) NOT NULL,
    "on_date" DATE NOT NULL,
    "notes" TEXT,
    "recorded_by" UUID,
    "actor_org_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMP(3),
    "void_reason" TEXT,
    "voided_by" UUID,

    CONSTRAINT "wine_opening_stock_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "winery_org_id_idx" ON "winery"("org_id");

-- CreateIndex
CREATE INDEX "wine_vessel_org_id_idx" ON "wine_vessel"("org_id");

-- CreateIndex
CREATE UNIQUE INDEX "wine_vessel_winery_id_code_key" ON "wine_vessel"("winery_id", "code");

-- CreateIndex
CREATE INDEX "wine_product_org_id_idx" ON "wine_product"("org_id");

-- CreateIndex
CREATE INDEX "wine_opening_stock_org_id_idx" ON "wine_opening_stock"("org_id");

-- CreateIndex
CREATE INDEX "wine_opening_stock_winery_id_idx" ON "wine_opening_stock"("winery_id");

-- CreateIndex
CREATE INDEX "wine_opening_stock_vessel_id_idx" ON "wine_opening_stock"("vessel_id");

-- CreateIndex
CREATE INDEX "wine_opening_stock_product_id_idx" ON "wine_opening_stock"("product_id");

-- AddForeignKey
ALTER TABLE "winery" ADD CONSTRAINT "winery_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wine_vessel" ADD CONSTRAINT "wine_vessel_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wine_vessel" ADD CONSTRAINT "wine_vessel_winery_id_fkey" FOREIGN KEY ("winery_id") REFERENCES "winery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wine_product" ADD CONSTRAINT "wine_product_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wine_opening_stock" ADD CONSTRAINT "wine_opening_stock_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wine_opening_stock" ADD CONSTRAINT "wine_opening_stock_winery_id_fkey" FOREIGN KEY ("winery_id") REFERENCES "winery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wine_opening_stock" ADD CONSTRAINT "wine_opening_stock_vessel_id_fkey" FOREIGN KEY ("vessel_id") REFERENCES "wine_vessel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wine_opening_stock" ADD CONSTRAINT "wine_opening_stock_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "wine_product"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Fase 7D-1: the new sector function «winery» (Cantina e registri vitivinicoli).
ALTER TABLE "tenant" DROP CONSTRAINT "tenant_enabled_features_known";
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_enabled_features_known" CHECK (
  "enabled_features" <@ ARRAY['risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification', 'training_safety', 'trade_licenses', 'land', 'pac_campaign', 'grants', 'business_startup', 'waste_records', 'food_safety', 'winery']::TEXT[]
);
ALTER TABLE "tenant" DROP CONSTRAINT "tenant_miniapp_features_known";
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_miniapp_features_known" CHECK (
  "miniapp_features" <@ ARRAY['risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification', 'training_safety', 'trade_licenses', 'land', 'pac_campaign', 'grants', 'business_startup', 'waste_records', 'food_safety', 'winery']::TEXT[]
);

-- Quantities are positive; a retired vessel has its reason; a voided opening stock has its reason.
ALTER TABLE "wine_vessel" ADD CONSTRAINT "wine_vessel_capacity_positive" CHECK ("capacity_liters" > 0);
ALTER TABLE "wine_vessel" ADD CONSTRAINT "wine_vessel_retired_reason" CHECK ("retired_at" IS NULL OR "retired_reason" IS NOT NULL);
ALTER TABLE "wine_opening_stock" ADD CONSTRAINT "wine_opening_stock_liters_positive" CHECK ("liters" > 0);
ALTER TABLE "wine_opening_stock" ADD CONSTRAINT "wine_opening_stock_void_reason" CHECK ("voided_at" IS NULL OR "void_reason" IS NOT NULL);

-- One opening stock in force per vessel, and one per packaged product of a cellar.
CREATE UNIQUE INDEX "wine_opening_stock_vessel_live_key" ON "wine_opening_stock"("vessel_id")
  WHERE "voided_at" IS NULL AND "vessel_id" IS NOT NULL;
CREATE UNIQUE INDEX "wine_opening_stock_packaged_live_key" ON "wine_opening_stock"("winery_id", "product_id")
  WHERE "voided_at" IS NULL AND "vessel_id" IS NULL;

-- Fase 7D-1: an opening stock never changes and is never deleted; it is only voided once, with a
-- reason (it goes only with its cellar, vessel, product or company).
CREATE OR REPLACE FUNCTION wine_opening_stock_frozen()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM "tenant" t WHERE t.id = OLD.org_id)
       OR NOT EXISTS (SELECT 1 FROM "winery" w WHERE w.id = OLD.winery_id)
       OR NOT EXISTS (SELECT 1 FROM "wine_product" p WHERE p.id = OLD.product_id)
       OR (OLD.vessel_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM "wine_vessel" v WHERE v.id = OLD.vessel_id)) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'wine_opening_stock: an opening stock is never deleted, it is voided with a reason';
  END IF;
  IF OLD.voided_at IS NULL
     AND NEW.voided_at IS NOT NULL
     AND NEW.void_reason IS NOT NULL
     AND NEW.id IS NOT DISTINCT FROM OLD.id
     AND NEW.org_id IS NOT DISTINCT FROM OLD.org_id
     AND NEW.winery_id IS NOT DISTINCT FROM OLD.winery_id
     AND NEW.vessel_id IS NOT DISTINCT FROM OLD.vessel_id
     AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id
     AND NEW.liters IS NOT DISTINCT FROM OLD.liters
     AND NEW.on_date IS NOT DISTINCT FROM OLD.on_date
     AND NEW.notes IS NOT DISTINCT FROM OLD.notes
     AND NEW.recorded_by IS NOT DISTINCT FROM OLD.recorded_by
     AND NEW.actor_org_id IS NOT DISTINCT FROM OLD.actor_org_id
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'wine_opening_stock: an opening stock never changes, it is voided once with a reason';
END;
$$;

CREATE TRIGGER wine_opening_stock_immutable
  BEFORE UPDATE OR DELETE ON "wine_opening_stock"
  FOR EACH ROW
  EXECUTE PROCEDURE wine_opening_stock_frozen();

-- Cellars, vessels, products and opening stocks are never deleted by the application (as
-- scripts/db/roles.ts does at its next run).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name, privilege_type FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name IN ('winery', 'wine_vessel', 'wine_product', 'wine_opening_stock')
              AND privilege_type = 'DELETE'
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE %s ON public.%I FROM %I', r.privilege_type, r.table_name, r.grantee);
  END LOOP;
END $$;
