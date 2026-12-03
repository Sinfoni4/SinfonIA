-- Fase 4A-1: catalog of plant products (platform and company) and the versions of their labels.

-- CreateEnum
CREATE TYPE "PlantProductKind" AS ENUM ('FITOSANITARIO', 'CONCIME', 'ALTRO');

-- CreateEnum
CREATE TYPE "ProductVerification" AS ENUM ('UNVERIFIED', 'VERIFIED');

-- CreateTable
CREATE TABLE "plant_product" (
    "id" UUID NOT NULL,
    "org_id" UUID,
    "registration_number" TEXT,
    "name" TEXT NOT NULL,
    "holder" TEXT,
    "formulation" TEXT,
    "active_substances" TEXT,
    "kind" "PlantProductKind" NOT NULL,
    "source" TEXT,
    "verification" "ProductVerification" NOT NULL DEFAULT 'UNVERIFIED',
    "verified_at" TIMESTAMP(3),
    "verified_by" UUID,
    "created_by" UUID,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plant_product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plant_product_label" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "valid_from" DATE,
    "source" TEXT NOT NULL,
    "notes" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plant_product_label_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "plant_product_org_id_archived_at_idx" ON "plant_product"("org_id", "archived_at");

-- CreateIndex
CREATE INDEX "plant_product_registration_number_idx" ON "plant_product"("registration_number");

-- CreateIndex
CREATE UNIQUE INDEX "plant_product_label_product_id_version_key" ON "plant_product_label"("product_id", "version");

-- AddForeignKey
ALTER TABLE "plant_product" ADD CONSTRAINT "plant_product_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plant_product_label" ADD CONSTRAINT "plant_product_label_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "plant_product"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One product per registration number in the catalog of the platform.
CREATE UNIQUE INDEX "plant_product_catalog_registration_key" ON "plant_product"("registration_number")
  WHERE "org_id" IS NULL AND "registration_number" IS NOT NULL;

-- A version of a label is never changed: by the trigger for everyone, and the application role
-- keeps only SELECT and INSERT on it (as scripts/db/roles.ts does at its next run).
CREATE OR REPLACE FUNCTION plant_product_label_deny_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%: updates are not allowed (label versions)', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER plant_product_label_immutable
  BEFORE UPDATE ON "plant_product_label"
  FOR EACH ROW
  EXECUTE PROCEDURE plant_product_label_deny_update();

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT grantee, table_name FROM information_schema.role_table_grants
            WHERE table_schema = 'public'
              AND table_name = 'plant_product_label'
              AND privilege_type IN ('UPDATE', 'DELETE')
              AND grantee NOT IN (current_user, 'PUBLIC')
  LOOP
    EXECUTE format('REVOKE UPDATE, DELETE ON public.%I FROM %I', r.table_name, r.grantee);
  END LOOP;
END $$;
