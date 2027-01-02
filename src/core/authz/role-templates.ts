import {
  ROLE_PERMISSIONS,
  sectorPermissionOf,
  type CustomPermissions,
  type Permission,
} from './permissions.js';

import type { UserRole } from '@prisma/client';

/**
 * Fase 6B (spec «PAC Ready + Quaderno Digitale», §2): ready-made starting points for a custom
 * role. A template only fills the form «Nuovo ruolo»: what is created is an ordinary custom role
 * (B2) that the administrator can rename and change, and that never gives more than its base role.
 */
export type RoleTemplateId = 'agronomist' | 'reviewer' | 'auditor' | 'read_only';

export type RoleTemplate = {
  id: RoleTemplateId;
  name: string;
  description: string;
  baseRole: UserRole;
  permissions: CustomPermissions;
  /** A note shown with the template, e.g. a permission that is given person by person. */
  note?: string;
};

/** Every reading permission of a base role, with its scope; writing ones are left out. */
function readsOf(baseRole: UserRole, extra: readonly Permission[] = []): CustomPermissions {
  const ceiling = ROLE_PERMISSIONS[baseRole];
  const out: CustomPermissions = {};
  for (const [permission, scope] of Object.entries(ceiling) as Array<
    [Permission, NonNullable<CustomPermissions[Permission]>]
  >) {
    const sector = sectorPermissionOf(permission);
    const reading = sector ? sector.operation === 'read' : permission.endsWith('.read');
    if (reading || extra.includes(permission)) out[permission] = scope;
  }
  return out;
}

function pick(baseRole: UserRole, permissions: readonly Permission[]): CustomPermissions {
  const ceiling = ROLE_PERMISSIONS[baseRole];
  const out: CustomPermissions = {};
  for (const permission of permissions) {
    const scope = ceiling[permission];
    if (scope) out[permission] = scope;
  }
  return out;
}

export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  {
    id: 'agronomist',
    name: 'Agronomo',
    description:
      'Legge, scrive ed esporta il quaderno di campagna; legge terreni, campagne PAC, documenti e scadenze. Niente pratiche, comunicazioni, persone o deleghe.',
    baseRole: 'OPERATOR',
    permissions: pick('OPERATOR', [
      'field_book.read',
      'field_book.manage',
      'field_book.export',
      'land.read',
      'pac_campaign.read',
      'document.read',
      'document.create',
      'compliance.read',
      'communications.read',
      'ai.execute',
    ]),
  },
  {
    id: 'reviewer',
    name: 'Revisore del quaderno',
    description:
      'Legge il quaderno di campagna e conferma o rimanda indietro le voci; legge terreni, documenti e scadenze. Non scrive e non esporta.',
    baseRole: 'OPERATOR',
    permissions: pick('OPERATOR', [
      'field_book.read',
      'field_book.review',
      'land.read',
      'document.read',
      'compliance.read',
      'communications.read',
    ]),
    note: 'Per rivedere le voci di tutti, dai alla persona anche «Revisione di tutto il quaderno» dalla sua scheda.',
  },
  {
    id: 'auditor',
    name: 'Auditor',
    description:
      'Vede tutto in sola lettura, compresi il registro attività, i consumi e i documenti riservati; non cambia nulla e non esporta. Non riceve gli avvisi per gli amministratori.',
    baseRole: 'ADMIN',
    permissions: readsOf('ADMIN', ['audit.read', 'network.stats', 'document.confidential']),
  },
  {
    id: 'read_only',
    name: 'Sola lettura',
    description:
      'Vede solo le proprie pratiche, i propri documenti, le scadenze e le comunicazioni. Non scrive.',
    baseRole: 'MEMBER',
    permissions: readsOf('MEMBER'),
  },
];

/**
 * The templates for an organization: only the permissions `shown` keeps (the sector functions
 * built for its sector), as in the catalog of «Nuovo ruolo».
 */
export function roleTemplatesFor(shown: (permission: string) => boolean): RoleTemplate[] {
  return ROLE_TEMPLATES.map((t) => ({
    ...t,
    permissions: Object.fromEntries(Object.entries(t.permissions).filter(([p]) => shown(p))),
  })).filter((t) => Object.keys(t.permissions).length > 0);
}
