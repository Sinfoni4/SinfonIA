-- Rollback of 20270401100000_platform_owner_role: PostgreSQL does not remove a value of a type.
-- Nobody keeps it, so the previous version of the program never meets it; the value stays, unused.
UPDATE "user" SET "platform_role" = 'NONE' WHERE "platform_role" = 'PLATFORM_OWNER';
