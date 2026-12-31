-- A3-1 (docs/consolidamento/A3_PIANO.md): the owner of the platform («Titolare»). The value that
-- exists already, PLATFORM_ADMIN, becomes the technician («Tecnico»): no row changes.
-- Alone in its migration: PostgreSQL uses a new value only after the transaction that adds it.
-- Rollback: prisma/rollback/20270401100000_platform_owner_role.down.sql
ALTER TYPE "PlatformRole" ADD VALUE 'PLATFORM_OWNER';
