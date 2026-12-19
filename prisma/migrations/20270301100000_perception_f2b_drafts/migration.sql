-- SPE F2b (decision 4a, 19/12/2026): a job may hold several documents (a PDF with three invoices),
-- one draft each, numbered in reading order. Drafts already there are document 0.
ALTER TABLE "perception_draft" ADD COLUMN "document_index" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "perception_draft" ADD CONSTRAINT "perception_draft_document_index_check" CHECK ("document_index" >= 0);

DROP INDEX "perception_draft_job_id_key";
DROP INDEX "perception_draft_job_id_org_id_key";

CREATE UNIQUE INDEX "perception_draft_job_id_document_index_key" ON "perception_draft"("job_id", "document_index");
CREATE INDEX "perception_draft_job_id_org_id_idx" ON "perception_draft"("job_id", "org_id");

-- The number of the document is fixed like the job and the organization.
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
  IF (NEW.org_id, NEW.job_id, NEW.document_index) IS DISTINCT FROM (OLD.org_id, OLD.job_id, OLD.document_index) THEN
    RAISE EXCEPTION 'perception_draft: the organization, the job and the document of a draft never change';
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
