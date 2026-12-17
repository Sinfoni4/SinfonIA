-- ART-A4a: the km of each quadro, and the approved declarations of the excise refund with their rows.

-- CreateEnum
CREATE TYPE "ExciseRefundMode" AS ENUM ('COMPENSATION', 'CASH');

-- CreateEnum
CREATE TYPE "ExciseSendChannel" AS ENUM ('EDI', 'PEC', 'PAPER');

-- CreateTable
CREATE TABLE "excise_km_quadro" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "quarter" TEXT NOT NULL,
    "quadro" TEXT NOT NULL,
    "km" INTEGER NOT NULL,
    "entered_by" UUID,
    "actor_org_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "excise_km_quadro_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "excise_declaration" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "quarter" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "rate_table_id" UUID NOT NULL,
    "rate_table_version" INTEGER NOT NULL,
    "rate_table_verified" BOOLEAN NOT NULL,
    "rates_checked" BOOLEAN NOT NULL,
    "rounding" TEXT NOT NULL,
    "mode" "ExciseRefundMode" NOT NULL,
    "total_liters" DECIMAL(12,2) NOT NULL,
    "total_refund" DECIMAL(12,2) NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "pdf" BYTEA NOT NULL,
    "pdf_sha256" TEXT NOT NULL,
    "document_id" UUID,
    "reason" TEXT,
    "approved_by" UUID NOT NULL,
    "actor_org_id" UUID,
    "grant_id" UUID,
    "approved_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "superseded_at" TIMESTAMP(3),
    "superseded_by_id" UUID,
    "sent_at" DATE,
    "sent_channel" "ExciseSendChannel",
    "sent_protocol" TEXT,
    "sent_by" UUID,
    "outcome" TEXT,
    "outcome_at" TIMESTAMP(3),
    "outcome_by" UUID,

    CONSTRAINT "excise_declaration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "excise_declaration_row" (
    "id" UUID NOT NULL,
    "declaration_id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "quadro" TEXT NOT NULL,
    "plate" TEXT NOT NULL,
    "possession_from" DATE NOT NULL,
    "possession_to" DATE NOT NULL,
    "special" BOOLEAN NOT NULL,
    "liters" DECIMAL(12,2) NOT NULL,
    "km" INTEGER NOT NULL,
    "refund_per_1000l" DECIMAL(10,2) NOT NULL,
    "refund" DECIMAL(12,2) NOT NULL,
    "line_ids" UUID[],

    CONSTRAINT "excise_declaration_row_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "excise_km_quadro_org_id_quarter_idx" ON "excise_km_quadro"("org_id", "quarter");

-- CreateIndex
CREATE UNIQUE INDEX "excise_km_quadro_vehicle_id_quarter_quadro_key" ON "excise_km_quadro"("vehicle_id", "quarter", "quadro");

-- CreateIndex
CREATE INDEX "excise_declaration_org_id_quarter_idx" ON "excise_declaration"("org_id", "quarter");

-- CreateIndex
CREATE UNIQUE INDEX "excise_declaration_org_id_quarter_version_key" ON "excise_declaration"("org_id", "quarter", "version");

-- CreateIndex
CREATE INDEX "excise_declaration_row_declaration_id_idx" ON "excise_declaration_row"("declaration_id");

-- AddForeignKey
ALTER TABLE "excise_km_quadro" ADD CONSTRAINT "excise_km_quadro_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "excise_km_quadro" ADD CONSTRAINT "excise_km_quadro_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "excise_vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "excise_declaration" ADD CONSTRAINT "excise_declaration_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "excise_declaration" ADD CONSTRAINT "excise_declaration_rate_table_id_fkey" FOREIGN KEY ("rate_table_id") REFERENCES "excise_rate_table"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "excise_declaration_row" ADD CONSTRAINT "excise_declaration_row_declaration_id_fkey" FOREIGN KEY ("declaration_id") REFERENCES "excise_declaration"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Only one current (not superseded) declaration per company and quarter.
CREATE UNIQUE INDEX "excise_declaration_one_current" ON "excise_declaration"("org_id", "quarter") WHERE "superseded_at" IS NULL;

