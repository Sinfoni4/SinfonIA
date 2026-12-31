-- A3-2 (docs/consolidamento/A3_PIANO.md): the second factor of who works in the platform console.
-- The secret of the app is encrypted with a key that is only on the server (PLATFORM_FACTOR_KEY);
-- of the recovery codes only a keyed fingerprint is kept. Additions only.
-- Rollback: prisma/rollback/20270402100000_platform_second_factor.down.sql
CREATE TABLE "platform_second_factor" (
  "user_id"          UUID PRIMARY KEY REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "secret_encrypted" TEXT NOT NULL,
  "confirmed_at"     TIMESTAMPTZ(6),
  "last_used_step"   BIGINT,
  "failed_attempts"  INTEGER NOT NULL DEFAULT 0,
  "locked_until"     TIMESTAMPTZ(6),
  "created_at"       TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);

CREATE TABLE "platform_recovery_code" (
  "id"         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"    UUID NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "code_hash"  TEXT NOT NULL,
  "used_at"    TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX "platform_recovery_code_code_hash_key" ON "platform_recovery_code"("code_hash");
CREATE INDEX "platform_recovery_code_user_id_idx" ON "platform_recovery_code"("user_id");

ALTER TABLE "session" ADD COLUMN "second_factor_at" TIMESTAMPTZ(6);
