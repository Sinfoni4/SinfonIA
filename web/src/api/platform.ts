/** The platform console (FE7, docs/PROGETTO_FRONTEND_V2.md §5), as the API returns it. */

import { ORGANIZATION_TYPE_LABELS as TYPE_LABELS, type OrganizationType } from './organization';

import type { SectorFeatureInfo } from './client';

export { TYPE_LABELS, type OrganizationType };

export type OrganizationStatus = 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED' | 'PENDING_DELETION';

/** Types in the order of the select: the most common first. */
export const TYPES: OrganizationType[] = [
  'COMPANY',
  'COOPERATIVE',
  'NETWORK',
  'CONSORTIUM',
  'TRADE_ASSOCIATION',
  'ASSOCIATION',
  'PROFESSIONAL_FIRM',
  'CAA',
  'OTHER',
];

export const STATUS_LABELS: Record<OrganizationStatus, string> = {
  ACTIVE: 'attiva',
  SUSPENDED: 'sospesa',
  DEACTIVATED: 'disattivata',
  PENDING_DELETION: 'in cancellazione',
};

export type OrganizationRow = {
  id: string;
  name: string;
  type: OrganizationType;
  status: OrganizationStatus;
  /** A02: the sector module. */
  module: string;
  /** A03: common functions turned off (absent: older server). */
  disabledFeatures?: string[];
  /** Functions of the sector on in the dashboard; only those of `module` count. */
  enabledFeatures?: string[];
  /** Functions of the sector on in the Mini App (absent: older server). */
  miniAppFeatures?: string[];
  /** M10b-2: functions of the sector its administrator may turn on (absent: older server). */
  availableFeatures?: string[];
  /** M10b-2: common functions only the platform turns on and off. */
  lockedFeatures?: string[];
  createdAt: string;
  members: number;
  practices: number;
  lastActivityAt: string | null;
};

/** SPE F3b: who reads the fuel invoices of an organization, with its shadow comparison. */
export type ExciseReading = {
  orgId: string;
  reader: 'LEGACY' | 'SPE';
  autoValidateOcr: boolean;
  shadow: {
    total: number;
    same: number;
    better: number;
    worse: number;
    documents: number;
    failed: number;
    ready: boolean;
  };
};

/** A3-1: who works in the console, seen by the owner alone. */
export type PlatformStaffMember = {
  userId: string;
  email: string;
  staff: 'OWNER' | 'TECHNICIAN';
  entered: boolean;
  factorActive: boolean;
  inOrganization: boolean;
};
export type PlatformStaff = { people: PlatformStaffMember[]; maxTechnicians: number };

export type OrganizationPage = {
  items: OrganizationRow[];
  total: number;
  page: number;
  totalPages: number;
};

export type OrganizationDetail = OrganizationRow & {
  scheduledExport: boolean;
  webhook: boolean;
  deactivatedAt: string | null;
  administrators: Array<{ email: string | null; since: string }>;
  pendingInvitations: number;
  /** AGX-02: missing from a server older than the identifiers. */
  identifiers?: {
    taxCode: string | null;
    vatNumber: string | null;
    externalRefs: Record<string, string>;
  };
  /** When the logo of the Mini App last changed; null without one (absent: older server). */
  logoUpdatedAt?: string | null;
  /** Fase 1C: the activities declared in the company profile, never the details; null: none. */
  profileActivities?: Array<{ id: string; label: string }> | null;
  /** Fase 1D: modules suggested by the declared activities, never switched on by themselves. */
  moduleSuggestions?: Array<{
    code: string;
    title: string;
    becauseOf: string[];
    on: boolean;
  }> | null;
};

export type PlatformAuditRow = {
  id: string;
  at: string;
  action: string;
  actorEmail: string | null;
  organization: { id: string; name: string | null } | null;
  targetEmail: string | null;
  details: Partial<
    Record<
      | 'name'
      | 'type'
      | 'reason'
      | 'via'
      | 'module'
      | 'organization'
      | 'feature'
      | 'featureLabel'
      | 'channel'
      | 'reader',
      string
    >
  > & {
    disabledFeatures?: string[];
    enabledFeatures?: string[];
    enabled?: boolean;
  };
};

/** A02: the sector modules (src/modules on the server). */
export const MODULES = ['generic', 'music', 'agri', 'artisan'] as const;
export type ModuleId = (typeof MODULES)[number];
export const MODULE_LABELS: Record<ModuleId, string> = {
  generic: 'Generico',
  music: 'Musica e spettacolo',
  agri: 'Agricoltura',
  artisan: 'Artigianato',
};

