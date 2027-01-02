-- Rollback of 20270405100000_invitation_custom_role. The invitations that carry a custom role are
-- withdrawn first: accepted without it, they would give the whole base role.
UPDATE "invitation" SET "revoked_at" = now()
 WHERE "custom_role_id" IS NOT NULL AND "accepted_at" IS NULL AND "revoked_at" IS NULL;
DROP TRIGGER IF EXISTS invitation_custom_role_match ON "invitation";
ALTER TABLE "invitation" DROP CONSTRAINT IF EXISTS "invitation_custom_role_id_fkey";
DROP INDEX IF EXISTS "invitation_custom_role_id_idx";
ALTER TABLE "invitation" DROP COLUMN IF EXISTS "custom_role_id";
