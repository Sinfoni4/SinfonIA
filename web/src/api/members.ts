/** Members and invitations of the organization, as the API returns them (src/core/identity). */

import type { Role } from './client';

export type MembershipStatus = 'ACTIVE' | 'SUSPENDED' | 'REVOKED';
export type PersonStatus = 'ACTIVE' | 'SUSPENDED' | 'DISABLED';

export type Member = {
  userId: string;
  role: Role;
  status: MembershipStatus;
  personStatus: PersonStatus;
  /** Null for accounts created by the chat, which have no real email. */
  email: string | null;
  since: string;
  revokedAt: string | null;
  /** Organization-wide scopes granted by an ADMIN, as `<permission>:tenant`. */
  extraPermissions: string[];
  receivesScheduledExport: boolean;
  /** B2: the custom role of the membership (missing on an older backend). */
  customRole?: { id: string; name: string } | null;
};

// --- B2: custom roles ---------------------------------------------------------------------------

export type PermissionScope = 'own' | 'assigned' | 'tenant';

/** Permissions that a custom role may give on own and assigned practices (as the backend). */
export const ASSIGNABLE = ['practice.read', 'attachment.read'];

export type CustomRole = {
  id: string;
  name: string;
  baseRole: Role;
  permissions: Record<string, PermissionScope>;
  /** Active members who have it. */
  members: number;
};

/** Fase 6B: a ready-made starting point for «Nuovo ruolo», as GET /roles/templates returns it. */
export type RoleTemplate = {
  id: string;
  name: string;
  description: string;
  baseRole: Role;
  permissions: Record<string, PermissionScope>;
  note?: string;
};

/** What each base role allows, as GET /roles/catalog returns it. */
export type RoleCatalog = Record<Role, Record<string, PermissionScope>>;

/** The permissions of the catalog in plain Italian; unknown ones show their code. */
export const PERMISSION_LABELS: Record<string, string> = {
  'practice.create': 'Creare pratiche',
  'practice.read': 'Vedere le pratiche',
  'practice.export': 'Esportare le pratiche',
  'field_book.review': 'Revisionare il quaderno di campagna',
  'practice.transition': 'Cambiare lo stato delle pratiche',
  'practice.delete': 'Eliminare le proprie pratiche',
  'practice.assign': 'Assegnare le pratiche',
  'practice.comment': 'Commentare le pratiche',
  'practice.note': 'Scrivere e leggere le note interne delle pratiche',
  'practice.cancel': 'Annullare le pratiche (con il motivo)',
  'practice.prioritize': 'Impostare la priorità delle pratiche',
  'attachment.create': 'Caricare documenti',
  'attachment.read': 'Vedere i documenti',
  'attachment.validate': 'Verificare i dati letti dai documenti',
  'document.read': "Vedere l'archivio dei documenti",
  'document.create': "Caricare documenti nell'archivio",
  'document.validate': "Verificare i documenti dell'archivio",
  'document.manage': "Gestire i documenti dell'archivio",
  'document.confidential': 'Vedere i documenti riservati agli amministratori',
  'document.export': "Esportare l'elenco dell'archivio",
  'excise_refund.approve': 'Approvare la dichiarazione del rimborso accise',
  'ai.execute': "Usare l'assistente IA",
  'ai.traces.read': "Vedere l'uso dell'assistente IA",
  'compliance.read': 'Vedere le scadenze',
  'compliance.manage': 'Gestire le scadenze',
  'audit.read': 'Vedere il registro delle attività',
  'members.read': 'Vedere le persone',
  'members.manage': 'Gestire persone e ruoli',
  'organization.manage': "Impostazioni dell'organizzazione",
  'assistance.request': 'Chiedere assistenza',
  'assistance.manage': 'Gestire le richieste di assistenza',
  'network.manage': 'Gestire rete e aderenti',
  'network.stats': 'Vedere le statistiche di rete',
  'memberships.manage': 'Gestire le adesioni alle reti',
  'grant.issue': 'Concedere deleghe',
  'grant.beneficiaries': 'Indicare le persone delle deleghe ricevute',
  'grant.use': 'Usare le deleghe ricevute',
};

/**
 * Permissions on things of the whole organization: given entirely or not at all, never «solo le
 * proprie». The same list of src/core/authz/permissions.ts (tests/own-scope.a4.test.ts).
 */
