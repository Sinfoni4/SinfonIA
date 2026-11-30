-- Fase 3C: crop plans per campaign; draft lines change, approved versions never do.

-- CreateEnum
CREATE TYPE "CropStart" AS ENUM ('SEMINA', 'TRAPIANTO');

-- CreateTable
CREATE TABLE "crop_plan" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "campaign" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crop_plan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "crop_plan_line" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "plot_id" UUID NOT NULL,
    "crop" TEXT NOT NULL,
    "variety" TEXT,
    "area" INTEGER NOT NULL,
    "start" "CropStart",
    "start_date" DATE,
    "harvest_date" DATE,
    "notes" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crop_plan_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "crop_plan_version" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "lines" JSONB NOT NULL,
    "approved_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crop_plan_version_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "crop_plan_org_id_campaign_key" ON "crop_plan"("org_id", "campaign");

-- CreateIndex
CREATE INDEX "crop_plan_line_plan_id_idx" ON "crop_plan_line"("plan_id");

-- CreateIndex
CREATE INDEX "crop_plan_line_plot_id_idx" ON "crop_plan_line"("plot_id");

-- CreateIndex
CREATE INDEX "crop_plan_version_org_id_idx" ON "crop_plan_version"("org_id");

-- CreateIndex
CREATE UNIQUE INDEX "crop_plan_version_plan_id_version_key" ON "crop_plan_version"("plan_id", "version");

-- AddForeignKey
ALTER TABLE "crop_plan" ADD CONSTRAINT "crop_plan_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crop_plan_line" ADD CONSTRAINT "crop_plan_line_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "crop_plan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crop_plan_line" ADD CONSTRAINT "crop_plan_line_plot_id_fkey" FOREIGN KEY ("plot_id") REFERENCES "field_plot"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crop_plan_version" ADD CONSTRAINT "crop_plan_version_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "crop_plan"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- An approved version is never changed: by the trigger for everyone, and the application role
-- keeps only SELECT and INSERT on it (as scripts/db/roles.ts does at its next run).
CREATE OR REPLACE FUNCTION crop_plan_version_deny_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%: updates are not allowed (approved crop plan)', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER crop_plan_version_immutable
  BEFORE UPDATE ON "crop_plan_version"
  FOR EACH ROW
  EXECUTE PROCEDURE crop_plan_version_deny_update();

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name = 'crop_plan_version'
              AND privilege_type IN ('UPDATE', 'DELETE')
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE UPDATE, DELETE ON public.%I FROM %I', r.table_name, r.grantee);
  END LOOP;
END $$;
