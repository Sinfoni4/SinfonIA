-- CreateEnum
CREATE TYPE "PerceptionChannel" AS ENUM ('WEB', 'TMA', 'TELEGRAM_BOT', 'WHATSAPP', 'EMAIL', 'API');

-- CreateEnum
CREATE TYPE "PerceptionMode" AS ENUM ('LOCAL_ONLY', 'CLOUD_EU', 'SELF_HOSTED');

-- CreateEnum
CREATE TYPE "PerceptionJobStatus" AS ENUM ('QUEUED', 'PROCESSING', 'READ', 'FAILED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "PerceptionMediaKind" AS ENUM ('PDF', 'XML', 'IMAGE', 'AUDIO');

-- CreateEnum
CREATE TYPE "PerceptionDraftStatus" AS ENUM ('EXTRACTED', 'NEEDS_CLARIFICATION', 'VALIDATING', 'READY_FOR_REVIEW', 'AUTO_APPROVED', 'APPROVED', 'HANDOFF_SENT', 'COMPLETED', 'DOMAIN_REJECTED', 'REJECTED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "PerceptionReviewPolicy" AS ENUM ('ALWAYS', 'ON_ISSUES');

-- CreateEnum
CREATE TYPE "PerceptionCheckSeverity" AS ENUM ('BLOCKING', 'WARNING');

-- CreateTable
CREATE TABLE "perception_job" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "created_by" UUID,
    "actor_org_id" UUID,
    "channel" "PerceptionChannel" NOT NULL,
    "schema_id" TEXT,
    "target_draft_id" UUID,
    "mode" "PerceptionMode" NOT NULL,
    "status" "PerceptionJobStatus" NOT NULL DEFAULT 'QUEUED',
    "idempotency_key" TEXT,
    "captured_at" TIMESTAMP(3) NOT NULL,
    "screen_hints" JSONB,
    "error_code" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "perception_job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "perception_media" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "kind" "PerceptionMediaKind" NOT NULL,
    "role" TEXT,
    "mime_type" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "byte_size" INTEGER NOT NULL,
    "content_hash" TEXT NOT NULL,
    "pages" INTEGER,
    "duration_ms" INTEGER,
    "storage_key" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "perception_media_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "perception_read" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "media_id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "path" TEXT NOT NULL,
    "read_by" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "pages" INTEGER NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "cost_eur" DECIMAL(10,4),
    "model" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "perception_read_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "perception_draft" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "schema_id" TEXT NOT NULL,
    "schema_version" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "clarifications" JSONB NOT NULL DEFAULT '[]',
    "conflicts" JSONB NOT NULL DEFAULT '[]',
    "review_policy" "PerceptionReviewPolicy" NOT NULL DEFAULT 'ALWAYS',
    "status" "PerceptionDraftStatus" NOT NULL DEFAULT 'EXTRACTED',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "perception_draft_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "perception_evidence" (
    "id" UUID NOT NULL,
    "draft_id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "field" TEXT NOT NULL,
    "media_id" UUID NOT NULL,
    "page" INTEGER,
    "line" INTEGER,
    "box" JSONB,
    "audio_from_ms" INTEGER,
    "audio_to_ms" INTEGER,
    "text" VARCHAR(300),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "perception_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "perception_check" (
    "id" UUID NOT NULL,
    "draft_id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "severity" "PerceptionCheckSeverity" NOT NULL,
    "message" TEXT NOT NULL,
    "ref" TEXT,
    "acceptable" BOOLEAN NOT NULL,
    "accepted_reason" TEXT,
    "accepted_by" UUID,
    "accepted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "perception_check_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "perception_correction" (
    "id" UUID NOT NULL,
    "draft_id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "field" TEXT NOT NULL,
    "proposed" JSONB,
    "final" JSONB,
    "source" TEXT NOT NULL,
    "author_id" UUID,
    "reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "perception_correction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "perception_settings" (
    "org_id" UUID NOT NULL,
    "ocr" BOOLEAN NOT NULL DEFAULT true,
    "asr" BOOLEAN NOT NULL DEFAULT false,
    "llm" BOOLEAN NOT NULL DEFAULT false,
    "vlm" BOOLEAN NOT NULL DEFAULT false,
    "llm_fallback" BOOLEAN NOT NULL DEFAULT false,
    "retention_days" INTEGER NOT NULL DEFAULT 30,
    "updated_by" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "perception_settings_pkey" PRIMARY KEY ("org_id")
);

-- CreateIndex
CREATE INDEX "perception_job_org_id_status_idx" ON "perception_job"("org_id", "status");

-- CreateIndex
CREATE INDEX "perception_job_org_id_created_at_idx" ON "perception_job"("org_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "perception_job_id_org_id_key" ON "perception_job"("id", "org_id");

-- CreateIndex
CREATE UNIQUE INDEX "perception_job_org_id_idempotency_key_key" ON "perception_job"("org_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "perception_media_org_id_content_hash_idx" ON "perception_media"("org_id", "content_hash");

-- CreateIndex
CREATE UNIQUE INDEX "perception_media_id_org_id_key" ON "perception_media"("id", "org_id");

-- CreateIndex
CREATE UNIQUE INDEX "perception_media_job_id_content_hash_key" ON "perception_media"("job_id", "content_hash");

-- CreateIndex
CREATE INDEX "perception_read_job_id_idx" ON "perception_read"("job_id");

-- CreateIndex
CREATE INDEX "perception_read_org_id_created_at_idx" ON "perception_read"("org_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "perception_draft_job_id_key" ON "perception_draft"("job_id");

-- CreateIndex
CREATE INDEX "perception_draft_org_id_status_idx" ON "perception_draft"("org_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "perception_draft_id_org_id_key" ON "perception_draft"("id", "org_id");

-- CreateIndex
CREATE UNIQUE INDEX "perception_draft_job_id_org_id_key" ON "perception_draft"("job_id", "org_id");

-- CreateIndex
CREATE INDEX "perception_evidence_draft_id_field_idx" ON "perception_evidence"("draft_id", "field");

-- CreateIndex
CREATE INDEX "perception_check_draft_id_idx" ON "perception_check"("draft_id");

-- CreateIndex
CREATE INDEX "perception_correction_draft_id_idx" ON "perception_correction"("draft_id");

-- CreateIndex
CREATE INDEX "perception_correction_org_id_created_at_idx" ON "perception_correction"("org_id", "created_at");

-- AddForeignKey
ALTER TABLE "perception_job" ADD CONSTRAINT "perception_job_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "perception_media" ADD CONSTRAINT "perception_media_job_id_org_id_fkey" FOREIGN KEY ("job_id", "org_id") REFERENCES "perception_job"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "perception_read" ADD CONSTRAINT "perception_read_job_id_org_id_fkey" FOREIGN KEY ("job_id", "org_id") REFERENCES "perception_job"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "perception_read" ADD CONSTRAINT "perception_read_media_id_org_id_fkey" FOREIGN KEY ("media_id", "org_id") REFERENCES "perception_media"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "perception_draft" ADD CONSTRAINT "perception_draft_job_id_org_id_fkey" FOREIGN KEY ("job_id", "org_id") REFERENCES "perception_job"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "perception_evidence" ADD CONSTRAINT "perception_evidence_draft_id_org_id_fkey" FOREIGN KEY ("draft_id", "org_id") REFERENCES "perception_draft"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "perception_evidence" ADD CONSTRAINT "perception_evidence_media_id_org_id_fkey" FOREIGN KEY ("media_id", "org_id") REFERENCES "perception_media"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "perception_check" ADD CONSTRAINT "perception_check_draft_id_org_id_fkey" FOREIGN KEY ("draft_id", "org_id") REFERENCES "perception_draft"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "perception_correction" ADD CONSTRAINT "perception_correction_draft_id_org_id_fkey" FOREIGN KEY ("draft_id", "org_id") REFERENCES "perception_draft"("id", "org_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "perception_settings" ADD CONSTRAINT "perception_settings_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SPE F1b: checks the shape of the rows, beyond the types.
ALTER TABLE "perception_job"
  ADD CONSTRAINT "perception_job_idempotency_key_len" CHECK ("idempotency_key" IS NULL OR char_length("idempotency_key") BETWEEN 1 AND 200),
  ADD CONSTRAINT "perception_job_schema_id_shape" CHECK ("schema_id" IS NULL OR "schema_id" ~ '^[a-z]+(\.[a-z_]+)+\.v[0-9]+$');
ALTER TABLE "perception_media"
  ADD CONSTRAINT "perception_media_byte_size_positive" CHECK ("byte_size" > 0),
  ADD CONSTRAINT "perception_media_content_hash_shape" CHECK ("content_hash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "perception_media_pages_positive" CHECK ("pages" IS NULL OR "pages" > 0),
  ADD CONSTRAINT "perception_media_duration_positive" CHECK ("duration_ms" IS NULL OR "duration_ms" >= 0);
ALTER TABLE "perception_read"
  ADD CONSTRAINT "perception_read_numbers" CHECK ("pages" >= 0 AND "duration_ms" >= 0 AND ("cost_eur" IS NULL OR "cost_eur" >= 0)),
  ADD CONSTRAINT "perception_read_reason_len" CHECK (char_length("reason") BETWEEN 1 AND 200);
ALTER TABLE "perception_evidence"
  ADD CONSTRAINT "perception_evidence_place" CHECK (("page" IS NULL OR "page" > 0) AND ("line" IS NULL OR "line" > 0)),
  ADD CONSTRAINT "perception_evidence_audio" CHECK (
    ("audio_from_ms" IS NULL AND "audio_to_ms" IS NULL)
    OR ("audio_from_ms" >= 0 AND "audio_to_ms" >= "audio_from_ms")
  );
ALTER TABLE "perception_check"
  ADD CONSTRAINT "perception_check_code_shape" CHECK ("code" ~ '^[A-Z][A-Z0-9_]*$'),
  ADD CONSTRAINT "perception_check_accepted" CHECK (
    ("accepted_at" IS NULL AND "accepted_reason" IS NULL)
    OR ("acceptable" AND "accepted_at" IS NOT NULL AND char_length("accepted_reason") > 0)
  );
ALTER TABLE "perception_settings"
  ADD CONSTRAINT "perception_settings_retention" CHECK ("retention_days" BETWEEN 1 AND 3650);

-- The states of a job and of a draft (docs/perception/ARCHITECTURE.md §4). The same passages are in
-- src/ai/perception/states.ts; tests/spe-f1b.states.test.ts tries every pair on both.
CREATE OR REPLACE FUNCTION perception_job_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'QUEUED' THEN
      RAISE EXCEPTION 'perception_job: a job starts QUEUED, not %', NEW.status;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION 'perception_job: the organization of a job never changes';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status::text || '>' || NEW.status::text = ANY (ARRAY[
    'QUEUED>PROCESSING', 'QUEUED>FAILED', 'QUEUED>EXPIRED', 'PROCESSING>READ', 'PROCESSING>FAILED',
    'PROCESSING>QUEUED', 'READ>EXPIRED', 'FAILED>QUEUED', 'FAILED>EXPIRED'
  ])) THEN
    RAISE EXCEPTION 'perception_job: % -> % is not allowed', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER perception_job_states
  BEFORE INSERT OR UPDATE ON "perception_job"
  FOR EACH ROW
  EXECUTE PROCEDURE perception_job_guard();

CREATE OR REPLACE FUNCTION perception_draft_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'EXTRACTED' THEN
      RAISE EXCEPTION 'perception_draft: a draft starts EXTRACTED, not %', NEW.status;
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.org_id, NEW.job_id) IS DISTINCT FROM (OLD.org_id, OLD.job_id) THEN
    RAISE EXCEPTION 'perception_draft: the organization and the job of a draft never change';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status::text || '>' || NEW.status::text = ANY (ARRAY[
    'EXTRACTED>NEEDS_CLARIFICATION', 'EXTRACTED>VALIDATING', 'EXTRACTED>REJECTED',
    'EXTRACTED>EXPIRED', 'NEEDS_CLARIFICATION>VALIDATING', 'NEEDS_CLARIFICATION>REJECTED',
    'NEEDS_CLARIFICATION>EXPIRED', 'VALIDATING>NEEDS_CLARIFICATION', 'VALIDATING>READY_FOR_REVIEW',
    'VALIDATING>AUTO_APPROVED', 'VALIDATING>REJECTED', 'READY_FOR_REVIEW>APPROVED',
    'READY_FOR_REVIEW>NEEDS_CLARIFICATION', 'READY_FOR_REVIEW>REJECTED',
    'READY_FOR_REVIEW>EXPIRED', 'AUTO_APPROVED>HANDOFF_SENT', 'APPROVED>HANDOFF_SENT',
    'HANDOFF_SENT>COMPLETED', 'HANDOFF_SENT>DOMAIN_REJECTED', 'DOMAIN_REJECTED>READY_FOR_REVIEW',
    'DOMAIN_REJECTED>REJECTED'
  ])) THEN
    RAISE EXCEPTION 'perception_draft: % -> % is not allowed', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER perception_draft_states
  BEFORE INSERT OR UPDATE ON "perception_draft"
  FOR EACH ROW
  EXECUTE PROCEDURE perception_draft_guard();

-- A media keeps its job, organization and content.
CREATE OR REPLACE FUNCTION perception_media_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF (NEW.job_id, NEW.org_id, NEW.content_hash, NEW.storage_key, NEW.byte_size, NEW.kind)
     IS DISTINCT FROM (OLD.job_id, OLD.org_id, OLD.content_hash, OLD.storage_key, OLD.byte_size, OLD.kind) THEN
    RAISE EXCEPTION 'perception_media: a file of a job never changes';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER perception_media_locked
  BEFORE UPDATE ON "perception_media"
  FOR EACH ROW
  EXECUTE PROCEDURE perception_media_guard();

-- How a file was read and what a person corrected are written once. The application role also
-- loses UPDATE and DELETE on them (scripts/db/roles.ts, at its next run).
CREATE OR REPLACE FUNCTION perception_record_deny_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%: updates are not allowed (history of the perception engine)', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER perception_read_immutable
  BEFORE UPDATE ON "perception_read"
  FOR EACH ROW
  EXECUTE PROCEDURE perception_record_deny_update();

CREATE TRIGGER perception_correction_immutable
  BEFORE UPDATE ON "perception_correction"
  FOR EACH ROW
  EXECUTE PROCEDURE perception_record_deny_update();
