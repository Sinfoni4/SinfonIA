-- CreateEnum
CREATE TYPE "RuleDomain" AS ENUM ('PAC', 'WASTE');

-- CreateEnum
CREATE TYPE "WasteRegime" AS ENUM ('RENTRI_REGISTERED', 'NOT_REGISTERED', 'EXCLUDED', 'TO_VERIFY');

-- CreateEnum
CREATE TYPE "WastePhysicalState" AS ENUM ('POWDER', 'SOLID', 'SLUDGE', 'LIQUID');

-- CreateEnum
CREATE TYPE "WastePartnerKind" AS ENUM ('TRANSPORTER', 'PLANT', 'INTERMEDIARY', 'CIRCUIT', 'COLLECTION_CENTER');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "PacRuleScope" ADD VALUE 'WASTE_REGISTRATION';
ALTER TYPE "PacRuleScope" ADD VALUE 'WASTE_REGISTER';
ALTER TYPE "PacRuleScope" ADD VALUE 'WASTE_FIR';
ALTER TYPE "PacRuleScope" ADD VALUE 'WASTE_MUD';
ALTER TYPE "PacRuleScope" ADD VALUE 'WASTE_OTHER';

-- AlterTable
ALTER TABLE "pac_rule" ADD COLUMN     "domain" "RuleDomain" NOT NULL DEFAULT 'PAC';

-- AlterTable
ALTER TABLE "pac_rule_case" ADD COLUMN     "domain" "RuleDomain" NOT NULL DEFAULT 'PAC';

-- CreateTable
CREATE TABLE "waste_profile" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "answers" JSONB NOT NULL DEFAULT '{}',
    "rentri_number" TEXT,
    "rentri_registered_on" DATE,
    "rentri_cancelled_on" DATE,
    "managed_by" TEXT,
    "annual_fee" DECIMAL(10,2),
    "fee_paid_on" DATE,
    "registration_document_id" UUID,
    "notes" TEXT,
    "updated_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "waste_profile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waste_site" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "municipality" TEXT,
    "province" TEXT,
    "region" TEXT,
    "registered_office" BOOLEAN NOT NULL DEFAULT false,
    "storage" TEXT,
    "storage_criterion" TEXT,
    "employees" INTEGER,
    "regime" "WasteRegime",
    "regime_confirmed_at" TIMESTAMP(3),
    "notes" TEXT,
    "archived_at" TIMESTAMP(3),
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "waste_site_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waste_type" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "site_id" UUID,
    "description" TEXT NOT NULL,
    "origin" TEXT,
    "catalog_id" TEXT,
    "physical_state" "WastePhysicalState",
    "proposed_eer" TEXT,
    "eer_code" TEXT,
    "hazardous" BOOLEAN,
    "hazard_classes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "destination_op" TEXT,
    "analysis_document_id" UUID,
    "analysis_on" DATE,
    "confirmed_by" UUID,
    "confirmed_at" TIMESTAMP(3),
    "confirm_note" TEXT,
    "archived_at" TIMESTAMP(3),
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "waste_type_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waste_partner" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "kind" "WastePartnerKind" NOT NULL,
    "name" TEXT NOT NULL,
    "vat_number" TEXT,
    "address" TEXT,
    "albo_number" TEXT,
    "albo_categories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "albo_expires_on" DATE,
    "authorization_number" TEXT,
    "authorization_authority" TEXT,
    "authorization_expires_on" DATE,
    "operations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "accepted_eer" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "agreement_number" TEXT,
    "agreement_expires_on" DATE,
    "document_id" UUID,
    "notes" TEXT,
    "archived_at" TIMESTAMP(3),
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "waste_partner_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waste_screening" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "facts" JSONB NOT NULL,
    "results" JSONB NOT NULL,
    "suggested" "WasteRegime" NOT NULL,
    "suggested_reason" TEXT NOT NULL,
    "confirmed" "WasteRegime",
    "confirm_note" TEXT,
    "confirm_document_id" UUID,
    "confirmed_by" UUID,
    "confirmed_at" TIMESTAMP(3),
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "waste_screening_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "waste_profile_org_id_key" ON "waste_profile"("org_id");

-- CreateIndex
CREATE INDEX "waste_site_org_id_idx" ON "waste_site"("org_id");

-- CreateIndex
CREATE INDEX "waste_type_org_id_idx" ON "waste_type"("org_id");

-- CreateIndex
CREATE INDEX "waste_partner_org_id_kind_idx" ON "waste_partner"("org_id", "kind");

-- CreateIndex
CREATE INDEX "waste_screening_site_id_created_at_idx" ON "waste_screening"("site_id", "created_at");

-- CreateIndex
CREATE INDEX "waste_screening_org_id_idx" ON "waste_screening"("org_id");

-- AddForeignKey
ALTER TABLE "waste_profile" ADD CONSTRAINT "waste_profile_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_profile" ADD CONSTRAINT "waste_profile_registration_document_id_fkey" FOREIGN KEY ("registration_document_id") REFERENCES "company_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_site" ADD CONSTRAINT "waste_site_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_type" ADD CONSTRAINT "waste_type_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_type" ADD CONSTRAINT "waste_type_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "waste_site"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_type" ADD CONSTRAINT "waste_type_analysis_document_id_fkey" FOREIGN KEY ("analysis_document_id") REFERENCES "company_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_partner" ADD CONSTRAINT "waste_partner_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_partner" ADD CONSTRAINT "waste_partner_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "company_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_screening" ADD CONSTRAINT "waste_screening_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_screening" ADD CONSTRAINT "waste_screening_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "waste_site"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_screening" ADD CONSTRAINT "waste_screening_confirm_document_id_fkey" FOREIGN KEY ("confirm_document_id") REFERENCES "company_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Fase 7B-1: a screening is never changed; only its confirmation is written, once.
CREATE OR REPLACE FUNCTION waste_screening_confirm_once()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.confirmed IS NOT NULL
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.site_id IS DISTINCT FROM OLD.site_id
     OR NEW.facts IS DISTINCT FROM OLD.facts
     OR NEW.results IS DISTINCT FROM OLD.results
     OR NEW.suggested IS DISTINCT FROM OLD.suggested
     OR NEW.suggested_reason IS DISTINCT FROM OLD.suggested_reason
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'waste_screening: only the confirmation is written, once';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER waste_screening_immutable
  BEFORE UPDATE ON "waste_screening"
  FOR EACH ROW
  EXECUTE PROCEDURE waste_screening_confirm_once();

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name IN ('waste_screening')
              AND privilege_type = 'DELETE'
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE DELETE ON public.%I FROM %I', r.table_name, r.grantee);
  END LOOP;
END $$;
