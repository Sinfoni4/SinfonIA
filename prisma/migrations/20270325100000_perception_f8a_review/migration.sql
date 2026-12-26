-- SPE F8a (docs/perception/phases/F8.md): a person reviews a draft, a module registers it, and the
-- files are deleted when they expire.

-- The switch of one organization, off for all: PERCEPTION_API stays the switch of the server.
ALTER TABLE "perception_settings" ADD COLUMN "enabled" BOOLEAN NOT NULL DEFAULT false;

-- `version` grows at every change of a person, so two people never overwrite each other. What the
-- draft became (an entry of the field book, a machine, a product), or why it was given up.
ALTER TABLE "perception_draft"
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "target_type" TEXT,
  ADD COLUMN "target_id" UUID,
  ADD COLUMN "reject_reason" TEXT,
  ADD COLUMN "closed_by" UUID,
  ADD COLUMN "closed_at" TIMESTAMP(3);
ALTER TABLE "perception_draft"
  ADD CONSTRAINT "perception_draft_version_check" CHECK ("version" >= 0),
  ADD CONSTRAINT "perception_draft_target_check" CHECK (("target_type" IS NULL) = ("target_id" IS NULL)),
  ADD CONSTRAINT "perception_draft_reject_reason_check" CHECK ("reject_reason" IS NULL OR char_length("reject_reason") BETWEEN 1 AND 500);

-- When the file was deleted from the storage; its row stays, as the history of the read.
ALTER TABLE "perception_media" ADD COLUMN "deleted_at" TIMESTAMP(3);
CREATE INDEX "perception_media_expires_at_deleted_at_idx" ON "perception_media"("expires_at", "deleted_at");

-- As before (F6a), and a file deleted never comes back.
CREATE OR REPLACE FUNCTION perception_media_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF (NEW.job_id, NEW.org_id, NEW.content_hash, NEW.storage_key, NEW.byte_size, NEW.kind, NEW.quality)
     IS DISTINCT FROM
     (OLD.job_id, OLD.org_id, OLD.content_hash, OLD.storage_key, OLD.byte_size, OLD.kind, OLD.quality) THEN
    RAISE EXCEPTION 'perception_media: a file of a job never changes';
  END IF;
  IF NEW.said IS NOT NULL AND NEW.said IS DISTINCT FROM OLD.said THEN
    RAISE EXCEPTION 'perception_media: what was said can only be removed';
  END IF;
  IF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
    RAISE EXCEPTION 'perception_media: a deleted file never comes back';
  END IF;
  RETURN NEW;
END;
$$;
