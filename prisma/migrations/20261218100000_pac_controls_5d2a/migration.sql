-- Fase 5D-2A (PAC-09): periodic verifications of the items of a CAP checklist, external controls,
-- non-conformities and corrective actions, with the documents of the archive; two deadlines that
-- follow them. Verifications are never changed (only cancelled once) nor deleted by the
-- application role.

-- CreateEnum
CREATE TYPE "PacCheckOutcome" AS ENUM ('NO_FINDINGS', 'NON_CONFORMITY', 'NOT_VERIFIABLE');

-- CreateEnum
CREATE TYPE "PacInspectionKind" AS ENUM ('ON_SITE', 'DOCUMENTARY', 'REMOTE', 'OTHER');

-- CreateEnum
CREATE TYPE "PacInspectionOutcome" AS ENUM ('PENDING', 'NO_FINDINGS', 'FINDINGS');

-- CreateEnum
CREATE TYPE "PacNonconformityState" AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED');

-- CreateEnum
CREATE TYPE "PacActionStatus" AS ENUM ('TO_DO', 'DONE');

-- AlterTable
ALTER TABLE "compliance_deadline" ADD COLUMN     "pac_action_id" UUID,
ADD COLUMN     "pac_review_item_id" UUID;

-- AlterTable
ALTER TABLE "pac_checklist_item" ADD COLUMN     "applies_since" DATE;

-- AlterTable
ALTER TABLE "pac_rule_version" ADD COLUMN     "review_every_months" INTEGER;

-- CreateTable
CREATE TABLE "pac_check" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "checked_on" DATE NOT NULL,
    "outcome" "PacCheckOutcome" NOT NULL,
    "notes" TEXT,
    "checked_by" UUID,
    "by_delegation" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by" UUID,
    "cancel_reason" TEXT,

CONSTRAINT "pac_check_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pac_inspection" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "inspected_on" DATE NOT NULL,
    "body" TEXT NOT NULL,
    "kind" "PacInspectionKind" NOT NULL,
    "outcome" "PacInspectionOutcome" NOT NULL DEFAULT 'PENDING',
    "notes" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

CONSTRAINT "pac_inspection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pac_inspection_item" (
    "inspection_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,

CONSTRAINT "pac_inspection_item_pkey" PRIMARY KEY ("inspection_id","item_id")
);

-- CreateTable
CREATE TABLE "pac_nonconformity" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "item_id" UUID,
    "check_id" UUID,
    "inspection_id" UUID,
    "description" TEXT NOT NULL,
    "state" "PacNonconformityState" NOT NULL DEFAULT 'OPEN',
    "opened_by" UUID,
    "opened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_by" UUID,
    "resolved_at" TIMESTAMP(3),
    "resolution_note" TEXT,
    "self_verified" BOOLEAN NOT NULL DEFAULT false,
    "closed_reason" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

CONSTRAINT "pac_nonconformity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pac_corrective_action" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "nonconformity_id" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "responsible_user_id" UUID,
    "responsible_name" TEXT,
    "due_date" DATE NOT NULL,
    "status" "PacActionStatus" NOT NULL DEFAULT 'TO_DO',
    "done_on" DATE,
    "done_by" UUID,
    "done_note" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

CONSTRAINT "pac_corrective_action_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pac_record_document" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "check_id" UUID,
    "inspection_id" UUID,
    "action_id" UUID,
    "linked_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

CONSTRAINT "pac_record_document_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pac_check_item_id_checked_on_idx" ON "pac_check"("item_id", "checked_on");

-- CreateIndex
CREATE INDEX "pac_check_campaign_id_idx" ON "pac_check"("campaign_id");

-- CreateIndex
CREATE INDEX "pac_inspection_campaign_id_inspected_on_idx" ON "pac_inspection"("campaign_id", "inspected_on");

-- CreateIndex
CREATE INDEX "pac_inspection_item_item_id_idx" ON "pac_inspection_item"("item_id");

-- CreateIndex
CREATE UNIQUE INDEX "pac_nonconformity_check_id_key" ON "pac_nonconformity"("check_id");

-- CreateIndex
CREATE INDEX "pac_nonconformity_campaign_id_state_idx" ON "pac_nonconformity"("campaign_id", "state");

