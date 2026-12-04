-- Rollback of 20261218100000_pac_controls_5d2a: drops the verifications, controls,
-- non-conformities and corrective actions of the CAP campaigns with their deadlines, the periodic
-- verification of the rules, and puts back the guard of Fase 5D-1. Then forgets the migration.
BEGIN;
DELETE FROM "compliance_deadline" WHERE "pac_review_item_id" IS NOT NULL OR "pac_action_id" IS NOT NULL;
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
    NEW.critical_evidence, NEW.scope, NEW.reference, NEW.questions
  ) IS DISTINCT FROM (
    OLD.rule_id, OLD.version, OLD.title, OLD.summary, OLD.sources, OLD.valid_from, OLD.valid_to,
    OLD.from_year, OLD.to_year, OLD.territory, OLD.intervention_codes, OLD.conditions,
    OLD.exceptions, OLD.evidence, OLD.certainty, OLD.reviewed_on, OLD.copied_from_id, OLD.created_by,
    OLD.deadline_label, OLD.deadline_day, OLD.deadline_month, OLD.deadline_year_shift,
    OLD.critical_evidence, OLD.scope, OLD.reference, OLD.questions
  ) THEN
    RAISE EXCEPTION '%: updates are not allowed outside a draft (version of a CAP rule)', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;
ALTER TABLE "compliance_deadline" DROP COLUMN IF EXISTS "pac_action_id";
ALTER TABLE "compliance_deadline" DROP COLUMN IF EXISTS "pac_review_item_id";
DROP TRIGGER IF EXISTS pac_check_locked ON "pac_check";
DROP FUNCTION IF EXISTS pac_check_guard();
DROP TABLE IF EXISTS "pac_record_document";
DROP TABLE IF EXISTS "pac_corrective_action";
DROP TABLE IF EXISTS "pac_nonconformity";
DROP TABLE IF EXISTS "pac_inspection_item";
DROP TABLE IF EXISTS "pac_inspection";
DROP TABLE IF EXISTS "pac_check";
ALTER TABLE "pac_checklist_item" DROP COLUMN IF EXISTS "applies_since";
ALTER TABLE "pac_rule_version" DROP CONSTRAINT IF EXISTS "pac_rule_version_review_every_months";
ALTER TABLE "pac_rule_version" DROP COLUMN IF EXISTS "review_every_months";
DROP TYPE IF EXISTS "PacActionStatus";
DROP TYPE IF EXISTS "PacNonconformityState";
DROP TYPE IF EXISTS "PacInspectionOutcome";
DROP TYPE IF EXISTS "PacInspectionKind";
DROP TYPE IF EXISTS "PacCheckOutcome";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261218100000_pac_controls_5d2a';
COMMIT;