/** A03: the functions the platform can turn off for one organization. */
export const FEATURES = [
  'ai_chat',
  'documents',
  'deadlines',
  'assistance',
  'exports',
  'delegations',
  'network_stats',
] as const;
export type Feature = (typeof FEATURES)[number];
export const FEATURE_LABELS: Record<Feature, string> = {
  ai_chat: 'Assistente IA nella chat',
  documents: 'Documenti e lettura automatica',
  deadlines: 'Scadenze e promemoria',
  assistance: 'Richieste di assistenza',
  exports: 'Esportazioni',
  delegations: 'Deleghe tra organizzazioni',
  network_stats: 'Statistiche di rete',
};

/** Short names for the columns of the console's table of functions. */
export const FEATURE_SHORT_LABELS: Record<Feature, string> = {
  ai_chat: 'IA',
  documents: 'Documenti',
  deadlines: 'Scadenze',
  assistance: 'Assistenza',
  exports: 'Export',
  delegations: 'Deleghe',
  network_stats: 'Statistiche',
};

/** GET /platform/features: the common functions and those of each sector. */
export type FeatureCatalog = {
  common: Array<{ id: Feature; label: string }>;
  sector: Array<SectorFeatureInfo & { modules: string[] }>;
};

export function moduleLabel(id: string): string {
  return (MODULE_LABELS as Record<string, string>)[id] ?? id;
}

/** Voce 17: memberships of an organization as the console sees them (names and states only). */
export type OrganizationLink = {
  relationId: string;
  orgId: string;
  name: string;
  status: 'PENDING' | 'ACTIVE';
  since: string;
};

export type OrganizationLinks = {
  isNetwork: boolean;
  members: OrganizationLink[];
  networks: OrganizationLink[];
};

export const LINK_STATUS_LABELS: Record<OrganizationLink['status'], string> = {
  PENDING: 'in attesa di conferma',
  ACTIVE: 'aderente',
};

export type PlatformAuditPage = {
  items: PlatformAuditRow[];
  total: number;
  page: number;
  totalPages: number;
};

/** A fresh code that confirms a critical action (G2). */
/** A3-2: a new code of the authenticator app, or a recovery code. */
export type Verification = { code: string };

export function organizationsQuery(filters: {
  page: number;
  search: string;
  type: OrganizationType | '';
  status: OrganizationStatus | '';
  /** A02: only the organizations of this sector module. */
  module?: ModuleId | '';
  /** Rows per page, 25 when absent. */
  limit?: number;
}): string {
  const params = new URLSearchParams({
    page: String(filters.page),
    limit: String(filters.limit ?? 25),
  });
  if (filters.search.trim()) params.set('search', filters.search.trim());
  if (filters.type) params.set('type', filters.type);
  if (filters.status) params.set('status', filters.status);
  if (filters.module) params.set('module', filters.module);
  return `/platform/organizations?${params.toString()}`;
}

/** «: <reason>» when the action has one. */
function because(row: PlatformAuditRow): string {
  return row.details.reason ? `: ${row.details.reason}` : '';
}

