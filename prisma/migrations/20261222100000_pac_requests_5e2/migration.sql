-- Fase 5E-2: requests on a CAP campaign, from whom the company delegated it to (a CAA) or from a
-- person of the company: a text, an item of the checklist and a date if wanted. The company answers
-- with a document of the archive (uploaded there if new) or a note; only who opened a request
-- closes it. Reminders the day before the date and on the date, each once.
CREATE TYPE "PacCampaignRequestState" AS ENUM ('OPEN', 'ANSWERED', 'CLOSED');

CREATE TABLE "pac_campaign_request" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "item_id" UUID,
    "message" TEXT NOT NULL,
    "due_date" DATE,
    "state" "PacCampaignRequestState" NOT NULL DEFAULT 'OPEN',
    "opened_by" UUID,
    "opener_org_id" UUID NOT NULL,
    "grant_id" UUID,
    "by_delegation" BOOLEAN NOT NULL DEFAULT false,
    "answered_at" TIMESTAMP(3),
    "closed_by" UUID,
    "closed_at" TIMESTAMP(3),
    "close_note" TEXT,
    "reminded_before_at" TIMESTAMPTZ,
    "reminded_due_at" TIMESTAMPTZ,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pac_campaign_request_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "pac_campaign_request_answer" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "document_id" UUID,
    "note" TEXT,
    "answered_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pac_campaign_request_answer_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "pac_campaign_request_campaign_id_created_at_idx" ON "pac_campaign_request"("campaign_id", "created_at");
CREATE INDEX "pac_campaign_request_org_id_state_due_date_idx" ON "pac_campaign_request"("org_id", "state", "due_date");
CREATE INDEX "pac_campaign_request_answer_request_id_created_at_idx" ON "pac_campaign_request_answer"("request_id", "created_at");

ALTER TABLE "pac_campaign_request" ADD CONSTRAINT "pac_campaign_request_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pac_campaign_request" ADD CONSTRAINT "pac_campaign_request_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "pac_campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pac_campaign_request" ADD CONSTRAINT "pac_campaign_request_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "pac_checklist_item"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "pac_campaign_request" ADD CONSTRAINT "pac_campaign_request_grant_id_fkey" FOREIGN KEY ("grant_id") REFERENCES "access_grant"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "pac_campaign_request_answer" ADD CONSTRAINT "pac_campaign_request_answer_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pac_campaign_request_answer" ADD CONSTRAINT "pac_campaign_request_answer_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "pac_campaign_request"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pac_campaign_request_answer" ADD CONSTRAINT "pac_campaign_request_answer_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "company_document"("id") ON DELETE SET NULL ON UPDATE CASCADE;
