-- CreateEnum
CREATE TYPE "WasteMovement" AS ENUM ('LOAD', 'UNLOAD');

-- CreateEnum
CREATE TYPE "WasteUnit" AS ENUM ('KG', 'L');

-- CreateEnum
CREATE TYPE "WasteFormState" AS ENUM ('OPEN', 'RETURNED', 'CANCELLED');

-- AlterEnum
ALTER TYPE "ComplianceCategory" ADD VALUE 'RIFIUTI';

-- AlterTable
ALTER TABLE "compliance_deadline" ADD COLUMN     "waste_form_id" UUID,
ADD COLUMN     "waste_obligation_id" UUID,
ADD COLUMN     "waste_partner_id" UUID,
ADD COLUMN     "waste_site_id" UUID;

-- CreateTable
CREATE TABLE "waste_register_entry" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "type_id" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "movement" "WasteMovement" NOT NULL,
    "operation_on" DATE NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "unit" "WasteUnit" NOT NULL,
    "eer_code" TEXT NOT NULL,
    "hazardous" BOOLEAN NOT NULL,
    "physical_state" "WastePhysicalState",
    "destination_op" TEXT,
    "form_id" UUID,
    "delivery_id" UUID,
    "notes" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMP(3),
    "voided_by" UUID,
    "void_reason" TEXT,

    CONSTRAINT "waste_register_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waste_form" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "type_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "transport_on" DATE NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "unit" "WasteUnit" NOT NULL,
    "estimated" BOOLEAN NOT NULL DEFAULT false,
    "eer_code" TEXT NOT NULL,
    "hazardous" BOOLEAN NOT NULL,
    "physical_state" "WastePhysicalState",
    "hazard_classes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "destination_op" TEXT NOT NULL,
    "transporter_id" UUID,
    "own_transport" BOOLEAN NOT NULL DEFAULT false,
    "plant_id" UUID NOT NULL,
    "intermediary_id" UUID,
    "vehicle_plate" TEXT,
    "warnings" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "state" "WasteFormState" NOT NULL DEFAULT 'OPEN',
    "return_due_on" DATE NOT NULL,
    "returned_on" DATE,
    "accepted_quantity" DECIMAL(12,3),
    "return_document_id" UUID,
    "document_id" UUID,
    "notes" TEXT,
    "cancel_reason" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "waste_form_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waste_delivery" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "type_id" UUID NOT NULL,
    "partner_id" UUID NOT NULL,
    "delivered_on" DATE NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "unit" "WasteUnit" NOT NULL,
    "receipt_number" TEXT,
    "document_id" UUID,
    "notes" TEXT,
    "cancelled_at" TIMESTAMP(3),
    "cancel_reason" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "waste_delivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waste_obligation" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "waste_obligation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "waste_register_entry_org_id_idx" ON "waste_register_entry"("org_id");

-- CreateIndex
CREATE INDEX "waste_register_entry_site_id_type_id_idx" ON "waste_register_entry"("site_id", "type_id");

-- CreateIndex
CREATE UNIQUE INDEX "waste_register_entry_site_id_year_number_key" ON "waste_register_entry"("site_id", "year", "number");

-- CreateIndex
CREATE INDEX "waste_form_site_id_idx" ON "waste_form"("site_id");

-- CreateIndex
CREATE UNIQUE INDEX "waste_form_org_id_number_key" ON "waste_form"("org_id", "number");

-- CreateIndex
CREATE INDEX "waste_delivery_site_id_idx" ON "waste_delivery"("site_id");

-- CreateIndex
CREATE INDEX "waste_delivery_org_id_idx" ON "waste_delivery"("org_id");

-- CreateIndex
CREATE UNIQUE INDEX "waste_obligation_org_id_rule_id_year_key" ON "waste_obligation"("org_id", "rule_id", "year");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_deadline_waste_form_id_key" ON "compliance_deadline"("waste_form_id");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_deadline_waste_partner_id_key" ON "compliance_deadline"("waste_partner_id");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_deadline_waste_site_id_key" ON "compliance_deadline"("waste_site_id");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_deadline_waste_obligation_id_key" ON "compliance_deadline"("waste_obligation_id");