/** What happened, in one Italian sentence. */
export function describePlatformAction(row: PlatformAuditRow): string {
  const org = row.organization ? `«${row.organization.name ?? 'organizzazione eliminata'}»` : '';
  switch (row.action) {
    case 'ORGANIZATION_CREATED':
      return `Creata l'organizzazione ${org}${
        row.details.type && row.details.type in TYPE_LABELS
          ? ` (${TYPE_LABELS[row.details.type as OrganizationType].toLowerCase()})`
          : ''
      }${
        // Fase IMP-2: created by the import of a network or a CAA.
        row.details.via === 'import' && row.details.organization
          ? `, dall'import di «${row.details.organization}»`
          : ''
      }`;
    case 'FIRST_ADMIN_INVITED':
      return `Invitato il primo amministratore di ${org}`;
    case 'ADMIN_INVITED':
      return `Invitato un altro amministratore di ${org}`;
    case 'PLATFORM_ACCESS_REQUESTED':
      return `Chiesto l'accesso in lettura a ${org}`;
    case 'PLATFORM_ACCESS_ACCEPTED':
      return `Accesso in lettura concesso da ${org}`;
    case 'PLATFORM_ACCESS_REFUSED':
      return `Accesso in lettura rifiutato da ${org}`;
    case 'PLATFORM_ACCESS_WITHDRAWN':
      return `Ritirata la richiesta di accesso a ${org}`;
    case 'PLATFORM_ACCESS_CLOSED':
      return row.actorEmail
        ? `Chiuso l'accesso in lettura a ${org}`
        : `Accesso in lettura chiuso da ${org}`;
    case 'ORGANIZATION_SUSPENDED':
      return row.details.via === 'import' && row.details.organization
        ? `Sospesa ${org}: invito dell'import ritirato da «${row.details.organization}»`
        : `Sospesa ${org}${row.details.reason ? `: ${row.details.reason}` : ''}`;
    case 'PLANT_PRODUCT_CREATED':
      return `Catalogo prodotti: aggiunto ${row.details.name ?? ''}`;
    case 'PLANT_PRODUCT_UPDATED':
      return `Catalogo prodotti: modificato ${row.details.name ?? ''} (da verificare di nuovo)`;
    case 'PLANT_PRODUCT_ARCHIVED':
      return `Catalogo prodotti: archiviato ${row.details.name ?? ''}`;
    case 'PLANT_PRODUCT_LABEL_ADDED':
      return `Catalogo prodotti: nuova etichetta di ${row.details.name ?? ''}`;
    case 'PLANT_PRODUCTS_VERIFIED':
      return 'Catalogo prodotti: prodotti segnati come verificati';
    case 'PLANT_PRODUCTS_IMPORTED':
      return 'Catalogo prodotti: import da file';
    case 'PLANT_PRODUCTS_OFFICIAL_IMPORTED':
      return 'Catalogo prodotti: import del file del Ministero della Salute';
    case 'EXCISE_RATES_CREATED':
      return `${row.details.name ?? 'Aliquote accise'}: caricata come bozza`;
    case 'EXCISE_RATES_DELETED':
      return `${row.details.name ?? 'Aliquote accise'}: bozza eliminata`;
    case 'EXCISE_RATES_SUBMITTED':
      return `${row.details.name ?? 'Aliquote accise'}: inviata in revisione`;
    case 'EXCISE_RATES_RETURNED':
      return `${row.details.name ?? 'Aliquote accise'}: rimandata in bozza${because(row)}`;
    case 'EXCISE_RATES_REJECTED':
      return `${row.details.name ?? 'Aliquote accise'}: respinta${because(row)}`;
    case 'EXCISE_RATES_PUBLISHED':
      return `${row.details.name ?? 'Aliquote accise'}: pubblicata`;
    case 'EXCISE_READING_CHANGED':
      return `Lettura fatture accise di ${org}: ${
        row.details.reader === 'SPE' ? 'SPE' : 'lettore di prima'
      }${row.details.enabled ? ', validazione automatica OCR accesa' : ''}`;
    case 'EXCISE_SUPPLIER_CREATED':
      return `Fornitori carburante: aggiunto ${row.details.name ?? ''}`;
    case 'EXCISE_SUPPLIER_UPDATED':
      return `Fornitori carburante: modificato ${row.details.name ?? ''}`;
    case 'EXCISE_SUPPLIER_ARCHIVED':
      return `Fornitori carburante: archiviato ${row.details.name ?? ''}`;
    case 'EXCISE_SUPPLIER_RESTORED':
      return `Fornitori carburante: ripristinato ${row.details.name ?? ''}`;
    case 'PAC_RULE_CREATED':
      return `Regole PAC: nuova regola ${row.details.name ?? ''}`;
    case 'PAC_RULE_VERSION_CREATED':
      return `Regole PAC: nuova versione ${row.details.name ?? ''}${because(row)}`;
    case 'PAC_RULE_DRAFT_DELETED':
      return `Regole PAC: eliminata la bozza ${row.details.name ?? ''}`;
    case 'PAC_RULE_SUBMITTED':
      return `Regole PAC: inviata in revisione ${row.details.name ?? ''}`;
    case 'PAC_RULE_RETURNED':
      return `Regole PAC: riportata in bozza ${row.details.name ?? ''}${because(row)}`;
    case 'PAC_RULE_REJECTED':
      return `Regole PAC: respinta ${row.details.name ?? ''}${because(row)}`;
    case 'PAC_RULE_PUBLISHED':
      return `Regole PAC: pubblicata ${row.details.name ?? ''}${because(row)}`;
    case 'PAC_RULE_RETIRED':
      return `Regole PAC: ritirata ${row.details.name ?? ''}${because(row)}`;
    case 'PAC_RULE_CASE_CREATED':
      return `Regole PAC: nuovo caso campione ${row.details.name ?? ''}`;
    case 'PAC_RULE_CASE_UPDATED':
      return `Regole PAC: modificato il caso campione ${row.details.name ?? ''}`;
    case 'PAC_RULE_CASE_ARCHIVED':
      return `Regole PAC: archiviato il caso campione ${row.details.name ?? ''}`;
    case 'ORGANIZATION_REACTIVATED':
      return `Riattivata ${org}`;
    case 'ORGANIZATION_MODULES_CHANGED': {
      const off = (row.details.disabledFeatures ?? [])
        .map((f) => (FEATURE_LABELS as Record<string, string>)[f] ?? f)
        .join(', ');
      return `Modulo di ${org}: ${moduleLabel(row.details.module ?? '')}${
        off ? `; spente: ${off}` : '; tutte le funzioni attive'
      }`;
    }
    case 'ORGANIZATION_FEATURE_CHANGED': {
      const name =
        row.details.featureLabel ??
        (FEATURE_LABELS as Record<string, string>)[row.details.feature ?? ''] ??
        row.details.feature ??
        'Una funzione';
      const where =
        row.details.channel === 'miniapp'
          ? ' nella Mini App'
          : row.details.channel === 'dashboard'
            ? ' nella dashboard'
            : '';
      return `${name} ${row.details.enabled ? 'accesa' : 'spenta'}${where} per ${org}`;
    }
    case 'ORGANIZATION_FEATURE_ACCESS_CHANGED':
      return `${row.details.featureLabel ?? 'Una funzione'}: ${
        row.details.enabled ? 'affidata all’amministratore' : 'riservata alla piattaforma'
      } per ${org}`;
    case 'ORGANIZATION_IDENTIFIERS_CHANGED':
      return `Dati identificativi di ${org} aggiornati`;
    case 'ORGANIZATION_LOGO_CHANGED':
      return `Logo di ${org} caricato`;
    case 'ORGANIZATION_LOGO_REMOVED':
      return `Logo di ${org} tolto`;
    case 'USAGE_EVENT_REVERSED':
      return `Stornato un consumo di ${org}${row.details.reason ? `: ${row.details.reason}` : ''}`;
    case 'NETWORK_INVITATION_SENT':
      return `Invitata ${row.details.organization ? `«${row.details.organization}»` : "un'organizzazione"} ad aderire alla rete ${org}`;
    case 'PLATFORM_OWNER_SET':
      return `${row.targetEmail ?? 'Una persona'} è ora il Titolare della piattaforma`;
    case 'PLATFORM_TECHNICIAN_APPOINTED':
      return `${row.targetEmail ?? 'Una persona'} è ora un Tecnico della piattaforma`;
    case 'PLATFORM_TECHNICIAN_REVOKED':
      return `${row.targetEmail ?? 'Una persona'} non è più un Tecnico della piattaforma`;
    case 'PLATFORM_FACTOR_ACTIVATED':
      return `${row.targetEmail ?? 'Una persona'} ha attivato l’app di autenticazione`;
    case 'PLATFORM_FACTOR_RESET':
      return `App di autenticazione di ${row.targetEmail ?? 'una persona'} azzerata: va attivata di nuovo`;
    case 'PLATFORM_FACTOR_LOCKED':
      return `Troppi codici sbagliati per ${row.targetEmail ?? 'una persona'}: console ferma per 15 minuti`;
    case 'PLATFORM_RECOVERY_CODE_USED':
      return `${row.targetEmail ?? 'Una persona'} ha usato un codice di recupero`;
    case 'PLATFORM_RECOVERY_CODES_RENEWED':
      return `${row.targetEmail ?? 'Una persona'} ha generato nuovi codici di recupero`;
    // Before A3-1.
    case 'PLATFORM_ADMIN_GRANTED':
      return `${row.targetEmail ?? 'Una persona'} è ora gestore della piattaforma`;
    case 'PLATFORM_ADMIN_REVOKED':
      return `${row.targetEmail ?? 'Una persona'} non è più gestore della piattaforma`;
    default:
      return row.action.toLowerCase().replace(/_/g, ' ');
  }
}
