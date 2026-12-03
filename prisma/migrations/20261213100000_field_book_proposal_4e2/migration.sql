-- Fase 4E-2 (QD-10): the proposals of the AI for entries of the field book written in chat: per
-- field the value proposed, its confidence and source, and whether the person kept it. Only an
-- addition: a new table; no existing data changes.
-- Rollback: prisma/rollback/20261213100000_field_book_proposal_4e2.down.sql

-- CreateTable
CREATE TABLE "field_book_proposal" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "user_id" UUID,
    "record_id" UUID,
    "kind" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "via" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "ocr_confidence" INTEGER,
    "input_hash" TEXT NOT NULL,
    "fields" JSONB NOT NULL,
    "outcome" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "field_book_proposal_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "field_book_proposal_source_known" CHECK ("source" IN ('text', 'label')),
    CONSTRAINT "field_book_proposal_outcome_known" CHECK ("outcome" IN ('saved', 'draft', 'cancelled')),
    CONSTRAINT "field_book_proposal_ocr_confidence_range" CHECK ("ocr_confidence" IS NULL OR "ocr_confidence" BETWEEN 0 AND 100)
);

-- CreateIndex
CREATE INDEX "field_book_proposal_org_id_created_at_idx" ON "field_book_proposal"("org_id", "created_at");

-- CreateIndex
CREATE INDEX "field_book_proposal_record_id_idx" ON "field_book_proposal"("record_id");

-- AddForeignKey
ALTER TABLE "field_book_proposal" ADD CONSTRAINT "field_book_proposal_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "field_book_proposal" ADD CONSTRAINT "field_book_proposal_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "sector_record"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A proposal is never changed: by the trigger for everyone, and the application role keeps only
-- SELECT and INSERT on it (as scripts/db/roles.ts does at its next run).
CREATE OR REPLACE FUNCTION field_book_proposal_deny_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%: updates are not allowed (proposal of the AI)', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER field_book_proposal_immutable
  BEFORE UPDATE ON "field_book_proposal"
  FOR EACH ROW
  EXECUTE PROCEDURE field_book_proposal_deny_update();

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name = 'field_book_proposal'
              AND privilege_type IN ('UPDATE', 'DELETE')
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE UPDATE, DELETE ON public.%I FROM %I', r.table_name, r.grantee);
  END LOOP;
END $$;
