-- Fase 4A-2: equipment (with the deadline of its functional check) and operators (with their licence).

-- CreateEnum
CREATE TYPE "EquipmentKind" AS ENUM ('IRRORATRICE', 'TRATTRICE', 'SPANDICONCIME', 'ALTRO');

-- AlterTable
ALTER TABLE "compliance_deadline" ADD COLUMN     "equipment_id" UUID;

-- CreateTable
CREATE TABLE "field_equipment" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "EquipmentKind" NOT NULL,
    "identifier" TEXT,
    "functional_check_due" DATE,
    "notes" TEXT,
    "created_by" UUID,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "field_equipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "field_operator" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "user_id" UUID,
    "license_record_id" UUID,
    "notes" TEXT,
    "created_by" UUID,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "field_operator_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "field_equipment_org_id_archived_at_idx" ON "field_equipment"("org_id", "archived_at");

-- CreateIndex
CREATE INDEX "field_operator_org_id_archived_at_idx" ON "field_operator"("org_id", "archived_at");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_deadline_equipment_id_key" ON "compliance_deadline"("equipment_id");

-- AddForeignKey
ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_equipment_id_fkey" FOREIGN KEY ("equipment_id") REFERENCES "field_equipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_equipment" ADD CONSTRAINT "field_equipment_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_operator" ADD CONSTRAINT "field_operator_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_operator" ADD CONSTRAINT "field_operator_license_record_id_fkey" FOREIGN KEY ("license_record_id") REFERENCES "sector_record"("id") ON DELETE SET NULL ON UPDATE CASCADE;

