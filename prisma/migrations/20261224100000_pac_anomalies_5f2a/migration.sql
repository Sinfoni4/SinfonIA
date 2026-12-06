-- Fase 5F-2A (PAC-08): anomaly cases of the CAP campaigns (signals of the Area Monitoring System,
-- checks, others) with their plots and parcels, their evidence from the archive, their history and
-- a deadline written by a person. The history is never changed nor deleted by the application
-- role; requests of 5E-2 may ask evidence for a case.

CREATE TYPE "PacAnomalyKind" AS ENUM ('AMS_SIGNAL', 'CHECK', 'OTHER');

CREATE TYPE "PacAnomalySeverity" AS ENUM ('LOW', 'MEDIUM', 'HIGH');

CREATE TYPE "PacAnomalyState" AS ENUM ('OPEN', 'EVIDENCE_REQUESTED', 'IN_REVIEW', 'CLOSED');

CREATE TYPE "PacEvidenceQuality" AS ENUM ('TO_ASSESS', 'GOOD', 'INSUFFICIENT');

ALTER TABLE "compliance_deadline" ADD COLUMN "pac_case_id" UUID;

ALTER TABLE "pac_campaign_request" ADD COLUMN     "case_id" UUID;

CREATE TABLE "pac_anomaly_case" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "kind" "PacAnomalyKind" NOT NULL,
    "source" TEXT NOT NULL,
    "received_on" DATE NOT NULL,
    "description" TEXT NOT NULL,
    "severity" "PacAnomalySeverity" NOT NULL DEFAULT 'MEDIUM',
    "state" "PacAnomalyState" NOT NULL DEFAULT 'OPEN',
    "assignee_id" UUID,
    "due_date" DATE,
    "due_source" TEXT,
    "due_document_id" UUID,
    "outcome" TEXT,
    "outcome_document_id" UUID,
    "closed_by" UUID,
    "closed_at" TIMESTAMP(3),
    "opened_by" UUID,
    "opener_org_id" UUID NOT NULL,
    "grant_id" UUID,
    "by_delegation" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pac_anomaly_case_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "pac_anomaly_case_plot" (
    "case_id" UUID NOT NULL,
    "plot_id" UUID NOT NULL,

    CONSTRAINT "pac_anomaly_case_plot_pkey" PRIMARY KEY ("case_id","plot_id")
);

CREATE TABLE "pac_anomaly_case_parcel" (
    "case_id" UUID NOT NULL,
    "parcel_id" UUID NOT NULL,

    CONSTRAINT "pac_anomaly_case_parcel_pkey" PRIMARY KEY ("case_id","parcel_id")
);

CREATE TABLE "pac_anomaly_evidence" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "answer_id" UUID,
    "quality" "PacEvidenceQuality" NOT NULL DEFAULT 'TO_ASSESS',
    "quality_note" TEXT,
    "assessed_by" UUID,
    "assessed_at" TIMESTAMP(3),
    "position_confirmed_by" UUID,
    "position_confirmed_at" TIMESTAMP(3),
    "position_version" INTEGER,
    "added_by" UUID,
    "by_delegation" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pac_anomaly_evidence_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "pac_anomaly_event" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "from_value" TEXT,
    "to_value" TEXT,
    "note" TEXT,
    "changed_by" UUID,
    "by_delegation" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pac_anomaly_event_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "pac_anomaly_case_campaign_id_state_idx" ON "pac_anomaly_case"("campaign_id", "state");

CREATE INDEX "pac_anomaly_case_org_id_state_due_date_idx" ON "pac_anomaly_case"("org_id", "state", "due_date");

CREATE INDEX "pac_anomaly_case_plot_plot_id_idx" ON "pac_anomaly_case_plot"("plot_id");

CREATE INDEX "pac_anomaly_case_parcel_parcel_id_idx" ON "pac_anomaly_case_parcel"("parcel_id");

CREATE INDEX "pac_anomaly_evidence_document_id_idx" ON "pac_anomaly_evidence"("document_id");

CREATE UNIQUE INDEX "pac_anomaly_evidence_case_id_document_id_key" ON "pac_anomaly_evidence"("case_id", "document_id");

CREATE INDEX "pac_anomaly_event_case_id_created_at_idx" ON "pac_anomaly_event"("case_id", "created_at");

CREATE UNIQUE INDEX "compliance_deadline_pac_case_id_key" ON "compliance_deadline"("pac_case_id");

CREATE INDEX "pac_campaign_request_case_id_idx" ON "pac_campaign_request"("case_id");

ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_pac_case_id_fkey" FOREIGN KEY ("pac_case_id") REFERENCES "pac_anomaly_case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pac_campaign_request" ADD CONSTRAINT "pac_campaign_request_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "pac_anomaly_case"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "pac_anomaly_case" ADD CONSTRAINT "pac_anomaly_case_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pac_anomaly_case" ADD CONSTRAINT "pac_anomaly_case_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "pac_campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pac_anomaly_case" ADD CONSTRAINT "pac_anomaly_case_assignee_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "pac_anomaly_case" ADD CONSTRAINT "pac_anomaly_case_due_document_id_fkey" FOREIGN KEY ("due_document_id") REFERENCES "company_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "pac_anomaly_case" ADD CONSTRAINT "pac_anomaly_case_outcome_document_id_fkey" FOREIGN KEY ("outcome_document_id") REFERENCES "company_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "pac_anomaly_case" ADD CONSTRAINT "pac_anomaly_case_grant_id_fkey" FOREIGN KEY ("grant_id") REFERENCES "access_grant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "pac_anomaly_case_plot" ADD CONSTRAINT "pac_anomaly_case_plot_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "pac_anomaly_case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pac_anomaly_case_plot" ADD CONSTRAINT "pac_anomaly_case_plot_plot_id_fkey" FOREIGN KEY ("plot_id") REFERENCES "field_plot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pac_anomaly_case_parcel" ADD CONSTRAINT "pac_anomaly_case_parcel_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "pac_anomaly_case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pac_anomaly_case_parcel" ADD CONSTRAINT "pac_anomaly_case_parcel_parcel_id_fkey" FOREIGN KEY ("parcel_id") REFERENCES "land_parcel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pac_anomaly_evidence" ADD CONSTRAINT "pac_anomaly_evidence_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pac_anomaly_evidence" ADD CONSTRAINT "pac_anomaly_evidence_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "pac_anomaly_case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pac_anomaly_evidence" ADD CONSTRAINT "pac_anomaly_evidence_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "company_document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pac_anomaly_event" ADD CONSTRAINT "pac_anomaly_event_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "pac_anomaly_event" ADD CONSTRAINT "pac_anomaly_event_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "pac_anomaly_case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The history of a case is never changed: by the trigger for everyone, and the application role
-- keeps only SELECT and INSERT on it (as scripts/db/roles.ts does at its next run).
CREATE OR REPLACE FUNCTION pac_anomaly_event_deny_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%: updates are not allowed (history of a CAP anomaly case)', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER pac_anomaly_event_immutable
  BEFORE UPDATE ON "pac_anomaly_event"
  FOR EACH ROW
  EXECUTE PROCEDURE pac_anomaly_event_deny_update();

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name = 'pac_anomaly_event'
              AND privilege_type IN ('UPDATE', 'DELETE')
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE UPDATE, DELETE ON public.%I FROM %I', r.table_name, r.grantee);
  END LOOP;
END $$;
