/** Home numbers, activity log, assistant usage and settings of the organization (FE6). */

import { ROLE_LABELS, type Role } from './client';
import {
  CATEGORY_LABELS,
  CERTAINTY_LABELS,
  type DeadlineCategory,
  type DeadlineCertainty,
} from './compliance';
import {
  PRIORITY_LABELS,
  STATE_LABELS,
  type PracticePriority,
  type PracticeState,
} from './practices';
import { USAGE_LABELS, type UsageKind } from './usage';

export type Summary = {
  practices: { total: number; byStatus: Record<PracticeState, number> };
  deadlines: {
    overdue: number;
    dueSoon: number;
    upcoming: Array<{
      id: string;
      title: string;
      category: DeadlineCategory;
      dueDate: string;
      daysLeft: number;
      /** Fase 1B; missing on older APIs: confirmed. */
      certainty?: DeadlineCertainty;
    }>;
  };
  documents: {
    toReview: number;
    unreadable: number;
    items: Array<{
      attachmentId: string;
      practiceId: string;
      practiceName: string;
      fileName: string;
      reason: 'review' | 'unreadable';
    }>;
  };
  recentPractices: Array<{ id: string; name: string; status: PracticeState; updatedAt: string }>;
  /** Practices opened and documents received per day (Italy), the last 90 days, oldest first. */
  activity?: Array<{ date: string; practices: number; documents: number }>;
};

/** Practices still in progress: neither completed nor failed. */
export function openPractices(summary: Summary): number {
  const s = summary.practices.byStatus;
  return s.CREATED + s.VALIDATED + s.SUBMITTED;
}

// --- activity log ----------------------------------------------------------------------------

export type AuditPerson = {
  userId: string;
  email: string | null;
  /** Fase DEL-ATT: not a member, acted through a delegation (to an organization, or to them). */
  delegate?: { organization: string | null };
};

/** A person as the activity names them: «email (CAA Demo, per delega)» for a delegate. */
export function personLabel(person: AuditPerson): string {
  const name = person.email ?? 'account della chat';
  if (!person.delegate) return name;
  return person.delegate.organization
    ? `${name} (${person.delegate.organization}, per delega)`
    : `${name} (per delega)`;
}

export type AuditEvent = {
  id: string;
  at: string;
  type: string;
  actor: AuditPerson | null;
  target: AuditPerson | null;
  practice: { id: string; name: string | null } | null;
  period: string | null;
  details: Partial<
    Record<
      | 'role'
      | 'demo'
      | 'from'
      | 'to'
      | 'permission'
      | 'channel'
      | 'scope'
      | 'rows'
      | 'category'
      | 'dueDate'
      | 'name'
      | 'frequency'
      | 'scheduledExport'
      | 'byPlatform'
      | 'outcome'
      | 'topic'
      | 'unassigned'
      | 'organization'
      | 'by'
      | 'operations'
      | 'action'
      | 'subState'
      | 'cleared'
      | 'taxCode'
      | 'vatNumber'
      | 'expectedKey'
      | 'ref'
      | 'miniAppBackground'
      // Fase 2B: a practice saved as a draft; a withdrawn internal note.
      | 'draft'
      | 'internal'
      // Fase 2C: a deadline that follows a document or a practice; the quiet hours.
      | 'source'
      | 'quietHours'
      | 'quietFrom'
      | 'quietTo'
      // Fase 2C-2: reminder and «sollecito» days (as text), operators reminded.
      | 'reminderDays'
      | 'overdueDays'
      | 'remindOperators'
      // Fase 2D: kind of a communication, confidential, informative ones received.
      | 'kind'
      | 'confidential'
      | 'enabled'
      // Fase 2E-2: a quota warning.
      | 'threshold'
      | 'used'
      | 'quota'
      // Fase 3A: a parcel of a plot, its area, an imported file, a change through a delegation.
      | 'parcel'
      | 'area'
      | 'fileName'
      | 'byDelegation'
      // Fase 3C: the campaign of a crop plan, an approved version.
      | 'campaign'
      | 'version'
      // Fase 5A: the year of a CAP campaign, the code of an intervention, how many surfaces.
      | 'year'
      | 'code'
      | 'count'
      // Fase 5C: the code of a CAP rule in the checklist of a campaign.
      | 'rule',
      string | number | boolean
    >
  >;
};

