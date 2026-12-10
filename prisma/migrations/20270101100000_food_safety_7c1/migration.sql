-- CreateEnum
CREATE TYPE "FoodPlanState" AS ENUM ('DRAFT', 'APPROVED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "FoodPointKind" AS ENUM ('TEMPERATURE', 'CLEANING', 'PEST', 'RECEIPT', 'OTHER');

-- CreateEnum
CREATE TYPE "FoodPointFrequency" AS ENUM ('SHIFT', 'DAILY', 'WEEKLY', 'MONTHLY', 'BATCH');

-- AlterEnum
ALTER TYPE "ComplianceCategory" ADD VALUE 'HACCP';

-- AlterTable
ALTER TABLE "compliance_deadline" ADD COLUMN     "food_plan_id" UUID;

-- CreateTable
CREATE TABLE "food_establishment" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "municipality" TEXT,
    "province" TEXT,
    "registration_number" TEXT,
    "approval_number" TEXT,
    "activities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "notes" TEXT,
    "archived_at" TIMESTAMP(3),
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "food_establishment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "food_safety_plan" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "state" "FoodPlanState" NOT NULL DEFAULT 'DRAFT',
    "document_id" UUID,
    "responsible_name" TEXT,
    "responsible_role" TEXT,
    "approved_on" DATE,
    "review_due_on" DATE,
    "notes" TEXT,
    "recorded_by" UUID,
    "recorded_at" TIMESTAMP(3),
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "food_safety_plan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "food_control_point" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "code" TEXT,
    "name" TEXT NOT NULL,
    "kind" "FoodPointKind" NOT NULL,
    "ccp" BOOLEAN NOT NULL DEFAULT false,
    "hazard" TEXT,
    "min_value" DECIMAL(10,2),
    "max_value" DECIMAL(10,2),
    "unit" TEXT,
    "frequency" "FoodPointFrequency" NOT NULL,
    "corrective_action" TEXT,
    "assignee_id" UUID,
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archived_at" TIMESTAMP(3),
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "food_control_point_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "food_control_point_event" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "point_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "event_type" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "reason" TEXT,
    "user_id" UUID,
    "actor_org_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "food_control_point_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "food_establishment_org_id_idx" ON "food_establishment"("org_id");

-- CreateIndex
CREATE INDEX "food_safety_plan_org_id_idx" ON "food_safety_plan"("org_id");

-- CreateIndex
CREATE UNIQUE INDEX "food_safety_plan_establishment_id_version_key" ON "food_safety_plan"("establishment_id", "version");

-- CreateIndex
CREATE INDEX "food_control_point_org_id_establishment_id_idx" ON "food_control_point"("org_id", "establishment_id");

-- CreateIndex
CREATE INDEX "food_control_point_event_point_id_version_idx" ON "food_control_point_event"("point_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_deadline_food_plan_id_key" ON "compliance_deadline"("food_plan_id");

-- AddForeignKey
ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_food_plan_id_fkey" FOREIGN KEY ("food_plan_id") REFERENCES "food_safety_plan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_establishment" ADD CONSTRAINT "food_establishment_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_safety_plan" ADD CONSTRAINT "food_safety_plan_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_safety_plan" ADD CONSTRAINT "food_safety_plan_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "food_establishment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_safety_plan" ADD CONSTRAINT "food_safety_plan_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "company_document"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_control_point" ADD CONSTRAINT "food_control_point_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_control_point" ADD CONSTRAINT "food_control_point_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "food_establishment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_control_point" ADD CONSTRAINT "food_control_point_assignee_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_control_point_event" ADD CONSTRAINT "food_control_point_event_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_control_point_event" ADD CONSTRAINT "food_control_point_event_point_id_fkey" FOREIGN KEY ("point_id") REFERENCES "food_control_point"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- Fase 7C-1: the new function «HACCP e autocontrollo» can be turned on.
ALTER TABLE "tenant" DROP CONSTRAINT "tenant_enabled_features_known";
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_enabled_features_known" CHECK (
  "enabled_features" <@ ARRAY['risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification', 'training_safety', 'trade_licenses', 'land', 'pac_campaign', 'grants', 'business_startup', 'waste_records', 'food_safety']::TEXT[]
);
ALTER TABLE "tenant" DROP CONSTRAINT "tenant_miniapp_features_known";
ALTER TABLE "tenant" ADD CONSTRAINT "tenant_miniapp_features_known" CHECK (
  "miniapp_features" <@ ARRAY['risk_assessment', 'field_book', 'cap_file', 'farm_fuel', 'organic_certification', 'training_safety', 'trade_licenses', 'land', 'pac_campaign', 'grants', 'business_startup', 'waste_records', 'food_safety']::TEXT[]
);

-- Fase 7C-1: an approved plan never changes; it is only replaced by a newer version. A draft is
-- written and can be thrown away; the others go only with their plant or company (cascade).
CREATE OR REPLACE FUNCTION food_safety_plan_frozen()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.state <> 'DRAFT'
       AND EXISTS (SELECT 1 FROM "food_establishment" e WHERE e.id = OLD.establishment_id)
       AND EXISTS (SELECT 1 FROM "tenant" t WHERE t.id = OLD.org_id) THEN
      RAISE EXCEPTION 'food_safety_plan: an approved plan is never deleted';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.state = 'DRAFT' THEN
    RETURN NEW;
  END IF;
  IF OLD.state = 'APPROVED' AND NEW.state = 'SUPERSEDED'
     AND NEW.org_id IS NOT DISTINCT FROM OLD.org_id
     AND NEW.establishment_id IS NOT DISTINCT FROM OLD.establishment_id
     AND NEW.version IS NOT DISTINCT FROM OLD.version
     AND NEW.document_id IS NOT DISTINCT FROM OLD.document_id
     AND NEW.responsible_name IS NOT DISTINCT FROM OLD.responsible_name
     AND NEW.responsible_role IS NOT DISTINCT FROM OLD.responsible_role
     AND NEW.approved_on IS NOT DISTINCT FROM OLD.approved_on
     AND NEW.review_due_on IS NOT DISTINCT FROM OLD.review_due_on
     AND NEW.notes IS NOT DISTINCT FROM OLD.notes
     AND NEW.recorded_by IS NOT DISTINCT FROM OLD.recorded_by
     AND NEW.recorded_at IS NOT DISTINCT FROM OLD.recorded_at
     AND NEW.created_by IS NOT DISTINCT FROM OLD.created_by
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'food_safety_plan: an approved plan never changes, it is only replaced';
END;
$$;

CREATE TRIGGER food_safety_plan_immutable
  BEFORE UPDATE OR DELETE ON "food_safety_plan"
  FOR EACH ROW
  EXECUTE PROCEDURE food_safety_plan_frozen();

-- Fase 7C-1: the history of a control point is never changed nor deleted (only with its point
-- or its company).
CREATE OR REPLACE FUNCTION food_control_point_event_frozen()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND (NOT EXISTS (SELECT 1 FROM "food_control_point" p WHERE p.id = OLD.point_id)
       OR NOT EXISTS (SELECT 1 FROM "tenant" t WHERE t.id = OLD.org_id)) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'food_control_point_event: the history of a control point never changes';
END;
$$;

CREATE TRIGGER food_control_point_event_immutable
  BEFORE UPDATE OR DELETE ON "food_control_point_event"
  FOR EACH ROW
  EXECUTE PROCEDURE food_control_point_event_frozen();

-- Plants and control points are archived, never deleted; the history keeps SELECT and INSERT
-- (as scripts/db/roles.ts does at its next run).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name, privilege_type FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND ((table_name IN ('food_establishment', 'food_control_point') AND privilege_type = 'DELETE')
                OR (table_name = 'food_control_point_event' AND privilege_type IN ('UPDATE', 'DELETE')))
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE %s ON public.%I FROM %I', r.privilege_type, r.table_name, r.grantee);
  END LOOP;
END $$;
