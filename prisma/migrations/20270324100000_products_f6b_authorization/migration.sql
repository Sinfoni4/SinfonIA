-- SPE F6b: the authorization of a plant protection product, from the open data of the Ministry of
-- Health. Empty for what does not come from there. A new nullable column rewrites no row.
CREATE TYPE "PlantProductAuthorization" AS ENUM ('AUTHORIZED', 'EXPIRED', 'REVOKED', 'SUSPENDED');

ALTER TABLE "plant_product"
  ADD COLUMN "authorization" "PlantProductAuthorization",
  ADD COLUMN "authorization_state" TEXT,
  ADD COLUMN "authorization_expires_on" DATE,
  ADD COLUMN "revoked_on" DATE;

-- Only a product of the catalog of the platform has it: a company never declares one.
ALTER TABLE "plant_product"
  ADD CONSTRAINT "plant_product_authorization_catalog_only" CHECK (
    "authorization" IS NOT NULL AND "org_id" IS NULL
    OR "authorization" IS NULL AND "authorization_state" IS NULL
      AND "authorization_expires_on" IS NULL AND "revoked_on" IS NULL
  );