-- Checks the application also makes: the database refuses what should never be stored.
ALTER TABLE "excise_km_quadro" ADD CONSTRAINT "excise_km_quadro_km_whole" CHECK ("km" >= 0);
ALTER TABLE "excise_km_quadro" ADD CONSTRAINT "excise_km_quadro_quarter_format" CHECK ("quarter" ~ '^[0-9]{4}-Q[1-4]$');
ALTER TABLE "excise_km_quadro" ADD CONSTRAINT "excise_km_quadro_quadro_format" CHECK ("quadro" ~ '^A-[0-9]{1,3}$');
ALTER TABLE "excise_declaration" ADD CONSTRAINT "excise_declaration_quarter_format" CHECK ("quarter" ~ '^[0-9]{4}-Q[1-4]$');
ALTER TABLE "excise_declaration" ADD CONSTRAINT "excise_declaration_version_positive" CHECK ("version" >= 1);
ALTER TABLE "excise_declaration" ADD CONSTRAINT "excise_declaration_reason" CHECK (("version" = 1) = ("reason" IS NULL) AND ("reason" IS NULL OR length(btrim("reason")) >= 3));
ALTER TABLE "excise_declaration" ADD CONSTRAINT "excise_declaration_rates_checked" CHECK ("rate_table_verified" OR "rates_checked");
ALTER TABLE "excise_declaration" ADD CONSTRAINT "excise_declaration_fingerprint_sha256" CHECK ("fingerprint" ~ '^[0-9a-f]{64}$');
ALTER TABLE "excise_declaration" ADD CONSTRAINT "excise_declaration_pdf_sha256" CHECK ("pdf_sha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "excise_declaration" ADD CONSTRAINT "excise_declaration_superseded" CHECK (("superseded_at" IS NULL) = ("superseded_by_id" IS NULL));
ALTER TABLE "excise_declaration" ADD CONSTRAINT "excise_declaration_sent" CHECK (("sent_at" IS NULL) = ("sent_channel" IS NULL) AND ("sent_at" IS NULL) = ("sent_by" IS NULL) AND ("sent_protocol" IS NULL OR "sent_at" IS NOT NULL));
ALTER TABLE "excise_declaration" ADD CONSTRAINT "excise_declaration_outcome" CHECK (("outcome" IS NULL) = ("outcome_at" IS NULL) AND ("outcome" IS NULL) = ("outcome_by" IS NULL) AND ("outcome" IS NULL OR "sent_at" IS NOT NULL));
ALTER TABLE "excise_declaration" ADD CONSTRAINT "excise_declaration_snapshot_object" CHECK (jsonb_typeof("snapshot") = 'object');
ALTER TABLE "excise_declaration_row" ADD CONSTRAINT "excise_declaration_row_lines" CHECK ("line_ids" IS NOT NULL AND cardinality("line_ids") > 0);
ALTER TABLE "excise_declaration_row" ADD CONSTRAINT "excise_declaration_row_km" CHECK ("km" >= 0);

-- An approved declaration never changes: only, once each, its supersession, the sending, the
-- outcome of ADM and the copy in the archive are added.
CREATE OR REPLACE FUNCTION excise_declaration_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  added CONSTANT text[] := ARRAY['superseded_at', 'superseded_by_id', 'sent_at', 'sent_channel',
    'sent_protocol', 'sent_by', 'outcome', 'outcome_at', 'outcome_by', 'document_id'];
BEGIN
  IF (to_jsonb(NEW) - added) IS DISTINCT FROM (to_jsonb(OLD) - added) THEN
    RAISE EXCEPTION '%: an approved declaration cannot be changed', TG_TABLE_NAME;
  END IF;
  IF (OLD.superseded_at IS NOT NULL AND (NEW.superseded_at, NEW.superseded_by_id) IS DISTINCT FROM (OLD.superseded_at, OLD.superseded_by_id))
     OR (OLD.sent_at IS NOT NULL AND (NEW.sent_at, NEW.sent_channel, NEW.sent_protocol, NEW.sent_by) IS DISTINCT FROM (OLD.sent_at, OLD.sent_channel, OLD.sent_protocol, OLD.sent_by))
     OR (OLD.outcome IS NOT NULL AND (NEW.outcome, NEW.outcome_at, NEW.outcome_by) IS DISTINCT FROM (OLD.outcome, OLD.outcome_at, OLD.outcome_by))
     OR (OLD.document_id IS NOT NULL AND NEW.document_id IS DISTINCT FROM OLD.document_id) THEN
    RAISE EXCEPTION '%: what was added to a declaration cannot be changed', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER excise_declaration_locked
  BEFORE UPDATE ON "excise_declaration"
  FOR EACH ROW
  EXECUTE PROCEDURE excise_declaration_guard();

CREATE OR REPLACE FUNCTION excise_declaration_row_deny_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%: updates are not allowed (row of an approved declaration)', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER excise_declaration_row_immutable
  BEFORE UPDATE ON "excise_declaration_row"
  FOR EACH ROW
  EXECUTE PROCEDURE excise_declaration_row_deny_update();

-- Declarations and their rows are never deleted by the application (as scripts/db/roles.ts does at
-- its next run): they are the proof of what was declared.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name, privilege_type FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND ((table_name = 'excise_declaration' AND privilege_type = 'DELETE')
                OR (table_name = 'excise_declaration_row' AND privilege_type IN ('UPDATE', 'DELETE')))
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE %s ON public.%I FROM %I', r.privilege_type, r.table_name, r.grantee);
  END LOOP;
END $$;
