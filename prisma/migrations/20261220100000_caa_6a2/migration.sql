-- Fase 6A-2: the company chooses, in a delegation that covers its CAP campaigns, whether its
-- overdue CAP deadlines are reminded to the delegate too (off until it turns it on).
ALTER TABLE "access_grant" ADD COLUMN "remind_overdue" BOOLEAN NOT NULL DEFAULT false;

-- Fase 6A-2: whether a company receives the informative communications of a sender it is not a
-- member of (a CAA it delegated); the service ones always arrive. No row: it receives them.
CREATE TABLE "communication_preference" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "sender_org_id" UUID NOT NULL,
    "info_communications" BOOLEAN NOT NULL DEFAULT true,
    "updated_by" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "communication_preference_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "communication_preference_org_id_sender_org_id_key" ON "communication_preference"("org_id", "sender_org_id");
CREATE INDEX "communication_preference_sender_org_id_idx" ON "communication_preference"("sender_org_id");

ALTER TABLE "communication_preference" ADD CONSTRAINT "communication_preference_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "communication_preference" ADD CONSTRAINT "communication_preference_sender_org_id_fkey" FOREIGN KEY ("sender_org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
