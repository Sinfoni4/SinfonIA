-- CreateEnum
CREATE TYPE "FoodLotState" AS ENUM ('ACTIVE', 'BLOCKED', 'CLOSED');

-- CreateEnum
CREATE TYPE "FoodLotUnit" AS ENUM ('KG', 'L', 'PIECES', 'PACKS');

-- CreateEnum
CREATE TYPE "FoodLotDateKind" AS ENUM ('EXPIRY', 'TMC');

-- CreateEnum
CREATE TYPE "FoodLotInputKind" AS ENUM ('SUPPLIER', 'LOT');

-- CreateEnum
CREATE TYPE "FoodLotOutputKind" AS ENUM ('CUSTOMER', 'DIRECT_SALE');

-- AlterTable
ALTER TABLE "food_reading" ADD COLUMN     "lot_id" UUID;

-- AlterTable
ALTER TABLE "food_non_conformity" ADD COLUMN     "lot_id" UUID;

-- CreateTable
CREATE TABLE "food_lot" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "produced_on" DATE NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "unit" "FoodLotUnit" NOT NULL,
    "best_before" DATE,
    "best_before_kind" "FoodLotDateKind",
    "state" "FoodLotState" NOT NULL DEFAULT 'ACTIVE',
    "notes" TEXT,
    "created_by" UUID,
    "actor_org_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "food_lot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "food_lot_event" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "state" "FoodLotState" NOT NULL,
    "snapshot" JSONB NOT NULL,
    "reason" TEXT,
    "user_id" UUID,
    "actor_org_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "food_lot_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "food_lot_input" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "kind" "FoodLotInputKind" NOT NULL,
    "supplier_name" TEXT,
    "supplier_vat" TEXT,
    "supplier_lot" TEXT,
    "source_lot_id" UUID,
    "received_on" DATE NOT NULL,
    "quantity" DECIMAL(12,3),
    "unit" "FoodLotUnit",
    "document_id" UUID,
    "notes" TEXT,
    "created_by" UUID,
    "actor_org_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMP(3),
    "voided_by" UUID,
    "void_reason" TEXT,

    CONSTRAINT "food_lot_input_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "food_lot_output" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "kind" "FoodLotOutputKind" NOT NULL,
    "customer_name" TEXT,
    "customer_vat" TEXT,
    "shipped_on" DATE NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "document_id" UUID,
    "notes" TEXT,
    "created_by" UUID,
    "actor_org_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMP(3),
    "voided_by" UUID,
    "void_reason" TEXT,

    CONSTRAINT "food_lot_output_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "food_lot_org_id_establishment_id_produced_on_idx" ON "food_lot"("org_id", "establishment_id", "produced_on");

-- CreateIndex
CREATE UNIQUE INDEX "food_lot_org_id_code_key" ON "food_lot"("org_id", "code");

-- CreateIndex
CREATE INDEX "food_lot_event_lot_id_created_at_idx" ON "food_lot_event"("lot_id", "created_at");

-- CreateIndex
CREATE INDEX "food_lot_input_lot_id_idx" ON "food_lot_input"("lot_id");

-- CreateIndex
CREATE INDEX "food_lot_input_org_id_supplier_lot_idx" ON "food_lot_input"("org_id", "supplier_lot");

-- CreateIndex
CREATE INDEX "food_lot_input_source_lot_id_idx" ON "food_lot_input"("source_lot_id");

-- CreateIndex
CREATE INDEX "food_lot_output_lot_id_idx" ON "food_lot_output"("lot_id");

-- CreateIndex
CREATE INDEX "food_lot_output_org_id_customer_vat_idx" ON "food_lot_output"("org_id", "customer_vat");

-- AddForeignKey
ALTER TABLE "food_reading" ADD CONSTRAINT "food_reading_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "food_lot"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_non_conformity" ADD CONSTRAINT "food_non_conformity_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "food_lot"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_lot" ADD CONSTRAINT "food_lot_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_lot" ADD CONSTRAINT "food_lot_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "food_establishment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_lot_event" ADD CONSTRAINT "food_lot_event_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_lot_event" ADD CONSTRAINT "food_lot_event_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "food_lot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_lot_input" ADD CONSTRAINT "food_lot_input_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_lot_input" ADD CONSTRAINT "food_lot_input_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "food_lot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_lot_input" ADD CONSTRAINT "food_lot_input_source_lot_id_fkey" FOREIGN KEY ("source_lot_id") REFERENCES "food_lot"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_lot_input" ADD CONSTRAINT "food_lot_input_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "company_document"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_lot_output" ADD CONSTRAINT "food_lot_output_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_lot_output" ADD CONSTRAINT "food_lot_output_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "food_lot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_lot_output" ADD CONSTRAINT "food_lot_output_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "company_document"("id") ON DELETE NO ACTION ON UPDATE CASCADE;


