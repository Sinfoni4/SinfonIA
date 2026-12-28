-- Rollback of 20270329100000_session_previous_refresh. The sessions stay open; a renewal whose
-- answer got lost asks again for a login.
ALTER TABLE "session" DROP COLUMN "previous_token_at";
ALTER TABLE "session" DROP COLUMN "previous_token_hash";
