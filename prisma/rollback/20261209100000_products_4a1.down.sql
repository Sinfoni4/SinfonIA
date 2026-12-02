-- Rollback of 20261209100000_products_4a1: removes the catalog of products and their labels (all
-- lost). Entries of the field book keep the product name they were written with.
-- Redeploy the previous release first and take an encrypted backup.
DROP TABLE IF EXISTS "plant_product_label";
DROP FUNCTION IF EXISTS plant_product_label_deny_update();
DROP TABLE IF EXISTS "plant_product";
DROP TYPE IF EXISTS "ProductVerification";
DROP TYPE IF EXISTS "PlantProductKind";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261209100000_products_4a1';
