-- Fase 5E-1: the package a company delivers to whom it delegated its CAP campaign (a CAA): the
-- dossier and the files of the documents it cites, with a manifest. Prepared, approved by an
-- administrator of the company, received when an approved person of the delegate downloads it;
-- withdrawn before that. The ZIP is kept in the storage of the company, with its SHA-256.
CREATE TYPE "PacPackageState" AS ENUM ('PREPARED', 'APPROVED', 'RECEIVED', 'WITHDRAWN');

CREATE TABLE "pac_package" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "grant_id" UUID NOT NULL,
    "recipient_name" TEXT NOT NULL,
    "state" "PacPackageState" NOT NULL DEFAULT 'PREPARED',
    "file_name" TEXT NOT NULL,
    "storage_path" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "files" INTEGER NOT NULL,
    "manifest" JSONB NOT NULL,
    "prepared_by" UUID,
    "by_delegation" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approved_by" UUID,
    "approved_at" TIMESTAMP(3),
    "received_by" UUID,
    "received_at" TIMESTAMP(3),
    "withdrawn_by" UUID,
    "withdrawn_at" TIMESTAMP(3),
    "withdraw_reason" TEXT,

    CONSTRAINT "pac_package_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "pac_package_campaign_id_created_at_idx" ON "pac_package"("campaign_id", "created_at");
CREATE INDEX "pac_package_grant_id_state_idx" ON "pac_package"("grant_id", "state");
CREATE INDEX "pac_package_org_id_sha256_idx" ON "pac_package"("org_id", "sha256");

ALTER TABLE "pac_package" ADD CONSTRAINT "pac_package_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pac_package" ADD CONSTRAINT "pac_package_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "pac_campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pac_package" ADD CONSTRAINT "pac_package_grant_id_fkey" FOREIGN KEY ("grant_id") REFERENCES "access_grant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Fase 5E-1: the receipt of a package is a proof of the delivery too, besides an archive document.
ALTER TABLE "pac_campaign" ADD COLUMN "delivery_package_id" UUID;
ALTER TABLE "pac_campaign" ADD CONSTRAINT "pac_campaign_delivery_package_id_fkey" FOREIGN KEY ("delivery_package_id") REFERENCES "pac_package"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "pac_campaign_event" ADD COLUMN "package_id" UUID;
