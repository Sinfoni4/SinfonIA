-- Rollback of 20261216100000_pac_checklist_5c: drops the checklists of the CAP campaigns (with
-- their evidence, history and deadlines), the deadline of the rules, the category «PAC» of the
-- deadlines, and puts back the guard of the versions of Fase 5B. Then forgets the migration.
DELETE FROM "compliance_deadline" WHERE "pac_checklist_item_id" IS NOT NULL OR "category"::text = 'PAC';
ALTER TABLE "compliance_deadline" DROP COLUMN IF EXISTS "pac_checklist_item_id";
DROP TABLE IF EXISTS "pac_checklist_event";
DROP TABLE IF EXISTS "pac_checklist_evidence";
DROP TABLE IF EXISTS "pac_checklist_item";
DROP FUNCTION IF EXISTS pac_checklist_event_deny_update();
DROP TYPE IF EXISTS "PacChecklistStatus";
DROP TYPE IF EXISTS "PacOutcome";

-- PostgreSQL cannot drop a value of an enum: the type is made again without it.
ALTER TYPE "ComplianceCategory" RENAME TO "ComplianceCategory_5c";
CREATE TYPE "ComplianceCategory" AS ENUM ('DURC', 'SICUREZZA_LAVORO', 'CERTIFICAZIONE_BIO', 'VISITA_MEDICA', 'PATENTINO', 'ALTRO');
ALTER TABLE "compliance_deadline" ALTER COLUMN "category" TYPE "ComplianceCategory" USING "category"::text::"ComplianceCategory";
DROP TYPE "ComplianceCategory_5c";

-- The guard of Fase 5B, before the columns go.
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
    NEW.exceptions, NEW.evidence, NEW.certainty, NEW.reviewed_on, NEW.copied_from_id, NEW.created_by
  ) IS DISTINCT FROM (
    OLD.rule_id, OLD.version, OLD.title, OLD.summary, OLD.sources, OLD.valid_from, OLD.valid_to,
    OLD.from_year, OLD.to_year, OLD.territory, OLD.intervention_codes, OLD.conditions,
    OLD.exceptions, OLD.evidence, OLD.certainty, OLD.reviewed_on, OLD.copied_from_id, OLD.created_by
  ) THEN
    RAISE EXCEPTION '%: updates are not allowed outside a draft (version of a CAP rule)', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;
ALTER TABLE "pac_rule_version" DROP CONSTRAINT IF EXISTS "pac_rule_version_deadline_whole";
ALTER TABLE "pac_rule_version" DROP CONSTRAINT IF EXISTS "pac_rule_version_deadline_day";
ALTER TABLE "pac_rule_version" DROP CONSTRAINT IF EXISTS "pac_rule_version_deadline_shift";
ALTER TABLE "pac_rule_version" DROP COLUMN IF EXISTS "deadline_label";
ALTER TABLE "pac_rule_version" DROP COLUMN IF EXISTS "deadline_day";
ALTER TABLE "pac_rule_version" DROP COLUMN IF EXISTS "deadline_month";
ALTER TABLE "pac_rule_version" DROP COLUMN IF EXISTS "deadline_year_shift";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261216100000_pac_checklist_5c';
