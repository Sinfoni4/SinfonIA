import type { PrismaTx } from '../../data/types/prisma.js';
import type { UserRole } from '@prisma/client';

const RANK: Record<UserRole, number> = { MEMBER: 0, OPERATOR: 1, ADMIN: 2 };

/**
 * The membership an accepted invitation gives to someone already in SinfonIA (V2). It never takes
 * anything away from who already works in the organization: an administrator who opens an
 * invitation as a collaborator stays an administrator (and the organization never loses its last
 * one this way), and the same role keeps its custom role with its limits. A higher role, or a
 * membership that was not active, starts clean, as a change of role does, with the custom role of
 * the invitation if it gives one.
 */
export async function applyInvitedMembership(
  tx: PrismaTx,
  input: { userId: string; orgId: string; role: UserRole; customRoleId: string | null },
): Promise<void> {
  const { userId, orgId, role, customRoleId } = input;
  // Locked: a revocation or a change of role at the same moment comes before or after, not between.
  const [current] = await tx.$queryRaw<Array<{ role: UserRole; status: string }>>`
    SELECT "role"::text AS "role", "status"::text AS "status" FROM "membership"
     WHERE "user_id" = ${userId}::uuid AND "org_id" = ${orgId}::uuid
       FOR UPDATE`;
  if (current?.status === 'ACTIVE' && RANK[role] <= RANK[current.role]) return;
  await tx.membership.upsert({
    where: { userId_orgId: { userId, orgId } },
    create: { userId, orgId, role, customRoleId, invitedBy: null },
    update: {
      role,
      status: 'ACTIVE',
      revokedAt: null,
      revokedBy: null,
      revocationReason: null,
      // B2: a custom role is built on the previous role, so only the one of the invitation (A4-3)
      // stays; D5: the extra permissions of the previous role go too.
      customRoleId,
      extraPermissions: [],
      scheduledExportSince: null,
    },
  });
}
