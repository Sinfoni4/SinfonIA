-- A4-3: an invitation may carry a custom role, so the person enters already within its limits.
-- Optional: the invitations already sent keep only their base role.
-- Rollback: prisma/rollback/20270405100000_invitation_custom_role.down.sql

-- AlterTable
ALTER TABLE "invitation" ADD COLUMN     "custom_role_id" UUID;

-- CreateIndex
CREATE INDEX "invitation_custom_role_id_idx" ON "invitation"("custom_role_id");

-- A role still named by an invitation cannot disappear: the person would enter without its limits.
-- NO ACTION, not RESTRICT: deleting a whole organization deletes both in the same statement.
-- AddForeignKey
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_custom_role_id_fkey" FOREIGN KEY ("custom_role_id") REFERENCES "org_role"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- As for the memberships (20261107090000_b2_custom_roles): only a role of the same organization,
-- built on the base role of the invitation.
CREATE TRIGGER invitation_custom_role_match
  BEFORE INSERT OR UPDATE OF "custom_role_id", "role", "org_id" ON "invitation"
  FOR EACH ROW EXECUTE FUNCTION enforce_membership_custom_role();
