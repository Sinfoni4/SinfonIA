-- CreateTable
CREATE TABLE "food_reading_photo" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "reading_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "notes" TEXT,
    "added_by" UUID,
    "actor_org_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "food_reading_photo_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "food_reading_photo_document_id_idx" ON "food_reading_photo"("document_id");

-- CreateIndex
CREATE UNIQUE INDEX "food_reading_photo_reading_id_document_id_key" ON "food_reading_photo"("reading_id", "document_id");

-- AddForeignKey
ALTER TABLE "food_reading_photo" ADD CONSTRAINT "food_reading_photo_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_reading_photo" ADD CONSTRAINT "food_reading_photo_reading_id_fkey" FOREIGN KEY ("reading_id") REFERENCES "food_reading"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "food_reading_photo" ADD CONSTRAINT "food_reading_photo_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "company_document"("id") ON DELETE NO ACTION ON UPDATE CASCADE;


-- Fase 7C-3b-2: a photo of a reading is only added; it never changes and is never removed (it goes
-- only with its reading or its company).
CREATE OR REPLACE FUNCTION food_reading_photo_frozen()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND (NOT EXISTS (SELECT 1 FROM "food_reading" r WHERE r.id = OLD.reading_id)
       OR NOT EXISTS (SELECT 1 FROM "tenant" t WHERE t.id = OLD.org_id)) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'food_reading_photo: a photo of a reading never changes and is never removed';
END;
$$;

CREATE TRIGGER food_reading_photo_immutable
  BEFORE UPDATE OR DELETE ON "food_reading_photo"
  FOR EACH ROW
  EXECUTE PROCEDURE food_reading_photo_frozen();

-- The photos of the readings keep SELECT and INSERT (as scripts/db/roles.ts does at its next run).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name, privilege_type FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name = 'food_reading_photo' AND privilege_type IN ('UPDATE', 'DELETE')
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE %s ON public.%I FROM %I', r.privilege_type, r.table_name, r.grantee);
  END LOOP;
END $$;
