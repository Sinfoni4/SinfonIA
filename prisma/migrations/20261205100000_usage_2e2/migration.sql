-- Fase 2E-2: new kinds of usage (notices delivered, communications, activations) and monthly
-- quotas set by the platform, with the warnings already sent. Additions only; nothing is blocked.

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "UsageKind" ADD VALUE 'NOTIFICATION_SENT';
ALTER TYPE "UsageKind" ADD VALUE 'COMMUNICATION_SENT';
ALTER TYPE "UsageKind" ADD VALUE 'MODULE_ACTIVATED';

-- CreateTable
CREATE TABLE "usage_quota" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" "UsageKind" NOT NULL,
    "monthly_limit" INTEGER NOT NULL,
    "updated_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "usage_quota_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_quota_warning" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" "UsageKind" NOT NULL,
    "period" TEXT NOT NULL,
    "threshold" SMALLINT NOT NULL,
    "used" INTEGER NOT NULL,
    "quota" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "usage_quota_warning_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "usage_quota_tenant_id_kind_key" ON "usage_quota"("tenant_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "usage_quota_warning_tenant_id_kind_period_threshold_key" ON "usage_quota_warning"("tenant_id", "kind", "period", "threshold");

-- AddForeignKey
ALTER TABLE "usage_quota" ADD CONSTRAINT "usage_quota_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_quota_warning" ADD CONSTRAINT "usage_quota_warning_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

