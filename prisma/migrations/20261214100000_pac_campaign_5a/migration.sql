-- Fase 5A (PAC-02): the CAP campaign of a company for a year: paying agency, interventions (from a
-- catalog of data, verified only by the platform), surfaces from the plots, states with their
-- history (never changed) and the proof of the delivery. Only additions: new types and tables, and
-- «Campagne PAC» (pac_campaign) allowed among the functions of an organization.
-- Rollback: prisma/rollback/20261214100000_pac_campaign_5a.down.sql

-- CreateEnum
CREATE TYPE "PacInterventionType" AS ENUM ('DIRECT_PAYMENT', 'ECOSCHEME', 'RURAL_DEVELOPMENT', 'OTHER');

-- CreateEnum
CREATE TYPE "PacCampaignState" AS ENUM ('DRAFT', 'COLLECTING', 'CHECKING', 'READY', 'DELIVERED', 'TO_INTEGRATE', 'CLOSED');

-- CreateEnum
CREATE TYPE "PacRequestStatus" AS ENUM ('REQUESTED', 'EVALUATING', 'EXCLUDED');

-- CreateTable
CREATE TABLE "pac_intervention" (
    "id" UUID NOT NULL,
    "org_id" UUID,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "PacInterventionType" NOT NULL,
    "from_year" INTEGER,
    "to_year" INTEGER,
    "source_url" TEXT,
    "notes" TEXT,
    "verification" "ProductVerification" NOT NULL DEFAULT 'UNVERIFIED',
    "verified_at" TIMESTAMP(3),
    "verified_by" UUID,
    "created_by" UUID,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pac_intervention_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pac_campaign" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "paying_agency" TEXT,
    "state" "PacCampaignState" NOT NULL DEFAULT 'DRAFT',
    "notes" TEXT,
    "delivery_document_id" UUID,
    "delivered_at" TIMESTAMP(3),
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pac_campaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pac_campaign_intervention" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "intervention_id" UUID,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "PacRequestStatus" NOT NULL DEFAULT 'EVALUATING',
    "notes" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pac_campaign_intervention_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pac_campaign_surface" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "campaign_intervention_id" UUID NOT NULL,
    "plot_id" UUID NOT NULL,
    "plot_name" TEXT NOT NULL,
    "crop" TEXT,
    "area" INTEGER NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pac_campaign_surface_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pac_campaign_event" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "from_state" "PacCampaignState",
    "to_state" "PacCampaignState" NOT NULL,
    "reason" TEXT,
    "document_id" UUID,
    "changed_by" UUID,
    "by_delegation" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pac_campaign_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pac_intervention_org_id_archived_at_idx" ON "pac_intervention"("org_id", "archived_at");

-- CreateIndex
CREATE INDEX "pac_intervention_code_idx" ON "pac_intervention"("code");

-- CreateIndex
CREATE UNIQUE INDEX "pac_campaign_org_id_year_key" ON "pac_campaign"("org_id", "year");

-- CreateIndex
CREATE INDEX "pac_campaign_intervention_campaign_id_idx" ON "pac_campaign_intervention"("campaign_id");

-- CreateIndex
CREATE INDEX "pac_campaign_intervention_intervention_id_idx" ON "pac_campaign_intervention"("intervention_id");

-- CreateIndex
CREATE INDEX "pac_campaign_surface_campaign_intervention_id_idx" ON "pac_campaign_surface"("campaign_intervention_id");

-- CreateIndex
CREATE INDEX "pac_campaign_surface_plot_id_idx" ON "pac_campaign_surface"("plot_id");

-- CreateIndex
CREATE INDEX "pac_campaign_event_campaign_id_created_at_idx" ON "pac_campaign_event"("campaign_id", "created_at");

-- AddForeignKey
ALTER TABLE "pac_intervention" ADD CONSTRAINT "pac_intervention_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_campaign" ADD CONSTRAINT "pac_campaign_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_campaign" ADD CONSTRAINT "pac_campaign_delivery_document_id_fkey" FOREIGN KEY ("delivery_document_id") REFERENCES "company_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_campaign_intervention" ADD CONSTRAINT "pac_campaign_intervention_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "pac_campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_campaign_intervention" ADD CONSTRAINT "pac_campaign_intervention_intervention_id_fkey" FOREIGN KEY ("intervention_id") REFERENCES "pac_intervention"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_campaign_surface" ADD CONSTRAINT "pac_campaign_surface_campaign_intervention_id_fkey" FOREIGN KEY ("campaign_intervention_id") REFERENCES "pac_campaign_intervention"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_campaign_surface" ADD CONSTRAINT "pac_campaign_surface_plot_id_fkey" FOREIGN KEY ("plot_id") REFERENCES "field_plot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_campaign_event" ADD CONSTRAINT "pac_campaign_event_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "pac_campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Values that cannot be right are refused by the database too.
ALTER TABLE "pac_campaign" ADD CONSTRAINT "pac_campaign_year_range" CHECK ("year" BETWEEN 2000 AND 2100);
ALTER TABLE "pac_campaign_surface" ADD CONSTRAINT "pac_campaign_surface_area_positive" CHECK ("area" > 0);
ALTER TABLE "pac_intervention" ADD CONSTRAINT "pac_intervention_years_ordered" CHECK ("from_year" IS NULL OR "to_year" IS NULL OR "from_year" <= "to_year");
-- A company never verifies its own interventions: only those of the platform (org_id null) are.
ALTER TABLE "pac_intervention" ADD CONSTRAINT "pac_intervention_company_unverified" CHECK ("org_id" IS NULL OR "verification" = 'UNVERIFIED');

-- «Campagne PAC» is a function of the agricultural sector: allowed in the lists of functions.
ALTER TABLE "tenant" DROP CONSTRAINT "tenant_enabled_features_known";
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_enabled_features_known" CHECK (
  "enabled_features" <@ ARRAY['risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification', 'training_safety', 'trade_licenses', 'land', 'pac_campaign', 'grants', 'business_startup', 'waste_records']::TEXT[]
);
ALTER TABLE "tenant" DROP CONSTRAINT "tenant_miniapp_features_known";
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_miniapp_features_known" CHECK (
  "miniapp_features" <@ ARRAY['risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification', 'training_safety', 'trade_licenses', 'land', 'pac_campaign', 'grants', 'business_startup', 'waste_records']::TEXT[]
);

-- A change of state is never changed: by the trigger for everyone, and the application role keeps
-- only SELECT and INSERT on it (as scripts/db/roles.ts does at its next run).
CREATE OR REPLACE FUNCTION pac_campaign_event_deny_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%: updates are not allowed (history of a CAP campaign)', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER pac_campaign_event_immutable
  BEFORE UPDATE ON "pac_campaign_event"
  FOR EACH ROW
  EXECUTE PROCEDURE pac_campaign_event_deny_update();

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name = 'pac_campaign_event'
              AND privilege_type IN ('UPDATE', 'DELETE')
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE UPDATE, DELETE ON public.%I FROM %I', r.table_name, r.grantee);
  END LOOP;
END $$;
