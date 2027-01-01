-- Rollback of 20270403100000_platform_access: nobody of the platform reads a company any more.
DROP TABLE IF EXISTS "platform_access_view";
DROP FUNCTION IF EXISTS platform_access_view_immutable();
DROP TABLE IF EXISTS "platform_access";
DROP TYPE IF EXISTS "PlatformAccessStatus";
