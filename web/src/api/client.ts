import type { OrganizationType } from './organization';
/**
 * Calls to the SinfonIA API from the dashboard. Same origin (B2): the refresh cookie travels by
 * itself to /auth, the access token is passed in memory, never stored. Every request is marked as
 * coming from the dashboard (B8), a label for the audit only.
 */

export type Role = 'ADMIN' | 'OPERATOR' | 'MEMBER';

/** On whose things a permission works: the person's own, those assigned to them, or all. */
export type PermissionScope = 'own' | 'assigned' | 'tenant';

export type Organization = {
  orgId: string;
  name: string;
  role: Role;
  /** The type decides which sections are shown (G5); absent in old sessions. */
  type?: OrganizationType;
  /** A02: the sector module (generic, music, agri). */
  module?: string;
};

export type Me = {
  userId: string;
  email: string | null;
  organizations: Organization[];
  /** A platform administrator: the console is offered too (FE7). */
  platform: boolean;
  /** SinfonIA Mobile is on, under /m/ (absent: older server, not offered). */
  mobileApp?: boolean;
  /**
   * A03: `disabledFeatures`, the functions the platform turned off for the organization;
   * `sectorFeatures`, those of its sector turned on (absent: older server).
   */
  current: {
    orgId: string;
    role: Role;
    disabledFeatures?: string[];
    sectorFeatures?: SectorFeatureInfo[];
    /** Dictation (🎙️) is on: on the server and with the AI assistant on (absent: older server). */
    voiceInput?: boolean;
    /** SPE F8b: photos of labels are read, on this server and for this organization. */
    perception?: boolean;
    /** What the person may use here, custom role included (absent: older server, all). */
    permissions?: string[];
    /** A4-1: how far each permission reaches (absent: older server, then the role decides). */
    scopes?: Record<string, PermissionScope>;
  };
};

/**
 * Whether the person may use a permission in the current organization: sections they cannot open
 * are not offered (the backend refuses them anyway). An older server sends no list: all offered.
 */
export function allows(me: Me, permission: string): boolean {
  return me.current.permissions === undefined || me.current.permissions.includes(permission);
}

/** The permissions only an administrator has: used only when an older server sends no scopes. */
const ADMIN_ONLY = new Set([
  'audit.read',
  'members.read',
  'members.manage',
  'organization.manage',
  'network.manage',
  'memberships.manage',
  'grant.issue',
  'grant.beneficiaries',
  'document.confidential',
  'field_book.review',
  'excise_refund.approve',
]);

/**
 * A4-1: whether the person has a permission on the whole organization. It is what the server asks
 * to write in a module or to manage the organization: a button or a page that needs it is offered
 * only then. No page looks at the role by itself (tests/pages-permissions.rules.test.ts).
 */
export function allowsAll(me: Me, permission: string): boolean {
  if (me.current.scopes) return me.current.scopes[permission] === 'tenant';
  if (!allows(me, permission) || isCollaborator(me)) return false;
  return me.current.role === 'ADMIN' || !ADMIN_ONLY.has(permission);
}

/** Whether the person also works on things of others, all or those assigned to them. */
export function allowsOthers(me: Me, permission: string): boolean {
  return allowsAll(me, permission) || me.current.scopes?.[permission] === 'assigned';
}

/** Whether the permission covers this thing: all of them, or only the person's own. */
export function reaches(me: Me, permission: string, mine: boolean): boolean {
  // An older server does not say who is limited to their own things: then only who has them all.
  return allowsAll(me, permission) || (mine && me.current.scopes?.[permission] !== undefined);
}

/**
 * Whether the open requests for documents are offered: those of the organization, for who checks
 * the documents of everybody, or those of the companies that gave a delegation.
 */
export function seesRequests(me: Me): boolean {
  const on = (feature: string) => !(me.current.disabledFeatures ?? []).includes(feature);
  return (
    (on('documents') && allowsAll(me, 'attachment.validate')) ||
    (on('delegations') &&
      allows(me, 'grant.use') &&
      allows(me, 'document.read') &&
      !isCollaborator(me))
  );
}

/** A collaborator never works for the companies followed, whatever the delegation (as the server). */
export function isCollaborator(me: Me): boolean {
  return me.current.role === 'MEMBER';
}

/** A function of a sector (agriculture, crafts, ...), as the server's catalog describes it. */
export type SectorFeatureInfo = {
  id: string;
  label: string;
  description: string;
  /** False while it is being built: shown as «in preparazione». */
  ready: boolean;
  /** Where it is on (absent: older server, both): the dashboard and the Mini App apart. */
  dashboard?: boolean;
  miniApp?: boolean;
};

/** The functions of the sector on in the dashboard. */
export function dashboardSectorFeatures(me: Me): SectorFeatureInfo[] {
  return (me.current.sectorFeatures ?? []).filter(
    (f) => f.dashboard !== false && allows(me, `${f.id}.read`),
  );
}

