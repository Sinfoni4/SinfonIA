-- A3-1 (docs/consolidamento/A3_PIANO.md): one owner of the platform at most, whoever writes.
-- Rollback: prisma/rollback/20270401110000_platform_owner_single.down.sql
CREATE UNIQUE INDEX "user_one_platform_owner"
  ON "user"("platform_role") WHERE "platform_role" = 'PLATFORM_OWNER';