-- Fase 7C-3a: what a row must say.
ALTER TABLE "food_lot" ADD CONSTRAINT "food_lot_quantity_positive" CHECK ("quantity" > 0);
ALTER TABLE "food_lot" ADD CONSTRAINT "food_lot_best_before_kind" CHECK (("best_before" IS NULL) = ("best_before_kind" IS NULL));
ALTER TABLE "food_lot_input" ADD CONSTRAINT "food_lot_input_source" CHECK (
  ("kind" = 'SUPPLIER' AND "supplier_name" IS NOT NULL AND "source_lot_id" IS NULL)
  OR ("kind" = 'LOT' AND "source_lot_id" IS NOT NULL AND "source_lot_id" <> "lot_id")
);
ALTER TABLE "food_lot_input" ADD CONSTRAINT "food_lot_input_quantity_positive" CHECK ("quantity" IS NULL OR "quantity" > 0);
ALTER TABLE "food_lot_output" ADD CONSTRAINT "food_lot_output_customer" CHECK (
  ("kind" = 'CUSTOMER' AND "customer_name" IS NOT NULL) OR ("kind" = 'DIRECT_SALE')
);
ALTER TABLE "food_lot_output" ADD CONSTRAINT "food_lot_output_quantity_positive" CHECK ("quantity" > 0);

-- Fase 7C-2, extended by 7C-3a: a reading never changes, lot included; it can only be voided once,
-- with its reason. It goes away only with its point, its plant or its company.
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
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
     AND NEW.lot_id IS NOT DISTINCT FROM OLD.lot_id THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'food_reading: a reading never changes, it is only voided once with a reason';
END;
$$;

-- Fase 7C-3a: a lot is never deleted, only closed (it goes away with its plant or its company).
CREATE OR REPLACE FUNCTION food_lot_kept()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "food_establishment" e WHERE e.id = OLD.establishment_id)
     OR NOT EXISTS (SELECT 1 FROM "tenant" t WHERE t.id = OLD.org_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'food_lot: a lot is never deleted, it is closed';
END;
$$;

CREATE TRIGGER food_lot_never_deleted
  BEFORE DELETE ON "food_lot"
  FOR EACH ROW
  EXECUTE PROCEDURE food_lot_kept();

-- Fase 7C-3a: the history of a lot never changes.
CREATE OR REPLACE FUNCTION food_lot_event_frozen()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND (NOT EXISTS (SELECT 1 FROM "food_lot" l WHERE l.id = OLD.lot_id)
       OR NOT EXISTS (SELECT 1 FROM "tenant" t WHERE t.id = OLD.org_id)) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'food_lot_event: the history of a lot never changes';
END;
$$;

CREATE TRIGGER food_lot_event_immutable
  BEFORE UPDATE OR DELETE ON "food_lot_event"
  FOR EACH ROW
  EXECUTE PROCEDURE food_lot_event_frozen();

-- Fase 7C-3a: what went into a lot and where it went never change; a row is only voided once, with
-- its reason (the columns of the row, compared as a whole without the void ones).
CREATE OR REPLACE FUNCTION food_lot_movement_frozen()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM "food_lot" l WHERE l.id = OLD.lot_id)
       OR NOT EXISTS (SELECT 1 FROM "tenant" t WHERE t.id = OLD.org_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION '%: a movement of a lot is never deleted, it is voided with a reason', TG_TABLE_NAME;
  END IF;
  IF OLD.voided_at IS NULL
     AND NEW.voided_at IS NOT NULL
     AND NEW.void_reason IS NOT NULL
     AND (to_jsonb(NEW) - 'voided_at' - 'voided_by' - 'void_reason')
         = (to_jsonb(OLD) - 'voided_at' - 'voided_by' - 'void_reason') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '%: a movement of a lot never changes, it is only voided once with a reason', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER food_lot_input_immutable
  BEFORE UPDATE OR DELETE ON "food_lot_input"
  FOR EACH ROW
  EXECUTE PROCEDURE food_lot_movement_frozen();

CREATE TRIGGER food_lot_output_immutable
  BEFORE UPDATE OR DELETE ON "food_lot_output"
  FOR EACH ROW
  EXECUTE PROCEDURE food_lot_movement_frozen();

-- Lots and their movements are never deleted; the history of a lot keeps SELECT and INSERT (as
-- scripts/db/roles.ts does at its next run).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name, privilege_type FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND ((table_name IN ('food_lot', 'food_lot_input', 'food_lot_output') AND privilege_type = 'DELETE')
                OR (table_name = 'food_lot_event' AND privilege_type IN ('UPDATE', 'DELETE')))
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE %s ON public.%I FROM %I', r.privilege_type, r.table_name, r.grantee);
  END LOOP;
END $$;