/** The functions of the sector that are pages of their own, not registers. */
export const SECTOR_PAGES: Record<string, string> = {
  land: '/terreni',
  // Fase 5A
  pac_campaign: '/campagne-pac',
  // Fase 7A-1
  grants: '/bandi',
  // Fase 7B-1
  waste_records: '/rifiuti',
  // Fase 7C-1
  food_safety: '/haccp',
  // Fase 7D-1
  winery: '/cantina',
  // Fase ART-A1-2b
  excise_refund: '/rimborso-accise',
};

/** Fase 7B-3 / 7C-2 / ART-A4b: the pages of their own that have a screen in the Mini App too. */
const MINIAPP_SCREENS = new Set(['waste_records', 'food_safety', 'winery', 'excise_refund']);

/** The functions of the sector on in the Telegram Mini App (a page of its own only with a screen). */
export function miniAppSectorFeatures(me: Me): SectorFeatureInfo[] {
  return (me.current.sectorFeatures ?? []).filter(
    (f) =>
      f.miniApp !== false &&
      (!(f.id in SECTOR_PAGES) || MINIAPP_SCREENS.has(f.id)) &&
      allows(me, `${f.id}.read`),
  );
}

/** Where a function of the sector is in the dashboard: a register, or a page of its own. */
export function sectorPath(id: string): string {
  return SECTOR_PAGES[id] ?? `/settore/${id}`;
}

/** The platform administrator in the console, with their own organizations to go back to. */
export type PlatformAdmin = {
  userId: string;
  email: string;
  /** A3-1: the owner («Titolare») or a technician («Tecnico»). */
  staff: 'OWNER' | 'TECHNICIAN';
  organizations: Organization[];
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type Envelope<T> =
  { success: true; data: T } | { success: false; error: { code: string; message: string } };

export type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** JSON body. */
  body?: unknown;
  /** Multipart body (file uploads); the browser sets its content type. */
  form?: FormData;
  token?: string;
  /** How long to wait, when the usual time does not fit. */
  timeoutMs?: number;
  /** Extra headers (e.g. the token of an upload link, never put in the address). */
  headers?: Record<string, string>;
};

/**
 * V2: no request waits forever. Long enough for the slowest answers of the server (the assistant,
 * the reading of a document); short on the login, where the other windows wait in line.
 */
const TIMEOUT_MS = 120_000;
const LOGIN_TIMEOUT_MS = 30_000;
/** Files travel slowly on a poor line, in both directions. */
export const FILE_TIMEOUT_MS = 300_000;

/** The error of a call that had no answer, or only a part of it. */
export function noAnswer(err: unknown): never {
  if ((err as { name?: unknown } | null)?.name === 'TimeoutError') {
    throw new ApiError(
      0,
      'TIMEOUT',
      'Il servizio non ha risposto in tempo. Se stavi salvando, controlla se l’operazione è riuscita prima di riprovare.',
    );
  }
  throw new ApiError(0, 'NETWORK', 'Servizio non raggiungibile');
}

/** The raw response of a call (for downloads); errors still become ApiError. */
export async function send(path: string, options: RequestOptions = {}): Promise<Response> {
  const timeout =
    options.timeoutMs ??
    (options.form ? FILE_TIMEOUT_MS : path.startsWith('/auth/') ? LOGIN_TIMEOUT_MS : TIMEOUT_MS);
  const response = await fetch(path, {
    method: options.method ?? 'GET',
    credentials: 'same-origin',
    signal: AbortSignal.timeout(timeout),
    headers: {
      'x-sinfonia-client': 'web',
      ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...options.headers,
    },
    body: options.form ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
  }).catch(noAnswer);
  if (!response.ok) {
    const envelope = (await response.json().catch(() => null)) as Envelope<unknown> | null;
    const error = envelope && !envelope.success ? envelope.error : undefined;
    throw new ApiError(
      response.status,
      error?.code ?? 'HTTP_ERROR',
      error?.message ?? response.statusText,
    );
  }
  return response;
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const response = await send(path, options);
  if (response.status === 204) return undefined as T;
  const envelope = (await response.json().catch((err: unknown) =>
    // Not JSON is an answer that is not valid; anything else, an answer that stopped half-way.
    err instanceof SyntaxError ? null : noAnswer(err),
  )) as Envelope<T> | null;
  if (!envelope || !envelope.success) {
    throw new ApiError(response.status, 'BAD_RESPONSE', 'Risposta non valida');
  }
  return envelope.data;
}

