-- SPE F5b: a voice message is transcribed at once, in memory, and never stored (docs/perception/
-- phases/F5.md, decision 3a). Its row has no file; until the job is read it keeps only the pieces
-- of the sentence copied for the fields, then nothing.
ALTER TABLE "perception_media" ALTER COLUMN "storage_key" DROP NOT NULL;
ALTER TABLE "perception_media" ADD COLUMN "said" JSONB;

ALTER TABLE "perception_media"
  ADD CONSTRAINT "perception_media_audio_not_stored" CHECK (("kind" = 'AUDIO') = ("storage_key" IS NULL)),
  ADD CONSTRAINT "perception_media_said_audio_only" CHECK ("said" IS NULL OR "kind" = 'AUDIO');

-- As before a file of a job never changes; the pieces of a voice message can only be removed.
CREATE OR REPLACE FUNCTION perception_media_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF (NEW.job_id, NEW.org_id, NEW.content_hash, NEW.storage_key, NEW.byte_size, NEW.kind)
     IS DISTINCT FROM (OLD.job_id, OLD.org_id, OLD.content_hash, OLD.storage_key, OLD.byte_size, OLD.kind) THEN
    RAISE EXCEPTION 'perception_media: a file of a job never changes';
  END IF;
  IF NEW.said IS NOT NULL AND NEW.said IS DISTINCT FROM OLD.said THEN
    RAISE EXCEPTION 'perception_media: what was said can only be removed';
  END IF;
  RETURN NEW;
END;
$$;
