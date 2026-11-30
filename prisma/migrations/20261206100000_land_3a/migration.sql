-- Fase 3A: cadastral parcels, agronomic plots and the links between them over time. Additions
-- only; areas in whole square metres.

-- CreateTable
CREATE TABLE "land_parcel" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "municipality" TEXT NOT NULL,
    "municipality_code" TEXT,
    "sheet" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "sub" TEXT,
    "cadastral_area" INTEGER,
    "notes" TEXT,
    "created_by" UUID,
    "archived_at" TIMESTAMP(3),
    "archived_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "land_parcel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "field_plot" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "notes" TEXT,
    "created_by" UUID,
    "archived_at" TIMESTAMP(3),
    "archived_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "field_plot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plot_parcel_link" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "plot_id" UUID NOT NULL,
    "parcel_id" UUID NOT NULL,
    "area" INTEGER NOT NULL,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "created_by" UUID,
    "closed_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plot_parcel_link_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "land_parcel_org_id_archived_at_idx" ON "land_parcel"("org_id", "archived_at");

-- CreateIndex
CREATE INDEX "land_parcel_org_id_municipality_sheet_number_idx" ON "land_parcel"("org_id", "municipality", "sheet", "number");

-- CreateIndex
CREATE INDEX "field_plot_org_id_archived_at_idx" ON "field_plot"("org_id", "archived_at");

-- CreateIndex
CREATE INDEX "plot_parcel_link_org_id_valid_to_idx" ON "plot_parcel_link"("org_id", "valid_to");

-- CreateIndex
CREATE INDEX "plot_parcel_link_plot_id_idx" ON "plot_parcel_link"("plot_id");

-- CreateIndex
CREATE INDEX "plot_parcel_link_parcel_id_idx" ON "plot_parcel_link"("parcel_id");

-- AddForeignKey
ALTER TABLE "land_parcel" ADD CONSTRAINT "land_parcel_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_plot" ADD CONSTRAINT "field_plot_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plot_parcel_link" ADD CONSTRAINT "plot_parcel_link_plot_id_fkey" FOREIGN KEY ("plot_id") REFERENCES "field_plot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plot_parcel_link" ADD CONSTRAINT "plot_parcel_link_parcel_id_fkey" FOREIGN KEY ("parcel_id") REFERENCES "land_parcel"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- «Terreni» (land) is a function of the agricultural sector: allowed in the lists of functions.
ALTER TABLE "tenant" DROP CONSTRAINT "tenant_enabled_features_known";
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_enabled_features_known" CHECK (
  "enabled_features" <@ ARRAY['risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification', 'training_safety', 'trade_licenses', 'land', 'grants', 'business_startup', 'waste_records']::TEXT[]
);
ALTER TABLE "tenant" DROP CONSTRAINT "tenant_miniapp_features_known";
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_miniapp_features_known" CHECK (
  "miniapp_features" <@ ARRAY['risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification', 'training_safety', 'trade_licenses', 'land', 'grants', 'business_startup', 'waste_records']::TEXT[]
);