export type AuditPage = {
  items: AuditEvent[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
};

/** Groups of events for the filter of the log; each group lists the stored event types. */
export const EVENT_GROUPS: Record<string, { label: string; types: string[] }> = {
  access: {
    label: 'Accessi',
    types: [
      'LOGIN_SUCCEEDED',
      'PLATFORM_ACCESS_REQUESTED',
      'PLATFORM_ACCESS_ACCEPTED',
      'PLATFORM_ACCESS_REFUSED',
      'PLATFORM_ACCESS_WITHDRAWN',
      'PLATFORM_ACCESS_CLOSED',
    ],
  },
  people: {
    label: 'Persone e permessi',
    types: [
      'INVITATION_CREATED',
      'INVITATION_ACCEPTED',
      'INVITATION_REVOKED',
      'CHANNEL_LINKED',
      'CHANNEL_UNLINKED',
      'MEMBER_ADDED',
      'MEMBER_ROLE_CHANGED',
      'MEMBERSHIP_REVOKED',
      'MEMBERSHIP_REACTIVATED',
      'PERMISSION_GRANTED',
      'PERMISSION_WITHDRAWN',
      'SCHEDULED_EXPORT_ENABLED',
      'SCHEDULED_EXPORT_DISABLED',
    ],
  },
  practices: {
    label: 'Pratiche',
    types: [
      'PRACTICE_CREATED',
      'PRACTICE_STATE_CHANGED',
      'PRACTICE_DELETED',
      'PRACTICE_ASSIGNED',
      'PRACTICE_HOLDER_CHANGED',
      'PRACTICE_SUB_STATE_CHANGED',
      'PRACTICE_PRIORITY_CHANGED',
      'PRACTICE_COMMENT_ADDED',
      'PRACTICE_NOTE_ADDED',
      'PRACTICE_COMMENT_WITHDRAWN',
      'ATTACHMENT_VALIDATED',
      'ATTACHMENT_EXPECTED_SET',
      'ATTACHMENT_REJECTED',
      'ATTACHMENT_READ_RETRIED',
      'ATTACHMENT_READ_FAILED',
      'DOCUMENT_REQUESTED',
      'DOCUMENT_REQUEST_FULFILLED',
      'DOCUMENT_REQUEST_CANCELLED',
    ],
  },
  network: {
    label: 'Reti e adesioni',
    types: [
      'NETWORK_INVITATION_SENT',
      'NETWORK_INVITATION_RECEIVED',
      'NETWORK_MEMBERSHIP_CONFIRMED',
      'NETWORK_MEMBERSHIP_REFUSED',
      'NETWORK_MEMBERSHIP_ENDED',
      'NETWORK_STATS_VIEWED',
      'NETWORK_INFO_COMMUNICATIONS_CHANGED',
      'MEMBER_IMPORT_RUN',
      'MEMBER_IMPORT_RESENT',
      'MEMBER_IMPORT_WITHDRAWN',
      'NETWORK_INVITATION_WITHDRAWN',
      'CAA_DELEGATION_REQUESTED',
    ],
  },
  // Fase 3A: the land of the company.
  land: {
    label: 'Terreni',
    types: [
      'LAND_PARCEL_CREATED',
      'LAND_PARCEL_UPDATED',
      'LAND_PARCEL_ARCHIVED',
      'LAND_PARCELS_IMPORTED',
      'FIELD_PLOT_CREATED',
      'FIELD_PLOT_UPDATED',
      'FIELD_PLOT_ARCHIVED',
      'FIELD_PLOT_LINKED',
      'FIELD_PLOT_UNLINKED',
      'LAND_TENURE_CREATED',
      'LAND_TENURE_UPDATED',
      'LAND_TENURE_ARCHIVED',
      'CROP_PLAN_LINE_ADDED',
      'CROP_PLAN_LINE_UPDATED',
      'CROP_PLAN_LINE_REMOVED',
      'CROP_PLAN_APPROVED',
      'PLANT_PRODUCT_CREATED',
      'PLANT_PRODUCT_UPDATED',
      'PLANT_PRODUCT_ARCHIVED',
      'PLANT_PRODUCT_LABEL_ADDED',
      'FIELD_EQUIPMENT_CREATED',
      'FIELD_EQUIPMENT_UPDATED',
      'FIELD_EQUIPMENT_ARCHIVED',
      'FIELD_OPERATOR_CREATED',
      'FIELD_OPERATOR_UPDATED',
      'FIELD_OPERATOR_ARCHIVED',
    ],
  },
  // Fase 5A: the CAP campaigns.
  pac: {
    label: 'Campagne PAC',
    types: [
      'PAC_CAMPAIGN_CREATED',
      'PAC_CAMPAIGN_UPDATED',
      'PAC_CAMPAIGN_STATE_CHANGED',
      'PAC_CAMPAIGN_INTERVENTION_ADDED',
      'PAC_CAMPAIGN_INTERVENTION_UPDATED',
      'PAC_CAMPAIGN_INTERVENTION_REMOVED',
      'PAC_CAMPAIGN_SURFACES_ADDED',
      'PAC_CAMPAIGN_SURFACE_REMOVED',
      'PAC_INTERVENTION_CREATED',
      'PAC_CHECKLIST_DECIDED',
      'PAC_CHECKLIST_STATUS_CHANGED',
      'PAC_CHECKLIST_EVIDENCE_LINKED',
      'PAC_CHECKLIST_EVIDENCE_UNLINKED',
      'PAC_CHECKLIST_ANSWERED',
      'PAC_CHECK_RECORDED',
      'PAC_CHECK_CANCELLED',
      'PAC_INSPECTION_RECORDED',
      'PAC_INSPECTION_CHANGED',
      'PAC_NONCONFORMITY_OPENED',
      'PAC_NONCONFORMITY_RESOLVED',
      'PAC_NONCONFORMITY_CLOSED',
      'PAC_NONCONFORMITY_REOPENED',
      'PAC_ACTION_ADDED',
      'PAC_ACTION_CHANGED',
      'PAC_ACTION_DONE',
      'PAC_RECORD_DOCUMENT_LINKED',
      'PAC_RECORD_DOCUMENT_UNLINKED',
      'PAC_DOSSIER_EXPORTED',
      'PAC_PACKAGE_PREPARED',
      'PAC_PACKAGE_APPROVED',
      'PAC_PACKAGE_WITHDRAWN',
      'PAC_PACKAGE_RECEIVED',
      'PAC_REQUEST_OPENED',
      'PAC_REQUEST_ANSWERED',
      'PAC_REQUEST_CLOSED',
      'PAC_CASE_OPENED',
      'PAC_CASE_UPDATED',
      'PAC_CASE_STATE',
      'PAC_CASE_CLOSED',
      'PAC_CASE_REOPENED',
      'PAC_CASE_EVIDENCE_ADDED',
      'PAC_CASE_EVIDENCE_ASSESSED',
      'PAC_CASE_EVIDENCE_REMOVED',
      'PAC_CASE_POSITION_CONFIRMED',
      'PAC_CASE_POSITION_WITHDRAWN',
      'PAC_CASE_EXPORTED',
    ],
  },
  // Fase 2D: communications of networks to their companies.
  communications: {
    label: 'Comunicazioni',
    types: [
      'COMMUNICATION_SENT',
      'COMMUNICATION_RECEIVED',
      'COMMUNICATION_READ',
      'COMMUNICATION_REPLIED',
      'COMMUNICATION_REPLY_RECEIVED',
      'COMMUNICATION_WITHDRAWN',
    ],
  },
  // Fase 2A and Fase 1: the archive of documents, the registers of the sector, the profile.
  documents: {
    label: 'Archivio, registri e profilo',
    types: [
      'DOCUMENT_ADDED',
      'DOCUMENT_VERSION_ADDED',
      'DOCUMENT_UPDATED',
      'DOCUMENT_VERIFIED',
      'DOCUMENT_REJECTED',
      'DOCUMENT_ARCHIVED',
      'DOCUMENT_READ_RETRIED',
      'DOCUMENT_READ_FAILED',
      'SECTOR_RECORD_CREATED',
      'SECTOR_RECORD_UPDATED',
      'SECTOR_RECORD_VOIDED',
      'SECTOR_RECORD_FILE_ADDED',
      'SECTOR_RECORD_FILE_REMOVED',
      'SECTOR_RECORDS_EXPORTED',
      'SECTOR_RECORD_SUBMITTED',
      'SECTOR_RECORD_APPROVED',
      'SECTOR_RECORD_RETURNED',
      'REGISTER_PERIOD_CLOSED',
      'REGISTER_PERIOD_REOPENED',
      'COMPANY_PROFILE_UPDATED',
      'COMPANY_PROFILE_REVIEWED',
    ],
  },
  delegations: {
    label: 'Deleghe',
    types: [
      'GRANT_ISSUED',
      'GRANT_RECEIVED',
      'GRANT_RENEWED',
      'GRANT_REVOKED',
      'GRANT_BENEFICIARY_PROPOSED',
      'GRANT_BENEFICIARY_APPROVED',
      'GRANT_BENEFICIARY_REMOVED',
      'DELEGATED_ACCESS',
    ],
  },
  assistance: {
    label: 'Assistenza',
    types: ['ASSISTANCE_REQUESTED', 'ASSISTANCE_TAKEN', 'ASSISTANCE_CLOSED'],
  },
  deadlines: {
    label: 'Scadenze',
    types: [
      'COMPLIANCE_DEADLINE_CREATED',
      'COMPLIANCE_DEADLINE_CLOSED',
      'COMPLIANCE_DEADLINE_CERTAINTY_CHANGED',
      'COMPLIANCE_DEADLINE_DATE_CHANGED',
      'COMPLIANCE_DEADLINE_REMINDER',
    ],
  },
  // Fase 6B: who looked at sensitive data, when and from where (never the data).
  consultations: {
    label: 'Consultazioni',
    types: [
      'COMPANY_IDENTIFIERS_VIEWED',
      'DELEGATED_ACCESS',
      'DOCUMENT_RESERVED_OPENED',
      'DOCUMENT_LIST_EXPORTED',
      'AUDIT_LOG_VIEWED',
      'USAGE_EXPORTED',
      'PAC_DOSSIER_EXPORTED',
      'PAC_CASE_EXPORTED',
      'PAC_PACKAGE_RECEIVED',
    ],
  },
  exports: {
    label: 'Export',
    types: ['EXPORT_GENERATED', 'EXPORT_DELIVERED', 'PRACTICE_EXPORT_GENERATED'],
  },
  settings: {
    label: 'Impostazioni e piattaforma',
    types: [
      'ORGANIZATION_SETTINGS_CHANGED',
      'ORGANIZATION_CREATED',
      'ORGANIZATION_SUSPENDED',
      'ORGANIZATION_REACTIVATED',
      'ORGANIZATION_MODULES_CHANGED',
      'ORGANIZATION_FEATURE_CHANGED',
      'ORGANIZATION_FEATURE_ACCESS_CHANGED',
      'OWN_FEATURE_CHANGED',
      'MEMBER_FEATURE_CHANGED',
      'MEMBER_COMPANY_FEATURE_CHANGED',
      'ORGANIZATION_IDENTIFIERS_CHANGED',
      'ORGANIZATION_LOGO_CHANGED',
      'ORGANIZATION_LOGO_REMOVED',
      'NOTICE_CHANNEL_CHANGED',
      'COMPANY_IDENTIFIERS_VIEWED',
      'USAGE_EVENT_REVERSED',
      'USAGE_QUOTAS_CHANGED',
      'USAGE_QUOTA_REACHED',
    ],
  },
};

const CHANNEL_LABELS: Record<string, string> = {
  web: 'dashboard',
  api: 'API',
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  TELEGRAM: 'Telegram',
  WHATSAPP: 'WhatsApp',
  // The registers and the archive (Fase 1A, 2A).
  dashboard: 'dashboard',
  miniapp: 'Mini App',
  mobile: 'app per il telefono',
  delegate: 'delega',
};

const PERIOD_LABELS: Record<string, string> = {
  today: 'di oggi',
  month: 'del mese',
  year: "dell'anno",
  all: 'complete',
};

export const FREQUENCY_LABELS: Record<Frequency, string> = {
  daily: 'ogni giorno',
  weekly: 'ogni settimana',
  monthly: 'ogni mese',
};

function who(person: AuditPerson | null): string {
  if (!person) return 'una persona';
  return person.email ? personLabel(person) : `un ${personLabel(person)}`;
}

function roleName(value: unknown): string {
  return typeof value === 'string' && value in ROLE_LABELS
    ? ROLE_LABELS[value as Role]
    : String(value);
}

const DELEGATED_ACTIONS: Record<string, string> = {
  list: 'elenco delle pratiche',
  read: 'dettaglio di una pratica',
  transition: 'cambio di stato',
  export: 'export',
  create: 'nuova pratica',
  download: 'download di un documento',
  upload: 'caricamento di un documento',
  validation: 'verifica dei dati di un documento',
  sub_state: 'cambio di fase',
  expected: 'collegamento di un documento previsto',
  document_request: 'richiesta di un documento',
  document_request_cancel: 'richiesta di un documento annullata',
  document_request_fulfil: 'file collegato a una richiesta',
  // Fase 1C and 1D: the company profile and the catalog of the modules.
  profile: 'profilo aziendale',
  profile_history: 'storico del profilo aziendale',
  profile_update: 'aggiornamento del profilo aziendale',
  profile_review: 'verifica del profilo aziendale',
  modules: 'moduli agricoli',
  // Fase 2A: the archive of documents.
  documents: "elenco dell'archivio",
  documents_export: "export dell'archivio",
  document_upload: "caricamento nell'archivio",
  document_read: "documento dell'archivio",
  document_download: "download dall'archivio",
  document_update: "modifica di un documento dell'archivio",
  document_version: "nuova versione nell'archivio",
  document_verification: "verifica di un documento dell'archivio",
  // M10e-2: what is missing and the last arrival, without the entries.
  'collected.followed': 'riepilogo dei dati raccolti',
};

const TOPIC_LABELS: Record<string, string> = {
  PRACTICE: 'una pratica',
  DOCUMENT: 'un documento',
  DEADLINE: 'una scadenza',
  OTHER: 'altro',
};

function topicName(value: unknown): string {
  return typeof value === 'string' ? (TOPIC_LABELS[value] ?? value) : 'altro';
}

function stateName(value: unknown): string {
  return typeof value === 'string' && value in STATE_LABELS
    ? STATE_LABELS[value as PracticeState].toLowerCase()
    : String(value);
}

/** «a» before a word, «ad» before one starting with «a» (ad annullata, ad alta). */
function toWord(word: string): string {
  return `${/^a/i.test(word) ? 'ad' : 'a'} ${word}`;
}

/** Fase 2B: a priority in Italian, lower case. */
function priorityName(value: unknown): string {
  return typeof value === 'string' && value in PRIORITY_LABELS
    ? PRIORITY_LABELS[value as PracticePriority].toLowerCase()
    : String(value);
}

/** Who did it: a person by email, a chat account, or SinfonIA by itself (scheduler, reminders). */
export function actorLabel(
  event: Pick<AuditEvent, 'actor' | 'details'> & { type?: string },
): string {
  if (event.details.byPlatform === true) return 'gestore della piattaforma';
  // Fase MOD-1: a network or a CAA, whose people are not members of the company.
  // Fase IMP-2: also the company created by the import of a network or a CAA, and its invitation.
  if (
    (event.type === 'MEMBER_FEATURE_CHANGED' ||
      event.type === 'ORGANIZATION_CREATED' ||
      event.type === 'ORGANIZATION_SUSPENDED' ||
      event.type === 'NETWORK_INVITATION_WITHDRAWN' ||
      event.type === 'INVITATION_CREATED' ||
      event.type === 'CAA_DELEGATION_REQUESTED') &&
    !event.actor &&
    typeof event.details.organization === 'string'
  ) {
    return event.details.organization;
  }
  if (!event.actor) return 'SinfonIA (automatico)';
  return personLabel(event.actor);
}

/** What happened, in one Italian sentence (without who did it). */
/** Fase 5A: the states of a CAP campaign, as the activity names them. */
/** Fase 5C: the states of an item of a CAP checklist. */
const PAC_CHECKLIST_NAMES: Record<string, string> = {
  TO_DO: 'da fare',
  DONE: 'fatto',
  NOT_RELEVANT: 'non pertinente',
};

const PAC_STATE_NAMES: Record<string, string> = {
  DRAFT: 'tornata in bozza',
  COLLECTING: 'raccolta dati',
  CHECKING: 'in verifica',
  READY: 'pronta per la consegna',
  DELIVERED: 'consegnata',
  TO_INTEGRATE: 'da integrare',
  CLOSED: 'chiusa',
};

export function describeEvent(event: AuditEvent): string {
  const d = event.details;
  const practice = event.practice
    ? `«${event.practice.name ?? 'pratica eliminata'}»`
    : 'una pratica';
  const target = who(event.target);
  const org = typeof d.organization === 'string' ? `«${d.organization}»` : "un'organizzazione";
  // Fase 3A: a change made through a delegation.
  const via = d.byDelegation === true ? ' (tramite delega)' : '';
  const channel =
    typeof d.channel === 'string' ? ` (${CHANNEL_LABELS[d.channel] ?? d.channel})` : '';
  const rows = typeof d.rows === 'number' ? `, ${d.rows} ${d.rows === 1 ? 'riga' : 'righe'}` : '';
  const period = event.period ? ` ${PERIOD_LABELS[event.period] ?? ''}`.trimEnd() : '';
  const category =
    typeof d.category === 'string'
      ? (CATEGORY_LABELS[d.category as DeadlineCategory] ?? d.category)
      : 'scadenza';
  switch (event.type) {
    case 'LOGIN_SUCCEEDED':
      return d.demo === true
        ? 'Accesso demo con il codice sullo schermo'
        : 'Accesso con codice via email';
    case 'CUSTOM_ROLE_CREATED':
      return `Ruolo su misura creato${typeof d.name === 'string' ? `: «${d.name}»` : ''}`;
    case 'CUSTOM_ROLE_UPDATED':
      return `Ruolo su misura modificato${typeof d.name === 'string' ? `: «${d.name}»` : ''}`;
    case 'CUSTOM_ROLE_DELETED':
      return `Ruolo su misura eliminato${typeof d.name === 'string' ? `: «${d.name}»` : ''}`;
    case 'MEMBER_CUSTOM_ROLE_CHANGED':
      return typeof d.name === 'string'
        ? `Ruolo su misura «${d.name}» dato a ${target}`
        : `Ruolo su misura tolto a ${target}`;
    // A3-4: who works on SinfonIA reads the company; what they read is in «Accesso di SinfonIA».
    case 'PLATFORM_ACCESS_REQUESTED':
      return 'SinfonIA chiede di consultare i dati: si risponde da «Accesso di SinfonIA»';
    case 'PLATFORM_ACCESS_ACCEPTED':
      return 'Accesso di SinfonIA concesso, in sola lettura';
    case 'PLATFORM_ACCESS_REFUSED':
      return 'Accesso di SinfonIA rifiutato';
    case 'PLATFORM_ACCESS_WITHDRAWN':
      return 'Richiesta di accesso ritirata da SinfonIA';
    case 'PLATFORM_ACCESS_CLOSED':
      return 'Accesso di SinfonIA chiuso';
    case 'INVITATION_CREATED':
      return `Invito inviato come ${roleName(d.role)}${typeof d.name === 'string' ? ` con il ruolo «${d.name}»` : ''}`;
    // Fase IMP-2: the import of companies from a file, and what it does to a company.
    case 'MEMBER_IMPORT_RUN':
      return `Import aziende dal file ${typeof d.fileName === 'string' ? `«${d.fileName}»` : ''}: ${Number(d.rows ?? 0)} aziende invitate`;
    // Fase IMP-3: an invitation of the import sent again or withdrawn.
    case 'MEMBER_IMPORT_RESENT':
      return `Invito rinviato a ${org}`;
    case 'MEMBER_IMPORT_WITHDRAWN':
      return `Invito ritirato a ${org}`;
    case 'NETWORK_INVITATION_WITHDRAWN':
      return `Invito di adesione ritirato dalla rete ${org}`;
    case 'CAA_DELEGATION_REQUESTED':
      return `Il CAA ${org} chiede la delega: si concede da «Deleghe»${typeof d.code === 'string' ? ` con il codice ${d.code}` : ''}`;
    case 'INVITATION_ACCEPTED':
      return `Invito accettato come ${roleName(d.role)}`;
    case 'INVITATION_REVOKED':
      return 'Invito revocato';
    case 'CHANNEL_LINKED':
      return `Chat collegata con codice via email${channel}${typeof d.ref === 'string' ? ` ${d.ref}` : ''}`;
    case 'CHANNEL_UNLINKED':
      return d.by === 'admin'
        ? `Chat di ${target} scollegata da un amministratore${channel}`
        : d.by === 'replaced'
          ? `Chat sostituita da un nuovo collegamento${channel}`
          : `Chat scollegata${channel}`;
    case 'MEMBER_ADDED':
      return `${target} aggiunto come ${roleName(d.role)}`;
    case 'MEMBER_ROLE_CHANGED':
      return `Ruolo di ${target}: da ${roleName(d.from)} a ${roleName(d.to)}`;
    case 'MEMBERSHIP_REVOKED':
      return `Accesso revocato a ${target}`;
    case 'MEMBERSHIP_REACTIVATED':
      return `Accesso riattivato a ${target}`;
    case 'PERMISSION_GRANTED':
      return `${target} può esportare tutta l'azienda`;
    case 'PERMISSION_WITHDRAWN':
      return `${target} non esporta più tutta l'azienda`;
    case 'SCHEDULED_EXPORT_ENABLED':
      return `Export pianificato in chat attivato per ${target}`;
    case 'SCHEDULED_EXPORT_DISABLED':
      return `Export pianificato in chat disattivato per ${target}`;
    case 'ATTACHMENT_VALIDATED':
      return `Dati di un documento ${d.outcome === 'corrected' ? 'corretti' : 'confermati'} (${practice})`;
    case 'NETWORK_INVITATION_SENT':
      return `Invito ad aderire alla rete inviato a ${org}`;
    case 'NETWORK_INVITATION_RECEIVED':
      return `Invito ad aderire alla rete ${org}`;
    case 'NETWORK_MEMBERSHIP_CONFIRMED':
      return d.by === 'company'
        ? `Adesione alla rete confermata (${org})`
        : `Adesione confermata da ${org}`;
    case 'NETWORK_MEMBERSHIP_REFUSED':
      return `Adesione rifiutata (${org})`;
    case 'NETWORK_MEMBERSHIP_ENDED':
      return d.by === 'network'
        ? `Adesione chiusa dalla rete (${org})`
        : `Adesione chiusa dall'azienda (${org})`;
    // Fase MOD-1: a network or a CAA switched a function of a company it follows.
    case 'MEMBER_FEATURE_CHANGED':
    case 'MEMBER_COMPANY_FEATURE_CHANGED': {
      const what = `${typeof d.name === 'string' ? `«${d.name}»` : 'Funzione'} ${d.action === 'disabled' ? 'disattivata' : 'attivata'}${channel}`;
      return event.type === 'MEMBER_FEATURE_CHANGED'
        ? `${what} ${d.by === 'caa' ? 'dal CAA' : 'dalla rete'} ${org}`
        : `${what} per ${org}`;
    }
    case 'NETWORK_STATS_VIEWED':
      return 'Statistiche della rete consultate';
    case 'NETWORK_INFO_COMMUNICATIONS_CHANGED':
      return d.enabled === false
        ? `Comunicazioni informative non più ricevute (${org})`
        : `Comunicazioni informative di nuovo ricevute (${org})`;
    case 'COMMUNICATION_SENT': {
      const kind = d.kind === 'INFO' ? 'informativa' : 'di servizio';
      const n = typeof d.rows === 'number' ? d.rows : 0;
      return `Comunicazione ${kind}${d.confidential === true ? ' riservata' : ''} inviata a ${n} ${n === 1 ? 'azienda' : 'aziende'}`;
    }
    case 'COMMUNICATION_RECEIVED':
      return `Comunicazione ${d.kind === 'INFO' ? 'informativa' : 'di servizio'} ricevuta da ${org}`;
    case 'COMMUNICATION_READ':
      return `Comunicazione di ${org} letta`;
    case 'COMMUNICATION_REPLIED':
      return `Risposta inviata a ${org}`;
    case 'COMMUNICATION_REPLY_RECEIVED':
      return `Risposta ricevuta da ${org}`;
    case 'COMMUNICATION_WITHDRAWN':
      return 'Comunicazione ritirata';
    case 'LAND_PARCEL_CREATED':
      return `Particella aggiunta: ${String(d.name ?? '')}${via}`;
    case 'LAND_PARCEL_UPDATED':
      return `Particella modificata: ${String(d.name ?? '')}${via}`;
    case 'LAND_PARCEL_ARCHIVED':
      return `Particella archiviata: ${String(d.name ?? '')}${via}`;
    case 'LAND_PARCELS_IMPORTED':
      return `Particelle importate da file: ${String(d.rows ?? 0)}`;
    case 'FIELD_PLOT_CREATED':
      return `Appezzamento aggiunto: ${String(d.name ?? '')}${via}`;
    case 'FIELD_PLOT_UPDATED':
      return `Appezzamento modificato: ${String(d.name ?? '')}${via}`;
    case 'FIELD_PLOT_ARCHIVED':
      return `Appezzamento archiviato: ${String(d.name ?? '')}${via}`;
    case 'FIELD_PLOT_LINKED':
      return `${String(d.parcel ?? 'Particella')} nell'appezzamento «${String(d.name ?? '')}» (${String(d.area ?? '')}) dal ${String(d.dueDate ?? '')}${via}`;
    case 'FIELD_EQUIPMENT_CREATED':
      return `Attrezzatura aggiunta: ${String(d.name ?? '')}${via}`;
    case 'FIELD_EQUIPMENT_UPDATED':
      return `Attrezzatura modificata: ${String(d.name ?? '')}${via}`;
    case 'FIELD_EQUIPMENT_ARCHIVED':
      return `Attrezzatura archiviata: ${String(d.name ?? '')}${via}`;
    case 'FIELD_OPERATOR_CREATED':
      return `Operatore aggiunto: ${String(d.name ?? '')}${via}`;
    case 'FIELD_OPERATOR_UPDATED':
      return `Operatore modificato: ${String(d.name ?? '')}${via}`;
    case 'FIELD_OPERATOR_ARCHIVED':
      return `Operatore archiviato: ${String(d.name ?? '')}${via}`;
    case 'PLANT_PRODUCT_CREATED':
      return `Prodotto aggiunto: ${String(d.name ?? '')}${via}`;
    case 'PLANT_PRODUCT_UPDATED':
      return `Prodotto modificato: ${String(d.name ?? '')}${via}`;
    case 'PLANT_PRODUCT_ARCHIVED':
      return `Prodotto archiviato: ${String(d.name ?? '')}${via}`;
    case 'PLANT_PRODUCT_LABEL_ADDED':
      return `Nuova etichetta del prodotto ${String(d.name ?? '')}${via}`;
    case 'CROP_PLAN_LINE_ADDED':
      return `Piano colturale ${String(d.campaign ?? '')}: aggiunta ${String(d.name ?? '')}${via}`;
    case 'CROP_PLAN_LINE_UPDATED':
      return `Piano colturale ${String(d.campaign ?? '')}: modificata ${String(d.name ?? '')}${via}`;
    case 'CROP_PLAN_LINE_REMOVED':
      return `Piano colturale ${String(d.campaign ?? '')}: tolta ${String(d.name ?? '')}${via}`;
    case 'PAC_CAMPAIGN_CREATED':
      return `Campagna PAC ${String(d.year ?? '')} creata${via}`;
    case 'PAC_CAMPAIGN_UPDATED':
      return `Campagna PAC ${String(d.year ?? '')} modificata${via}`;
    case 'PAC_CAMPAIGN_STATE_CHANGED':
      return `Campagna PAC ${String(d.year ?? '')}: ${PAC_STATE_NAMES[String(d.to)] ?? String(d.to ?? '')}${via}`;
    case 'PAC_CAMPAIGN_INTERVENTION_ADDED':
      return `Campagna PAC ${String(d.year ?? '')}: aggiunto l’intervento ${String(d.code ?? '')}${via}`;
    case 'PAC_CAMPAIGN_INTERVENTION_UPDATED':
      return `Campagna PAC: intervento modificato${via}`;
    case 'PAC_CAMPAIGN_INTERVENTION_REMOVED':
      return `Campagna PAC: tolto l’intervento ${String(d.code ?? '')}${via}`;
    case 'PAC_CAMPAIGN_SURFACES_ADDED':
      return `Campagna PAC: aggiunte ${String(d.count ?? '')} superfici${via}`;
    case 'PAC_CAMPAIGN_SURFACE_REMOVED':
      return `Campagna PAC: tolta una superficie${via}`;
    case 'PAC_INTERVENTION_CREATED':
      return `Intervento PAC aggiunto dall’azienda: ${String(d.code ?? '')}${via}`;
    case 'PAC_CHECKLIST_DECIDED':
      return `Checklist PAC, ${String(d.rule ?? '')}: decisione dopo la verifica${via}`;
    case 'PAC_CHECKLIST_STATUS_CHANGED':
      return `Checklist PAC, ${String(d.rule ?? '')}: ${PAC_CHECKLIST_NAMES[String(d.to)] ?? String(d.to ?? '')}${via}`;
    case 'PAC_CHECKLIST_EVIDENCE_LINKED':
      return `Checklist PAC, ${String(d.rule ?? '')}: collegato un documento${via}`;
    case 'PAC_CHECKLIST_EVIDENCE_UNLINKED':
      return `Checklist PAC, ${String(d.rule ?? '')}: tolto un documento${via}`;
    case 'PAC_CHECKLIST_ANSWERED':
      return `Checklist PAC, ${String(d.rule ?? '')}: risposta alle domande${via}`;
    case 'PAC_DOSSIER_EXPORTED':
      return `Campagna PAC ${String(d.year ?? '')}: scaricato il dossier${via}`;
    case 'PAC_CHECK_RECORDED':
      return `Campagna PAC: registrata una verifica${via}`;
    case 'PAC_CHECK_CANCELLED':
      return `Campagna PAC: annullata una verifica${via}`;
    case 'PAC_INSPECTION_RECORDED':
      return `Campagna PAC: registrato un controllo${via}`;
    case 'PAC_INSPECTION_CHANGED':
      return `Campagna PAC: corretto un controllo${via}`;
    case 'PAC_PACKAGE_PREPARED':
      return `Campagna PAC: preparato un pacchetto per la consegna${via}`;
    case 'PAC_PACKAGE_APPROVED':
      return 'Campagna PAC: approvata la consegna di un pacchetto';
    case 'PAC_PACKAGE_WITHDRAWN':
      return 'Campagna PAC: ritirato un pacchetto';
    case 'PAC_PACKAGE_RECEIVED':
      return `Campagna PAC: ricevuto un pacchetto${via}`;
    case 'PAC_REQUEST_OPENED':
      return `Campagna PAC: aperta una richiesta${via}`;
    case 'PAC_CASE_OPENED':
      return `Campagna PAC: aperta un'anomalia${via}`;
    case 'PAC_CASE_UPDATED':
      return `Campagna PAC: aggiornata un'anomalia${via}`;
    case 'PAC_CASE_STATE':
      return `Campagna PAC: cambiato lo stato di un'anomalia${via}`;
    case 'PAC_CASE_CLOSED':
      return `Campagna PAC: chiusa un'anomalia con l'esito${via}`;
    case 'PAC_CASE_REOPENED':
      return `Campagna PAC: riaperta un'anomalia${via}`;
    case 'PAC_CASE_EVIDENCE_ADDED':
      return `Campagna PAC: aggiunta una prova a un'anomalia${via}`;
    case 'PAC_CASE_EVIDENCE_ASSESSED':
      return `Campagna PAC: valutata una prova di un'anomalia${via}`;
    case 'PAC_CASE_EVIDENCE_REMOVED':
      return `Campagna PAC: tolta una prova da un'anomalia${via}`;
    case 'PAC_CASE_POSITION_CONFIRMED':
      return `Campagna PAC: posizione di una foto usata come prova${via}`;
    case 'PAC_CASE_POSITION_WITHDRAWN':
      return `Campagna PAC: posizione di una foto non più usata come prova${via}`;
    case 'PAC_CASE_EXPORTED':
      return `Campagna PAC: scaricato il PDF di un'anomalia${via}`;
    case 'PAC_REQUEST_ANSWERED':
      return 'Campagna PAC: risposta a una richiesta';
    case 'PAC_REQUEST_CLOSED':
      return `Campagna PAC: chiusa una richiesta${via}`;
    case 'PAC_NONCONFORMITY_OPENED':
      return `Campagna PAC: aperta una non conformità${via}`;
    case 'PAC_NONCONFORMITY_RESOLVED':
      return `Campagna PAC: risolta una non conformità${via}`;
    case 'PAC_NONCONFORMITY_CLOSED':
      return `Campagna PAC: chiusa senza azione una non conformità${via}`;
    case 'PAC_NONCONFORMITY_REOPENED':
      return `Campagna PAC: riaperta una non conformità${via}`;
    case 'PAC_ACTION_ADDED':
      return `Campagna PAC: aggiunta un’azione correttiva${via}`;
    case 'PAC_ACTION_CHANGED':
      return `Campagna PAC: cambiata un’azione correttiva${via}`;
    case 'PAC_ACTION_DONE':
      return `Campagna PAC: azione correttiva fatta${via}`;
    case 'PAC_RECORD_DOCUMENT_LINKED':
      return `Campagna PAC: collegato un documento a un controllo o a un’azione${via}`;
    case 'PAC_RECORD_DOCUMENT_UNLINKED':
      return `Campagna PAC: tolto un documento da un controllo o da un’azione${via}`;
    case 'CROP_PLAN_APPROVED':
      return `Piano colturale ${String(d.campaign ?? '')}: approvata la versione ${String(d.version ?? '')}`;
    case 'LAND_TENURE_CREATED':
      return `Titolo di conduzione aggiunto: ${String(d.name ?? '')}${via}`;
    case 'LAND_TENURE_UPDATED':
      return `Titolo di conduzione modificato: ${String(d.name ?? '')}${via}`;
    case 'LAND_TENURE_ARCHIVED':
      return `Titolo di conduzione ritirato: ${String(d.name ?? '')}${via}`;
    case 'FIELD_PLOT_UNLINKED':
      return `${String(d.parcel ?? 'Particella')} tolta dall'appezzamento «${String(d.name ?? '')}» dal ${String(d.dueDate ?? '')}${via}`;
    case 'USAGE_QUOTAS_CHANGED':
      return 'Quote mensili dei consumi cambiate dalla piattaforma';
    case 'USAGE_QUOTA_REACHED': {
      const kind =
        typeof d.kind === 'string' && d.kind in USAGE_LABELS
          ? USAGE_LABELS[d.kind as UsageKind].toLowerCase()
          : 'consumi';
      const n = `${String(d.used ?? '?')} su ${String(d.quota ?? '?')}`;
      return d.threshold === 100
        ? `Quota del mese raggiunta: ${kind} (${n})`
        : `Quota del mese all'${String(d.threshold)}%: ${kind} (${n})`;
    }
    case 'GRANT_ISSUED':
      return `Delega concessa a ${org}${d.dueDate ? ` fino al ${String(d.dueDate)}` : ''}`;
    case 'GRANT_RECEIVED':
      return `Delega ricevuta da ${org}${d.dueDate ? ` fino al ${String(d.dueDate)}` : ''}`;
    case 'GRANT_RENEWED':
      return `Delega rinnovata${d.dueDate ? ` fino al ${String(d.dueDate)}` : ''}`;
    case 'GRANT_REVOKED':
      return typeof d.organization === 'string' ? `Delega revocata da ${org}` : 'Delega revocata';
    case 'GRANT_BENEFICIARY_PROPOSED':
      return typeof d.organization === 'string'
        ? `${org} propone una persona per una delega`
        : `${target} proposto per una delega`;
    case 'GRANT_BENEFICIARY_APPROVED':
      return `${target} approvato per una delega`;
    case 'GRANT_BENEFICIARY_REMOVED':
      return `${target} rimosso da una delega`;
    case 'DELEGATED_ACCESS':
      return `Accesso per delega (${DELEGATED_ACTIONS[String(d.action)] ?? String(d.action)})`;
    case 'ASSISTANCE_REQUESTED':
      return `Richiesta di assistenza su ${topicName(d.topic)}${channel}`;
    case 'ASSISTANCE_TAKEN':
      return 'Richiesta di assistenza presa in carico';
    case 'ASSISTANCE_CLOSED':
      return 'Richiesta di assistenza chiusa';
    case 'PRACTICE_CREATED': {
      const what = d.draft === true ? 'salvata come bozza' : 'creata';
      return event.target
        ? `Pratica ${practice} ${what} per ${target}`
        : `Pratica ${practice} ${what}`;
    }
    case 'PRACTICE_PRIORITY_CHANGED':
      return `Pratica ${practice}: priorità da ${priorityName(d.from)} ${toWord(priorityName(d.to))}`;
    case 'PRACTICE_COMMENT_ADDED':
      return `Commento sulla pratica ${practice}${channel}`;
    case 'PRACTICE_NOTE_ADDED':
      return `Nota interna sulla pratica ${practice}${channel}`;
    case 'PRACTICE_COMMENT_WITHDRAWN':
      return d.internal === true
        ? `Nota interna ritirata sulla pratica ${practice}`
        : `Commento ritirato sulla pratica ${practice}`;
    case 'PRACTICE_STATE_CHANGED':
      return `Pratica ${practice}: da ${stateName(d.from)} ${toWord(stateName(d.to))}`;
    case 'PRACTICE_DELETED':
      return `Pratica ${practice} eliminata`;
    case 'ATTACHMENT_EXPECTED_SET':
      return d.cleared === true
        ? `Pratica ${practice}: documento scollegato dai documenti previsti`
        : `Pratica ${practice}: documento collegato a un documento previsto`;
    case 'ATTACHMENT_READ_RETRIED':
      return `Pratica ${practice}: documento letto al nuovo tentativo`;
    case 'ATTACHMENT_READ_FAILED':
      return `Pratica ${practice}: documento non leggibile, da controllare a mano`;
    case 'ATTACHMENT_REJECTED':
      return `Pratica ${practice}: documento respinto`;
    case 'DOCUMENT_REQUESTED':
      return `Pratica ${practice}: richiesto un documento${channel}`;
    case 'DOCUMENT_REQUEST_FULFILLED':
      return `Pratica ${practice}: ricevuto il documento richiesto`;
    case 'DOCUMENT_REQUEST_CANCELLED':
      return `Pratica ${practice}: richiesta di un documento annullata`;
    case 'PRACTICE_HOLDER_CHANGED':
      return event.target
        ? `Pratica ${practice}: titolare ${target}`
        : `Pratica ${practice}: tornata a chi l'ha aperta`;
    case 'PRACTICE_ASSIGNED':
      return d.unassigned === true
        ? `Pratica ${practice} non più assegnata`
        : `Pratica ${practice} assegnata a ${target}`;
    case 'COMPLIANCE_DEADLINE_CREATED':
      // Fase 2C: a deadline that follows a document or a practice.
      if (d.source === 'document') return 'Nuova scadenza dalla data di un documento';
      if (d.source === 'practice') return 'Nuova scadenza dal termine di una pratica';
      return `Nuova scadenza: ${category}`;
    case 'COMPLIANCE_DEADLINE_CLOSED':
      if (d.source === 'document') return 'Scadenza di un documento chiusa';
      if (d.source === 'practice') return 'Scadenza di una pratica chiusa';
      return 'Scadenza chiusa';
    case 'COMPLIANCE_DEADLINE_DATE_CHANGED':
      return d.source === 'practice'
        ? 'Scadenza spostata: è cambiato il termine della pratica'
        : 'Scadenza spostata: è cambiata la data del documento';
    case 'COMPLIANCE_DEADLINE_CERTAINTY_CHANGED': {
      const to = typeof d.to === 'string' ? CERTAINTY_LABELS[d.to as DeadlineCertainty] : null;
      return to ? `Scadenza segnata come «${to.toLowerCase()}»` : 'Scadenza modificata';
    }
    case 'COMPLIANCE_DEADLINE_REMINDER':
      return `Promemoria inviato: ${category}`;
    case 'EXPORT_GENERATED':
    case 'PRACTICE_EXPORT_GENERATED':
      return `Export pratiche${period}${channel}${rows}`;
    case 'EXPORT_DELIVERED':
      return `Export consegnato a ${target}${channel}${rows}`;
    case 'ORGANIZATION_CREATED':
      return typeof d.organization === 'string'
        ? `Azienda registrata dall'import ${d.by === 'caa' ? 'del CAA' : 'della rete'} ${org}`
        : 'Organizzazione creata dal gestore della piattaforma';
    case 'ORGANIZATION_SUSPENDED':
      return typeof d.organization === 'string'
        ? `Azienda sospesa: ${d.by === 'caa' ? 'il CAA' : 'la rete'} ${org} ha ritirato l'invito e nessuno era ancora entrato`
        : 'Organizzazione sospesa dal gestore della piattaforma';
    case 'ORGANIZATION_REACTIVATED':
      return 'Organizzazione riattivata dal gestore della piattaforma';
    case 'ORGANIZATION_MODULES_CHANGED':
      return 'Settore o funzioni cambiati dal gestore della piattaforma';
    case 'ORGANIZATION_FEATURE_CHANGED':
      return typeof d.name === 'string'
        ? `«${d.name}» ${d.action === 'disabled' ? 'disattivata' : 'attivata'}${channel} dal gestore della piattaforma`
        : 'Funzioni cambiate dal gestore della piattaforma';
    // M10b-2: the administrator, and what the platform lets them change.
    case 'OWN_FEATURE_CHANGED':
      return `«${typeof d.name === 'string' ? d.name : 'Funzione'}» ${d.action === 'disabled' ? 'disattivata' : 'attivata'}${channel}`;
    case 'ORGANIZATION_FEATURE_ACCESS_CHANGED':
      return `«${typeof d.name === 'string' ? d.name : 'Funzione'}»: ${
        d.action === 'disabled'
          ? 'ora la gestisce solo la piattaforma'
          : 'ora la può gestire anche l’amministratore'
      }`;
    case 'ORGANIZATION_IDENTIFIERS_CHANGED':
      return 'Dati identificativi cambiati dal gestore della piattaforma';
    case 'ORGANIZATION_LOGO_CHANGED':
      return d.byPlatform === true
        ? 'Logo caricato dal gestore della piattaforma'
        : 'Logo caricato';
    case 'ORGANIZATION_LOGO_REMOVED':
      return d.byPlatform === true ? 'Logo tolto dal gestore della piattaforma' : 'Logo tolto';
    case 'DOCUMENT_ADDED':
      return `Documento caricato nell'archivio${channel}`;
    case 'DOCUMENT_VERSION_ADDED':
      return `Nuova versione di un documento dell'archivio${channel}`;
    case 'DOCUMENT_UPDATED':
      return "Dati di un documento dell'archivio modificati";
    case 'DOCUMENT_VERIFIED':
      return "Documento dell'archivio verificato";
    case 'DOCUMENT_REJECTED':
      return "Documento dell'archivio rifiutato";
    case 'DOCUMENT_ARCHIVED':
      return "Documento tolto dall'elenco dell'archivio (non cancellato)";
    case 'DOCUMENT_READ_RETRIED':
      return "Documento dell'archivio letto al nuovo tentativo";
    case 'DOCUMENT_READ_FAILED':
      return "Documento dell'archivio non leggibile, da compilare a mano";
    case 'SECTOR_RECORD_CREATED':
      return `Nuova voce di un registro${channel}`;
    case 'SECTOR_RECORD_UPDATED':
      return `Voce di un registro rettificata${channel}`;
    case 'SECTOR_RECORD_VOIDED':
      return `Voce di un registro annullata${channel}`;
    case 'SECTOR_RECORD_FILE_ADDED':
      return `File aggiunto a una voce di un registro${channel}`;
    case 'SECTOR_RECORD_FILE_REMOVED':
      return `File tolto da una voce di un registro${channel}`;
    case 'SECTOR_RECORDS_EXPORTED':
      return `Registro esportato${channel}`;
    case 'SECTOR_RECORD_SUBMITTED':
      return 'Voce del quaderno mandata in revisione';
    case 'SECTOR_RECORD_APPROVED':
      return 'Voce del quaderno approvata';
    case 'SECTOR_RECORD_RETURNED':
      return "Voce del quaderno rimandata indietro all'autore";
    case 'REGISTER_PERIOD_CLOSED':
      return 'Periodo del quaderno chiuso';
    case 'REGISTER_PERIOD_REOPENED':
      return 'Periodo del quaderno riaperto, con il motivo';
    case 'COMPANY_PROFILE_UPDATED':
      return 'Profilo aziendale aggiornato';
    case 'COMPANY_PROFILE_REVIEWED':
      return 'Profilo aziendale verificato da un delegato';
    case 'USAGE_EVENT_REVERSED':
      return 'Un consumo è stato stornato dal gestore della piattaforma';
    case 'COMPANY_IDENTIFIERS_VIEWED':
      return `Codice fiscale e partita IVA mostrati per intero${channel}`;
    case 'DOCUMENT_RESERVED_OPENED':
      return `Aperto un documento riservato agli amministratori${channel}`;
    case 'DOCUMENT_LIST_EXPORTED':
      return `Esportato l'elenco dei documenti dell'archivio${rows}${channel}`;
    case 'AUDIT_LOG_VIEWED':
      return `Consultato il registro attività${channel}`;
    case 'USAGE_EXPORTED':
      return `Esportati i consumi${channel}`;
    case 'PRACTICE_SUB_STATE_CHANGED':
      return d.cleared === true
        ? `Pratica ${practice}: fase tolta`
        : `Pratica ${practice}: fase «${String(d.subState)}»`;
    case 'ORGANIZATION_SETTINGS_CHANGED': {
      const parts: string[] = [];
      if (typeof d.name === 'string') parts.push(`nome «${d.name}»`);
      if (typeof d.scheduledExport === 'boolean')
        parts.push(`export pianificato ${d.scheduledExport ? 'attivato' : 'disattivato'}`);
      if (typeof d.frequency === 'string' && d.frequency in FREQUENCY_LABELS)
        parts.push(`frequenza ${FREQUENCY_LABELS[d.frequency as Frequency]}`);
      if (typeof d.taxCode === 'string')
        parts.push(`codice fiscale / CUAA ${d.taxCode === 'removed' ? 'tolto' : 'aggiornato'}`);
      if (typeof d.vatNumber === 'string')
        parts.push(`partita IVA ${d.vatNumber === 'removed' ? 'tolta' : 'aggiornata'}`);
      if (typeof d.miniAppBackground === 'string')
        parts.push(
          d.miniAppBackground === 'default'
            ? 'sfondo di Mini App e web app predefinito'
            : `sfondo di Mini App e web app ${d.miniAppBackground}`,
        );
      if (typeof d.quietHours === 'boolean')
        parts.push(`fascia di silenzio ${d.quietHours ? 'attivata' : 'disattivata'}`);
      if (typeof d.quietFrom === 'number' || typeof d.quietTo === 'number')
        parts.push(
          `fascia di silenzio ${[
            typeof d.quietFrom === 'number' ? `dalle ${hourLabel(d.quietFrom)}` : '',
            typeof d.quietTo === 'number' ? `alle ${hourLabel(d.quietTo)}` : '',
          ]
            .filter(Boolean)
            .join(' ')}`,
        );
      if (typeof d.reminderDays === 'string')
        parts.push(
          d.reminderDays === 'nessuno'
            ? 'promemoria solo il giorno della scadenza'
            : `promemoria ${d.reminderDays} giorni prima`,
        );
      if (typeof d.overdueDays === 'string')
        parts.push(
          d.overdueDays === 'nessuno'
            ? 'solleciti spenti'
            : `solleciti ${d.overdueDays} giorni dopo la scadenza`,
        );
      if (typeof d.remindOperators === 'boolean')
        parts.push(
          d.remindOperators ? 'solleciti anche agli operatori' : 'solleciti non agli operatori',
        );
      return `Impostazioni: ${parts.join(', ') || 'modificate'}`;
    }
    case 'NOTICE_CHANNEL_CHANGED': {
      const to = typeof d.to === 'string' ? NOTICE_CHANNEL_LABELS[d.to as NoticeChannel] : null;
      return to ? `Avvisi personali: ${to.toLowerCase()}` : 'Avvisi personali cambiati';
    }
    default:
      return event.type.toLowerCase().replace(/_/g, ' ');
  }
}

export function auditQuery(filters: {
  page: number;
  group: string;
  from: string;
  to: string;
  limit?: number;
}): string {
  const params = new URLSearchParams({
    page: String(filters.page),
    limit: String(filters.limit ?? 50),
  });
  const group = EVENT_GROUPS[filters.group];
  if (group) params.set('types', group.types.join(','));
  if (filters.from) params.set('from', `${filters.from}T00:00:00`);
  if (filters.to) params.set('to', `${filters.to}T23:59:59.999`);
  return `/audit?${params.toString()}`;
}

/** A moment as «31/10/2026, 14:05». */
export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('it-IT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// --- assistant usage -------------------------------------------------------------------------

export type TraceOutcome =
  | 'SUCCESS'
  | 'AMBIGUOUS'
  | 'REJECTED'
  | 'SECURITY_REJECTED'
  | 'ERROR'
  | 'LLM_DISABLED'
  | 'DETERMINISTIC_FALLBACK';

export type Trace = {
  requestId: string;
  model: string;
  provider: string;
  latencyMs: number;
  outcome: TraceOutcome;
  action?: string | null;
  tokens?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
  timestamp: string;
};

export const OUTCOME_LABELS: Record<TraceOutcome, string> = {
  SUCCESS: 'riuscita',
  AMBIGUOUS: 'richiesta poco chiara',
  REJECTED: 'non eseguibile',
  SECURITY_REJECTED: 'bloccata per sicurezza',
  ERROR: 'errore',
  LLM_DISABLED: 'assistente spento',
  DETERMINISTIC_FALLBACK: 'risposta senza IA',
};

export function isProblem(outcome: TraceOutcome): boolean {
  return outcome === 'ERROR' || outcome === 'SECURITY_REJECTED';
}

// --- settings --------------------------------------------------------------------------------

export type Frequency = 'daily' | 'weekly' | 'monthly';

export type OrganizationType =
  | 'COMPANY'
  | 'COOPERATIVE'
  | 'NETWORK'
  | 'CONSORTIUM'
  | 'TRADE_ASSOCIATION'
  | 'ASSOCIATION'
  | 'PROFESSIONAL_FIRM'
  | 'CAA'
  | 'OTHER';

export const ORGANIZATION_TYPE_LABELS: Record<OrganizationType, string> = {
  COMPANY: 'Azienda',
  COOPERATIVE: 'Cooperativa',
  NETWORK: "Rete d'impresa",
  CONSORTIUM: 'Consorzio',
  TRADE_ASSOCIATION: 'Associazione di categoria',
  ASSOCIATION: 'Associazione',
  PROFESSIONAL_FIRM: 'Studio professionale',
  CAA: 'CAA (centro di assistenza agricola)',
  OTHER: 'Altro',
};

export type Settings = {
  id: string;
  name: string;
  type: OrganizationType;
  /** MF9: what a network sees of its members, with the name (I1). */
  municipality: string | null;
  sector: string | null;
  /** AGX-02: codice fiscale / CUAA and partita IVA, never shown to networks. */
  taxCode: string | null;
  vatNumber: string | null;
  scheduledExport: { enabled: boolean; frequency: Frequency };
  reminderDays: number[];
  /** Fase 2C-2: reminders and «solleciti» as chosen; missing on older APIs. */
  reminders?: Reminders;
  /** The background of the Telegram Mini App (#rrggbb); null for the default dark grey. */
  miniAppBackground: string | null;
  /** Fase 2C: hours (0-23, Rome) in which notices to people wait; missing on older APIs. */
  quietHours?: QuietHours;
};

export type QuietHours = { enabled: boolean; from: number; to: number };

/** Fase 2C-2: days before a deadline, days after it («solleciti»), operators reminded too. */
export type Reminders = { days: number[]; overdueDays: number[]; operators: boolean };

export const REMINDER_DAY_CHOICES = [60, 30, 15, 7, 3, 1] as const;
export const OVERDUE_DAY_CHOICES = [1, 3, 7, 15, 30] as const;

/** «1 giorno», «7 giorni». */
export function daysLabel(days: number): string {
  return days === 1 ? '1 giorno' : `${days} giorni`;
}

/** Fase 2C-2: where a person wants automatic notices when both chats are linked. */
export type NoticeChannel = 'ALL' | 'TELEGRAM' | 'WHATSAPP';

export const NOTICE_CHANNEL_LABELS: Record<NoticeChannel, string> = {
  ALL: 'Telegram e WhatsApp',
  TELEGRAM: 'Solo Telegram',
  WHATSAPP: 'Solo WhatsApp',
};

export const DEFAULT_QUIET_HOURS: QuietHours = { enabled: true, from: 21, to: 8 };

/** «21:00» for 21. */
export function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

/** MF9: the types that can have member organizations (G5). */
export const NETWORK_TYPES: OrganizationType[] = [
  'NETWORK',
  'CONSORTIUM',
  'TRADE_ASSOCIATION',
  'ASSOCIATION',
];