/** Codes whose message the backend already writes in Italian, for the person to read. */
const EXPLAINED_CODES = new Set([
  // V2: a limited administrator on their own role, and the console without a recent email code.
  'CUSTOM_ROLE_OWN',
  'PLATFORM_REAUTH',
  'PLATFORM_ACTION_NOT_ALLOWED',
  // A3-4: why an access is not asked, given or open.
  'PLATFORM_ACCESS_NOT_ALLOWED',
  'PLATFORM_ACCESS_INVALID',
  'PLATFORM_ACCESS_PART',
  'PLATFORM_ACCESS_ENDED',
  // A3-2: the second factor of the console.
  'PLATFORM_CODE_INVALID',
  'PLATFORM_CODE_LOCKED',
  'PLATFORM_FACTOR_ACTIVE',
  'PLATFORM_FACTOR_UNAVAILABLE',
  // V2: a logout that did not reach the server, and an answer that never came.
  'LOGOUT_FAILED',
  'TIMEOUT',
  // M10b-2: why a function cannot be turned on or off from the settings.
  'FEATURE_LOCKED',
  'FEATURE_NOT_AVAILABLE',
  'FEATURE_NOT_READY',
  'FEATURE_NOT_IN_SECTOR',
  'PRODUCT_INVALID',
  'PRODUCT_EXISTS',
  'VOICE_INPUT_OFF',
  'VOICE_INPUT_NOT_AUDIO',
  'VOICE_INPUT_TOO_LONG',
  'VOICE_INPUT_TOO_MANY',
  'VOICE_INPUT_FAILED',
  'VOICE_INPUT_EMPTY',
  'DELEGATION_INVALID',
  'UNKNOWN_GRANTEE',
  'OPERATION_NOT_DELEGATED',
  'NETWORK_INVALID',
  'NOT_A_NETWORK',
  'UNKNOWN_ORGANIZATION',
  'ALREADY_MEMBER',
  'MEMBERSHIP_CHANGED',
  'ASSISTANCE_STATE',
  'INVALID_ASSIGNEE',
  'INVALID_HOLDER',
  'INVALID_REJECTION',
  'INVALID_EXPECTED_DOCUMENT',
  'INVALID_DOCUMENT_REQUEST',
  'INVALID_USAGE_REVERSAL',
  'CHANNEL_LINK_FAILED',
  'ORGANIZATION_SETTINGS_INVALID',
  'COMPANY_IDENTIFIERS_INVALID',
  // Fase 2A: the archive of documents.
  'DOCUMENT_INVALID',
  'DUPLICATE_DOCUMENT',
  'DOCUMENT_ARCHIVED',
  'DOCUMENT_CHANGED',
  'DOCUMENTS_NOT_DELEGATED',
  // The registers of the sector explain their refusals in Italian (Fase 4B: review, closures).
  'SECTOR_RECORD_INVALID',
  'PERIOD_CLOSED',
  'NOT_IN_REVIEW',
  'ALREADY_DRAFT',
  'NOT_DRAFT',
  'NO_REVIEW',
  'ALREADY_CLOSED',
  'PENDING_ENTRIES',
  'NOT_CLOSED',
  // Upload by email and upload links explain their refusals in Italian.
  'EMAIL_INTAKE_INVALID',
  'NOT_TO_SORT',
  'UPLOAD_LINK_INVALID',
  'UPLOAD_LINK_UNAVAILABLE',
  'ALREADY_REVOKED',
  'RECORD_VOIDED',
]);

/** A message the person can act on, in Italian, for an error of the API. */
export function describeError(err: unknown): string {
  if (!(err instanceof ApiError)) return 'Si è verificato un errore imprevisto.';
  // The backend already explains these in Italian (delegations, networks, assistance…).
  if (EXPLAINED_CODES.has(err.code)) return err.message;
  // SPE: the reading of photos explains every refusal in Italian.
  if (err.code.startsWith('PERCEPTION_')) return err.message;
  // A function turned off is not a missing permission; the modules name the function, in Italian.
  if (err.code.endsWith('_FEATURE_OFF')) return err.message;
  if (err.code === 'FEATURE_DISABLED') return 'Questa funzione è spenta per l’organizzazione.';
  if (err.status === 0) return 'Servizio non raggiungibile: controlla la connessione e riprova.';
  if (err.status === 401) return 'Codice non valido o scaduto.';
  if (err.status === 403) return 'Non hai il permesso per questa operazione.';
  if (err.status === 429) return 'Troppi tentativi: riprova tra qualche minuto.';
  if (err.status === 404) return 'Non trovato, oppure non è nel tuo perimetro.';
  if (err.code === 'ATTACHMENT_TOO_LARGE') return 'Il file è troppo grande.';
  if (err.code === 'UNSUPPORTED_MEDIA_TYPE')
    return 'Tipo di file non supportato: usa PDF o immagini.';
  if (err.code === 'EMPTY_ATTACHMENT') return 'Il file è vuoto.';
  if (err.code === 'LAST_ADMIN')
    return "Serve almeno un amministratore attivo: non puoi revocare o cambiare il ruolo dell'ultimo.";
  if (err.code === 'MEMBER_ACCESS_NOT_ALLOWED')
    return 'Operazione non consentita per il ruolo di questa persona.';
  // The backend explains these in Italian (invalid or expired invitation, too many requests…).
  if (err.code === 'INVITATION_INVALID') return err.message;
  // A1: which field of the document is wrong, in Italian.
  if (err.code === 'INVALID_DOCUMENT_DATA') return err.message;
  if (err.status === 409) return 'Operazione non consentita nello stato attuale.';
  return 'Si è verificato un errore: riprova.';
}

export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: 'amministratore',
  OPERATOR: 'operatore',
  MEMBER: 'collaboratore',
};
