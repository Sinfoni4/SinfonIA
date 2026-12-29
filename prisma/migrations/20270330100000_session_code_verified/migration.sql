-- V2 (docs/consolidamento/PIANO.md): when the person of a session proved their email with a code.
-- The platform console asks for a recent one; a session opened by a chat has none. One empty
-- column: the open sessions stay open, and the console asks once for a new login.
-- Rollback: prisma/rollback/20270330100000_session_code_verified.down.sql
ALTER TABLE "session" ADD COLUMN "code_verified_at" TIMESTAMP(3);