export const WHOLE_ONLY: ReadonlySet<string> = new Set([
  'practice.note',
  'document.confidential',
  'ai.traces.read',
  'audit.read',
  'members.read',
  'members.manage',
  'organization.manage',
  'assistance.manage',
  'network.manage',
  'network.stats',
  'memberships.manage',
  'grant.issue',
  'grant.beneficiaries',
  'communications.send',
  'communications.read',
  'communications.reply',
  'excise_refund.approve',
  'waste_records.export',
  'food_safety.export',
  'winery.export',
  'excise_refund.export',
]);

/** The names of the sector functions (src/modules/sector-features.ts), for their permissions. */
export const SECTOR_LABELS: Record<string, string> = {
  risk_assessment: 'Documento di valutazione dei rischi',
  field_book: 'Quaderno di campagna',
  cap_file: 'Fascicolo e scadenze PAC',
  farm_fuel: 'Carburante agricolo',
  organic_certification: 'Certificazioni BIO',
  training_safety: 'Formazione e sicurezza',
  trade_licenses: 'Abilitazioni e patentini',
  land: 'Terreni',
  pac_campaign: 'Campagne PAC',
  grants: 'Bandi e contributi',
  business_startup: 'Avvio e variazioni d’impresa',
  waste_records: 'Rifiuti e RENTRI',
  food_safety: 'HACCP e autocontrollo',
  winery: 'Cantina e registri vitivinicoli',
  excise_refund: 'Rimborso accise gasolio',
};

const OPERATION_LABELS: Record<string, string> = {
  read: 'leggere',
  manage: 'scrivere',
  export: 'esportare',
};

/**
 * A4-2: what an export permission needs beside it (a file holds what its author may read); null
 * for the others. The server refuses a role that exports what it does not read.
 */
export function readNeededBy(permission: string): string | null {
  return permission.endsWith('.export') && permission !== 'practice.export'
    ? permission.replace(/export$/, 'read')
    : null;
}

export const SCOPE_LABELS: Record<PermissionScope, string> = {
  tenant: "tutta l'organizzazione",
  assigned: 'proprie e assegnate',
  own: 'solo le proprie',
};

export function permissionLabel(permission: string): string {
  const label = PERMISSION_LABELS[permission];
  if (label) return label;
  const [feature, operation] = permission.split('.');
  const name = SECTOR_LABELS[feature ?? ''];
  const verb = OPERATION_LABELS[operation ?? ''];
  return name && verb ? `${name}: ${verb}` : permission;
}

export type InvitationStatus = 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED';

export type Invitation = {
  id: string;
  email: string;
  role: Role;
  status: InvitationStatus;
  expiresAt: string;
  createdAt: string;
};

export const ROLES: Role[] = ['ADMIN', 'OPERATOR', 'MEMBER'];

/** Role names with a capital letter, for selects and table cells. */
export const ROLE_NAMES: Record<Role, string> = {
  ADMIN: 'Amministratore',
  OPERATOR: 'Operatore',
  MEMBER: 'Collaboratore',
};

export const ROLE_HINTS: Record<Role, string> = {
  ADMIN: 'tutto, comprese le persone',
  OPERATOR: "pratiche e scadenze dell'azienda",
  MEMBER: 'solo le proprie pratiche',
};

export const INVITATION_LABELS: Record<InvitationStatus, string> = {
  PENDING: 'in attesa',
  ACCEPTED: 'accettato',
  REVOKED: 'revocato',
  EXPIRED: 'scaduto',
};

/** The state of a member in one word: the membership first, then the person's account. */
export function memberState(member: Pick<Member, 'status' | 'personStatus'>): {
  label: string;
  active: boolean;
} {
  if (member.status === 'REVOKED') return { label: 'revocato', active: false };
  if (member.status === 'SUSPENDED') return { label: 'sospeso', active: false };
  if (member.personStatus !== 'ACTIVE') return { label: 'account disattivato', active: false };
  return { label: 'attivo', active: true };
}

/** An OPERATOR allowed by an ADMIN to export the whole organization (D5). */
export function exportsWholeOrganization(member: Pick<Member, 'extraPermissions'>): boolean {
  return member.extraPermissions.includes('practice.export:tenant');
}

/** Fase 4B: an OPERATOR allowed by an ADMIN to review the field book of the whole company. */
export function reviewsFieldBook(member: Pick<Member, 'extraPermissions'>): boolean {
  return member.extraPermissions.includes('field_book.review:tenant');
}

/** The invitation token of an acceptance link (`/app/invito#<token>`), if any. */
export function tokenFromHash(hash: string): string {
  return hash.replace(/^#/, '').trim();
}

/** The address of the acceptance page for a token, on this same site. */
export function invitationLink(origin: string, token: string): string {
  return `${origin}/app/invito#${token}`;
}
