-- Fase ART-A1-2a (ART-32, rimborso accise sul gasolio commerciale): the tables of the refund rates
-- of each quarter, versioned and published by a person other than the author, with their history
-- never changed; and the catalog of the fuel suppliers of the platform. Only additions.
-- Rollback: prisma/rollback/20270215100000_excise_rate_tables.down.sql

-- CreateEnum
CREATE TYPE "ExciseRateState" AS ENUM ('DRAFT', 'IN_REVIEW', 'PUBLISHED', 'SUPERSEDED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ExcisePlantType" AS ENUM ('ROAD', 'PRIVATE');

-- CreateEnum
CREATE TYPE "ExciseDateRule" AS ENUM ('REFUEL', 'EDAS');

-- CreateTable
CREATE TABLE "excise_rate_table" (
    "id" UUID NOT NULL,
    "quarter" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "state" "ExciseRateState" NOT NULL DEFAULT 'DRAFT',
    "reduced_rate_per_1000l" DECIMAL(10,2) NOT NULL,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT NOT NULL,
    "source_url" TEXT,
    "notes" TEXT,
    "rows" JSONB NOT NULL,
    "created_by" UUID,
    "published_by" UUID,
    "published_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "excise_rate_table_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "excise_rate_table_event" (
    "id" UUID NOT NULL,
    "table_id" UUID NOT NULL,
    "from_state" "ExciseRateState",
    "to_state" "ExciseRateState" NOT NULL,
    "reason" TEXT,
    "changed_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "excise_rate_table_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "excise_supplier" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "vat_number" TEXT NOT NULL,
    "plant_type" "ExcisePlantType" NOT NULL,
    "date_rule" "ExciseDateRule" NOT NULL,
    "notes" TEXT,
    "created_by" UUID,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "excise_supplier_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "excise_rate_table_quarter_state_idx" ON "excise_rate_table"("quarter", "state");

-- CreateIndex
CREATE UNIQUE INDEX "excise_rate_table_quarter_version_key" ON "excise_rate_table"("quarter", "version");

-- CreateIndex
CREATE INDEX "excise_rate_table_event_table_id_created_at_idx" ON "excise_rate_table_event"("table_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "excise_supplier_vat_number_key" ON "excise_supplier"("vat_number");

-- AddForeignKey
ALTER TABLE "excise_rate_table_event" ADD CONSTRAINT "excise_rate_table_event_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "excise_rate_table"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Values that cannot be right are refused by the database too.
ALTER TABLE "excise_rate_table" ADD CONSTRAINT "excise_rate_table_quarter_format" CHECK ("quarter" ~ '^[0-9]{4}-Q[1-4]$');
ALTER TABLE "excise_rate_table" ADD CONSTRAINT "excise_rate_table_version_positive" CHECK ("version" >= 1);
ALTER TABLE "excise_rate_table" ADD CONSTRAINT "excise_rate_table_reduced_rate_positive" CHECK ("reduced_rate_per_1000l" > 0);
ALTER TABLE "excise_rate_table" ADD CONSTRAINT "excise_rate_table_rows_array" CHECK (jsonb_typeof("rows") = 'array' AND jsonb_array_length("rows") > 0);
-- A published version has the person who published it, and it is not the author.
ALTER TABLE "excise_rate_table" ADD CONSTRAINT "excise_rate_table_published_by_other" CHECK (
  "state" NOT IN ('PUBLISHED', 'SUPERSEDED') OR ("published_by" IS NOT NULL AND ("created_by" IS NULL OR "published_by" <> "created_by"))
);
-- One published version per quarter.
CREATE UNIQUE INDEX "excise_rate_table_one_published" ON "excise_rate_table"("quarter") WHERE "state" = 'PUBLISHED';

ALTER TABLE "excise_supplier" ADD CONSTRAINT "excise_supplier_vat_format" CHECK ("vat_number" ~ '^[A-Z0-9]{8,14}$');
ALTER TABLE "excise_supplier" ADD CONSTRAINT "excise_supplier_date_rule_of_plant" CHECK (
  ("plant_type" = 'ROAD' AND "date_rule" = 'REFUEL') OR "plant_type" = 'PRIVATE'
);

-- Only a draft is changed or deleted: once sent to review the content of a version stays as it was,
-- and only its state (and who published it, when) moves.
CREATE OR REPLACE FUNCTION excise_rate_table_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.state <> 'DRAFT' THEN
      RAISE EXCEPTION '%: only a draft can be deleted (excise rate table)', TG_TABLE_NAME;
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.state <> 'DRAFT' AND (
    NEW.quarter, NEW.version, NEW.reduced_rate_per_1000l, NEW.verified, NEW.source, NEW.source_url,
    NEW.notes, NEW.rows, NEW.created_by
  ) IS DISTINCT FROM (
    OLD.quarter, OLD.version, OLD.reduced_rate_per_1000l, OLD.verified, OLD.source, OLD.source_url,
    OLD.notes, OLD.rows, OLD.created_by
  ) THEN
    RAISE EXCEPTION '%: updates are not allowed outside a draft (excise rate table)', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER excise_rate_table_locked
  BEFORE UPDATE OR DELETE ON "excise_rate_table"
  FOR EACH ROW
  EXECUTE PROCEDURE excise_rate_table_guard();

-- A change of state is never changed: by the trigger for everyone, and the application role keeps
-- only SELECT and INSERT on it (as scripts/db/roles.ts does at its next run).
CREATE OR REPLACE FUNCTION excise_rate_table_event_deny_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%: updates are not allowed (history of an excise rate table)', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER excise_rate_table_event_immutable
  BEFORE UPDATE ON "excise_rate_table_event"
  FOR EACH ROW
  EXECUTE PROCEDURE excise_rate_table_event_deny_update();

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name = 'excise_rate_table_event'
              AND privilege_type IN ('UPDATE', 'DELETE')
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE UPDATE, DELETE ON public.%I FROM %I', r.table_name, r.grantee);
  END LOOP;
END $$;
