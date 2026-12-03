-- Fase 5B (PAC-05, WF-E): the rules of the CAP, versioned. Each version has its sources, where and
-- when it is in force, deterministic conditions and exceptions, the evidence it asks for and how
-- sure it is. One person writes it, another (the validator) publishes it; a version sent to review
-- is never changed again, and every change of state stays in pac_rule_event, never changed. The
-- invented companies the rules are tried on are in pac_rule_case. Only additions.
-- Rollback: prisma/rollback/20261215100000_pac_rules_5b.down.sql

-- CreateEnum
CREATE TYPE "PacRuleState" AS ENUM ('DRAFT', 'IN_REVIEW', 'PUBLISHED', 'SUPERSEDED', 'RETIRED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PacRuleCertainty" AS ENUM ('CONFIRMED', 'PROBABLE', 'TO_VERIFY');

-- CreateTable
CREATE TABLE "pac_rule" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pac_rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pac_rule_version" (
    "id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "state" "PacRuleState" NOT NULL DEFAULT 'DRAFT',
    "title" TEXT NOT NULL,
    "summary" TEXT,
    "sources" JSONB NOT NULL DEFAULT '[]',
    "valid_from" DATE,
    "valid_to" DATE,
    "from_year" INTEGER,
    "to_year" INTEGER,
    "territory" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "intervention_codes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "conditions" JSONB,
    "exceptions" JSONB NOT NULL DEFAULT '[]',
    "evidence" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "certainty" "PacRuleCertainty" NOT NULL DEFAULT 'TO_VERIFY',
    "reviewed_on" DATE,
    "copied_from_id" UUID,
    "created_by" UUID,
    "published_by" UUID,
    "published_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pac_rule_version_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pac_rule_event" (
    "id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "from_state" "PacRuleState",
    "to_state" "PacRuleState" NOT NULL,
    "reason" TEXT,
    "changed_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pac_rule_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pac_rule_case" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "facts" JSONB NOT NULL DEFAULT '{}',
    "expected" JSONB NOT NULL DEFAULT '{}',
    "created_by" UUID,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pac_rule_case_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pac_rule_code_key" ON "pac_rule"("code");

-- CreateIndex
CREATE INDEX "pac_rule_version_state_idx" ON "pac_rule_version"("state");

-- CreateIndex
CREATE UNIQUE INDEX "pac_rule_version_rule_id_version_key" ON "pac_rule_version"("rule_id", "version");

-- CreateIndex
CREATE INDEX "pac_rule_event_rule_id_created_at_idx" ON "pac_rule_event"("rule_id", "created_at");

-- CreateIndex
CREATE INDEX "pac_rule_event_version_id_idx" ON "pac_rule_event"("version_id");

-- AddForeignKey
ALTER TABLE "pac_rule_version" ADD CONSTRAINT "pac_rule_version_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "pac_rule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_rule_event" ADD CONSTRAINT "pac_rule_event_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "pac_rule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pac_rule_event" ADD CONSTRAINT "pac_rule_event_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "pac_rule_version"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Values that cannot be right are refused by the database too.
ALTER TABLE "pac_rule" ADD CONSTRAINT "pac_rule_code_format" CHECK ("code" ~ '^[A-Z0-9][A-Z0-9_.-]{1,39}$');
ALTER TABLE "pac_rule_version" ADD CONSTRAINT "pac_rule_version_positive" CHECK ("version" >= 1);
ALTER TABLE "pac_rule_version" ADD CONSTRAINT "pac_rule_version_years_ordered" CHECK ("from_year" IS NULL OR "to_year" IS NULL OR "from_year" <= "to_year");
ALTER TABLE "pac_rule_version" ADD CONSTRAINT "pac_rule_version_dates_ordered" CHECK ("valid_from" IS NULL OR "valid_to" IS NULL OR "valid_from" <= "valid_to");
-- A published version has the person who published it, and it is not the author.
ALTER TABLE "pac_rule_version" ADD CONSTRAINT "pac_rule_version_published_by_other" CHECK (
  "state" NOT IN ('PUBLISHED', 'SUPERSEDED') OR "published_by" IS NULL OR "created_by" IS NULL OR "published_by" <> "created_by"
);

-- Only a draft is changed or deleted: once sent to review, the content of a version stays as it
-- was, and only its state (and who published it, when) moves.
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

CREATE TRIGGER pac_rule_version_locked
  BEFORE UPDATE OR DELETE ON "pac_rule_version"
  FOR EACH ROW
  EXECUTE PROCEDURE pac_rule_version_guard();

-- A change of state is never changed: by the trigger for everyone, and the application role keeps
-- only SELECT and INSERT on it (as scripts/db/roles.ts does at its next run).
CREATE OR REPLACE FUNCTION pac_rule_event_deny_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%: updates are not allowed (history of a CAP rule)', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER pac_rule_event_immutable
  BEFORE UPDATE ON "pac_rule_event"
  FOR EACH ROW
  EXECUTE PROCEDURE pac_rule_event_deny_update();

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name = 'pac_rule_event'
              AND privilege_type IN ('UPDATE', 'DELETE')
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE UPDATE, DELETE ON public.%I FROM %I', r.table_name, r.grantee);
  END LOOP;
END $$;
