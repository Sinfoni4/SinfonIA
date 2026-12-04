-- Rollback of 20261217100000_pac_conditionality_5d1: drops the scope, questions and critical
-- evidence of the rules and the answers of the checklists, and puts back the guard of Fase 5C.
-- Then forgets the migration.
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
ALTER TABLE "pac_checklist_item" DROP CONSTRAINT IF EXISTS "pac_checklist_item_answers";
ALTER TABLE "pac_checklist_item" DROP COLUMN IF EXISTS "answers";
ALTER TABLE "pac_rule_version" DROP CONSTRAINT IF EXISTS "pac_rule_version_critical_evidence";
ALTER TABLE "pac_rule_version" DROP CONSTRAINT IF EXISTS "pac_rule_version_reference";
ALTER TABLE "pac_rule_version" DROP CONSTRAINT IF EXISTS "pac_rule_version_questions";
ALTER TABLE "pac_rule_version" DROP COLUMN IF EXISTS "critical_evidence";
ALTER TABLE "pac_rule_version" DROP COLUMN IF EXISTS "questions";
ALTER TABLE "pac_rule_version" DROP COLUMN IF EXISTS "reference";
ALTER TABLE "pac_rule_version" DROP COLUMN IF EXISTS "scope";
DROP TYPE IF EXISTS "PacRuleScope";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261217100000_pac_conditionality_5d1';