-- CreateIndex
CREATE INDEX "pac_nonconformity_item_id_idx" ON "pac_nonconformity"("item_id");

-- CreateIndex
CREATE INDEX "pac_corrective_action_nonconformity_id_idx" ON "pac_corrective_action"("nonconformity_id");

-- CreateIndex
CREATE INDEX "pac_record_document_document_id_idx" ON "pac_record_document"("document_id");

-- CreateIndex
CREATE INDEX "pac_record_document_check_id_idx" ON "pac_record_document"("check_id");

-- CreateIndex
CREATE INDEX "pac_record_document_inspection_id_idx" ON "pac_record_document"("inspection_id");

-- CreateIndex
CREATE INDEX "pac_record_document_action_id_idx" ON "pac_record_document"("action_id");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_deadline_pac_review_item_id_key" ON "compliance_deadline"("pac_review_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_deadline_pac_action_id_key" ON "compliance_deadline"("pac_action_id");

-- AddForeignKey
ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_pac_review_item_id_fkey" FOREIGN KEY ("pac_review_item_id") REFERENCES "pac_checklist_item"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_pac_action_id_fkey" FOREIGN KEY ("pac_action_id") REFERENCES "pac_corrective_action"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_check" ADD CONSTRAINT "pac_check_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "pac_campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_check" ADD CONSTRAINT "pac_check_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "pac_checklist_item"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_inspection" ADD CONSTRAINT "pac_inspection_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "pac_campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_inspection_item" ADD CONSTRAINT "pac_inspection_item_inspection_id_fkey" FOREIGN KEY ("inspection_id") REFERENCES "pac_inspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_inspection_item" ADD CONSTRAINT "pac_inspection_item_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "pac_checklist_item"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_nonconformity" ADD CONSTRAINT "pac_nonconformity_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "pac_campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_nonconformity" ADD CONSTRAINT "pac_nonconformity_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "pac_checklist_item"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_nonconformity" ADD CONSTRAINT "pac_nonconformity_check_id_fkey" FOREIGN KEY ("check_id") REFERENCES "pac_check"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_nonconformity" ADD CONSTRAINT "pac_nonconformity_inspection_id_fkey" FOREIGN KEY ("inspection_id") REFERENCES "pac_inspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_corrective_action" ADD CONSTRAINT "pac_corrective_action_nonconformity_id_fkey" FOREIGN KEY ("nonconformity_id") REFERENCES "pac_nonconformity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_corrective_action" ADD CONSTRAINT "pac_corrective_action_responsible_user_id_fkey" FOREIGN KEY ("responsible_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_record_document" ADD CONSTRAINT "pac_record_document_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "company_document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_record_document" ADD CONSTRAINT "pac_record_document_check_id_fkey" FOREIGN KEY ("check_id") REFERENCES "pac_check"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_record_document" ADD CONSTRAINT "pac_record_document_inspection_id_fkey" FOREIGN KEY ("inspection_id") REFERENCES "pac_inspection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_record_document" ADD CONSTRAINT "pac_record_document_action_id_fkey" FOREIGN KEY ("action_id") REFERENCES "pac_corrective_action"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Checks the application makes too.
ALTER TABLE "pac_rule_version" ADD CONSTRAINT "pac_rule_version_review_every_months" CHECK (
  "review_every_months" IS NULL OR "review_every_months" BETWEEN 1 AND 12
);
ALTER TABLE "pac_record_document" ADD CONSTRAINT "pac_record_document_one_owner" CHECK (
  num_nonnulls("check_id", "inspection_id", "action_id") = 1
);
ALTER TABLE "pac_check" ADD CONSTRAINT "pac_check_cancellation" CHECK (
  ("cancelled_at" IS NULL) = ("cancel_reason" IS NULL)
);
ALTER TABLE "pac_inspection" ADD CONSTRAINT "pac_inspection_body" CHECK (
  char_length("body") BETWEEN 1 AND 200
);
ALTER TABLE "pac_nonconformity" ADD CONSTRAINT "pac_nonconformity_description" CHECK (
  char_length("description") BETWEEN 1 AND 2000
);
ALTER TABLE "pac_nonconformity" ADD CONSTRAINT "pac_nonconformity_resolved" CHECK (
  "state" <> 'RESOLVED' OR ("resolved_at" IS NOT NULL AND "resolution_note" IS NOT NULL)
);
ALTER TABLE "pac_nonconformity" ADD CONSTRAINT "pac_nonconformity_closed" CHECK (
  "state" <> 'CLOSED' OR "closed_reason" IS NOT NULL
);
ALTER TABLE "pac_corrective_action" ADD CONSTRAINT "pac_corrective_action_description" CHECK (
  char_length("description") BETWEEN 1 AND 2000
);
ALTER TABLE "pac_corrective_action" ADD CONSTRAINT "pac_corrective_action_responsible" CHECK (
  num_nonnulls("responsible_user_id", "responsible_name") <= 1
);
ALTER TABLE "pac_corrective_action" ADD CONSTRAINT "pac_corrective_action_done" CHECK (
  ("status" = 'DONE') = ("done_on" IS NOT NULL)
);

