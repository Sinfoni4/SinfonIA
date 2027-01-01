import { tenantScopeKey } from './permissions.js';

import type { Permission } from './permissions.js';
import type { UserRole } from '@prisma/client';

/**
 * Fase 6B: the members of a role who receive the notices addressed to it (a Prisma `membership`
 * filter). For administrators, only those who can still manage the organization: an ADMIN
 * narrowed by a custom role without «organization.manage» (for example an auditor) does not
 * receive them. Notices addressed to a person by name are not affected.
 *
 * A4-1: a notice of a module also says which permission it needs (`reads`), so who cannot open
 * the module with their custom role does not hear about it either.
 */
export function noticeRoleWhere(role: UserRole, reads?: Permission) {
  const module = reads ? [whoHas(reads)] : [];
  if (role !== 'ADMIN') return { role, AND: module };
  return { ...administratorWho('organization.manage'), AND: module };
}

/** No custom role, or one that gives the permission on the whole organization. */
function whoHas(permission: Permission) {
  return {
    OR: [
      { customRoleId: null },
      { customRole: { permissions: { has: tenantScopeKey(permission) } } },
    ],
  };
}

/** The administrators who still have a permission on the whole organization. */
export function administratorWho(permission: Permission) {
  return { role: 'ADMIN' as const, ...whoHas(permission) };
}
