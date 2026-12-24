-- SPE F6a: how well a photo can be read (docs/perception/phases/F6.md): measures and codes of the
-- advice given, nothing of what the photo shows. Written with the file, never changed.
ALTER TABLE "perception_media" ADD COLUMN "quality" JSONB;

ALTER TABLE "perception_media"
  ADD CONSTRAINT "perception_media_quality_image_only" CHECK ("quality" IS NULL OR "kind" = 'IMAGE');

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
  RETURN NEW;
END;
$$;
