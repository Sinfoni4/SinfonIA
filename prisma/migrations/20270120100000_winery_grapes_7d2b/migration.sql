-- CreateEnum
CREATE TYPE "WineUnit" AS ENUM ('L', 'KG');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "WineOperationKind" ADD VALUE 'GRAPES_IN';
ALTER TYPE "WineOperationKind" ADD VALUE 'VINIFICATION';
ALTER TYPE "WineOperationKind" ADD VALUE 'BOTTLING';

-- AlterTable
ALTER TABLE "wine_product" ADD COLUMN     "yield_threshold" DECIMAL(8,2);

-- AlterTable
ALTER TABLE "wine_operation" ADD COLUMN     "container_liters" DECIMAL(8,3),
ADD COLUMN     "containers" INTEGER,
ADD COLUMN     "field_plot_id" UUID,
ADD COLUMN     "food_lot_id" UUID,
ADD COLUMN     "grape_variety" TEXT,
ADD COLUMN     "lot_code" TEXT,
ADD COLUMN     "sugar_content" TEXT,
ADD COLUMN     "vineyard" TEXT;

-- AlterTable
ALTER TABLE "wine_movement" ADD COLUMN     "unit" "WineUnit" NOT NULL DEFAULT 'L';

-- CreateIndex
CREATE INDEX "wine_operation_field_plot_id_idx" ON "wine_operation"("field_plot_id");

-- CreateIndex
CREATE INDEX "wine_operation_food_lot_id_idx" ON "wine_operation"("food_lot_id");

-- AddForeignKey
ALTER TABLE "wine_operation" ADD CONSTRAINT "wine_operation_field_plot_id_fkey" FOREIGN KEY ("field_plot_id") REFERENCES "field_plot"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wine_operation" ADD CONSTRAINT "wine_operation_food_lot_id_fkey" FOREIGN KEY ("food_lot_id") REFERENCES "food_lot"("id") ON DELETE NO ACTION ON UPDATE CASCADE;


-- Containers and their liters are positive; the yield threshold too.
ALTER TABLE "wine_operation" ADD CONSTRAINT "wine_operation_containers_positive" CHECK ("containers" IS NULL OR "containers" > 0);
ALTER TABLE "wine_operation" ADD CONSTRAINT "wine_operation_container_liters_positive" CHECK ("container_liters" IS NULL OR "container_liters" > 0);
ALTER TABLE "wine_product" ADD CONSTRAINT "wine_product_yield_threshold_positive" CHECK ("yield_threshold" IS NULL OR "yield_threshold" > 0);

-- Fase 7D-2b: the new fields of an operation never change either (only the void, once).
CREATE OR REPLACE FUNCTION wine_operation_frozen()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM "tenant" t WHERE t.id = OLD.org_id)
       OR NOT EXISTS (SELECT 1 FROM "winery" w WHERE w.id = OLD.winery_id)
       OR (OLD.practice_vessel_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM "wine_vessel" v WHERE v.id = OLD.practice_vessel_id)) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'wine_operation: an operation is never deleted, it is voided with a reason';
  END IF;
  IF OLD.voided_at IS NULL
     AND NEW.voided_at IS NOT NULL
     AND NEW.void_reason IS NOT NULL
     AND NEW.id IS NOT DISTINCT FROM OLD.id
     AND NEW.org_id IS NOT DISTINCT FROM OLD.org_id
     AND NEW.winery_id IS NOT DISTINCT FROM OLD.winery_id
     AND NEW.year IS NOT DISTINCT FROM OLD.year
     AND NEW.number IS NOT DISTINCT FROM OLD.number
     AND NEW.kind IS NOT DISTINCT FROM OLD.kind
     AND NEW.occurred_on IS NOT DISTINCT FROM OLD.occurred_on
     AND NEW.counterparty_name IS NOT DISTINCT FROM OLD.counterparty_name
     AND NEW.counterparty_vat IS NOT DISTINCT FROM OLD.counterparty_vat
     AND NEW.document_type IS NOT DISTINCT FROM OLD.document_type
     AND NEW.document_number IS NOT DISTINCT FROM OLD.document_number
     AND NEW.document_id IS NOT DISTINCT FROM OLD.document_id
     AND NEW.practice_vessel_id IS NOT DISTINCT FROM OLD.practice_vessel_id
     AND NEW.practice_substance IS NOT DISTINCT FROM OLD.practice_substance
     AND NEW.practice_quantity IS NOT DISTINCT FROM OLD.practice_quantity
     AND NEW.reason IS NOT DISTINCT FROM OLD.reason
     AND NEW.field_plot_id IS NOT DISTINCT FROM OLD.field_plot_id
     AND NEW.vineyard IS NOT DISTINCT FROM OLD.vineyard
     AND NEW.grape_variety IS NOT DISTINCT FROM OLD.grape_variety
     AND NEW.sugar_content IS NOT DISTINCT FROM OLD.sugar_content
     AND NEW.containers IS NOT DISTINCT FROM OLD.containers
     AND NEW.container_liters IS NOT DISTINCT FROM OLD.container_liters
     AND NEW.lot_code IS NOT DISTINCT FROM OLD.lot_code
     AND NEW.food_lot_id IS NOT DISTINCT FROM OLD.food_lot_id
     AND NEW.notes IS NOT DISTINCT FROM OLD.notes
     AND NEW.warnings IS NOT DISTINCT FROM OLD.warnings
     AND NEW.recorded_by IS NOT DISTINCT FROM OLD.recorded_by
     AND NEW.actor_org_id IS NOT DISTINCT FROM OLD.actor_org_id
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'wine_operation: an operation never changes, it is voided once with a reason';
END;
$$;
