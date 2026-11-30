-- Fase 2D: communications of a network to its member companies, their reading and the answers;
-- the company may refuse a network's informative communications. Additions only.

-- CreateEnum
CREATE TYPE "CommunicationKind" AS ENUM ('SERVICE', 'INFO');

-- AlterTable
ALTER TABLE "organization_relation" ADD COLUMN     "info_communications" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "communication" (
    "id" UUID NOT NULL,
    "sender_org_id" UUID NOT NULL,
    "created_by" UUID,
    "kind" "CommunicationKind" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "confidential" BOOLEAN NOT NULL DEFAULT false,
    "withdrawn_at" TIMESTAMP(3),
    "withdrawn_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "communication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "communication_recipient" (
    "id" UUID NOT NULL,
    "communication_id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "read_at" TIMESTAMP(3),
    "read_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "communication_recipient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "communication_reply" (
    "id" UUID NOT NULL,
    "communication_id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "author_id" UUID,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "communication_reply_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "communication_sender_org_id_created_at_idx" ON "communication"("sender_org_id", "created_at");

-- CreateIndex
CREATE INDEX "communication_recipient_org_id_created_at_idx" ON "communication_recipient"("org_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "communication_recipient_communication_id_org_id_key" ON "communication_recipient"("communication_id", "org_id");

-- CreateIndex
CREATE INDEX "communication_reply_communication_id_created_at_idx" ON "communication_reply"("communication_id", "created_at");

-- AddForeignKey
ALTER TABLE "communication" ADD CONSTRAINT "communication_sender_org_id_fkey" FOREIGN KEY ("sender_org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "communication_recipient" ADD CONSTRAINT "communication_recipient_communication_id_fkey" FOREIGN KEY ("communication_id") REFERENCES "communication"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "communication_recipient" ADD CONSTRAINT "communication_recipient_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "communication_reply" ADD CONSTRAINT "communication_reply_communication_id_fkey" FOREIGN KEY ("communication_id") REFERENCES "communication"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "communication_reply" ADD CONSTRAINT "communication_reply_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

