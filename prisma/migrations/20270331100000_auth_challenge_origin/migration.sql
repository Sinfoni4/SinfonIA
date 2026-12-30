-- V2 (docs/consolidamento/PIANO.md): the login codes of an email are counted by origin too, so who
-- asks for them in the place of a person does not keep that person out. Only a keyed fingerprint
-- of email and network, never the address; emptied after an hour. One empty column and its index.
-- Rollback: prisma/rollback/20270331100000_auth_challenge_origin.down.sql
ALTER TABLE "auth_challenge" ADD COLUMN "origin_hash" TEXT;

CREATE INDEX "auth_challenge_origin_hash_idx" ON "auth_challenge"("origin_hash");
