-- CreateEnum
CREATE TYPE "FoodProductDecision" AS ENUM ('NONE_INVOLVED', 'DISCARDED', 'REWORKED', 'RELEASED_AFTER_CHECK', 'OTHER');

-- CreateEnum
CREATE TYPE "FoodNcState" AS ENUM ('OPEN', 'IN_PROGRESS', 'CLOSED');

-- CreateTable
CREATE TABLE "food_reading" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "point_id" UUID NOT NULL,
    "point_version" INTEGER NOT NULL,
    "measured_at" TIMESTAMP(3) NOT NULL,
    "value" DECIMAL(10,2),
    "min_value" DECIMAL(10,2),
    "max_value" DECIMAL(10,2),
    "unit" TEXT,
    "conform" BOOLEAN NOT NULL,
    "late" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "recorded_by" UUID,
    "actor_org_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMP(3),
    "voided_by" UUID,
    "void_reason" TEXT,

    CONSTRAINT "food_reading_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "food_non_conformity" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "point_id" UUID,
    "reading_id" UUID,
    "year" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "state" "FoodNcState" NOT NULL DEFAULT 'OPEN',
    "action_taken" TEXT,
    "product_decision" "FoodProductDecision",
    "product_notes" TEXT,
    "opened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "opened_by" UUID,
    "closed_at" TIMESTAMP(3),
    "closed_by" UUID,
    "actor_org_id" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "food_non_conformity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "food_nc_event" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "nc_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "state" "FoodNcState" NOT NULL,
    "note" TEXT,
    "user_id" UUID,
    "actor_org_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "food_nc_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "food_missed_reading" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "point_id" UUID NOT NULL,
    "period" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "food_missed_reading_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "food_reading_org_id_establishment_id_measured_at_idx" ON "food_reading"("org_id", "establishment_id", "measured_at");

-- CreateIndex
CREATE INDEX "food_reading_point_id_measured_at_idx" ON "food_reading"("point_id", "measured_at");

-- CreateIndex
CREATE UNIQUE INDEX "food_non_conformity_reading_id_key" ON "food_non_conformity"("reading_id");

-- CreateIndex
CREATE INDEX "food_non_conformity_org_id_state_idx" ON "food_non_conformity"("org_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "food_non_conformity_org_id_year_number_key" ON "food_non_conformity"("org_id", "year", "number");

-- CreateIndex
CREATE INDEX "food_nc_event_nc_id_created_at_idx" ON "food_nc_event"("nc_id", "created_at");

-- CreateIndex
CREATE INDEX "food_missed_reading_org_id_created_at_idx" ON "food_missed_reading"("org_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "food_missed_reading_point_id_period_key" ON "food_missed_reading"("point_id", "period");

-- AddForeignKey
ALTER TABLE "food_reading" ADD CONSTRAINT "food_reading_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_reading" ADD CONSTRAINT "food_reading_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "food_establishment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_reading" ADD CONSTRAINT "food_reading_point_id_fkey" FOREIGN KEY ("point_id") REFERENCES "food_control_point"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_non_conformity" ADD CONSTRAINT "food_non_conformity_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_non_conformity" ADD CONSTRAINT "food_non_conformity_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "food_establishment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_non_conformity" ADD CONSTRAINT "food_non_conformity_point_id_fkey" FOREIGN KEY ("point_id") REFERENCES "food_control_point"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_non_conformity" ADD CONSTRAINT "food_non_conformity_reading_id_fkey" FOREIGN KEY ("reading_id") REFERENCES "food_reading"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_nc_event" ADD CONSTRAINT "food_nc_event_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_nc_event" ADD CONSTRAINT "food_nc_event_nc_id_fkey" FOREIGN KEY ("nc_id") REFERENCES "food_non_conformity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_missed_reading" ADD CONSTRAINT "food_missed_reading_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_missed_reading" ADD CONSTRAINT "food_missed_reading_point_id_fkey" FOREIGN KEY ("point_id") REFERENCES "food_control_point"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Fase 7C-2: a reading never changes; it can only be voided once, with its reason. It goes away
-- only with its point, its plant or its company.
CREATE OR REPLACE FUNCTION food_reading_frozen()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM "food_control_point" p WHERE p.id = OLD.point_id)
       OR NOT EXISTS (SELECT 1 FROM "food_establishment" e WHERE e.id = OLD.establishment_id)
       OR NOT EXISTS (SELECT 1 FROM "tenant" t WHERE t.id = OLD.org_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'food_reading: a reading is never deleted, it is voided with a reason';
  END IF;
  IF OLD.voided_at IS NULL
     AND NEW.voided_at IS NOT NULL
     AND NEW.void_reason IS NOT NULL
     AND NEW.id IS NOT DISTINCT FROM OLD.id
     AND NEW.org_id IS NOT DISTINCT FROM OLD.org_id
     AND NEW.establishment_id IS NOT DISTINCT FROM OLD.establishment_id
     AND NEW.point_id IS NOT DISTINCT FROM OLD.point_id
     AND NEW.point_version IS NOT DISTINCT FROM OLD.point_version
     AND NEW.measured_at IS NOT DISTINCT FROM OLD.measured_at
     AND NEW.value IS NOT DISTINCT FROM OLD.value
     AND NEW.min_value IS NOT DISTINCT FROM OLD.min_value
     AND NEW.max_value IS NOT DISTINCT FROM OLD.max_value
     AND NEW.unit IS NOT DISTINCT FROM OLD.unit
     AND NEW.conform IS NOT DISTINCT FROM OLD.conform
     AND NEW.late IS NOT DISTINCT FROM OLD.late
     AND NEW.notes IS NOT DISTINCT FROM OLD.notes
     AND NEW.recorded_by IS NOT DISTINCT FROM OLD.recorded_by
     AND NEW.actor_org_id IS NOT DISTINCT FROM OLD.actor_org_id
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'food_reading: a reading never changes, it is only voided once with a reason';
END;
$$;

CREATE TRIGGER food_reading_immutable
  BEFORE UPDATE OR DELETE ON "food_reading"
  FOR EACH ROW
  EXECUTE PROCEDURE food_reading_frozen();

-- Fase 7C-2: the history of a non-conformity is never changed nor deleted (only with it or with
-- its company).
CREATE OR REPLACE FUNCTION food_nc_event_frozen()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND (NOT EXISTS (SELECT 1 FROM "food_non_conformity" n WHERE n.id = OLD.nc_id)
       OR NOT EXISTS (SELECT 1 FROM "tenant" t WHERE t.id = OLD.org_id)) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'food_nc_event: the history of a non-conformity never changes';
END;
$$;

CREATE TRIGGER food_nc_event_immutable
  BEFORE UPDATE OR DELETE ON "food_nc_event"
  FOR EACH ROW
  EXECUTE PROCEDURE food_nc_event_frozen();

-- Readings and non-conformities are never deleted; the history of a non-conformity keeps SELECT
-- and INSERT (as scripts/db/roles.ts does at its next run).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name, privilege_type FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND ((table_name IN ('food_reading', 'food_non_conformity') AND privilege_type = 'DELETE')
                OR (table_name = 'food_nc_event' AND privilege_type IN ('UPDATE', 'DELETE')))
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE %s ON public.%I FROM %I', r.privilege_type, r.table_name, r.grantee);
  END LOOP;
END $$;
