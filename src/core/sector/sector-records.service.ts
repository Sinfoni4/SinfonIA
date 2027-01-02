import { createHash } from 'node:crypto';

import { detectFileKind } from '../../ai/ocr/text-extraction.js';
import {
  completeDraft,
  draftForHandoff,
  photosForHandoff,
  type DraftFile,
} from '../../ai/perception/drafts/handoff.js';
import { PerceptionError } from '../../ai/perception/errors.js';
import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import {
  deadlineCategoriesOf,
  getModule,
  isSectorFeature,
  sectorFeature,
  sectorFeatureApplies,
  sectorRecordKind,
  type SectorChannel,
  type SectorFeature,
  type SectorFeatureDefinition,
  type SectorRecordKind,
} from '../../modules/registry.js';
import {
  permits,
  authorize,
  PermissionDeniedError,
  type Grant,
  type Principal,
} from '../authz/authorization.service.js';
import { narrowerScope, type Permission, type PermissionScope } from '../authz/permissions.js';
import { daysUntil, parseIsoDate, toIsoDate, todayInRome } from '../compliance/compliance.dates.js';
import { FeatureDisabledError, featureEnabled } from '../features/features.js';
import { registryChoices, registryForEntry } from '../field-book/equipment-operators.js';
import {
  PLANT_PROTECTION_SCHEMA_ID,
  PRODUCT_LABEL_SCHEMA_ID,
} from '../field-book/perception/schema-ids.js';
import { productForEntry } from '../field-book/products.js';
import { plotChoices, type PlotChoice } from '../land/field-book-link.js';
import { LAND_FEATURE } from '../land/land.service.js';
import { fieldListSchema } from '../modules/module.contract.js';

import {
  closedUntil,
  inClosedPeriod,
  incompleteReasons,
  REVIEWABLE,
  stateOnSave,
} from './register-review.js';
import { registerTable, type RegisterExportFormat } from './sector-records.export.js';

import type { StorageService } from '../../data/storage/storage.service.js';
import type { PrismaTx } from '../../data/types/prisma.js';
import type { TableFile } from '../../shared/table-file.js';
import type { Prisma, PrismaClient, RecordReviewState } from '@prisma/client';

/**
 * The register of a function of a sector (Quaderno di campagna, Abilitazioni e patentini, ...):
 * entries with the fields the function declares (src/modules/sector-records.ts).
 *
 * Every call checks, in this order: the function exists for the organization's sector, it is on
 * for the channel the request comes from (dashboard or Mini App, chosen apart from the console),
 * it is built, and the person has its own permission (`<function>.read` / `<function>.manage`,
 * custom roles included). Staff work on the whole register, members only on their entries.
 *
 * An entry with an expiry (e.g. a licence) keeps one deadline of the organization in step, so the
 * usual reminders (30, 15, 7, 1 days and the day itself) work without anything new.
 *
 * Fase 1A: an entry is never overwritten nor deleted. Every change is a correction with its reason
 * and a new version kept in `sector_record_version`; an entry is voided, with its reason, and
 * stays in the register (out of the lists unless asked for) with its files and its history.
 */

/** Fase 4E-1: the chats where an entry may be written. */
export type ChatChannel = 'telegram' | 'whatsapp' | 'app' | 'mobile';

/**
 * Where a register is reached: the dashboard and the Mini App, each with its own switch, or
 * SinfonIA Mobile, which has none: a function on in either of them is on there too
 * (docs/mobile/PIANO_M10D.md, 2a).
 */
export type RecordChannel = SectorChannel | 'mobile';

const SWITCHED_OFF: Record<RecordChannel, string> = {
  dashboard: 'non è attiva nella dashboard',
  miniapp: 'non è attiva nella Mini App',
  mobile: 'non è attiva per la tua organizzazione',
};

export class SectorRecordError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404 | 409 = 400,
    readonly code = 'SECTOR_RECORD_INVALID',
  ) {
    super(message);
    this.name = 'SectorRecordError';
  }
}

