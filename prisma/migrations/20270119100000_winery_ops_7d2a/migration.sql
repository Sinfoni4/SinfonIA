-- CreateEnum
CREATE TYPE "WineOperationKind" AS ENUM ('PURCHASE_IN', 'TRANSFER', 'BLEND', 'PRACTICE', 'EXIT', 'LOSS');

-- CreateEnum
CREATE TYPE "WineDocumentType" AS ENUM ('MVV_E', 'DDT', 'INVOICE', 'DIRECT_SALE', 'OTHER');

-- CreateEnum
CREATE TYPE "WineMovementDirection" AS ENUM ('IN', 'OUT');

-- CreateTable
CREATE TABLE "wine_operation" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "winery_id" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "kind" "WineOperationKind" NOT NULL,
    "occurred_on" DATE NOT NULL,
    "counterparty_name" TEXT,
    "counterparty_vat" TEXT,
    "document_type" "WineDocumentType",
    "document_number" TEXT,
    "document_id" UUID,
    "practice_vessel_id" UUID,
    "practice_substance" TEXT,
    "practice_quantity" TEXT,
    "reason" TEXT,
    "notes" TEXT,
    "warnings" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "recorded_by" UUID,
    "actor_org_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMP(3),
    "void_reason" TEXT,
    "voided_by" UUID,

    CONSTRAINT "wine_operation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wine_movement" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "operation_id" UUID NOT NULL,
    "vessel_id" UUID,
    "product_id" UUID NOT NULL,
    "direction" "WineMovementDirection" NOT NULL,
    "liters" DECIMAL(12,2) NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "wine_movement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "wine_operation_org_id_idx" ON "wine_operation"("org_id");

-- CreateIndex
CREATE INDEX "wine_operation_winery_id_occurred_on_idx" ON "wine_operation"("winery_id", "occurred_on");

-- CreateIndex
CREATE INDEX "wine_operation_document_id_idx" ON "wine_operation"("document_id");

-- CreateIndex
CREATE UNIQUE INDEX "wine_operation_winery_id_year_number_key" ON "wine_operation"("winery_id", "year", "number");

-- CreateIndex
CREATE INDEX "wine_movement_org_id_idx" ON "wine_movement"("org_id");

-- CreateIndex
CREATE INDEX "wine_movement_operation_id_idx" ON "wine_movement"("operation_id");

-- CreateIndex
CREATE INDEX "wine_movement_vessel_id_idx" ON "wine_movement"("vessel_id");

-- CreateIndex
CREATE INDEX "wine_movement_product_id_idx" ON "wine_movement"("product_id");

-- AddForeignKey
ALTER TABLE "wine_operation" ADD CONSTRAINT "wine_operation_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wine_operation" ADD CONSTRAINT "wine_operation_winery_id_fkey" FOREIGN KEY ("winery_id") REFERENCES "winery"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wine_operation" ADD CONSTRAINT "wine_operation_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "company_document"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wine_operation" ADD CONSTRAINT "wine_operation_practice_vessel_id_fkey" FOREIGN KEY ("practice_vessel_id") REFERENCES "wine_vessel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wine_movement" ADD CONSTRAINT "wine_movement_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wine_movement" ADD CONSTRAINT "wine_movement_operation_id_fkey" FOREIGN KEY ("operation_id") REFERENCES "wine_operation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wine_movement" ADD CONSTRAINT "wine_movement_vessel_id_fkey" FOREIGN KEY ("vessel_id") REFERENCES "wine_vessel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wine_movement" ADD CONSTRAINT "wine_movement_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "wine_product"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Quantities are positive; a voided operation has its reason.
ALTER TABLE "wine_movement" ADD CONSTRAINT "wine_movement_liters_positive" CHECK ("liters" > 0);
ALTER TABLE "wine_operation" ADD CONSTRAINT "wine_operation_void_reason" CHECK ("voided_at" IS NULL OR "void_reason" IS NOT NULL);
ALTER TABLE "wine_operation" ADD CONSTRAINT "wine_operation_number_positive" CHECK ("number" > 0);

-- Fase 7D-2a: an operation of the cellar never changes and is never deleted; it is only voided
-- once, with a reason (it goes only with its cellar or company).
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

CREATE TRIGGER wine_operation_immutable
  BEFORE UPDATE OR DELETE ON "wine_operation"
  FOR EACH ROW
  EXECUTE PROCEDURE wine_operation_frozen();

-- The movements of an operation never change and go only with it (or with its vessel, product or
-- company).
CREATE OR REPLACE FUNCTION wine_movement_frozen()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND (NOT EXISTS (SELECT 1 FROM "wine_operation" o WHERE o.id = OLD.operation_id)
       OR NOT EXISTS (SELECT 1 FROM "tenant" t WHERE t.id = OLD.org_id)
       OR NOT EXISTS (SELECT 1 FROM "wine_product" p WHERE p.id = OLD.product_id)
       OR (OLD.vessel_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM "wine_vessel" v WHERE v.id = OLD.vessel_id))) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'wine_movement: a movement of an operation never changes';
END;
$$;

CREATE TRIGGER wine_movement_immutable
  BEFORE UPDATE OR DELETE ON "wine_movement"
  FOR EACH ROW
  EXECUTE PROCEDURE wine_movement_frozen();

-- Operations are never deleted; movements are only added (as scripts/db/roles.ts does at its next
-- run).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name, privilege_type FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND ((table_name = 'wine_operation' AND privilege_type = 'DELETE')
                OR (table_name = 'wine_movement' AND privilege_type IN ('UPDATE', 'DELETE')))
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE %s ON public.%I FROM %I', r.privilege_type, r.table_name, r.grantee);
  END LOOP;
END $$;
