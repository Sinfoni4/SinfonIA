-- AlterEnum
ALTER TYPE "ComplianceCategory" ADD VALUE 'VITIVINICOLO';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "PacRuleScope" ADD VALUE 'WINE_REGISTER';
ALTER TYPE "PacRuleScope" ADD VALUE 'WINE_HARVEST';
ALTER TYPE "PacRuleScope" ADD VALUE 'WINE_PRODUCTION';
ALTER TYPE "PacRuleScope" ADD VALUE 'WINE_STOCK';
ALTER TYPE "PacRuleScope" ADD VALUE 'WINE_OTHER';

-- AlterEnum
ALTER TYPE "RuleDomain" ADD VALUE 'WINE';

-- AlterTable
ALTER TABLE "compliance_deadline" ADD COLUMN     "wine_obligation_id" UUID;

-- CreateTable
CREATE TABLE "wine_obligation" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "unsure" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wine_obligation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "wine_obligation_org_id_rule_id_year_key" ON "wine_obligation"("org_id", "rule_id", "year");

-- CreateIndex
CREATE UNIQUE INDEX "compliance_deadline_wine_obligation_id_key" ON "compliance_deadline"("wine_obligation_id");

-- AddForeignKey
ALTER TABLE "compliance_deadline" ADD CONSTRAINT "compliance_deadline_wine_obligation_id_fkey" FOREIGN KEY ("wine_obligation_id") REFERENCES "wine_obligation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wine_obligation" ADD CONSTRAINT "wine_obligation_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