export type SectorRecordView = {
  id: string;
  feature: string;
  kind: string;
  kindLabel: string;
  title: string;
  data: Record<string, unknown>;
  occurredOn: string | null;
  dueDate: string | null;
  /** Days to the expiry (negative: past); null without one. */
  daysLeft: number | null;
  author: { id: string; email: string } | null;
  /** The person of the organization the expiry is reminded to (kinds that declare `notify`). */
  notify: SectorPerson | null;
  mine: boolean;
  attachments: SectorAttachmentView[];
  /** The number of the current version (1 when written, +1 at every correction or voiding). */
  version: number;
  /** When, why and by whom the entry was voided; null for an entry in force. */
  voided: { at: string; reason: string; by: string | null } | null;
  /**
   * Fase 4B: where the review stands (reviewed registers only): the state, what keeps it from
   * review, who approved it and when, the note of the approval or the reason it was sent back.
   */
  review: {
    state: RecordReviewState;
    reasons: string[];
    by: string | null;
    at: string | null;
    note: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
};

/** One version of an entry, as kept in its history. */
export type SectorRecordVersionView = {
  version: number;
  action: 'CREATED' | 'CORRECTED' | 'VOIDED' | 'APPROVED' | 'RETURNED';
  title: string;
  data: Record<string, unknown>;
  occurredOn: string | null;
  dueDate: string | null;
  reason: string | null;
  channel: string | null;
  author: string | null;
  changedAt: string;
};

export type SectorAttachmentView = {
  id: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  createdAt: string;
};

/** A person of the organization, as shown in a register (email, or a chat-only account). */
export type SectorPerson = { id: string; label: string };

export type SectorRegisterPage = {
  feature: { id: string; label: string; description: string };
  kinds: readonly SectorRecordKind[];
  canManage: boolean;
  /** A4-2: whether the caller may download the register (their own entries, for a member). */
  canExport: boolean;
  /** Whether the caller may void entries (through a delegation: only with its DELETE operation). */
  canVoid: boolean;
  /**
   * Who the writer may name as the person to remind: the active people of the organization for
   * staff, only themselves for a member; empty when no kind of entry names one.
   */
  people: SectorPerson[];
  /**
   * Fase 3D: the plots an entry may name, with their crops per campaign; empty when no kind links
   * a plot or «Terreni» is off.
   */
  plots: PlotChoice[];
  /** Fase 4A-2: the operators and equipment an entry may name; empty when no kind links them. */
  operators: Array<{ id: string; name: string }>;
  equipment: Array<{ id: string; name: string }>;
  /**
   * Fase 4B: for a reviewed register, whether the caller reviews, may reopen a closed period, and
   * the day up to which it is closed; null for the other registers.
   */
  review: { canReview: boolean; canReopen: boolean; closedUntil: string | null } | null;
  items: SectorRecordView[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

type Access = {
  grant: Grant;
  definition: SectorFeatureDefinition & { records: readonly SectorRecordKind[] };
  module: ReturnType<typeof getModule>;
};

const MAX_TITLE = 300;
const REASON_MIN = 3;
const REASON_MAX = 500;
const DEADLINE_TITLE_MAX = 200;
const SEARCH_MAX = 100;

/**
 * Whether the person may use the function on this channel, and with which scope. Throws
 * SectorRecordError (unknown, off or not built) or PermissionDeniedError (role).
 */
export async function authorizeSector(
  prisma: Pick<PrismaClient, 'tenant'>,
  principal: Principal,
  feature: string,
  operation: 'read' | 'manage',
  channel: RecordChannel,
): Promise<Access> {
  const definition = isSectorFeature(feature) ? sectorFeature(feature) : undefined;
  const tenant = await prisma.tenant.findUnique({
    where: { id: principal.tenantId },
    select: { module: true, enabledFeatures: true, miniAppFeatures: true },
  });
  if (!definition || !tenant || !sectorFeatureApplies(feature, tenant.module)) {
    throw new SectorRecordError(
      'Funzione non disponibile per questa organizzazione',
      404,
      'NOT_FOUND',
    );
  }
  const on = [
    ...(channel === 'miniapp' ? [] : tenant.enabledFeatures),
    ...(channel === 'dashboard' ? [] : tenant.miniAppFeatures),
  ];
  if (!on.includes(feature)) {
    throw new SectorRecordError(
      `«${definition.label}» ${SWITCHED_OFF[channel]}`,
      403,
      'SECTOR_FEATURE_OFF',
    );
  }
  if (!definition.ready || !definition.records?.length) {
    throw new SectorRecordError(
      `«${definition.label}» è in preparazione`,
      409,
      'SECTOR_FEATURE_NOT_READY',
    );
  }
  const permission = `${feature as SectorFeature}.${operation}` as const;
  // Through a delegation the route already checked the operation and the register (MF8): the
  // whole register of the grantor, as for its staff.
  const grant: Grant = principal.delegation
    ? { principal, permission, scope: 'tenant' }
    : authorize(principal, permission);
  return {
    grant,
    definition: { ...definition, records: definition.records },
    module: getModule(tenant.module),
  };
}

/**
 * A4-2: how much of a register a person may take out of SinfonIA: never more than they read. Null
 * without the permission; through a delegation the route checked its EXPORT operation.
 */
function exportScope(principal: Principal, access: Access): PermissionScope | null {
  if (principal.delegation) {
    return principal.delegation.operations.includes('EXPORT') ? access.grant.scope : null;
  }
  const permission = `${access.definition.id}.export` as Permission;
  if (!permits(principal, permission)) return null;
  return narrowerScope(access.grant.scope, authorize(principal, permission).scope);
}

/** Fase 4B: whether a person reopens a closed register: an administrator, never by delegation. */
function canReopen(principal: Principal): boolean {
  if (principal.delegation) return false;
  try {
    return authorize(principal, 'organization.manage').scope === 'tenant';
  } catch {
    return false;
  }
}

/**
 * Fase 4B: whether a person reviews the field book: the review permission for the whole
 * organization, or a delegation with its APPROVE operation.
 */
function canReview(principal: Principal): boolean {
  if (principal.delegation) return principal.delegation.operations.includes('APPROVE');
  try {
    return authorize(principal, 'field_book.review').scope === 'tenant';
  } catch {
    return false;
  }
}

function choiceLabel(kind: SectorRecordKind, key: string, value: unknown): string {
  const field = kind.fields.find((f) => f.key === key);
  if (field?.type === 'choice') {
    return field.options?.find((o) => o.value === value)?.label ?? String(value);
  }
  return String(value);
}

/** The title of an entry from its declared title fields, or the label of its kind. */
export function recordTitle(kind: SectorRecordKind, data: Record<string, unknown>): string {
  const parts = kind.titleFields
    .filter((key) => data[key] !== undefined && data[key] !== null && data[key] !== '')
    .map((key) => choiceLabel(kind, key, data[key]));
  const title = parts.length > 0 ? parts.join(' · ') : kind.label;
  return title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}…` : title;
}

function dateOf(data: Record<string, unknown>, key: string | undefined): Date | null {
  if (!key || typeof data[key] !== 'string') return null;
  return parseIsoDate(data[key]);
}

/** The title of the deadline of an entry: its kind of entry, then its title. */
export function deadlineTitle(kind: SectorRecordKind, title: string): string {
  return `${kind.label}: ${title}`;
}

/** The key of the person to remind in the data of an entry, apart from the declared fields. */
const NOTIFY_KEY = 'notify';
/** Fase 3D: the plot of the company an entry is about (kinds with `plotLink`). */
export const PLOT_KEY = 'plotId';
/** Fase 4A-1: the product of the catalog an entry names, and its registration number that day. */
export const PRODUCT_KEY = 'productId';
export const PRODUCT_REG_KEY = 'productRegistration';
/** Fase 4A-2: the operator and the equipment of the company an entry names. */
export const OPERATOR_KEY = 'operatorId';
export const EQUIPMENT_KEY = 'equipmentId';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How a person shows in a register: the email, or a chat-only account (no email of its own). */
export function personLabel(user: { id: string; email: string }): string {
  return user.email.endsWith('@local.invalid')
    ? `Account solo chat (…${user.id.slice(-4)})`
    : user.email;
}

/** The person to remind, taken out of the data: only for kinds that declare it, as an id. */
function splitNotify(
  kind: SectorRecordKind,
  data: unknown,
): { fields: unknown; notify: string | null } {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !(NOTIFY_KEY in data)) {
    return { fields: data, notify: null };
  }
  const { [NOTIFY_KEY]: raw, ...fields } = data as Record<string, unknown>;
  if (raw === null || raw === undefined || raw === '') return { fields, notify: null };
  if (!kind.notify || typeof raw !== 'string' || !UUID.test(raw)) {
    throw new SectorRecordError(`Campo «${kind.notify ?? 'Persona da avvisare'}» non valido`);
  }
  return { fields, notify: raw.toLowerCase() };
}

function notifyOf(data: unknown): string | null {
  const value = (data as Record<string, unknown> | null)?.[NOTIFY_KEY];
  return typeof value === 'string' ? value : null;
}

/** The plot named by an entry, taken out of the data: only for kinds that link one, as an id. */
function splitPlot(
  kind: SectorRecordKind,
  data: unknown,
): { fields: unknown; plotId: string | null } {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !(PLOT_KEY in data)) {
    return { fields: data, plotId: null };
  }
  const { [PLOT_KEY]: raw, ...fields } = data as Record<string, unknown>;
  if (raw === null || raw === undefined || raw === '') return { fields, plotId: null };
  if (!kind.plotLink || typeof raw !== 'string' || !UUID.test(raw)) {
    throw new SectorRecordError('Campo «Appezzamento» non valido');
  }
  return { fields, plotId: raw.toLowerCase() };
}

/**
 * The product named by an entry, taken out of the data: only for kinds that link one, as an id.
 * Its registration number is written by the server, never taken from the request.
 */
function splitProduct(
  kind: SectorRecordKind,
  data: unknown,
): { fields: unknown; productId: string | null } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { fields: data, productId: null };
  }
  const fields = { ...(data as Record<string, unknown>) };
  const raw = fields[PRODUCT_KEY];
  delete fields[PRODUCT_KEY];
  delete fields[PRODUCT_REG_KEY];
  if (raw === null || raw === undefined || raw === '') return { fields, productId: null };
  if (!kind.productLink || typeof raw !== 'string' || !UUID.test(raw)) {
    throw new SectorRecordError('Campo «Prodotto» non valido');
  }
  return { fields, productId: raw.toLowerCase() };
}

/** The operator and the equipment named by an entry, taken out of the data, as ids. */
function splitRegistry(
  kind: SectorRecordKind,
  data: unknown,
): { fields: unknown; operatorId: string | null; equipmentId: string | null } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { fields: data, operatorId: null, equipmentId: null };
  }
  const fields = { ...(data as Record<string, unknown>) };
  const ids: Record<string, string | null> = {};
  for (const [key, label] of [
    [OPERATOR_KEY, 'Operatore'],
    [EQUIPMENT_KEY, 'Attrezzatura'],
  ] as const) {
    const raw = fields[key];
    delete fields[key];
    if (raw === null || raw === undefined || raw === '') {
      ids[key] = null;
      continue;
    }
    if (!kind.registryLink || typeof raw !== 'string' || !UUID.test(raw)) {
      throw new SectorRecordError(`Campo «${label}» non valido`);
    }
    ids[key] = raw.toLowerCase();
  }
  return { fields, operatorId: ids[OPERATOR_KEY], equipmentId: ids[EQUIPMENT_KEY] };
}

/** The operator or equipment named by stored data, if any. */
function registryIdOf(data: unknown, key: string): string | null {
  const value = (data as Record<string, unknown> | null)?.[key];
  return typeof value === 'string' ? value : null;
}

/** The product named by stored data, if any. */
export function productIdOf(data: unknown): string | null {
  const value = (data as Record<string, unknown> | null)?.[PRODUCT_KEY];
  return typeof value === 'string' ? value : null;
}

/** The plot named by stored data, if any. */
export function plotIdOf(data: unknown): string | null {
  const value = (data as Record<string, unknown> | null)?.[PLOT_KEY];
  return typeof value === 'string' ? value : null;
}

function validate(kind: SectorRecordKind, input: unknown): Record<string, unknown> {
  const { fields: withoutRegistry, operatorId, equipmentId } = splitRegistry(kind, input);
  const { fields: withoutProduct, productId } = splitProduct(kind, withoutRegistry);
  const { fields: withoutPlot, plotId } = splitPlot(kind, withoutProduct);
  const { fields: data, notify } = splitNotify(kind, withoutPlot);
  const parsed = fieldListSchema(kind.fields).safeParse(data ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = kind.fields.find((f) => f.key === issue?.path[0]);
    throw new SectorRecordError(
      field
        ? `Campo «${field.label}» non valido`
        : `Dati non validi: ${issue?.message ?? 'controlla i campi'}`,
    );
  }
  for (const key of [kind.dateField, kind.dueField]) {
    const value = key ? parsed.data[key] : undefined;
    if (typeof value === 'string' && !parseIsoDate(value)) {
      const label = kind.fields.find((f) => f.key === key)?.label ?? key;
      throw new SectorRecordError(`Campo «${label}»: data inesistente`);
    }
  }
  // Fase 4D: what is written is what has been done, and the numbers agree with each other.
  const done = kind.pastOnly && kind.dateField ? parsed.data[kind.dateField] : undefined;
  if (typeof done === 'string' && done > todayInRome()) {
    throw new SectorRecordError('La data non può essere dopo oggi');
  }
  for (const { low, high, message } of kind.ordered ?? []) {
    const [a, b] = [parsed.data[low], parsed.data[high]];
    if (typeof a === 'number' && typeof b === 'number' && a > b)
      throw new SectorRecordError(message);
  }
  return {
    ...parsed.data,
    ...(notify ? { [NOTIFY_KEY]: notify } : {}),
    ...(plotId ? { [PLOT_KEY]: plotId } : {}),
    ...(productId ? { [PRODUCT_KEY]: productId } : {}),
    ...(operatorId ? { [OPERATOR_KEY]: operatorId } : {}),
    ...(equipmentId ? { [EQUIPMENT_KEY]: equipmentId } : {}),
  };
}

/** The reason of a correction or a voiding: required, 3 to 500 characters. */
function reasonOf(value: unknown, what: 'rettifica' | 'annullamento' | 'rinvio'): string {
  const reason = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (reason.length < REASON_MIN) {
    const of = {
      rettifica: 'della rettifica',
      annullamento: 'dell’annullamento',
      rinvio: 'del rinvio',
    };
    throw new SectorRecordError(
      `Indica il motivo ${of[what]} (almeno ${REASON_MIN} caratteri)`,
      400,
      'REASON_REQUIRED',
    );
  }
  if (reason.length > REASON_MAX) {
    throw new SectorRecordError(`Il motivo può avere al massimo ${REASON_MAX} caratteri`);
  }
  return reason;
}

/** The same JSON whatever the order of the keys (PostgreSQL reorders them in jsonb). */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function conflict(): SectorRecordError {
  return new SectorRecordError(
    'La voce è stata modificata nel frattempo: ricarica la pagina e riprova',
    409,
    'VERSION_CONFLICT',
  );
}

function voidedError(): SectorRecordError {
  return new SectorRecordError('La voce è annullata: non si può più modificare', 409, 'VOIDED');
}

function kindOf(access: Access, kind: string): SectorRecordKind {
  const found = sectorRecordKind(access.definition.id, kind);
  if (!found) throw new SectorRecordError(`Tipo di voce sconosciuto: ${kind}`);
  return found;
}

/** The row of the history for the entry as it is now. */
function versionOf(
  row: {
    id: string;
    orgId: string;
    version: number;
    title: string;
    data: unknown;
    occurredOn: Date | null;
    dueDate: Date | null;
  },
  action: 'CREATED' | 'CORRECTED' | 'VOIDED' | 'APPROVED' | 'RETURNED',
  reason: string | null,
  /** Where it was written: a channel of the function, or a chat (Fase 4E-1). */
  channel: RecordChannel | ChatChannel,
  userId: string,
): Prisma.SectorRecordVersionUncheckedCreateInput {
  return {
    recordId: row.id,
    orgId: row.orgId,
    version: row.version,
    action,
    title: row.title,
    data: row.data ?? {},
    occurredOn: row.occurredOn,
    dueDate: row.dueDate,
    reason,
    channel,
    changedBy: userId,
  };
}

const INCLUDE = {
  author: { select: { id: true, email: true } },
  attachments: {
    select: { id: true, fileName: true, mimeType: true, fileSize: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  },
} as const satisfies Prisma.SectorRecordInclude;

type RecordRow = Prisma.SectorRecordGetPayload<{ include: typeof INCLUDE }>;

function toView(
  row: RecordRow,
  access: Access,
  today: string,
  people: ReadonlyMap<string, string>,
): SectorRecordView {
  const kind = access.definition.records.find((r) => r.kind === row.kind);
  const notify = kind?.notify ? notifyOf(row.data) : null;
  return {
    id: row.id,
    feature: row.feature,
    kind: row.kind,
    kindLabel: kind?.label ?? row.kind,
    title: row.title,
    data: (row.data ?? {}) as Record<string, unknown>,
    occurredOn: row.occurredOn ? toIsoDate(row.occurredOn) : null,
    dueDate: row.dueDate ? toIsoDate(row.dueDate) : null,
    daysLeft: row.dueDate ? daysUntil(row.dueDate, today) : null,
    author: row.author ? { id: row.author.id, email: row.author.email } : null,
    notify: notify
      ? { id: notify, label: people.get(notify) ?? 'Persona non più nell’organizzazione' }
      : null,
    mine: row.createdBy === access.grant.principal.userId,
    version: row.version,
    voided:
      row.voidedAt && row.voidReason
        ? {
            at: row.voidedAt.toISOString(),
            reason: row.voidReason,
            by: row.voidedBy ? (people.get(row.voidedBy) ?? null) : null,
          }
        : null,
    review:
      kind?.review && row.reviewState
        ? {
            state: row.reviewState,
            reasons:
              row.reviewState === 'INCOMPLETE'
                ? incompleteReasons(kind, (row.data ?? {}) as Record<string, unknown>)
                : [],
            by: row.reviewedBy ? (people.get(row.reviewedBy) ?? null) : null,
            at: row.reviewedAt ? row.reviewedAt.toISOString() : null,
            note: row.reviewNote,
          }
        : null,
    attachments: row.attachments.map((a) => ({
      id: a.id,
      fileName: a.fileName,
      mimeType: a.mimeType,
      fileSize: a.fileSize,
      createdAt: a.createdAt.toISOString(),
    })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** What a grant reaches: the whole register, or the caller's own entries. */
function reach(access: Access): Prisma.SectorRecordWhereInput {
  const { principal } = access.grant;
  return {
    orgId: principal.tenantId,
    feature: access.definition.id,
    ...(access.grant.scope === 'tenant' ? {} : { createdBy: principal.userId }),
  };
}

export type SectorFilters = {
  kind?: string;
  /** Entries in force (default), voided ones, or both. */
  state?: 'active' | 'voided' | 'all';
  search?: string;
  from?: string;
  to?: string;
  expiringWithinDays?: number;
  /** Fase 4B: only the entries in this state of the review. */
  review?: RecordReviewState;
};

/** The entries a grant reaches, narrowed by the filters of the register. */
function filterWhere(
  access: Access,
  input: SectorFilters,
  today: string,
): Prisma.SectorRecordWhereInput {
  const where: Prisma.SectorRecordWhereInput = { ...reach(access) };
  const state = input.state ?? 'active';
  if (state === 'active') where.voidedAt = null;
  if (state === 'voided') where.voidedAt = { not: null };
  if (input.kind) where.kind = kindOf(access, input.kind).kind;
  if (input.review) where.reviewState = input.review;
  const from = input.from ? parseIsoDate(input.from) : null;
  const to = input.to ? parseIsoDate(input.to) : null;
  if ((input.from && !from) || (input.to && !to)) {
    throw new SectorRecordError('Le date del filtro devono essere AAAA-MM-GG');
  }
  if (from || to) {
    where.occurredOn = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
  }
  if (input.expiringWithinDays !== undefined) {
    const horizon = parseIsoDate(today)!;
    horizon.setUTCDate(horizon.getUTCDate() + input.expiringWithinDays);
    where.dueDate = { not: null, lte: horizon };
  }
  const search = input.search?.trim().slice(0, SEARCH_MAX);
  if (search) where.title = { contains: search, mode: 'insensitive' };
  return where;
}

/** Files an entry accepts: documents and photos, recognized from their content. */
const ATTACHMENT_MIME: Partial<Record<string, string>> = {
  pdf: 'application/pdf',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};
const MAX_ATTACHMENTS_PER_RECORD = 10;
/** SPE F8a: the readings an entry may come from, by function and kind. */
const DRAFT_SCHEMAS: Record<string, readonly string[]> = {
  'field_book:treatment': [PLANT_PROTECTION_SCHEMA_ID, PRODUCT_LABEL_SCHEMA_ID],
};
const MAX_EXPORT_ROWS = 10_000;
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

export class SectorRecordService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly options: {
      clock?: () => Date;
      /** Reminds a deadline at once when it is already close (the compliance service). */
      remindNow?: (input: { tenantId: string; deadlineId: string }) => Promise<unknown>;
      /** Where the files of the entries are kept; without it, entries take no files. */
      storage?: StorageService;
      maxAttachmentBytes?: number;
    } = {},
  ) {}

  private today(): string {
    return todayInRome(this.options.clock?.() ?? new Date());
  }

  async list(
    principal: Principal,
    input: {
      feature: string;
      channel: RecordChannel;
      kind?: string;
      state?: 'active' | 'voided' | 'all';
      search?: string;
      from?: string;
      to?: string;
      expiringWithinDays?: number;
      page?: number;
      limit?: number;
    },
  ): Promise<SectorRegisterPage> {
    const access = await authorizeSector(
      this.prisma,
      principal,
      input.feature,
      'read',
      input.channel,
    );
    const canManage = await this.canManage(principal, input.feature, input.channel);
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
    const page = Math.max(input.page ?? 1, 1);
    const today = this.today();
    const where = filterWhere(access, input, today);

    const [total, rows] = await Promise.all([
      this.prisma.sectorRecord.count({ where }),
      this.prisma.sectorRecord.findMany({
        where,
        include: INCLUDE,
        orderBy:
          input.expiringWithinDays !== undefined
            ? [{ dueDate: 'asc' }, { createdAt: 'desc' }]
            : [{ occurredOn: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    const labels = await this.labelsOf(rows);
    return {
      feature: {
        id: access.definition.id,
        label: access.definition.label,
        description: access.definition.description,
      },
      kinds: access.definition.records,
      canManage,
      canExport: exportScope(principal, access) !== null,
      canVoid: principal.delegation
        ? principal.delegation.operations.includes('DELETE')
        : canManage,
      people: await this.people(principal, input.feature, input.channel),
      plots: await this.plots(principal, access),
      ...(access.definition.records.some((k) => k.registryLink)
        ? await registryChoices(this.prisma, principal.tenantId)
        : { operators: [], equipment: [] }),
      review: access.definition.records.some((k) => k.review)
        ? {
            canReview: canReview(principal),
            canReopen: canReopen(principal),
            closedUntil: await closedUntil(this.prisma, principal.tenantId, access.definition.id),
          }
        : null,
      items: rows.map((r) => toView(r, access, today, labels)),
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /** The labels of the people named in these entries, or who voided them. */
  private async labelsOf(
    rows: ReadonlyArray<{ data: unknown; voidedBy?: string | null; reviewedBy?: string | null }>,
  ): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        rows
          .flatMap((r) => [notifyOf(r.data), r.voidedBy ?? null, r.reviewedBy ?? null])
          .filter((v) => v !== null),
      ),
    ];
    if (ids.length === 0) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, email: true },
    });
    return new Map(users.map((u) => [u.id, personLabel(u)]));
  }

  /** The plots an entry may name (see SectorRegisterPage.plots). */
  private async plots(principal: Principal, access: Access): Promise<PlotChoice[]> {
    if (!access.definition.records.some((k) => k.plotLink)) return [];
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: principal.tenantId },
      select: { enabledFeatures: true },
    });
    if (!tenant?.enabledFeatures.includes(LAND_FEATURE)) return [];
    return plotChoices(this.prisma, principal.tenantId);
  }

  /** Who the writer may name as the person to remind (see SectorRegisterPage.people). */
  private async people(
    principal: Principal,
    feature: string,
    channel: RecordChannel,
  ): Promise<SectorPerson[]> {
    // Who works through a delegation never sees the people of the grantor.
    if (principal.delegation) return [];
    let manage: Access;
    try {
      manage = await authorizeSector(this.prisma, principal, feature, 'manage', channel);
    } catch {
      return [];
    }
    if (!manage.definition.records.some((k) => k.notify)) return [];
    const rows = await this.prisma.membership.findMany({
      where: {
        orgId: principal.tenantId,
        status: 'ACTIVE',
        ...(manage.grant.scope === 'tenant' ? {} : { userId: principal.userId }),
      },
      select: { user: { select: { id: true, email: true } } },
      take: 1000,
    });
    return rows
      .map((r) => ({ id: r.user.id, label: personLabel(r.user) }))
      .sort((a, b) => a.label.localeCompare(b.label, 'it'));
  }

  /**
   * The person to remind must be an active person of the organization, and a member writing
   * their own entries can name only themselves.
   */
  private async checkNotify(access: Access, data: Record<string, unknown>): Promise<void> {
    const id = notifyOf(data);
    if (!id) return;
    const { principal } = access.grant;
    if (principal.delegation) {
      throw new SectorRecordError(
        'Con una delega non si indicano persone dell’organizzazione da avvisare',
        403,
      );
    }
    if (access.grant.scope !== 'tenant' && id !== principal.userId) {
      throw new SectorRecordError('Come persona da avvisare puoi indicare solo te stesso', 403);
    }
    const member = await this.prisma.membership.findFirst({
      where: { orgId: principal.tenantId, userId: id, status: 'ACTIVE' },
      select: { id: true },
    });
    if (!member) {
      throw new SectorRecordError(
        'La persona da avvisare non è tra le persone dell’organizzazione',
      );
    }
  }

  /**
   * Fase 3D: the plot named by an entry must be of the organization; its name is written in the
   * field «Appezzamento» as it is that day. An archived plot only if it was archived after the
   * date of the entry, or the entry already named it.
   */
  private async withPlot(
    access: Access,
    kind: SectorRecordKind,
    data: Record<string, unknown>,
    before: unknown,
  ): Promise<Record<string, unknown>> {
    const plotId = plotIdOf(data);
    if (!plotId || !kind.plotLink) return data;
    const plot = await this.prisma.fieldPlot.findFirst({
      where: { id: plotId, orgId: access.grant.principal.tenantId },
      select: { name: true, archivedAt: true },
    });
    if (!plot) throw new SectorRecordError('Appezzamento non trovato');
    const day = dateOf(data, kind.dateField);
    if (plot.archivedAt && plotIdOf(before) !== plotId && (!day || plot.archivedAt <= day)) {
      throw new SectorRecordError('L’appezzamento è archiviato: scegline un altro');
    }
    const field = kind.fields.find((f) => f.key === 'plot');
    return field ? { ...data, plot: plot.name.slice(0, field.maxLength ?? 200) } : data;
  }

  /**
   * Fase 4A-1: the product named by an entry must be of the catalog or of the organization, and of
   * a kind the entry takes; its name and registration number are written as they are that day. An
   * archived product only if the entry already named it.
   */
  private async withProduct(
    access: Access,
    kind: SectorRecordKind,
    data: Record<string, unknown>,
    before: unknown,
  ): Promise<Record<string, unknown>> {
    const productId = productIdOf(data);
    if (!productId || !kind.productLink) return data;
    const product = await productForEntry(
      this.prisma,
      access.grant.principal.tenantId,
      productId,
      productIdOf(before) === productId,
    );
    if (!product || !kind.productLink.includes(product.kind)) {
      throw new SectorRecordError('Prodotto non trovato nel catalogo');
    }
    const field = kind.fields.find((f) => f.key === 'product');
    return {
      ...data,
      ...(field ? { product: product.name.slice(0, field.maxLength ?? 200) } : {}),
      ...(product.registrationNumber ? { [PRODUCT_REG_KEY]: product.registrationNumber } : {}),
    };
  }

  /**
   * Fase 4A-2: the operator and the equipment named by an entry must be of the organization; their
   * names are written in the fields as they are that day. Archived ones only if the entry already
   * named them.
   */
  private async withRegistry(
    access: Access,
    kind: SectorRecordKind,
    data: Record<string, unknown>,
    before: unknown,
  ): Promise<Record<string, unknown>> {
    if (!kind.registryLink) return data;
    let out = data;
    for (const [key, what, field, label] of [
      [OPERATOR_KEY, 'operator', 'operator', 'Operatore'],
      [EQUIPMENT_KEY, 'equipment', 'equipment', 'Attrezzatura'],
    ] as const) {
      const id = registryIdOf(out, key);
      if (!id) continue;
      const found = await registryForEntry(
        this.prisma,
        access.grant.principal.tenantId,
        what,
        id,
        registryIdOf(before, key) === id,
      );
      if (!found) throw new SectorRecordError(`${label} non trovato tra quelli dell’azienda`);
      const def = kind.fields.find((f) => f.key === field);
      if (def) out = { ...out, [field]: found.name.slice(0, def.maxLength ?? 200) };
    }
    return out;
  }

  private async canManage(principal: Principal, feature: string, channel: RecordChannel) {
    // Through a delegation: writing only when the delegation includes it.
    if (principal.delegation) {
      return principal.delegation.operations.some((o) => o === 'CREATE' || o === 'UPDATE');
    }
    try {
      await authorizeSector(this.prisma, principal, feature, 'manage', channel);
      return true;
    } catch {
      return false;
    }
  }

  async get(
    principal: Principal,
    input: { feature: string; channel: RecordChannel; id: string },
  ): Promise<SectorRecordView> {
    const access = await authorizeSector(
      this.prisma,
      principal,
      input.feature,
      'read',
      input.channel,
    );
    const row = await this.prisma.sectorRecord.findFirst({
      where: { ...reach(access), id: input.id },
      include: INCLUDE,
    });
    if (!row) throw new NotFoundError('Voce non trovata');
    return toView(row, access, this.today(), await this.labelsOf([row]));
  }

  async create(
    principal: Principal,
    input: {
      feature: string;
      channel: RecordChannel;
      kind: string;
      data: unknown;
      /** Fase 4B: saved as a draft (reviewed registers). */
      draft?: boolean;
      /**
       * Fase 4E-1: written in a chat, with the switches of `channel` (the Mini App for Telegram):
       * the history and the activity log say the chat.
       */
      via?: ChatChannel;
      /** SPE F8a: the reading the form was filled in from; saved, it is closed with the entry. */
      perceptionDraftId?: string;
    },
  ): Promise<SectorRecordView> {
    const access = await authorizeSector(
      this.prisma,
      principal,
      input.feature,
      'manage',
      input.channel,
    );
    const kind = kindOf(access, input.kind);
    const data = await this.withRegistry(
      access,
      kind,
      await this.withProduct(
        access,
        kind,
        await this.withPlot(access, kind, validate(kind, input.data), null),
        null,
      ),
      null,
    );
    await this.checkNotify(access, data);
    await this.assertOpen(access, kind, [dateOf(data, kind.dateField)]);
    const reviewState = stateOnSave(kind, data, input.draft === true, null);
    const reading = input.perceptionDraftId
      ? await this.readingOf(access, kind, input.perceptionDraftId)
      : null;
    const write = async (tx: PrismaTx) => {
      const row = await tx.sectorRecord.create({
        data: {
          orgId: principal.tenantId,
          feature: access.definition.id,
          kind: kind.kind,
          title: recordTitle(kind, data),
          data: data as Prisma.InputJsonObject,
          occurredOn: dateOf(data, kind.dateField),
          dueDate: dateOf(data, kind.dueField),
          createdBy: principal.userId,
          updatedBy: principal.userId,
          reviewState,
        },
      });
      await tx.sectorRecordVersion.create({
        data: versionOf(row, 'CREATED', null, input.via ?? input.channel, principal.userId),
      });
      const deadline = await this.syncDeadline(tx, access, kind, row);
      await new AuditService(tx).logEvent({
        tenantId: principal.tenantId,
        userId: principal.userId,
        eventType: 'SECTOR_RECORD_CREATED',
        payload: {
          recordId: row.id,
          feature: row.feature,
          kind: row.kind,
          channel: input.via ?? input.channel,
        },
      });
      if (reading) {
        for (const file of reading.files) {
          await this.attach(tx, principal, row, file, input.channel);
        }
        await completeDraft(tx, reading.actor, {
          draftId: reading.draftId,
          schemaIds: reading.schemaIds,
          target: { type: 'sector_record', id: row.id },
          final: {
            // A field emptied in the form is a correction too.
            ...Object.fromEntries(
              kind.fields.map((f) => [f.key, (data[f.key] as string | number | undefined) ?? null]),
            ),
            registrationNumber: (data[PRODUCT_REG_KEY] as string | undefined) ?? null,
          },
        });
      }
      return { id: row.id, deadlineId: deadline };
    };
    let saved: { id: string; deadlineId: string | null };
    try {
      saved = await withTransaction(this.prisma, write);
    } catch (err) {
      // Nothing was written: the copies of the photos would be orphans.
      for (const f of reading?.files ?? []) await this.deleteFile(principal.tenantId, f.path);
      throw err;
    }
    const { id, deadlineId } = saved;
    await this.remind(principal.tenantId, deadlineId);
    return this.get(principal, { feature: input.feature, channel: input.channel, id });
  }

  /** SPE F8a: the reading a new entry comes from, with its photos copied for the entry. */
  private async readingOf(access: Access, kind: SectorRecordKind, draftId: string) {
    const { principal, scope } = access.grant;
    const schemaIds = DRAFT_SCHEMAS[`${access.definition.id}:${kind.kind}`];
    if (!schemaIds || principal.delegation) {
      throw new PerceptionError(
        'Questa voce non si può scrivere da una lettura',
        'PERCEPTION_WRONG_SCHEMA',
      );
    }
    const actor = {
      orgId: principal.tenantId,
      userId: principal.userId,
      readAll: scope === 'tenant',
    };
    const draft = await draftForHandoff(this.prisma, actor, { draftId, schemaIds });
    const storage = this.options.storage;
    const photos = storage
      ? await photosForHandoff(this.prisma, storage, draft, MAX_ATTACHMENTS_PER_RECORD)
      : [];
    const files: Array<DraftFile & { path: string }> = [];
    try {
      for (const p of photos) {
        const saved = await storage!.save(actor.orgId, p.fileName, p.content, p.mimeType);
        files.push({ ...p, path: saved.storagePath });
      }
    } catch (err) {
      for (const f of files) await this.deleteFile(actor.orgId, f.path);
      throw err;
    }
    return { draftId, schemaIds, actor, files };
  }

  /**
   * A correction: the new content, with its reason, becomes a new version; the previous ones stay
   * in the history. `expectedVersion`, when given, must be the current one (no lost update).
   */
  async update(
    principal: Principal,
    input: {
      feature: string;
      channel: RecordChannel;
      id: string;
      data: unknown;
      reason: unknown;
      expectedVersion?: number;
      /** Fase 4B: kept as a draft (reviewed registers). */
      draft?: boolean;
    },
  ): Promise<SectorRecordView> {
    const access = await authorizeSector(
      this.prisma,
      principal,
      input.feature,
      'manage',
      input.channel,
    );
    const existing = await this.prisma.sectorRecord.findFirst({
      where: { ...reach(access), id: input.id },
    });
    if (!existing) throw new NotFoundError('Voce non trovata');
    if (existing.voidedAt) throw voidedError();
    if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
      throw conflict();
    }
    const kind = kindOf(access, existing.kind);
    const data = await this.withRegistry(
      access,
      kind,
      await this.withProduct(
        access,
        kind,
        await this.withPlot(access, kind, validate(kind, input.data), existing.data),
        existing.data,
      ),
      existing.data,
    );
    const reason = reasonOf(input.reason, 'rettifica');
    if (canonical(data) === canonical(existing.data)) {
      throw new SectorRecordError('Nessuna modifica da registrare', 400, 'NO_CHANGE');
    }
    await this.checkNotify(access, data);
    await this.assertOpen(access, kind, [existing.occurredOn, dateOf(data, kind.dateField)]);
    const reviewState = stateOnSave(kind, data, input.draft === true, existing.reviewState);
    const deadlineId = await withTransaction(this.prisma, async (tx) => {
      // Only from the version just read: a change made meanwhile is never overwritten.
      const done = await tx.sectorRecord.updateMany({
        where: { id: existing.id, version: existing.version, voidedAt: null },
        data: {
          title: recordTitle(kind, data),
          data: data as Prisma.InputJsonObject,
          occurredOn: dateOf(data, kind.dateField),
          dueDate: dateOf(data, kind.dueField),
          updatedBy: principal.userId,
          version: existing.version + 1,
          // A correction is reviewed again; the approval stays in the history.
          ...(kind.review
            ? { reviewState, reviewedBy: null, reviewedAt: null, reviewNote: null }
            : {}),
        },
      });
      if (done.count !== 1) throw conflict();
      const row = await tx.sectorRecord.findUniqueOrThrow({ where: { id: existing.id } });
      await tx.sectorRecordVersion.create({
        data: versionOf(row, 'CORRECTED', reason, input.channel, principal.userId),
      });
      const deadline = await this.syncDeadline(tx, access, kind, row);
      await new AuditService(tx).logEvent({
        tenantId: principal.tenantId,
        userId: principal.userId,
        eventType: 'SECTOR_RECORD_UPDATED',
        payload: {
          recordId: row.id,
          feature: row.feature,
          kind: row.kind,
          version: row.version,
          channel: input.channel,
        },
      });
      return deadline;
    });
    await this.remind(principal.tenantId, deadlineId);
    return this.get(principal, { feature: input.feature, channel: input.channel, id: existing.id });
  }

  /**
   * Voids an entry, with its reason: it stays in the register with its files and history, out of
   * the lists and exports unless asked for, and its deadline is closed (no more reminders).
   */
  async void(
    principal: Principal,
    input: {
      feature: string;
      channel: RecordChannel;
      id: string;
      reason: unknown;
      expectedVersion?: number;
    },
  ): Promise<SectorRecordView> {
    const access = await authorizeSector(
      this.prisma,
      principal,
      input.feature,
      'manage',
      input.channel,
    );
    const existing = await this.prisma.sectorRecord.findFirst({
      where: { ...reach(access), id: input.id },
    });
    if (!existing) throw new NotFoundError('Voce non trovata');
    if (existing.voidedAt) {
      throw new SectorRecordError('La voce è già annullata', 409, 'VOIDED');
    }
    if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
      throw conflict();
    }
    const reason = reasonOf(input.reason, 'annullamento');
    await this.assertOpen(access, kindOf(access, existing.kind), [existing.occurredOn]);
    const now = this.options.clock?.() ?? new Date();
    await withTransaction(this.prisma, async (tx) => {
      const done = await tx.sectorRecord.updateMany({
        where: { id: existing.id, version: existing.version, voidedAt: null },
        data: {
          voidedAt: now,
          voidedBy: principal.userId,
          voidReason: reason,
          updatedBy: principal.userId,
          version: existing.version + 1,
        },
      });
      if (done.count !== 1) throw conflict();
      const row = await tx.sectorRecord.findUniqueOrThrow({ where: { id: existing.id } });
      await tx.sectorRecordVersion.create({
        data: versionOf(row, 'VOIDED', reason, input.channel, principal.userId),
      });
      // The deadline stays, closed: what was due is still among the closed deadlines.
      await tx.complianceDeadline.updateMany({
        where: { sectorRecordId: row.id, status: 'OPEN' },
        data: { status: 'CLOSED', closedAt: now },
      });
      await new AuditService(tx).logEvent({
        tenantId: principal.tenantId,
        userId: principal.userId,
        eventType: 'SECTOR_RECORD_VOIDED',
        payload: {
          recordId: row.id,
          feature: row.feature,
          kind: row.kind,
          version: row.version,
          channel: input.channel,
        },
      });
    });
    return this.get(principal, { feature: input.feature, channel: input.channel, id: existing.id });
  }

  /** The history of an entry, oldest first, with the same access as the entry itself. */
  async versions(
    principal: Principal,
    input: { feature: string; channel: RecordChannel; id: string },
  ): Promise<SectorRecordVersionView[]> {
    const { record } = await this.reachable(principal, input, 'read');
    const rows = await this.prisma.sectorRecordVersion.findMany({
      where: { recordId: record.id, orgId: principal.tenantId },
      include: { author: { select: { id: true, email: true } } },
      orderBy: { version: 'asc' },
    });
    return rows.map((v) => ({
      version: v.version,
      action: v.action,
      title: v.title,
      data: (v.data ?? {}) as Record<string, unknown>,
      occurredOn: v.occurredOn ? toIsoDate(v.occurredOn) : null,
      dueDate: v.dueDate ? toIsoDate(v.dueDate) : null,
      reason: v.reason,
      channel: v.channel,
      author: v.author ? personLabel(v.author) : null,
      changedAt: v.createdAt.toISOString(),
    }));
  }

  /**
   * The register as a file: CSV and Excel with every field, PDF with the main columns for a
   * check. The same entries the caller reads (members: their own), with the filters of the page;
   * refused when the organization's exports are off. At most 10,000 entries.
   */
  async export(
    principal: Principal,
    input: SectorFilters & {
      feature: string;
      channel: RecordChannel;
      format: RegisterExportFormat;
    },
  ): Promise<TableFile & { count: number; sha256: string | null }> {
    const readable = await authorizeSector(
      this.prisma,
      principal,
      input.feature,
      'read',
      input.channel,
    );
    const scope = exportScope(principal, readable);
    if (!scope) throw new PermissionDeniedError(`${readable.definition.id}.export` as Permission);
    const access: Access = { ...readable, grant: { ...readable.grant, scope } };
    if (!featureEnabled(principal.disabledFeatures, 'exports')) {
      throw new FeatureDisabledError('exports', access.grant.permission);
    }
    const today = this.today();
    const where = filterWhere(access, input, today);
    const total = await this.prisma.sectorRecord.count({ where });
    if (total > MAX_EXPORT_ROWS) {
      throw new SectorRecordError(
        `Troppe voci da esportare (${total}): restringi il periodo, al massimo ${MAX_EXPORT_ROWS}`,
        409,
        'EXPORT_TOO_LARGE',
      );
    }
    const rows = await this.prisma.sectorRecord.findMany({
      where,
      include: INCLUDE,
      orderBy: [{ occurredOn: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
    });
    const labels = await this.labelsOf(rows);
    const file = await registerTable({
      label: access.definition.label,
      kinds: access.definition.records,
      records: rows.map((r) => toView(r, access, today, labels)),
      format: input.format,
      today,
    });
    // Fase 4B: the export of a reviewed register is recorded with its SHA-256, to check a file
    // later.
    let sha256: string | null = null;
    if (access.definition.records.some((k) => k.review)) {
      sha256 = createHash('sha256').update(file.content).digest('hex');
      await this.prisma.registerExport.create({
        data: {
          orgId: principal.tenantId,
          feature: access.definition.id,
          format: input.format,
          fileName: file.fileName.slice(0, 200),
          sha256,
          rows: rows.length,
          filters: {
            kind: input.kind ?? null,
            state: input.state ?? 'active',
            from: input.from ?? null,
            to: input.to ?? null,
            search: input.search ?? null,
            review: input.review ?? null,
          },
          createdBy: principal.userId,
        },
      });
    }
    await new AuditService(this.prisma).logEvent({
      tenantId: principal.tenantId,
      userId: principal.userId,
      eventType: 'SECTOR_RECORDS_EXPORTED',
      payload: {
        feature: access.definition.id,
        format: input.format,
        count: rows.length,
        state: input.state ?? 'active',
        scope: access.grant.scope,
        channel: input.channel,
      },
    });
    return { ...file, count: rows.length, sha256 };
  }

  // --- Fase 4B: review, closed periods, recorded exports ---------------------------------------

  /** Refuses a change to an entry dated in a closed period of a reviewed register. */
  private async assertOpen(
    access: Access,
    kind: SectorRecordKind,
    days: ReadonlyArray<Date | null>,
  ): Promise<void> {
    if (!kind.review) return;
    const until = await closedUntil(
      this.prisma,
      access.grant.principal.tenantId,
      access.definition.id,
    );
    if (days.some((d) => inClosedPeriod(d, until))) {
      throw new SectorRecordError(
        `Il registro è chiuso fino al ${until!.split('-').reverse().join('/')}: le voci di quel periodo non si cambiano`,
        409,
        'PERIOD_CLOSED',
      );
    }
  }

  /** The entry a reviewer acts on, with the access to its register. */
  private async forReview(
    principal: Principal,
    input: { feature: string; channel: RecordChannel; id: string; expectedVersion?: number },
  ) {
    const access = await authorizeSector(
      this.prisma,
      principal,
      input.feature,
      'read',
      input.channel,
    );
    if (!access.definition.records.some((k) => k.review)) {
      throw new SectorRecordError('Questo registro non ha la revisione', 409, 'NO_REVIEW');
    }
    if (!canReview(principal)) throw new PermissionDeniedError('field_book.review');
    const existing = await this.prisma.sectorRecord.findFirst({
      where: { orgId: principal.tenantId, feature: access.definition.id, id: input.id },
    });
    if (!existing) throw new NotFoundError('Voce non trovata');
    if (existing.voidedAt) throw voidedError();
    if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
      throw conflict();
    }
    const kind = kindOf(access, existing.kind);
    await this.assertOpen(access, kind, [existing.occurredOn]);
    return { access, existing, kind };
  }

  private async reviewStep(
    principal: Principal,
    channel: RecordChannel,
    existing: { id: string; version: number },
    state: RecordReviewState,
    note: string | null,
    action: 'APPROVED' | 'RETURNED',
  ): Promise<void> {
    const now = this.options.clock?.() ?? new Date();
    await withTransaction(this.prisma, async (tx) => {
      const done = await tx.sectorRecord.updateMany({
        where: { id: existing.id, version: existing.version, voidedAt: null },
        data: {
          reviewState: state,
          reviewedBy: action === 'APPROVED' ? principal.userId : null,
          reviewedAt: action === 'APPROVED' ? now : null,
          reviewNote: note,
          updatedBy: principal.userId,
          version: existing.version + 1,
        },
      });
      if (done.count !== 1) throw conflict();
      const row = await tx.sectorRecord.findUniqueOrThrow({ where: { id: existing.id } });
      await tx.sectorRecordVersion.create({
        data: versionOf(row, action, note, channel, principal.userId),
      });
      await new AuditService(tx).logEvent({
        tenantId: principal.tenantId,
        userId: principal.userId,
        eventType: action === 'APPROVED' ? 'SECTOR_RECORD_APPROVED' : 'SECTOR_RECORD_RETURNED',
        payload: { recordId: row.id, feature: row.feature, kind: row.kind, version: row.version },
      });
    });
  }

  /** Approves an entry in review (or corrected), with an optional note. */
  async approve(
    principal: Principal,
    input: {
      feature: string;
      channel: RecordChannel;
      id: string;
      note?: string | null;
      expectedVersion?: number;
    },
  ): Promise<SectorRecordView> {
    const { existing } = await this.forReview(principal, input);
    if (!existing.reviewState || !REVIEWABLE.includes(existing.reviewState)) {
      throw new SectorRecordError(
        existing.reviewState === 'INCOMPLETE'
          ? 'La voce è incompleta: va completata prima della revisione'
          : 'La voce non è in revisione',
        409,
        'NOT_IN_REVIEW',
      );
    }
    const note = (input.note ?? '').trim().replace(/\s+/g, ' ');
    if (note.length > REASON_MAX) {
      throw new SectorRecordError(`La nota può avere al massimo ${REASON_MAX} caratteri`);
    }
    await this.reviewStep(principal, input.channel, existing, 'APPROVED', note || null, 'APPROVED');
    return this.get(principal, input);
  }

  /** Sends an entry back to its author, with the reason: it becomes a draft again. */
  async sendBack(
    principal: Principal,
    input: {
      feature: string;
      channel: RecordChannel;
      id: string;
      reason: unknown;
      expectedVersion?: number;
    },
  ): Promise<SectorRecordView> {
    const { existing } = await this.forReview(principal, input);
    if (!existing.reviewState || existing.reviewState === 'DRAFT') {
      throw new SectorRecordError('La voce è già una bozza', 409, 'ALREADY_DRAFT');
    }
    const reason = reasonOf(input.reason, 'rinvio');
    await this.reviewStep(principal, input.channel, existing, 'DRAFT', reason, 'RETURNED');
    return this.get(principal, input);
  }

  /** Sends a draft to review: in review, or incomplete when it cannot be approved yet. */
  async submit(
    principal: Principal,
    input: { feature: string; channel: RecordChannel; id: string },
  ): Promise<SectorRecordView> {
    const access = await authorizeSector(
      this.prisma,
      principal,
      input.feature,
      'manage',
      input.channel,
    );
    const existing = await this.prisma.sectorRecord.findFirst({
      where: { ...reach(access), id: input.id },
    });
    if (!existing) throw new NotFoundError('Voce non trovata');
    if (existing.voidedAt) throw voidedError();
    const kind = kindOf(access, existing.kind);
    if (!kind.review || existing.reviewState !== 'DRAFT') {
      throw new SectorRecordError('Solo una bozza si manda in revisione', 409, 'NOT_DRAFT');
    }
    await this.assertOpen(access, kind, [existing.occurredOn]);
    const state = stateOnSave(kind, (existing.data ?? {}) as Record<string, unknown>, false, null);
    await this.prisma.sectorRecord.update({
      where: { id: existing.id },
      data: { reviewState: state, updatedBy: principal.userId },
    });
    await new AuditService(this.prisma).logEvent({
      tenantId: principal.tenantId,
      userId: principal.userId,
      eventType: 'SECTOR_RECORD_SUBMITTED',
      payload: { recordId: existing.id, feature: existing.feature, kind: existing.kind },
    });
    return this.get(principal, input);
  }

  private async reviewedRegister(principal: Principal, feature: string, channel: RecordChannel) {
    const access = await authorizeSector(this.prisma, principal, feature, 'read', channel);
    if (!access.definition.records.some((k) => k.review)) {
      throw new SectorRecordError('Questo registro non ha la revisione', 409, 'NO_REVIEW');
    }
    return access;
  }

  /** The closures of a reviewed register, the latest first. */
  async closures(
    principal: Principal,
    input: { feature: string; channel: RecordChannel },
  ): Promise<
    Array<{
      id: string;
      closedUntil: string;
      note: string | null;
      closedAt: string;
      closedBy: string | null;
      reopenedAt: string | null;
      reopenReason: string | null;
    }>
  > {
    const access = await this.reviewedRegister(principal, input.feature, input.channel);
    const rows = await this.prisma.registerPeriodClose.findMany({
      where: { orgId: principal.tenantId, feature: access.definition.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const who = await this.labelsOf(rows.map((r) => ({ data: null, voidedBy: r.closedBy })));
    return rows.map((r) => ({
      id: r.id,
      closedUntil: toIsoDate(r.closedUntil),
      note: r.note,
      closedAt: r.createdAt.toISOString(),
      closedBy: r.closedBy ? (who.get(r.closedBy) ?? null) : null,
      reopenedAt: r.reopenedAt ? r.reopenedAt.toISOString() : null,
      reopenReason: r.reopenReason,
    }));
  }

  /**
   * Closes a reviewed register up to a day: only when every entry until then is approved or
   * voided. Its entries until then are no longer changed.
   */
  async closePeriod(
    principal: Principal,
    input: { feature: string; channel: RecordChannel; until: string; note?: string | null },
  ): Promise<{ closedUntil: string }> {
    const access = await this.reviewedRegister(principal, input.feature, input.channel);
    if (!canReview(principal)) throw new PermissionDeniedError('field_book.review');
    const until = parseIsoDate(input.until);
    if (!until) throw new SectorRecordError('Data di chiusura non valida');
    if (input.until > this.today()) {
      throw new SectorRecordError('Non si chiude un periodo che non è ancora finito');
    }
    const current = await closedUntil(this.prisma, principal.tenantId, access.definition.id);
    if (current && input.until <= current) {
      throw new SectorRecordError(
        `Il registro è già chiuso fino al ${current.split('-').reverse().join('/')}`,
        409,
        'ALREADY_CLOSED',
      );
    }
    const pending = await this.prisma.sectorRecord.count({
      where: {
        orgId: principal.tenantId,
        feature: access.definition.id,
        voidedAt: null,
        occurredOn: { lte: until },
        reviewState: { not: 'APPROVED' },
      },
    });
    if (pending > 0) {
      throw new SectorRecordError(
        `Ci sono ${pending} voci non approvate fino a quel giorno: vanno approvate o annullate prima della chiusura`,
        409,
        'PENDING_ENTRIES',
      );
    }
    const note = (input.note ?? '').trim().slice(0, REASON_MAX) || null;
    await withTransaction(this.prisma, async (tx) => {
      await tx.registerPeriodClose.create({
        data: {
          orgId: principal.tenantId,
          feature: access.definition.id,
          closedUntil: until,
          note,
          closedBy: principal.userId,
        },
      });
      await new AuditService(tx).logEvent({
        tenantId: principal.tenantId,
        userId: principal.userId,
        eventType: 'REGISTER_PERIOD_CLOSED',
        payload: { feature: access.definition.id, dueDate: input.until },
      });
    });
    return { closedUntil: input.until };
  }

  /** Reopens the latest closure of a register: an administrator, with a reason. */
  async reopenPeriod(
    principal: Principal,
    input: { feature: string; channel: RecordChannel; reason: unknown },
  ): Promise<{ closedUntil: string | null }> {
    const access = await this.reviewedRegister(principal, input.feature, input.channel);
    if (!canReopen(principal)) throw new PermissionDeniedError('organization.manage');
    const reason = reasonOf(input.reason, 'rinvio');
    const latest = await this.prisma.registerPeriodClose.findFirst({
      where: { orgId: principal.tenantId, feature: access.definition.id, reopenedAt: null },
      orderBy: { closedUntil: 'desc' },
    });
    if (!latest) throw new SectorRecordError('Il registro non è chiuso', 409, 'NOT_CLOSED');
    await withTransaction(this.prisma, async (tx) => {
      await tx.registerPeriodClose.update({
        where: { id: latest.id },
        data: { reopenedAt: new Date(), reopenedBy: principal.userId, reopenReason: reason },
      });
      await new AuditService(tx).logEvent({
        tenantId: principal.tenantId,
        userId: principal.userId,
        eventType: 'REGISTER_PERIOD_REOPENED',
        payload: { feature: access.definition.id, dueDate: toIsoDate(latest.closedUntil) },
      });
    });
    return {
      closedUntil: await closedUntil(this.prisma, principal.tenantId, access.definition.id),
    };
  }

  /** The recorded exports of a reviewed register, or the caller's own ones, the latest first. */
  async exportsOf(
    principal: Principal,
    input: { feature: string; channel: RecordChannel },
  ): Promise<
    Array<{
      id: string;
      format: string;
      fileName: string;
      sha256: string;
      rows: number;
      createdAt: string;
      by: string | null;
    }>
  > {
    const access = await this.reviewedRegister(principal, input.feature, input.channel);
    const rows = await this.prisma.registerExport.findMany({
      where: {
        orgId: principal.tenantId,
        feature: access.definition.id,
        ...(access.grant.scope === 'tenant' ? {} : { createdBy: principal.userId }),
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const who = await this.labelsOf(rows.map((r) => ({ data: null, voidedBy: r.createdBy })));
    return rows.map((r) => ({
      id: r.id,
      format: r.format,
      fileName: r.fileName,
      sha256: r.sha256,
      rows: r.rows,
      createdAt: r.createdAt.toISOString(),
      by: r.createdBy ? (who.get(r.createdBy) ?? null) : null,
    }));
  }

  /** Whether a file is one of the recorded exports of the register (same SHA-256). */
  async verifyExport(
    principal: Principal,
    input: { feature: string; channel: RecordChannel; content: Buffer },
  ): Promise<{
    sha256: string;
    match: { fileName: string; createdAt: string; rows: number } | null;
  }> {
    const access = await this.reviewedRegister(principal, input.feature, input.channel);
    const sha256 = createHash('sha256').update(input.content).digest('hex');
    const found = await this.prisma.registerExport.findFirst({
      where: { orgId: principal.tenantId, feature: access.definition.id, sha256 },
      orderBy: { createdAt: 'asc' },
    });
    return {
      sha256,
      match: found
        ? { fileName: found.fileName, createdAt: found.createdAt.toISOString(), rows: found.rows }
        : null,
    };
  }

  private async deleteFile(tenantId: string, storagePath: string): Promise<void> {
    await this.options.storage?.delete(tenantId, storagePath).catch(() => undefined);
  }

  /** The entry the caller reaches for this operation, or NotFoundError. */
  private async reachable(
    principal: Principal,
    input: { feature: string; channel: RecordChannel; id: string },
    operation: 'read' | 'manage',
  ) {
    const access = await authorizeSector(
      this.prisma,
      principal,
      input.feature,
      operation,
      input.channel,
    );
    const record = await this.prisma.sectorRecord.findFirst({
      where: { ...reach(access), id: input.id },
      select: {
        id: true,
        feature: true,
        kind: true,
        voidedAt: true,
        _count: { select: { attachments: true } },
      },
    });
    if (!record) throw new NotFoundError('Voce non trovata');
    return { access, record };
  }

  /**
   * Attaches a file to an entry: a PDF or a photo (JPEG, PNG, WEBP), recognized from its content
   * whatever its name says, within the size limit and at most 10 per entry.
   */
  async addAttachment(
    principal: Principal,
    input: {
      feature: string;
      channel: RecordChannel;
      id: string;
      fileName: string;
      content: Buffer;
    },
  ): Promise<SectorRecordView> {
    // Access first: nothing about the server is told to someone who cannot reach the entry.
    const { record } = await this.reachable(principal, input, 'manage');
    if (record.voidedAt) throw voidedError();
    const storage = this.options.storage;
    if (!storage) throw new SectorRecordError('Archivio dei file non configurato', 409);
    const max = this.options.maxAttachmentBytes ?? DEFAULT_MAX_BYTES;
    if (input.content.length === 0) throw new SectorRecordError('Il file è vuoto');
    if (input.content.length > max) {
      throw new SectorRecordError(
        `Il file supera il limite di ${Math.round((max / 1024 / 1024) * 10) / 10} MB`,
        400,
        'ATTACHMENT_TOO_LARGE',
      );
    }
    const kind = detectFileKind(input.content);
    const mimeType = kind ? ATTACHMENT_MIME[kind] : undefined;
    if (!mimeType) {
      throw new SectorRecordError(
        'Formato non ammesso: carica un PDF o una foto (JPEG, PNG, WEBP)',
        400,
        'UNSUPPORTED_MEDIA_TYPE',
      );
    }
    if (record._count.attachments >= MAX_ATTACHMENTS_PER_RECORD) {
      throw new SectorRecordError(
        `Una voce può avere al massimo ${MAX_ATTACHMENTS_PER_RECORD} file`,
        409,
        'TOO_MANY_ATTACHMENTS',
      );
    }
    const fileName = (input.fileName.trim() || 'documento').slice(0, 255);
    const saved = await storage.save(principal.tenantId, fileName, input.content, mimeType);
    try {
      const file = { fileName, mimeType, content: input.content, path: saved.storagePath };
      await withTransaction(this.prisma, (tx) =>
        this.attach(tx, principal, record, file, input.channel),
      );
    } catch (err) {
      // No row: the file just written would be an orphan.
      await this.deleteFile(principal.tenantId, saved.storagePath);
      throw err;
    }
    return this.get(principal, input);
  }

  /** The row of a file already in the storage, with its event. */
  private async attach(
    tx: PrismaTx,
    principal: Principal,
    record: { id: string; feature: string },
    file: DraftFile & { path: string },
    channel: RecordChannel,
  ): Promise<void> {
    const row = await tx.sectorRecordAttachment.create({
      data: {
        orgId: principal.tenantId,
        recordId: record.id,
        fileName: file.fileName,
        mimeType: file.mimeType,
        fileSize: file.content.length,
        storagePath: file.path,
        contentHash: createHash('sha256').update(file.content).digest('hex'),
        uploadedBy: principal.userId,
      },
    });
    await new AuditService(tx).logEvent({
      tenantId: principal.tenantId,
      userId: principal.userId,
      eventType: 'SECTOR_RECORD_FILE_ADDED',
      payload: {
        recordId: record.id,
        attachmentId: row.id,
        feature: record.feature,
        mimeType: file.mimeType,
        fileSize: file.content.length,
        channel,
      },
    });
  }

  /** The file of an entry, with the same access as the entry itself. */
  async downloadAttachment(
    principal: Principal,
    input: { feature: string; channel: RecordChannel; id: string; attachmentId: string },
  ): Promise<{ fileName: string; mimeType: string; content: Buffer }> {
    const { record } = await this.reachable(principal, input, 'read');
    const storage = this.options.storage;
    if (!storage) throw new NotFoundError('File non trovato');
    const file = await this.prisma.sectorRecordAttachment.findFirst({
      where: { id: input.attachmentId, recordId: record.id, orgId: principal.tenantId },
    });
    if (!file) throw new NotFoundError('File non trovato');
    const content = await storage.read(principal.tenantId, file.storagePath);
    return { fileName: file.fileName, mimeType: file.mimeType, content };
  }

  async removeAttachment(
    principal: Principal,
    input: { feature: string; channel: RecordChannel; id: string; attachmentId: string },
  ): Promise<SectorRecordView> {
    const { record } = await this.reachable(principal, input, 'manage');
    if (record.voidedAt) throw voidedError();
    const file = await this.prisma.sectorRecordAttachment.findFirst({
      where: { id: input.attachmentId, recordId: record.id, orgId: principal.tenantId },
    });
    if (!file) throw new NotFoundError('File non trovato');
    await withTransaction(this.prisma, async (tx) => {
      await tx.sectorRecordAttachment.delete({ where: { id: file.id } });
      await new AuditService(tx).logEvent({
        tenantId: principal.tenantId,
        userId: principal.userId,
        eventType: 'SECTOR_RECORD_FILE_REMOVED',
        payload: {
          recordId: record.id,
          attachmentId: file.id,
          feature: record.feature,
          channel: input.channel,
        },
      });
    });
    await this.deleteFile(principal.tenantId, file.storagePath);
    return this.get(principal, input);
  }

  /**
   * Keeps the deadline of an entry in step with its expiry: created, moved (reopened, reminders
   * sent again), renamed or removed. Returns the deadline to remind, if any.
   */
  private async syncDeadline(
    tx: PrismaTx,
    access: Access,
    kind: SectorRecordKind,
    row: {
      id: string;
      orgId: string;
      title: string;
      dueDate: Date | null;
      createdBy: string | null;
      data: unknown;
    },
  ): Promise<string | null> {
    // The person named in the entry gets the reminders too, and sees the deadline as theirs.
    const userId = kind.notify ? notifyOf(row.data) : null;
    const existing = await tx.complianceDeadline.findUnique({
      where: { sectorRecordId: row.id },
      select: { id: true, dueDate: true },
    });
    if (!row.dueDate) {
      if (existing) await tx.complianceDeadline.delete({ where: { id: existing.id } });
      return null;
    }
    // The kind of entry says what expires («Visita medica: Marco T. · Idoneo»), even when the
    // title alone is short («Assegnazione UMA: 2026»).
    const full = deadlineTitle(kind, row.title);
    const title =
      full.length > DEADLINE_TITLE_MAX ? `${full.slice(0, DEADLINE_TITLE_MAX - 1)}…` : full;
    const allowed = deadlineCategoriesOf(access.module);
    const category =
      kind.deadlineCategory && allowed.includes(kind.deadlineCategory)
        ? kind.deadlineCategory
        : 'ALTRO';
    if (!existing) {
      const created = await tx.complianceDeadline.create({
        data: {
          tenantId: row.orgId,
          createdBy: access.grant.principal.userId,
          userId,
          category,
          title,
          dueDate: row.dueDate,
          sectorRecordId: row.id,
        },
        select: { id: true },
      });
      return created.id;
    }
    const moved = existing.dueDate.getTime() !== row.dueDate.getTime();
    if (moved) {
      // A new expiry (e.g. a renewal): the reminders start again for the new date.
      await tx.complianceReminder.deleteMany({ where: { deadlineId: existing.id } });
    }
    await tx.complianceDeadline.update({
      where: { id: existing.id },
      data: {
        title,
        category,
        userId,
        dueDate: row.dueDate,
        ...(moved ? { status: 'OPEN', closedAt: null } : {}),
      },
    });
    return moved ? existing.id : null;
  }

  private async remind(tenantId: string, deadlineId: string | null): Promise<void> {
    if (!deadlineId || !this.options.remindNow) return;
    // A failed reminder never undoes the entry: the daily run sends it again.
    await this.options.remindNow({ tenantId, deadlineId }).catch(() => undefined);
  }
}
