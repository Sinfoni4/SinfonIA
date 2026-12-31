import { tenantScopeKey } from './permissions.js';

import type { Permission } from './permissions.js';
import type { UserRole } from '@prisma/client';

/**
 * Fase 6B: the members of a role who receive the notices addressed to it (a Prisma `membership`
 * filter). For administrators, only those who can still manage the organization: an ADMIN
 * narrowed by a custom role without «organization.manage» (for example an auditor) does not
 * receive them. Notices addressed to a person by name are not affected.
 */
export function noticeRoleWhere(role: UserRole) {
  if (role !== 'ADMIN') return { role };
  return administratorWho('organization.manage');
}

/** The administrators who still have a permission on the whole organization. */
export function administratorWho(permission: Permission) {
  return {
    role: 'ADMIN' as const,
    OR: [
      { customRoleId: null },
      { customRole: { permissions: { has: tenantScopeKey(permission) } } },
    ],
  };
}