-- The items that apply today count their first periodic verification from when they were made.
UPDATE "pac_checklist_item"
   SET "applies_since" = ("created_at" AT TIME ZONE 'Europe/Rome')::date
 WHERE "removed_at" IS NULL AND COALESCE("decision", "outcome") = 'APPLIES';

-- The content of a version outside a draft stays as it was: the periodic verification too.
CREATE OR REPLACE FUNCTION pac_rule_version_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.state <> 'DRAFT' THEN
      RAISE EXCEPTION '%: only a draft can be deleted (version of a CAP rule)', TG_TABLE_NAME;
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.state <> 'DRAFT' AND (
    NEW.rule_id, NEW.version, NEW.title, NEW.summary, NEW.sources, NEW.valid_from, NEW.valid_to,
    NEW.from_year, NEW.to_year, NEW.territory, NEW.intervention_codes, NEW.conditions,
    NEW.exceptions, NEW.evidence, NEW.certainty, NEW.reviewed_on, NEW.copied_from_id, NEW.created_by,
    NEW.deadline_label, NEW.deadline_day, NEW.deadline_month, NEW.deadline_year_shift,
    NEW.critical_evidence, NEW.scope, NEW.reference, NEW.questions, NEW.review_every_months
  ) IS DISTINCT FROM (
    OLD.rule_id, OLD.version, OLD.title, OLD.summary, OLD.sources, OLD.valid_from, OLD.valid_to,
    OLD.from_year, OLD.to_year, OLD.territory, OLD.intervention_codes, OLD.conditions,
    OLD.exceptions, OLD.evidence, OLD.certainty, OLD.reviewed_on, OLD.copied_from_id, OLD.created_by,
    OLD.deadline_label, OLD.deadline_day, OLD.deadline_month, OLD.deadline_year_shift,
    OLD.critical_evidence, OLD.scope, OLD.reference, OLD.questions, OLD.review_every_months
  ) THEN
    RAISE EXCEPTION '%: updates are not allowed outside a draft (version of a CAP rule)', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;

-- A verification is never changed: it is only cancelled, once, with the reason.
CREATE OR REPLACE FUNCTION pac_check_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.cancelled_at IS NOT NULL OR NEW.cancelled_at IS NULL OR (
    NEW.id, NEW.org_id, NEW.campaign_id, NEW.item_id, NEW.checked_on, NEW.outcome, NEW.notes,
    NEW.checked_by, NEW.by_delegation, NEW.created_at
  ) IS DISTINCT FROM (
    OLD.id, OLD.org_id, OLD.campaign_id, OLD.item_id, OLD.checked_on, OLD.outcome, OLD.notes,
    OLD.checked_by, OLD.by_delegation, OLD.created_at
  ) THEN
    RAISE EXCEPTION '%: a verification is only cancelled, once (verification of a CAP item)', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER pac_check_locked
  BEFORE UPDATE ON "pac_check"
  FOR EACH ROW
  EXECUTE PROCEDURE pac_check_guard();

-- Nobody but the owner deletes a verification (as scripts/db/roles.ts does at its next run).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name = 'pac_check'
              AND privilege_type = 'DELETE'
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE DELETE ON public.%I FROM %I', r.table_name, r.grantee);
  END LOOP;
END $$;
