-- Fase 5C (PAC-05, PAC-06, WF-E): the checklist of a CAP campaign from the published rules, the
-- evidence from the archive, the deadlines of the rules and the history of the checklist.
-- CreateEnum
CREATE TYPE "PacOutcome" AS ENUM ('APPLIES', 'NOT_APPLICABLE', 'TO_VERIFY');

-- CreateEnum
CREATE TYPE "PacChecklistStatus" AS ENUM ('TO_DO', 'DONE', 'NOT_RELEVANT');

-- AlterEnum
ALTER TYPE "ComplianceCategory" ADD VALUE 'PAC';

-- AlterTable
ALTER TABLE "compliance_deadline" ADD COLUMN     "pac_checklist_item_id" UUID;

-- AlterTable
ALTER TABLE "pac_rule_version" ADD COLUMN     "deadline_day" INTEGER,
ADD COLUMN     "deadline_label" TEXT,
ADD COLUMN     "deadline_month" INTEGER,
ADD COLUMN     "deadline_year_shift" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "pac_checklist_item" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "rule_version_id" UUID NOT NULL,
    "outcome" "PacOutcome" NOT NULL,
    "reasons" JSONB NOT NULL DEFAULT '[]',
    "missing" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "due_date" DATE,
    "decision" "PacOutcome",
    "decision_reason" TEXT,
    "decided_by" UUID,
    "decided_at" TIMESTAMP(3),
    "status" "PacChecklistStatus" NOT NULL DEFAULT 'TO_DO',
    "status_reason" TEXT,
    "status_by" UUID,
    "status_at" TIMESTAMP(3),
    "change_kind" TEXT,
    "changed_at" TIMESTAMP(3),
    "removed_at" TIMESTAMP(3),
    "evaluated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pac_checklist_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pac_checklist_evidence" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "evidence" TEXT NOT NULL,
    "document_id" UUID NOT NULL,
    "linked_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pac_checklist_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pac_checklist_event" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "item_id" UUID,
    "kind" TEXT NOT NULL,
    "rule_code" TEXT,
    "rule_version" INTEGER,
    "from_value" TEXT,
    "to_value" TEXT,
    "reason" TEXT,
    "changed_by" UUID,
    "by_delegation" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pac_checklist_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pac_checklist_item_org_id_idx" ON "pac_checklist_item"("org_id");

-- CreateIndex
CREATE INDEX "pac_checklist_item_rule_id_idx" ON "pac_checklist_item"("rule_id");

-- CreateIndex
CREATE UNIQUE INDEX "pac_checklist_item_campaign_id_rule_id_key" ON "pac_checklist_item"("campaign_id", "rule_id");

-- CreateIndex
CREATE INDEX "pac_checklist_evidence_document_id_idx" ON "pac_checklist_evidence"("document_id");

-- CreateIndex
CREATE UNIQUE INDEX "pac_checklist_evidence_item_id_evidence_document_id_key" ON "pac_checklist_evidence"("item_id", "evidence", "document_id");

-- CreateIndex
CREATE INDEX "pac_checklist_event_campaign_id_created_at_idx" ON "pac_checklist_event"("campaign_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_deadline_pac_checklist_item_id_key" ON "compliance_deadline"("pac_checklist_item_id");

-- AddForeignKey
ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_pac_checklist_item_id_fkey" FOREIGN KEY ("pac_checklist_item_id") REFERENCES "pac_checklist_item"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_checklist_item" ADD CONSTRAINT "pac_checklist_item_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "pac_campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_checklist_item" ADD CONSTRAINT "pac_checklist_item_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "pac_rule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_checklist_item" ADD CONSTRAINT "pac_checklist_item_rule_version_id_fkey" FOREIGN KEY ("rule_version_id") REFERENCES "pac_rule_version"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_checklist_evidence" ADD CONSTRAINT "pac_checklist_evidence_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "pac_checklist_item"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_checklist_evidence" ADD CONSTRAINT "pac_checklist_evidence_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "company_document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_checklist_event" ADD CONSTRAINT "pac_checklist_event_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "pac_campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- The deadline of a rule: all of it or nothing; a day that exists in every year (no 29 February);
-- the year of the campaign, the one before or the one after.
ALTER TABLE "pac_rule_version" ADD CONSTRAINT "pac_rule_version_deadline_whole" CHECK (
  ("deadline_label" IS NULL AND "deadline_day" IS NULL AND "deadline_month" IS NULL)
  OR ("deadline_label" IS NOT NULL AND "deadline_day" IS NOT NULL AND "deadline_month" IS NOT NULL)
);
ALTER TABLE "pac_rule_version" ADD CONSTRAINT "pac_rule_version_deadline_day" CHECK (
  "deadline_month" IS NULL OR (
    "deadline_month" BETWEEN 1 AND 12 AND "deadline_day" >= 1 AND "deadline_day" <= CASE
      WHEN "deadline_month" = 2 THEN 28
      WHEN "deadline_month" IN (4, 6, 9, 11) THEN 30
      ELSE 31
    END
  )
);
ALTER TABLE "pac_rule_version" ADD CONSTRAINT "pac_rule_version_deadline_shift" CHECK ("deadline_year_shift" BETWEEN -1 AND 1);

-- A person decides only on an item «da verificare», and only «si applica» or «non si applica».
ALTER TABLE "pac_checklist_item" ADD CONSTRAINT "pac_checklist_item_decision" CHECK (
  "decision" IS NULL OR ("outcome" = 'TO_VERIFY' AND "decision" <> 'TO_VERIFY')
);
ALTER TABLE "pac_checklist_item" ADD CONSTRAINT "pac_checklist_item_change_kind" CHECK (
  "change_kind" IS NULL OR "change_kind" IN ('RULE', 'DATA')
);

-- The content of a version outside a draft stays as it was: the deadline too.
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
    NEW.deadline_label, NEW.deadline_day, NEW.deadline_month, NEW.deadline_year_shift
  ) IS DISTINCT FROM (
    OLD.rule_id, OLD.version, OLD.title, OLD.summary, OLD.sources, OLD.valid_from, OLD.valid_to,
    OLD.from_year, OLD.to_year, OLD.territory, OLD.intervention_codes, OLD.conditions,
    OLD.exceptions, OLD.evidence, OLD.certainty, OLD.reviewed_on, OLD.copied_from_id, OLD.created_by,
    OLD.deadline_label, OLD.deadline_day, OLD.deadline_month, OLD.deadline_year_shift
  ) THEN
    RAISE EXCEPTION '%: updates are not allowed outside a draft (version of a CAP rule)', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;

-- The history of a checklist is never changed: by the trigger for everyone, and the application
-- role keeps only SELECT and INSERT on it (as scripts/db/roles.ts does at its next run).
CREATE OR REPLACE FUNCTION pac_checklist_event_deny_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%: updates are not allowed (history of a CAP checklist)', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER pac_checklist_event_immutable
  BEFORE UPDATE ON "pac_checklist_event"
  FOR EACH ROW
  EXECUTE PROCEDURE pac_checklist_event_deny_update();

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name = 'pac_checklist_event'
              AND privilege_type IN ('UPDATE', 'DELETE')
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE UPDATE, DELETE ON public.%I FROM %I', r.table_name, r.grantee);
  END LOOP;
END $$;
