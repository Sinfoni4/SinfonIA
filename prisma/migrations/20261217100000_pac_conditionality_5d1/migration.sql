-- Fase 5D-1 (PAC-09): what a rule of the CAP is about (conditionality, eco-schemes…), the
-- questions the company answers, and the evidence without which a campaign cannot be «pronta».
-- CreateEnum
CREATE TYPE "PacRuleScope" AS ENUM ('CONDITIONALITY', 'SOCIAL_CONDITIONALITY', 'ECOSCHEME', 'RURAL_COMMITMENT', 'APPLICATION', 'OTHER_OBLIGATION');

-- AlterTable
ALTER TABLE "pac_checklist_item" ADD COLUMN     "answers" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "pac_rule_version" ADD COLUMN     "critical_evidence" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "questions" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "reference" TEXT,
ADD COLUMN     "scope" "PacRuleScope" NOT NULL DEFAULT 'APPLICATION';

-- The critical evidence is some of the evidence the version asks for; a short reference.
ALTER TABLE "pac_rule_version" ADD CONSTRAINT "pac_rule_version_critical_evidence" CHECK (
  "critical_evidence" <@ "evidence"
);
ALTER TABLE "pac_rule_version" ADD CONSTRAINT "pac_rule_version_reference" CHECK (
  "reference" IS NULL OR char_length("reference") BETWEEN 1 AND 40
);
ALTER TABLE "pac_rule_version" ADD CONSTRAINT "pac_rule_version_questions" CHECK (
  jsonb_typeof("questions") = 'array' AND jsonb_array_length("questions") <= 10
);
ALTER TABLE "pac_checklist_item" ADD CONSTRAINT "pac_checklist_item_answers" CHECK (
  jsonb_typeof("answers") = 'object'
);

-- The content of a version outside a draft stays as it was: scope, questions and critical
-- evidence too.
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