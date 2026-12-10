-- CreateEnum
CREATE TYPE "FoodRecallKind" AS ENUM ('WITHDRAWAL', 'RECALL');

-- CreateEnum
CREATE TYPE "FoodRecallState" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "FoodRecallDestination" AS ENUM ('DESTROYED', 'RETURNED_TO_SUPPLIER', 'REWORKED', 'OTHER');

-- CreateEnum
CREATE TYPE "FoodRecallChannel" AS ENUM ('PHONE', 'EMAIL', 'PEC', 'IN_PERSON', 'OTHER');

-- CreateEnum
CREATE TYPE "FoodRecallNoticeKind" AS ENUM ('CUSTOMER', 'PUBLIC');

-- AlterTable
ALTER TABLE "compliance_deadline" ADD COLUMN     "food_recall_id" UUID;

-- CreateTable
CREATE TABLE "food_recall" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "kind" "FoodRecallKind" NOT NULL,
    "state" "FoodRecallState" NOT NULL DEFAULT 'OPEN',
    "reason" TEXT NOT NULL,
    "supplier_lot" TEXT,
    "supplier_vat" TEXT,
    "deadline_on" DATE,
    "deadline_source" TEXT,
    "outcome" TEXT,
    "destination" "FoodRecallDestination",
    "destination_notes" TEXT,
    "opened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "opened_by" UUID,
    "closed_at" TIMESTAMP(3),
    "closed_by" UUID,
    "actor_org_id" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "food_recall_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "food_recall_lot" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "recall_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "via_lot_id" UUID,
    "created_by" UUID,
    "actor_org_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMP(3),
    "voided_by" UUID,
    "void_reason" TEXT,

    CONSTRAINT "food_recall_lot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "food_recall_notice" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "recall_id" UUID NOT NULL,
    "kind" "FoodRecallNoticeKind" NOT NULL,
    "customer_name" TEXT,
    "customer_vat" TEXT,
    "notified_on" DATE NOT NULL,
    "notified_by" TEXT NOT NULL,
    "channel" "FoodRecallChannel",
    "document_id" UUID,
    "notes" TEXT,
    "created_by" UUID,
    "actor_org_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMP(3),
    "voided_by" UUID,
    "void_reason" TEXT,

    CONSTRAINT "food_recall_notice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "food_recall_authority" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "recall_id" UUID NOT NULL,
    "authority" TEXT NOT NULL,
    "sent_on" DATE NOT NULL,
    "sent_by" TEXT NOT NULL,
    "document_id" UUID,
    "notes" TEXT,
    "created_by" UUID,
    "actor_org_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMP(3),
    "voided_by" UUID,
    "void_reason" TEXT,

    CONSTRAINT "food_recall_authority_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "food_recall_event" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "recall_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "kind" "FoodRecallKind" NOT NULL,
    "state" "FoodRecallState" NOT NULL,
    "note" TEXT,
    "user_id" UUID,
    "actor_org_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "food_recall_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "food_recall_org_id_state_idx" ON "food_recall"("org_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "food_recall_org_id_year_number_key" ON "food_recall"("org_id", "year", "number");

-- CreateIndex
CREATE INDEX "food_recall_lot_recall_id_idx" ON "food_recall_lot"("recall_id");

-- CreateIndex
CREATE INDEX "food_recall_lot_lot_id_idx" ON "food_recall_lot"("lot_id");

-- CreateIndex
CREATE INDEX "food_recall_notice_recall_id_idx" ON "food_recall_notice"("recall_id");

-- CreateIndex
CREATE INDEX "food_recall_authority_recall_id_idx" ON "food_recall_authority"("recall_id");

-- CreateIndex
CREATE INDEX "food_recall_event_recall_id_created_at_idx" ON "food_recall_event"("recall_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_deadline_food_recall_id_key" ON "compliance_deadline"("food_recall_id");

-- AddForeignKey
ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_food_recall_id_fkey" FOREIGN KEY ("food_recall_id") REFERENCES "food_recall"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_recall" ADD CONSTRAINT "food_recall_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_recall_lot" ADD CONSTRAINT "food_recall_lot_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_recall_lot" ADD CONSTRAINT "food_recall_lot_recall_id_fkey" FOREIGN KEY ("recall_id") REFERENCES "food_recall"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_recall_lot" ADD CONSTRAINT "food_recall_lot_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "food_lot"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_recall_notice" ADD CONSTRAINT "food_recall_notice_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_recall_notice" ADD CONSTRAINT "food_recall_notice_recall_id_fkey" FOREIGN KEY ("recall_id") REFERENCES "food_recall"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_recall_notice" ADD CONSTRAINT "food_recall_notice_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "company_document"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_recall_authority" ADD CONSTRAINT "food_recall_authority_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_recall_authority" ADD CONSTRAINT "food_recall_authority_recall_id_fkey" FOREIGN KEY ("recall_id") REFERENCES "food_recall"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_recall_authority" ADD CONSTRAINT "food_recall_authority_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "company_document"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_recall_event" ADD CONSTRAINT "food_recall_event_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_recall_event" ADD CONSTRAINT "food_recall_event_recall_id_fkey" FOREIGN KEY ("recall_id") REFERENCES "food_recall"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Fase 7C-3b-1: what the rows must say, whoever writes them.
ALTER TABLE "food_recall"
  ADD CONSTRAINT "food_recall_number_positive" CHECK ("number" > 0),
  ADD CONSTRAINT "food_recall_reason_present" CHECK (length(btrim("reason")) >= 2),
  ADD CONSTRAINT "food_recall_deadline_with_source"
    CHECK (("deadline_on" IS NULL) = ("deadline_source" IS NULL)),
  ADD CONSTRAINT "food_recall_closed_complete"
    CHECK ("state" <> 'CLOSED'
           OR ("closed_at" IS NOT NULL AND "outcome" IS NOT NULL AND "destination" IS NOT NULL));

ALTER TABLE "food_recall_notice"
  ADD CONSTRAINT "food_recall_notice_customer"
    CHECK (("kind" = 'CUSTOMER') = ("customer_name" IS NOT NULL));

-- Fase 7C-3b-1: a withdrawal or recall is never deleted; it keeps its number, its reason and where
-- it started; a recall never goes back to a withdrawal and a closed one never changes again.
CREATE OR REPLACE FUNCTION food_recall_kept()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM "tenant" t WHERE t.id = OLD.org_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'food_recall: a withdrawal or recall is never deleted, it is closed';
  END IF;
  IF OLD.state = 'CLOSED' THEN
    RAISE EXCEPTION 'food_recall: a closed withdrawal or recall never changes';
  END IF;
  IF OLD.kind = 'RECALL' AND NEW.kind = 'WITHDRAWAL' THEN
    RAISE EXCEPTION 'food_recall: a recall never goes back to a withdrawal';
  END IF;
  IF NEW.org_id <> OLD.org_id OR NEW.year <> OLD.year OR NEW.number <> OLD.number
     OR NEW.reason <> OLD.reason OR NEW.opened_at <> OLD.opened_at
     OR NEW.opened_by IS DISTINCT FROM OLD.opened_by
     OR NEW.supplier_lot IS DISTINCT FROM OLD.supplier_lot
     OR NEW.supplier_vat IS DISTINCT FROM OLD.supplier_vat THEN
    RAISE EXCEPTION 'food_recall: number, reason and origin of a withdrawal or recall never change';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER food_recall_never_deleted
  BEFORE UPDATE OR DELETE ON "food_recall"
  FOR EACH ROW
  EXECUTE PROCEDURE food_recall_kept();

-- Fase 7C-3b-1: the history of a withdrawal or recall never changes.
CREATE OR REPLACE FUNCTION food_recall_event_frozen()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND (NOT EXISTS (SELECT 1 FROM "food_recall" r WHERE r.id = OLD.recall_id)
       OR NOT EXISTS (SELECT 1 FROM "tenant" t WHERE t.id = OLD.org_id)) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'food_recall_event: the history of a withdrawal or recall never changes';
END;
$$;

CREATE TRIGGER food_recall_event_immutable
  BEFORE UPDATE OR DELETE ON "food_recall_event"
  FOR EACH ROW
  EXECUTE PROCEDURE food_recall_event_frozen();

-- Fase 7C-3b-1: the lots of a recall, the customers told and what went to the authority never
-- change; a row is only voided once, with its reason.
CREATE OR REPLACE FUNCTION food_recall_part_frozen()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM "food_recall" r WHERE r.id = OLD.recall_id)
       OR NOT EXISTS (SELECT 1 FROM "tenant" t WHERE t.id = OLD.org_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION '%: a row of a withdrawal or recall is never deleted, it is voided with a reason', TG_TABLE_NAME;
  END IF;
  IF OLD.voided_at IS NULL
     AND NEW.voided_at IS NOT NULL
     AND NEW.void_reason IS NOT NULL
     AND (to_jsonb(NEW) - 'voided_at' - 'voided_by' - 'void_reason')
         = (to_jsonb(OLD) - 'voided_at' - 'voided_by' - 'void_reason') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '%: a row of a withdrawal or recall never changes, it is only voided once with a reason', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER food_recall_lot_immutable
  BEFORE UPDATE OR DELETE ON "food_recall_lot"
  FOR EACH ROW
  EXECUTE PROCEDURE food_recall_part_frozen();

CREATE TRIGGER food_recall_notice_immutable
  BEFORE UPDATE OR DELETE ON "food_recall_notice"
  FOR EACH ROW
  EXECUTE PROCEDURE food_recall_part_frozen();

CREATE TRIGGER food_recall_authority_immutable
  BEFORE UPDATE OR DELETE ON "food_recall_authority"
  FOR EACH ROW
  EXECUTE PROCEDURE food_recall_part_frozen();

-- Withdrawals, recalls and their rows are never deleted; their history keeps SELECT and INSERT (as
-- scripts/db/roles.ts does at its next run).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name, privilege_type FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND ((table_name IN ('food_recall', 'food_recall_lot', 'food_recall_notice', 'food_recall_authority')
                    AND privilege_type = 'DELETE')
                OR (table_name = 'food_recall_event' AND privilege_type IN ('UPDATE', 'DELETE')))
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE %s ON public.%I FROM %I', r.privilege_type, r.table_name, r.grantee);
  END LOOP;
END $$;
