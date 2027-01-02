import { hasRegister, SECTOR_FEATURE_IDS } from '../../modules/registry.js';

import {
  ROLE_PERMISSIONS,
  sectorPermissionOf,
  type CustomPermissions,
  type Permission,
} from './permissions.js';

import type { OrganizationType, UserRole } from '@prisma/client';

/**
 * Fase 6B (spec «PAC Ready + Quaderno Digitale», §2): ready-made starting points for a custom
 * role. A template only fills the form «Nuovo ruolo»: what is created is an ordinary custom role
 * (B2) that the administrator can rename and change, and that never gives more than its base role.
 *
 * A4-3 (docs/consolidamento/A4_PIANO.md, «I modelli»): each type of organization is offered its
 * own. The ones limited to an area arrive with A4-4.
 */
export type RoleTemplateId =
  | 'admin_office'
  | 'department_operator'
  | 'reader'
  | 'agronomist'
  | 'reviewer'
  | 'official'
  | 'help_desk'
  | 'caa_manager'
  | 'caa_operator'
  | 'director'
  | 'worker_member'
  | 'other_member'
  | 'coordinator'
  | 'professional'
  | 'secretariat'
  | 'auditor'
  | 'read_only';

export type RoleTemplate = {
  id: RoleTemplateId;
  name: string;
  description: string;
  baseRole: UserRole;
  permissions: CustomPermissions;
  /** The types of organization it is offered to; missing: to all of them. */
  types?: readonly OrganizationType[];
  /** Without this permission (a function of another sector) the template has no meaning. */
  needs?: Permission;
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

/** The same permissions, but only on one's own practices and the ones assigned to the person. */
const PERSONAL_PRACTICES: CustomPermissions = {
  'practice.create': 'own',
  'practice.read': 'assigned',
  'practice.comment': 'assigned',
  'practice.transition': 'own',
  'attachment.create': 'own',
  'attachment.read': 'assigned',
  'attachment.validate': 'own',
};

const ALL_PRACTICES: readonly Permission[] = [
  'practice.create',
  'practice.read',
  'practice.transition',
  'practice.comment',
  'practice.note',
  'practice.cancel',
  'practice.prioritize',
  'practice.assign',
  'attachment.create',
  'attachment.read',
  'attachment.validate',
];

/** Whoever works, not only reads, may ask the assistant and ask for help. */
const HELP: readonly Permission[] = ['ai.execute', 'assistance.request'];

const COMMUNICATIONS: readonly Permission[] = [
  'communications.read',
  'communications.send',
  'communications.reply',
];

/** The registers of the sectors (not the pages of their own), for reading and writing. */
const REGISTERS: readonly Permission[] = SECTOR_FEATURE_IDS.filter(hasRegister).flatMap((f) => [
  `${f}.read` as const,
  `${f}.manage` as const,
]);

/** What the director of a cooperative leaves to its administrators: people, delegations, settings. */
const ADMINISTRATORS_ONLY: readonly Permission[] = [
  'members.read',
  'members.manage',
  'organization.manage',
  'network.manage',
  'memberships.manage',
  'grant.issue',
  'grant.beneficiaries',
];

function without(baseRole: UserRole, left: readonly Permission[]): CustomPermissions {
  const out = { ...ROLE_PERMISSIONS[baseRole] };
  for (const permission of left) delete out[permission];
  return out;
}

const COMPANIES: readonly OrganizationType[] = ['COMPANY', 'OTHER'];
const ASSOCIATIONS: readonly OrganizationType[] = [
  'TRADE_ASSOCIATION',
  'ASSOCIATION',
  'CONSORTIUM',
];
/** Where a field book is kept: a cooperative farms like a company. */
const FARMS: readonly OrganizationType[] = [...COMPANIES, 'COOPERATIVE'];

const DELEGATION_NOTE =
  'Per lavorare su un’azienda la persona va anche indicata nella delega ricevuta, da «Deleghe».';

export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  {
    id: 'admin_office',
    name: 'Ufficio amministrativo',
    description:
      'Lavora su tutte le pratiche, l’archivio, le scadenze, i rifiuti e il rimborso accise, e li esporta. Niente altri registri, persone, deleghe o impostazioni.',
    baseRole: 'OPERATOR',
    types: COMPANIES,
    permissions: pick('OPERATOR', [
      ...ALL_PRACTICES,
      ...HELP,
      'practice.export',
      'document.read',
      'document.create',
      'document.validate',
      'document.manage',
      'document.export',
      'compliance.read',
      'compliance.manage',
      'waste_records.read',
      'waste_records.manage',
      'waste_records.export',
      'excise_refund.read',
      'excise_refund.manage',
      'excise_refund.export',
    ]),
    note: 'Esporta le proprie pratiche: per quelle di tutta l’azienda usa la casella «Export» della persona.',
  },
  {
    id: 'department_operator',
    name: 'Operatore di reparto',
    description:
      'Compila i registri e l’HACCP; vede e commenta le pratiche proprie o assegnate. Non esporta.',
    baseRole: 'OPERATOR',
    types: COMPANIES,
    permissions: {
      ...PERSONAL_PRACTICES,
      ...pick('OPERATOR', [...HELP, ...REGISTERS, 'food_safety.read', 'food_safety.manage']),
    },
  },
  {
    id: 'reader',
    name: 'Lettore / revisore',
    description:
      'Legge tutto ciò che legge un operatore: pratiche, archivio, scadenze, comunicazioni e moduli. Non scrive e non esporta.',
    baseRole: 'OPERATOR',
    types: COMPANIES,
    permissions: readsOf('OPERATOR'),
  },
  {
    id: 'agronomist',
    name: 'Agronomo',
    description:
      'Legge, scrive ed esporta il quaderno di campagna; legge terreni, campagne PAC, documenti e scadenze. Niente pratiche, comunicazioni, persone o deleghe.',
    baseRole: 'OPERATOR',
    types: FARMS,
    needs: 'field_book.read',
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
    types: FARMS,
    needs: 'field_book.read',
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
    id: 'official',
    name: 'Funzionario / consulente',
    description:
      'Lavora sulle pratiche proprie o assegnate e sulle aziende che hanno dato una delega. Nessun altro dato dell’organizzazione.',
    baseRole: 'OPERATOR',
    types: ASSOCIATIONS,
    permissions: { ...PERSONAL_PRACTICES, ...pick('OPERATOR', [...HELP, 'grant.use']) },
    note: DELEGATION_NOTE,
  },
  {
    id: 'help_desk',
    name: 'Operatore di sportello',
    description:
      'Risponde alle richieste di assistenza, scrive e legge le comunicazioni, lavora sulle pratiche proprie o assegnate.',
    baseRole: 'OPERATOR',
    types: ASSOCIATIONS,
    permissions: {
      ...PERSONAL_PRACTICES,
      ...pick('OPERATOR', [...HELP, ...COMMUNICATIONS, 'assistance.manage']),
    },
    note: 'Chi scrive le comunicazioni pubblica anche i bandi per le imprese associate.',
  },
  {
    id: 'caa_manager',
    name: 'Responsabile operativo',
    description:
      'Lavora su tutte le pratiche e sulle aziende assistite con delega; scrive le comunicazioni e pubblica i bandi. Niente persone, deleghe da concedere o impostazioni.',
    baseRole: 'OPERATOR',
    types: ['CAA'],
    permissions: pick('OPERATOR', [...ALL_PRACTICES, ...HELP, ...COMMUNICATIONS, 'grant.use']),
    note: DELEGATION_NOTE,
  },
  {
    id: 'caa_operator',
    name: 'Operatore CAA',
    description:
      'Lavora sulle aziende assistite per cui è nominato e sulle pratiche proprie o assegnate.',
    baseRole: 'OPERATOR',
    types: ['CAA'],
    permissions: { ...PERSONAL_PRACTICES, ...pick('OPERATOR', [...HELP, 'grant.use']) },
    note: DELEGATION_NOTE,
  },
  {
    id: 'director',
    name: 'Direttore',
    description:
      'Lavora su tutto, compresi i documenti riservati, il registro attività e l’approvazione delle accise. Niente persone, adesioni, deleghe da concedere e impostazioni.',
    baseRole: 'ADMIN',
    types: ['COOPERATIVE'],
    permissions: without('ADMIN', ADMINISTRATORS_ONLY),
  },
  {
    id: 'worker_member',
    name: 'Socio lavoratore',
    description:
      'Vede e compila solo le cose proprie: pratiche, documenti, scadenze e voci dei registri. Legge le comunicazioni.',
    baseRole: 'MEMBER',
    types: ['COOPERATIVE'],
    permissions: pick('MEMBER', [
      ...HELP,
      ...REGISTERS,
      'practice.create',
      'practice.read',
      'practice.comment',
      'attachment.create',
      'attachment.read',
      'attachment.validate',
      'document.read',
      'document.create',
      'compliance.read',
      'communications.read',
    ]),
  },
  {
    id: 'other_member',
    name: 'Socio non lavoratore',
    description: 'Legge le comunicazioni; manda e rivede i propri documenti. Nient’altro.',
    baseRole: 'MEMBER',
    types: ['COOPERATIVE'],
    permissions: pick('MEMBER', ['communications.read', 'document.read', 'document.create']),
  },
  {
    id: 'coordinator',
    name: 'Coordinatore',
    description:
      'Lavora sulle pratiche della rete, vede le statistiche aggregate, scrive le comunicazioni e pubblica i bandi. Nessun dato delle singole imprese.',
    baseRole: 'OPERATOR',
    types: ['NETWORK'],
    permissions: pick('OPERATOR', [...ALL_PRACTICES, ...HELP, ...COMMUNICATIONS, 'network.stats']),
  },
  {
    id: 'professional',
    name: 'Professionista',
    description:
      'Lavora sulle aziende che hanno dato una delega allo studio e sulle pratiche proprie o assegnate.',
    baseRole: 'OPERATOR',
    types: ['PROFESSIONAL_FIRM'],
    permissions: { ...PERSONAL_PRACTICES, ...pick('OPERATOR', [...HELP, 'grant.use']) },
    note: DELEGATION_NOTE,
  },
  {
    id: 'secretariat',
    name: 'Segreteria',
    description:
      'Tiene in ordine l’archivio, le scadenze e le richieste di assistenza. Niente pratiche, e non esporta.',
    baseRole: 'OPERATOR',
    types: ['PROFESSIONAL_FIRM'],
    permissions: pick('OPERATOR', [
      ...HELP,
      'document.read',
      'document.create',
      'document.validate',
      'document.manage',
      'compliance.read',
      'compliance.manage',
      'assistance.manage',
    ]),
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
 * The templates for an organization: the ones of its type, with only the permissions `shown` keeps
 * (the sector functions built for its sector), as in the catalog of «Nuovo ruolo».
 */
export function roleTemplatesFor(
  type: OrganizationType,
  shown: (permission: string) => boolean,
): RoleTemplate[] {
  return ROLE_TEMPLATES.filter(
    (t) => (!t.types || t.types.includes(type)) && (!t.needs || shown(t.needs)),
  )
    .map((t) => ({
      ...t,
      permissions: Object.fromEntries(Object.entries(t.permissions).filter(([p]) => shown(p))),
    }))
    .filter((t) => Object.keys(t.permissions).length > 0);
}