-- AddForeignKey
ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_waste_form_id_fkey" FOREIGN KEY ("waste_form_id") REFERENCES "waste_form"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_waste_partner_id_fkey" FOREIGN KEY ("waste_partner_id") REFERENCES "waste_partner"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_waste_site_id_fkey" FOREIGN KEY ("waste_site_id") REFERENCES "waste_site"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_waste_obligation_id_fkey" FOREIGN KEY ("waste_obligation_id") REFERENCES "waste_obligation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_register_entry" ADD CONSTRAINT "waste_register_entry_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_register_entry" ADD CONSTRAINT "waste_register_entry_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "waste_site"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_register_entry" ADD CONSTRAINT "waste_register_entry_type_id_fkey" FOREIGN KEY ("type_id") REFERENCES "waste_type"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_register_entry" ADD CONSTRAINT "waste_register_entry_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "waste_form"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_register_entry" ADD CONSTRAINT "waste_register_entry_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "waste_delivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_form" ADD CONSTRAINT "waste_form_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_form" ADD CONSTRAINT "waste_form_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "waste_site"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_form" ADD CONSTRAINT "waste_form_type_id_fkey" FOREIGN KEY ("type_id") REFERENCES "waste_type"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_form" ADD CONSTRAINT "waste_form_transporter_id_fkey" FOREIGN KEY ("transporter_id") REFERENCES "waste_partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_form" ADD CONSTRAINT "waste_form_plant_id_fkey" FOREIGN KEY ("plant_id") REFERENCES "waste_partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_form" ADD CONSTRAINT "waste_form_intermediary_id_fkey" FOREIGN KEY ("intermediary_id") REFERENCES "waste_partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_form" ADD CONSTRAINT "waste_form_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "company_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_form" ADD CONSTRAINT "waste_form_return_document_id_fkey" FOREIGN KEY ("return_document_id") REFERENCES "company_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_delivery" ADD CONSTRAINT "waste_delivery_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_delivery" ADD CONSTRAINT "waste_delivery_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "waste_site"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_delivery" ADD CONSTRAINT "waste_delivery_type_id_fkey" FOREIGN KEY ("type_id") REFERENCES "waste_type"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_delivery" ADD CONSTRAINT "waste_delivery_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "waste_partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_delivery" ADD CONSTRAINT "waste_delivery_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "company_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_obligation" ADD CONSTRAINT "waste_obligation_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- Fase 7B-2: a line of the register is never changed; it is only voided, once, with a reason.
CREATE OR REPLACE FUNCTION waste_register_entry_void_once()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.voided_at IS NOT NULL
     OR NEW.voided_at IS NULL
     OR NEW.void_reason IS NULL
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.site_id IS DISTINCT FROM OLD.site_id
     OR NEW.type_id IS DISTINCT FROM OLD.type_id
     OR NEW.year IS DISTINCT FROM OLD.year
     OR NEW.number IS DISTINCT FROM OLD.number
     OR NEW.movement IS DISTINCT FROM OLD.movement
     OR NEW.operation_on IS DISTINCT FROM OLD.operation_on
     OR NEW.quantity IS DISTINCT FROM OLD.quantity
     OR NEW.unit IS DISTINCT FROM OLD.unit
     OR NEW.eer_code IS DISTINCT FROM OLD.eer_code
     OR NEW.hazardous IS DISTINCT FROM OLD.hazardous
     OR NEW.physical_state IS DISTINCT FROM OLD.physical_state
     OR NEW.destination_op IS DISTINCT FROM OLD.destination_op
     OR NEW.form_id IS DISTINCT FROM OLD.form_id
     OR NEW.delivery_id IS DISTINCT FROM OLD.delivery_id
     OR NEW.notes IS DISTINCT FROM OLD.notes
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'waste_register_entry: a line is only voided, once, with a reason';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER waste_register_entry_immutable
  BEFORE UPDATE ON "waste_register_entry"
  FOR EACH ROW
  EXECUTE PROCEDURE waste_register_entry_void_once();

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name IN ('waste_register_entry', 'waste_form', 'waste_delivery')
              AND privilege_type = 'DELETE'
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE DELETE ON public.%I FROM %I', r.table_name, r.grantee);
  END LOOP;
END $$;
