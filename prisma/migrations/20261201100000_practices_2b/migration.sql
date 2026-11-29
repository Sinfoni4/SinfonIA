-- Fase 2B: drafts and cancelled practices, priority, comments and internal notes.
-- Only additions: no existing practice changes state.

-- AlterEnum
ALTER TYPE "PracticeStatus" ADD VALUE 'DRAFT';
ALTER TYPE "PracticeStatus" ADD VALUE 'CANCELLED';

-- CreateEnum
CREATE TYPE "PracticePriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');

-- AlterTable
ALTER TABLE "practice" ADD COLUMN "priority" "PracticePriority" NOT NULL DEFAULT 'NORMAL',
ADD COLUMN "cancelled_at" TIMESTAMP(3),
ADD COLUMN "cancelled_by" UUID,
ADD COLUMN "cancel_reason" TEXT;

-- CreateTable
CREATE TABLE "practice_comment" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "practice_id" UUID NOT NULL,
    "author_id" UUID,
    "actor_org_id" UUID,
    "internal" BOOLEAN NOT NULL DEFAULT false,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "withdrawn_at" TIMESTAMP(3),
    "withdrawn_by" UUID,

    CONSTRAINT "practice_comment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "practice_comment_tenant_id_practice_id_created_at_idx" ON "practice_comment"("tenant_id", "practice_id", "created_at");

-- AddForeignKey
ALTER TABLE "practice_comment" ADD CONSTRAINT "practice_comment_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practice_comment" ADD CONSTRAINT "practice_comment_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "practice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practice_comment" ADD CONSTRAINT "practice_comment_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
