-- CreateEnum
CREATE TYPE "GrantApplicationState" AS ENUM ('INTEREST', 'PREPARING', 'SUBMITTED', 'ADMITTED', 'PARTIALLY_ADMITTED', 'REJECTED', 'REPORTING', 'REPORTED', 'CLOSED', 'WITHDRAWN');

-- AlterTable
ALTER TABLE "compliance_deadline" ADD COLUMN     "grant_application_id" UUID;

-- CreateTable
CREATE TABLE "grant_application" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "call_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "practice_id" UUID,
    "state" "GrantApplicationState" NOT NULL DEFAULT 'INTEREST',
    "vat_eligible" BOOLEAN NOT NULL DEFAULT false,
    "vat_note" TEXT,
    "odoo_ref" TEXT,
    "submitted_on" DATE,
    "protocol_number" TEXT,
    "receipt_document_id" UUID,
    "outcome_on" DATE,
    "outcome_document_id" UUID,
    "admitted_amount" DECIMAL(12,2),
    "reporting_due_on" DATE,
    "reported_on" DATE,
    "report_document_id" UUID,
    "withdraw_reason" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "grant_application_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grant_application_event" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "from_value" TEXT,
    "to_value" TEXT,
    "note" TEXT,
    "document_id" UUID,
    "changed_by" UUID,
    "by_delegation" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "grant_application_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grant_budget_line" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "category_key" TEXT,
    "description" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "vat_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "grant_budget_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grant_budget_snapshot" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "lines" JSONB NOT NULL,
    "total_amount" DECIMAL(14,2) NOT NULL,
    "total_vat" DECIMAL(14,2) NOT NULL,
    "eligible_total" DECIMAL(14,2) NOT NULL,
    "vat_eligible" BOOLEAN NOT NULL,
    "rate_percent" DECIMAL(5,2),
    "max_grant" DECIMAL(12,2),
    "estimated_grant" DECIMAL(12,2),
    "sha256" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "grant_budget_snapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "grant_application_org_id_state_idx" ON "grant_application"("org_id", "state");

-- CreateIndex
CREATE INDEX "grant_application_call_id_idx" ON "grant_application"("call_id");

-- CreateIndex
CREATE INDEX "grant_application_event_application_id_created_at_idx" ON "grant_application_event"("application_id", "created_at");

-- CreateIndex
CREATE INDEX "grant_budget_line_application_id_position_idx" ON "grant_budget_line"("application_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "grant_budget_snapshot_application_id_key" ON "grant_budget_snapshot"("application_id");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_deadline_grant_application_id_key" ON "compliance_deadline"("grant_application_id");

-- AddForeignKey
ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_grant_application_id_fkey" FOREIGN KEY ("grant_application_id") REFERENCES "grant_application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_application" ADD CONSTRAINT "grant_application_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_application" ADD CONSTRAINT "grant_application_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "grant_call"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_application" ADD CONSTRAINT "grant_application_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "grant_call_version"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_application" ADD CONSTRAINT "grant_application_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "practice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_application" ADD CONSTRAINT "grant_application_receipt_document_id_fkey" FOREIGN KEY ("receipt_document_id") REFERENCES "company_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_application" ADD CONSTRAINT "grant_application_outcome_document_id_fkey" FOREIGN KEY ("outcome_document_id") REFERENCES "company_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_application" ADD CONSTRAINT "grant_application_report_document_id_fkey" FOREIGN KEY ("report_document_id") REFERENCES "company_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_application_event" ADD CONSTRAINT "grant_application_event_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_application_event" ADD CONSTRAINT "grant_application_event_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "grant_application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_budget_line" ADD CONSTRAINT "grant_budget_line_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_budget_line" ADD CONSTRAINT "grant_budget_line_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "grant_application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_budget_snapshot" ADD CONSTRAINT "grant_budget_snapshot_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grant_budget_snapshot" ADD CONSTRAINT "grant_budget_snapshot_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "grant_application"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One application in progress per company and call: a new one only after a withdrawal.
CREATE UNIQUE INDEX "grant_application_one_active" ON "grant_application"("org_id", "call_id")
  WHERE "state" <> 'WITHDRAWN';

-- The history of an application and the budget as submitted are never changed: by the triggers
-- for everyone, and the application role keeps only SELECT and INSERT on them (as
-- scripts/db/roles.ts does at its next run).
CREATE OR REPLACE FUNCTION grant_application_record_deny_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%: updates are not allowed (history of an application for a grant)', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER grant_application_event_immutable
  BEFORE UPDATE ON "grant_application_event"
  FOR EACH ROW
  EXECUTE PROCEDURE grant_application_record_deny_update();

CREATE TRIGGER grant_budget_snapshot_immutable
  BEFORE UPDATE ON "grant_budget_snapshot"
  FOR EACH ROW
  EXECUTE PROCEDURE grant_application_record_deny_update();

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name IN ('grant_application_event', 'grant_budget_snapshot')
              AND privilege_type IN ('UPDATE', 'DELETE')
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE UPDATE, DELETE ON public.%I FROM %I', r.table_name, r.grantee);
  END LOOP;
END $$;
