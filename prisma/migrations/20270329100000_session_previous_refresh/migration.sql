-- M11 (docs/mobile/PIANO_M11.md, scelta 1a): the refresh token replaced by the last renewal, still
-- accepted while the new one has never been used, for 24 hours at most: the answer of a renewal can
-- get lost when a phone loses the network. Two empty columns; the open sessions stay open.
-- Rollback: prisma/rollback/20270329100000_session_previous_refresh.down.sql
ALTER TABLE "session" ADD COLUMN "previous_token_hash" TEXT;
ALTER TABLE "session" ADD COLUMN "previous_token_at" TIMESTAMP(3);
