import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import {
  getModule,
  hasRegister,
  sectorFeature,
  sectorFeatureApplies,
} from '../../modules/registry.js';
import { caaInfoRefusals } from '../communications/communication.service.js';
import { profileApplies } from '../organization/company-profile.service.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type {
  BeneficiaryStatus,
  GranteeType,
  GrantOperation,
  GrantStatus,
  OrganizationType,
  Prisma,
  PrismaClient,
} from '@prisma/client';

/**
 * MF8 (docs/PROGETTO_FASE1_IDENTITA_SICUREZZA.md §2.4, decision D3): an organization lets a person
 * (e.g. a consultant) or another organization (e.g. its network) work on its practices, only for
 * the chosen operations and until a date.
 *
 * D3 rules: an end date is mandatory, at most 12 months away, 3 months when the delegation
 * includes DELETE or EXPORT; renewal only by an explicit choice of the grantor, never automatic;
 * revocation at once. A delegation to an organization applies only to the people of a named list
 * proposed by that organization and approved by the grantor; a new member gets nothing.
 */

/**
 * Operations available in this version; the others are refused until their rules exist.
 * AGX-04: READ also covers listing and downloading documents; UPDATE covers the state, the step
 * (sub-state), uploading documents and confirming the data read from them; CREATE opens practices.
 * Fase 1A: DELETE only voids entries of the registers the delegation covers (with a reason; an
 * entry is never deleted), so it needs at least one register.
 * ART-A4a: APPROVE only approves the excise declaration of the quarter, so it needs the excise
 * refund in the delegation.
 */
export const AVAILABLE_OPERATIONS: readonly GrantOperation[] = [
  'READ',
  'CREATE',
  'UPDATE',
  'APPROVE',
  'DELETE',
  'EXPORT',
];
/** Operations that shorten the maximum duration to 3 months (D3.7). */
const SENSITIVE: readonly GrantOperation[] = ['DELETE', 'EXPORT'];
const MAX_MONTHS = 12;
const MAX_MONTHS_SENSITIVE = 3;
const DAY_MS = 24 * 60 * 60_000;

export class DelegationError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 409 = 400,
    readonly code = 'DELEGATION_INVALID',
  ) {
    super(message);
    this.name = 'DelegationError';
  }
}

function addMonths(date: Date, months: number): Date {
  const d = new Date(date);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

/**
 * The latest end date allowed for these operations, from `now` (D3.1, D3.7): the whole last day,
 * because a delegation ends at the end of the chosen day (12 months from today = that date).
 */
export function maxValidUntil(operations: readonly GrantOperation[], now = new Date()): Date {
  const sensitive = operations.some((o) => SENSITIVE.includes(o));
  // «Today» is the Italian calendar day, as for the dashboard and the end date it sends
  // (`<date>T23:59:59+01:00`): just after midnight in Italy it is still yesterday in UTC.
  const [y, m, d] = ITALIAN_DAY.format(now).split('-').map(Number) as [number, number, number];
  const last = addMonths(
    new Date(Date.UTC(y, m - 1, d, 12)),
    sensitive ? MAX_MONTHS_SENSITIVE : MAX_MONTHS,
  );
  return new Date(`${last.toISOString().slice(0, 10)}T23:59:59.999+01:00`);
}

const ITALIAN_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Rome',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Checks operations and end date against D3; returns the operations without duplicates. */
export function checkDelegation(
  operations: readonly GrantOperation[],
  validUntil: Date,
  now = new Date(),
): GrantOperation[] {
  const ops = [...new Set(operations)];
  if (ops.length === 0) throw new DelegationError('Scegli almeno un’operazione');
  const unavailable = ops.filter((o) => !AVAILABLE_OPERATIONS.includes(o));
  if (unavailable.length > 0) {
    throw new DelegationError(`Operazioni non ancora disponibili: ${unavailable.join(', ')}`);
  }
  if (!ops.includes('READ')) {
    throw new DelegationError('Una delega comprende sempre la lettura (READ)');
  }
  if (Number.isNaN(validUntil.getTime()) || validUntil.getTime() < now.getTime() + DAY_MS) {
    throw new DelegationError('La scadenza deve essere almeno di domani');
  }
  if (validUntil > maxValidUntil(ops, now)) {
    throw new DelegationError(
      ops.some((o) => SENSITIVE.includes(o))
        ? 'Con l’export la delega dura al massimo 3 mesi'
        : 'Una delega dura al massimo 12 mesi',
    );
  }
  return ops;
}

/** The state shown to people: a delegation past its end date is «expired» (D3.5). */
export type GrantState = 'ACTIVE' | 'EXPIRED' | 'SUSPENDED' | 'REVOKED';

export function grantState(
  g: { status: GrantStatus; validUntil: Date },
  now = new Date(),
): GrantState {
  if (g.status !== 'ACTIVE') return g.status;
  return g.validUntil <= now ? 'EXPIRED' : 'ACTIVE';
}

/**
 * The registers of sector functions a delegation covers besides the practices, stored in its
 * scope as `sector:<function>` (e.g. `sector:field_book`).
 */
const REGISTER_PREFIX = 'sector:';
/** Fase 1C: the company profile of the grantor, read (READ) or updated and checked (UPDATE). */
const PROFILE_TYPE = 'profile';

export function coversProfile(scope: unknown): boolean {
  const types = (scope as { types?: unknown } | null)?.types;
  return Array.isArray(types) && types.includes(PROFILE_TYPE);
}

/** Fase 2A: the archive of documents of the grantor (read, upload, update, check, export). */
const DOCUMENTS_TYPE = 'documents';

/** Fase 3A: the land of the grantor (parcels and plots: read, or read and change). */
const LAND_TYPE = 'land';

export function coversLand(scope: unknown): boolean {
  const types = (scope as { types?: unknown } | null)?.types;
  return Array.isArray(types) && types.includes(LAND_TYPE);
}

/** Fase 5A: the CAP campaigns of the grantor (read, or read and change). */
const PAC_TYPE = 'pac';

export function coversPac(scope: unknown): boolean {
  const types = (scope as { types?: unknown } | null)?.types;
  return Array.isArray(types) && types.includes(PAC_TYPE);
}

/** Fase 7A-1: the calls for grants of the grantor, with whether they may suit it (read only). */
const CALLS_TYPE = 'calls';

export function coversCalls(scope: unknown): boolean {
  const types = (scope as { types?: unknown } | null)?.types;
  return Array.isArray(types) && types.includes(CALLS_TYPE);
}

/** Fase 7B-3: waste and RENTRI of the grantor (read, or read and change, and its exports). */
const WASTE_TYPE = 'waste';

export function coversWaste(scope: unknown): boolean {
  const types = (scope as { types?: unknown } | null)?.types;
  return Array.isArray(types) && types.includes(WASTE_TYPE);
}

/** Fase 7C-1: food safety and self-control (HACCP) of the grantor. */
const FOOD_SAFETY_TYPE = 'food_safety';

export function coversFoodSafety(scope: unknown): boolean {
  const types = (scope as { types?: unknown } | null)?.types;
  return Array.isArray(types) && types.includes(FOOD_SAFETY_TYPE);
}

/** Fase 7D-1: the cellar and its registers of the grantor. */
const WINERY_TYPE = 'winery';

export function coversWinery(scope: unknown): boolean {
  const types = (scope as { types?: unknown } | null)?.types;
  return Array.isArray(types) && types.includes(WINERY_TYPE);
}

/** Fase ART-A1-2b (ART-32): the vehicles and km of the excise refund of the grantor. */
const EXCISE_TYPE = 'excise_refund';

export function coversExcise(scope: unknown): boolean {
  const types = (scope as { types?: unknown } | null)?.types;
  return Array.isArray(types) && types.includes(EXCISE_TYPE);
}

export function coversDocuments(scope: unknown): boolean {
  const types = (scope as { types?: unknown } | null)?.types;
  return Array.isArray(types) && types.includes(DOCUMENTS_TYPE);
}

export function registersOf(scope: unknown): string[] {
  const types = (scope as { types?: unknown } | null)?.types;
  return Array.isArray(types)
    ? types
        .filter((t): t is string => typeof t === 'string' && t.startsWith(REGISTER_PREFIX))
        .map((t) => t.slice(REGISTER_PREFIX.length))
    : [];
}

export type GrantRegister = { id: string; label: string };

function registerViews(scope: unknown): GrantRegister[] {
  return registersOf(scope).map((id) => ({ id, label: sectorFeature(id)?.label ?? id }));
}

const PLACEHOLDER_EMAIL = /@local\.invalid$/i;
const emailOf = (email: string) => (PLACEHOLDER_EMAIL.test(email) ? null : email);

export type IssuedGrant = {
  id: string;
  granteeType: GranteeType;
  grantee: { orgId?: string; name: string; type?: OrganizationType };
  operations: GrantOperation[];
  /** Registers of sector functions covered besides the practices. */
  registers: GrantRegister[];
  /** Whether the company profile of the grantor is covered (Fase 1C). */
  profile: boolean;
  /** Whether the archive of documents of the grantor is covered (Fase 2A). */
  documents: boolean;
  /** Whether the land of the grantor is covered (Fase 3A). */
  land: boolean;
  /** Whether the CAP campaigns of the grantor are covered (Fase 5A). */
  pac: boolean;
  /** Whether the calls for grants of the grantor are covered (Fase 7A-1). */
  calls: boolean;
  /** Whether waste and RENTRI of the grantor are covered (Fase 7B-3). */
  waste: boolean;
  /** Whether food safety (HACCP) of the grantor is covered (Fase 7C-1). */
  foodSafety: boolean;
  /** Whether the cellar of the grantor is covered (Fase 7D-1). */
  winery: boolean;
  /** Whether the vehicles and km of the excise refund are covered (Fase ART-A1-2b). */
  excise: boolean;
  /** Fase 6A-2: overdue CAP deadlines are reminded to the delegate too. */
  remindOverdue: boolean;
  /** Fase 6A-2: for a CAA, whether its informative communications arrive; else null. */
  infoCommunications: boolean | null;
  validFrom: Date;
  validUntil: Date;
  state: GrantState;
  revokedAt: Date | null;
  beneficiaries: Array<{ userId: string; email: string | null; status: BeneficiaryStatus }>;
};

const GRANT_SELECT = {
  id: true,
  grantorOrgId: true,
  granteeType: true,
  granteeOrgId: true,
  granteeUserId: true,
  operations: true,
  scope: true,
  remindOverdue: true,
  validFrom: true,
  validUntil: true,
  status: true,
  revokedAt: true,
  grantor: { select: { id: true, name: true } },
  granteeOrg: { select: { id: true, name: true, type: true } },
  granteeUser: { select: { email: true } },
  beneficiaries: {
    orderBy: { createdAt: 'asc' as const },
    select: { userId: true, status: true, user: { select: { email: true } } },
  },
} satisfies Prisma.AccessGrantSelect;

type GrantRow = Prisma.AccessGrantGetPayload<{ select: typeof GRANT_SELECT }>;

function toIssued(g: GrantRow, now: Date): IssuedGrant {
  return {
    id: g.id,
    granteeType: g.granteeType,
    grantee: g.granteeOrg
      ? { orgId: g.granteeOrg.id, name: g.granteeOrg.name, type: g.granteeOrg.type }
      : { name: emailOf(g.granteeUser?.email ?? '') ?? 'persona senza email' },
    operations: g.operations,
    registers: registerViews(g.scope),
    profile: coversProfile(g.scope),
    documents: coversDocuments(g.scope),
    land: coversLand(g.scope),
    pac: coversPac(g.scope),
    calls: coversCalls(g.scope),
    waste: coversWaste(g.scope),
    foodSafety: coversFoodSafety(g.scope),
    winery: coversWinery(g.scope),
    excise: coversExcise(g.scope),
    remindOverdue: g.remindOverdue,
    infoCommunications: g.granteeOrg?.type === 'CAA' ? true : null,
    validFrom: g.validFrom,
    validUntil: g.validUntil,
    state: grantState(g, now),
    revokedAt: g.revokedAt,
    beneficiaries: g.beneficiaries.map((b) => ({
      userId: b.userId,
      email: emailOf(b.user.email),
      status: b.status,
    })),
  };
}

/** The delegations an organization gave, newest first. */
export async function listIssuedGrants(
  prisma: PrismaClient,
  grantorOrgId: string,
): Promise<IssuedGrant[]> {
  const now = new Date();
  const rows = await prisma.accessGrant.findMany({
    where: { grantorOrgId },
    orderBy: { createdAt: 'desc' },
    select: GRANT_SELECT,
  });
  const refused = await caaInfoRefusals(prisma, grantorOrgId, [
    ...new Set(rows.filter((g) => g.granteeOrg?.type === 'CAA').map((g) => g.granteeOrg!.id)),
  ]);
  return rows.map((g) => {
    const issued = toIssued(g, now);
    return issued.infoCommunications === null
      ? issued
      : { ...issued, infoCommunications: !refused.has(g.granteeOrg!.id) };
  });
}

export type GranteeOrganization = { orgId: string; name: string; type: OrganizationType };

/**
 * Fase 6A-1: who the code typed in a new delegation belongs to, so the company sees the name
 * before granting, and the form proposes the scopes for a CAA. Only an active organization other
 * than the grantor; anything else is «not found», as the delegation itself would refuse it.
 */
export async function describeGrantee(
  db: PrismaLike,
  input: { orgId: string; grantorOrgId: string },
): Promise<GranteeOrganization> {
  const org =
    input.orgId === input.grantorOrgId
      ? null
      : await db.tenant.findFirst({
          where: { id: input.orgId, status: 'ACTIVE' },
          select: { id: true, name: true, type: true },
        });
  if (!org) throw new NotFoundError('Organization not found');
  return { orgId: org.id, name: org.name, type: org.type };
}

export type GranteeInput = { orgId: string } | { email: string };

export async function issueGrant(
  prisma: PrismaClient,
  input: {
    grantorOrgId: string;
    actorUserId: string;
    grantee: GranteeInput;
    operations: GrantOperation[];
    validUntil: Date;
    /** Registers of sector functions to cover besides the practices (built, of its sector). */
    registers?: readonly string[];
    /** Whether the company profile of the grantor is covered too (Fase 1C). */
    profile?: boolean;
    /** Whether the archive of documents of the grantor is covered too (Fase 2A). */
    documents?: boolean;
    /** Whether the land of the grantor is covered too (Fase 3A). */
    land?: boolean;
    /** Whether the CAP campaigns of the grantor are covered too (Fase 5A). */
    pac?: boolean;
    /** Whether the calls for grants of the grantor are covered too (Fase 7A-1). */
    calls?: boolean;
    /** Whether waste and RENTRI of the grantor are covered too (Fase 7B-3). */
    waste?: boolean;
    /** Whether food safety (HACCP) of the grantor is covered too (Fase 7C-1). */
    foodSafety?: boolean;
    /** Whether the cellar of the grantor is covered too (Fase 7D-1). */
    winery?: boolean;
    /** Whether the vehicles and km of the excise refund are covered too (Fase ART-A1-2b). */
    excise?: boolean;
    /** Fase 6A-2: remind the overdue CAP deadlines to the delegate too (needs `pac`). */
    remindOverdue?: boolean;
  },
): Promise<{ id: string }> {
  const operations = checkDelegation(input.operations, input.validUntil);
  if (input.remindOverdue && !input.pac) {
    throw new DelegationError(
      'I solleciti delle scadenze PAC vanno al delegato solo se la delega comprende le campagne PAC',
    );
  }
  const registers = [...new Set(input.registers ?? [])];
  if (operations.includes('DELETE') && registers.length === 0) {
    throw new DelegationError(
      'L’annullamento vale solo per le voci dei registri: scegli almeno un registro',
    );
  }
  if (operations.includes('APPROVE') && !input.excise) {
    throw new DelegationError(
      'L’approvazione vale solo per la dichiarazione del rimborso accise: comprendi il rimborso accise',
    );
  }
  return withTransaction(prisma, async (tx) => {
    const grantor = await tx.tenant.findUniqueOrThrow({
      where: { id: input.grantorOrgId },
      select: { name: true, module: true, type: true },
    });
    if (input.waste && !sectorFeatureApplies('waste_records', getModule(grantor.module).id)) {
      throw new DelegationError('Rifiuti e RENTRI non sono previsti per questa organizzazione');
    }
    if (input.foodSafety && !sectorFeatureApplies('food_safety', getModule(grantor.module).id)) {
      throw new DelegationError(
        'HACCP e autocontrollo non sono previsti per questa organizzazione',
      );
    }
    if (input.winery && !sectorFeatureApplies('winery', getModule(grantor.module).id)) {
      throw new DelegationError('La cantina non è prevista per questa organizzazione');
    }
    if (input.excise && !sectorFeatureApplies('excise_refund', getModule(grantor.module).id)) {
      throw new DelegationError('Il rimborso accise non è previsto per questa organizzazione');
    }
    if (input.profile && !profileApplies(grantor)) {
      throw new DelegationError('Il profilo aziendale non è previsto per questa organizzazione');
    }
    for (const id of registers) {
      if (!hasRegister(id) || !sectorFeatureApplies(id, getModule(grantor.module).id)) {
        throw new DelegationError(`Registro non disponibile per la delega: ${id}`);
      }
    }
    let grantee: { granteeType: GranteeType; granteeOrgId?: string; granteeUserId?: string };
    let granteeName: string;
    if ('orgId' in input.grantee) {
      if (input.grantee.orgId === input.grantorOrgId) {
        throw new DelegationError('Un’organizzazione non può delegare sé stessa');
      }
      const org = await tx.tenant.findUnique({
        where: { id: input.grantee.orgId },
        select: { id: true, name: true, status: true },
      });
      if (!org || org.status !== 'ACTIVE') {
        throw new DelegationError('Codice dell’organizzazione non valido', 400, 'UNKNOWN_GRANTEE');
      }
      grantee = { granteeType: 'ORGANIZATION', granteeOrgId: org.id };
      granteeName = org.name;
    } else {
      const email = input.grantee.email.trim().toLowerCase();
      const user = await tx.user.findFirst({
        where: { email: { equals: email, mode: 'insensitive' }, status: 'ACTIVE' },
        select: { id: true },
      });
      if (!user) {
        throw new DelegationError(
          'Nessun account attivo con questa email: la persona deve prima avere un accesso a SinfonIA',
          400,
          'UNKNOWN_GRANTEE',
        );
      }
      if (user.id === input.actorUserId) {
        throw new DelegationError('Non puoi concedere una delega a te stesso');
      }
      grantee = { granteeType: 'USER', granteeUserId: user.id };
      granteeName = email;
    }
    const grant = await tx.accessGrant.create({
      data: {
        grantorOrgId: input.grantorOrgId,
        ...grantee,
        scope: {
          types: [
            'practices',
            ...registers.map((r) => `${REGISTER_PREFIX}${r}`),
            ...(input.profile ? [PROFILE_TYPE] : []),
            ...(input.documents ? [DOCUMENTS_TYPE] : []),
            ...(input.land ? [LAND_TYPE] : []),
            ...(input.pac ? [PAC_TYPE] : []),
            ...(input.calls ? [CALLS_TYPE] : []),
            ...(input.waste ? [WASTE_TYPE] : []),
            ...(input.foodSafety ? [FOOD_SAFETY_TYPE] : []),
            ...(input.winery ? [WINERY_TYPE] : []),
            ...(input.excise ? [EXCISE_TYPE] : []),
          ],
        },
        operations,
        remindOverdue: input.remindOverdue === true,
        validUntil: input.validUntil,
        createdBy: input.actorUserId,
      },
      select: { id: true },
    });
    const audit = new AuditService(tx);
    await audit.logEvent({
      tenantId: input.grantorOrgId,
      userId: input.actorUserId,
      eventType: 'GRANT_ISSUED',
      payload: {
        grantId: grant.id,
        organization: granteeName,
        operations: operations.join(','),
        dueDate: input.validUntil.toISOString().slice(0, 10),
      },
    });
    if (grantee.granteeOrgId) {
      await audit.logEvent({
        tenantId: grantee.granteeOrgId,
        userId: null,
        eventType: 'GRANT_RECEIVED',
        payload: {
          grantId: grant.id,
          organization: grantor.name,
          operations: operations.join(','),
          dueDate: input.validUntil.toISOString().slice(0, 10),
        },
      });
    }
    return grant;
  });
}

async function grantOfGrantor(db: PrismaLike, grantId: string, grantorOrgId: string) {
  const grant = await db.accessGrant.findFirst({
    where: { id: grantId, grantorOrgId },
    select: {
      id: true,
      status: true,
      operations: true,
      validUntil: true,
      granteeType: true,
      granteeOrgId: true,
      granteeOrg: { select: { name: true } },
      granteeUser: { select: { email: true } },
    },
  });
  if (!grant) throw new NotFoundError('Delegation not found');
  return grant;
}

/** D3.3: the grantor renews explicitly; the new end date counts from today. */
export async function renewGrant(
  prisma: PrismaClient,
  input: { grantId: string; grantorOrgId: string; actorUserId: string; validUntil: Date },
): Promise<void> {
  await withTransaction(prisma, async (tx) => {
    const grant = await grantOfGrantor(tx, input.grantId, input.grantorOrgId);
    if (grant.status === 'REVOKED') {
      throw new DelegationError('Una delega revocata non si rinnova: creane una nuova', 409);
    }
    checkDelegation(grant.operations, input.validUntil);
    await tx.accessGrant.update({
      where: { id: grant.id },
      data: { validUntil: input.validUntil, reminded30At: null, reminded7At: null },
    });
    await new AuditService(tx).logEvent({
      tenantId: input.grantorOrgId,
      userId: input.actorUserId,
      eventType: 'GRANT_RENEWED',
      payload: { grantId: grant.id, dueDate: input.validUntil.toISOString().slice(0, 10) },
    });
  });
}

/**
 * Fase 6A-2: the grantor turns on or off the reminders of its overdue CAP deadlines to the
 * delegate. Only for a delegation that covers the CAP campaigns and is not revoked.
 */
export async function setGrantOverdueReminders(
  prisma: PrismaClient,
  input: { grantId: string; grantorOrgId: string; actorUserId: string; enabled: boolean },
): Promise<{ remindOverdue: boolean }> {
  return withTransaction(prisma, async (tx) => {
    const grant = await tx.accessGrant.findFirst({
      where: { id: input.grantId, grantorOrgId: input.grantorOrgId },
      select: { id: true, status: true, scope: true, remindOverdue: true, granteeOrgId: true },
    });
    if (!grant) throw new NotFoundError('Delegation not found');
    if (grant.status === 'REVOKED') throw new DelegationError('La delega è revocata', 409);
    if (!coversPac(grant.scope)) {
      throw new DelegationError(
        'I solleciti delle scadenze PAC vanno al delegato solo se la delega comprende le campagne PAC',
      );
    }
    if (grant.remindOverdue === input.enabled) return { remindOverdue: input.enabled };
    await tx.accessGrant.update({
      where: { id: grant.id },
      data: { remindOverdue: input.enabled },
    });
    await new AuditService(tx).logEvent({
      tenantId: input.grantorOrgId,
      userId: input.actorUserId,
      eventType: 'GRANT_OVERDUE_REMINDERS_CHANGED',
      payload: { grantId: grant.id, enabled: input.enabled },
    });
    return { remindOverdue: input.enabled };
  });
}

/**
 * The people of the delegations of a company that cover what `covers` says, active now: a
 * delegated person, or the named people of a delegated organization still working in it. Each
 * with the end of their delegation (the latest, when more than one).
 */
async function delegatesOf(
  db: PrismaLike,
  grantorOrgId: string,
  now: Date,
  covers: (scope: unknown) => boolean,
  remindOverdueOnly: boolean,
): Promise<{ grantorName: string; delegates: Array<{ userId: string; validUntil: Date }> }> {
  const grants = await db.accessGrant.findMany({
    where: {
      grantorOrgId,
      status: 'ACTIVE',
      ...(remindOverdueOnly ? { remindOverdue: true } : {}),
      validFrom: { lte: now },
      validUntil: { gt: now },
      grantor: { status: 'ACTIVE', NOT: { disabledFeatures: { has: 'delegations' } } },
    },
    select: {
      scope: true,
      validUntil: true,
      granteeType: true,
      granteeOrgId: true,
      granteeUser: { select: { id: true, status: true } },
      grantor: { select: { name: true } },
      beneficiaries: {
        where: { status: 'ACTIVE', user: { status: 'ACTIVE' } },
        select: { userId: true },
      },
    },
  });
  const until = new Map<string, Date>();
  const add = (userId: string, validUntil: Date) => {
    const known = until.get(userId);
    if (!known || known < validUntil) until.set(userId, validUntil);
  };
  let grantorName = '';
  for (const g of grants) {
    if (!covers(g.scope)) continue;
    grantorName = g.grantor.name;
    if (g.granteeType === 'USER') {
      if (g.granteeUser?.status === 'ACTIVE') add(g.granteeUser.id, g.validUntil);
      continue;
    }
    if (!g.granteeOrgId || g.beneficiaries.length === 0) continue;
    const working = await db.membership.findMany({
      where: {
        orgId: g.granteeOrgId,
        status: 'ACTIVE',
        userId: { in: g.beneficiaries.map((b) => b.userId) },
        org: { status: 'ACTIVE' },
      },
      select: { userId: true },
    });
    for (const m of working) add(m.userId, g.validUntil);
  }
  return {
    grantorName,
    delegates: [...until].map(([userId, validUntil]) => ({ userId, validUntil })),
  };
}

/**
 * Fase 6A-2: the delegates who get the «solleciti» of the CAP deadlines of a company: its active
 * delegations covering the CAP campaigns, with «avvisa anche il delegato» chosen.
 */
export async function overdueReminderDelegates(
  db: PrismaLike,
  grantorOrgId: string,
  now = new Date(),
): Promise<{ grantorName: string; userIds: string[] }> {
  const { grantorName, delegates } = await delegatesOf(db, grantorOrgId, now, coversPac, true);
  return { grantorName, userIds: delegates.map((d) => d.userId) };
}

/**
 * Fase ART-A5: the delegates of the excise refund of a company (the association that works on
 * it): they get its excise reminders and notices, with the end of their delegation.
 */
export function exciseDelegates(
  db: PrismaLike,
  grantorOrgId: string,
  now = new Date(),
): Promise<{ grantorName: string; delegates: Array<{ userId: string; validUntil: Date }> }> {
  return delegatesOf(db, grantorOrgId, now, coversExcise, false);
}

/** D3.6: revocation at once, recorded on both sides. */
export async function revokeGrant(
  prisma: PrismaClient,
  input: { grantId: string; grantorOrgId: string; actorUserId: string; reason?: string },
): Promise<void> {
  await withTransaction(prisma, async (tx) => {
    const grant = await grantOfGrantor(tx, input.grantId, input.grantorOrgId);
    if (grant.status === 'REVOKED') throw new DelegationError('La delega è già revocata', 409);
    const grantor = await tx.tenant.findUniqueOrThrow({
      where: { id: input.grantorOrgId },
      select: { name: true },
    });
    await tx.accessGrant.update({
      where: { id: grant.id },
      data: {
        status: 'REVOKED',
        revokedAt: new Date(),
        revokedBy: input.actorUserId,
        revocationReason: input.reason?.trim().slice(0, 500) || null,
      },
    });
    const audit = new AuditService(tx);
    await audit.logEvent({
      tenantId: input.grantorOrgId,
      userId: input.actorUserId,
      eventType: 'GRANT_REVOKED',
      payload: { grantId: grant.id },
    });
    if (grant.granteeOrgId) {
      await audit.logEvent({
        tenantId: grant.granteeOrgId,
        userId: null,
        eventType: 'GRANT_REVOKED',
        payload: { grantId: grant.id, organization: grantor.name },
      });
    }
  });
}

/** The grantor approves or removes a person named by the organization that received the delegation. */
export async function setBeneficiary(
  prisma: PrismaClient,
  input: {
    grantId: string;
    grantorOrgId: string;
    actorUserId: string;
    userId: string;
    approve: boolean;
  },
): Promise<void> {
  await withTransaction(prisma, async (tx) => {
    const grant = await grantOfGrantor(tx, input.grantId, input.grantorOrgId);
    if (grant.granteeType !== 'ORGANIZATION') {
      throw new DelegationError('Solo le deleghe a un’organizzazione hanno beneficiari');
    }
    const row = await tx.accessGrantBeneficiary.findUnique({
      where: { grantId_userId: { grantId: grant.id, userId: input.userId } },
      select: { status: true },
    });
    if (!row) throw new NotFoundError('Beneficiary not found');
    const updated = await tx.accessGrantBeneficiary.updateMany({
      where: {
        grantId: grant.id,
        userId: input.userId,
        status: input.approve ? 'PROPOSED' : { in: ['PROPOSED', 'ACTIVE'] },
      },
      data: input.approve
        ? { status: 'ACTIVE', approvedBy: input.actorUserId, approvedAt: new Date() }
        : { status: 'REVOKED', revokedAt: new Date() },
    });
    if (updated.count === 0) {
      throw new DelegationError('Il beneficiario è già cambiato: ricarica la pagina', 409);
    }
    await new AuditService(tx).logEvent({
      tenantId: input.grantorOrgId,
      userId: input.actorUserId,
      eventType: input.approve ? 'GRANT_BENEFICIARY_APPROVED' : 'GRANT_BENEFICIARY_REMOVED',
      payload: { grantId: grant.id, targetUserId: input.userId },
    });
  });
}

export type ReceivedGrant = {
  id: string;
  grantor: { orgId: string; name: string };
  granteeType: GranteeType;
  operations: GrantOperation[];
  /** Registers of sector functions covered besides the practices. */
  registers: GrantRegister[];
  /** Whether the company profile of the grantor is covered (Fase 1C). */
  profile: boolean;
  /** Whether the archive of documents of the grantor is covered (Fase 2A). */
  documents: boolean;
  /** Whether the land of the grantor is covered (Fase 3A). */
  land: boolean;
  /** Whether the CAP campaigns of the grantor are covered (Fase 5A). */
  pac: boolean;
  /** Whether the calls for grants of the grantor are covered (Fase 7A-1). */
  calls: boolean;
  /** Whether waste and RENTRI of the grantor are covered (Fase 7B-3). */
  waste: boolean;
  /** Whether food safety (HACCP) of the grantor is covered (Fase 7C-1). */
  foodSafety: boolean;
  /** Whether the cellar of the grantor is covered (Fase 7D-1). */
  winery: boolean;
  /** Whether the vehicles and km of the excise refund are covered (Fase ART-A1-2b). */
  excise: boolean;
  /** Fase 6A-2: overdue CAP deadlines of the grantor are reminded to its people. */
  remindOverdue: boolean;
  validUntil: Date;
  state: GrantState;
  /** Whether the person asking can use it now. */
  usable: boolean;
  /** For a delegation to an organization: its named people. */
  beneficiaries: Array<{ userId: string; email: string | null; status: BeneficiaryStatus }>;
};

/** The delegations the person can see: to them, or to the organization they work for now. */
export async function listReceivedGrants(
  prisma: PrismaClient,
  input: { userId: string; orgId: string },
): Promise<ReceivedGrant[]> {
  const now = new Date();
  const rows = await prisma.accessGrant.findMany({
    where: {
      status: { not: 'REVOKED' },
      OR: [{ granteeUserId: input.userId }, { granteeOrgId: input.orgId }],
    },
    orderBy: { validUntil: 'asc' },
    select: GRANT_SELECT,
  });
  return rows.map((g) => {
    const state = grantState(g, now);
    const mine = g.beneficiaries.find((b) => b.userId === input.userId);
    const usable =
      state === 'ACTIVE' &&
      (g.granteeUserId === input.userId ||
        (g.granteeOrgId === input.orgId && mine?.status === 'ACTIVE'));
    return {
      id: g.id,
      grantor: { orgId: g.grantor.id, name: g.grantor.name },
      granteeType: g.granteeType,
      operations: g.operations,
      registers: registerViews(g.scope),
      profile: coversProfile(g.scope),
      documents: coversDocuments(g.scope),
      land: coversLand(g.scope),
      pac: coversPac(g.scope),
      calls: coversCalls(g.scope),
      waste: coversWaste(g.scope),
      foodSafety: coversFoodSafety(g.scope),
      winery: coversWinery(g.scope),
      excise: coversExcise(g.scope),
      remindOverdue: g.remindOverdue,
      validUntil: g.validUntil,
      state,
      usable,
      beneficiaries: g.beneficiaries.map((b) => ({
        userId: b.userId,
        email: emailOf(b.user.email),
        status: b.status,
      })),
    };
  });
}

/**
 * An administrator of the organization that received a delegation names one of its active members
 * as a beneficiary; the grantor still has to approve (§2.4, point 2).
 */
export async function proposeBeneficiary(
  prisma: PrismaClient,
  input: { grantId: string; granteeOrgId: string; actorUserId: string; userId: string },
): Promise<void> {
  await withTransaction(prisma, async (tx) => {
    const grant = await tx.accessGrant.findFirst({
      where: { id: input.grantId, granteeOrgId: input.granteeOrgId, status: { not: 'REVOKED' } },
      select: { id: true, grantorOrgId: true, granteeOrg: { select: { name: true } } },
    });
    if (!grant) throw new NotFoundError('Delegation not found');
    const member = await tx.membership.findFirst({
      where: {
        orgId: input.granteeOrgId,
        userId: input.userId,
        status: 'ACTIVE',
        user: { status: 'ACTIVE' },
      },
      select: { id: true },
    });
    if (!member) {
      throw new DelegationError('La persona deve essere un membro attivo della tua organizzazione');
    }
    const existing = await tx.accessGrantBeneficiary.findUnique({
      where: { grantId_userId: { grantId: grant.id, userId: input.userId } },
      select: { status: true },
    });
    if (existing && existing.status !== 'REVOKED') {
      throw new DelegationError('Persona già proposta', 409);
    }
    const data = {
      status: 'PROPOSED' as const,
      proposedBy: input.actorUserId,
      approvedBy: null,
      approvedAt: null,
      revokedAt: null,
    };
    if (existing) {
      await tx.accessGrantBeneficiary.update({
        where: { grantId_userId: { grantId: grant.id, userId: input.userId } },
        data,
      });
    } else {
      await tx.accessGrantBeneficiary.create({
        data: { grantId: grant.id, userId: input.userId, ...data },
      });
    }
    const audit = new AuditService(tx);
    await audit.logEvent({
      tenantId: input.granteeOrgId,
      userId: input.actorUserId,
      eventType: 'GRANT_BENEFICIARY_PROPOSED',
      payload: { grantId: grant.id, targetUserId: input.userId },
    });
    await audit.logEvent({
      tenantId: grant.grantorOrgId,
      userId: null,
      eventType: 'GRANT_BENEFICIARY_PROPOSED',
      payload: { grantId: grant.id, organization: grant.granteeOrg?.name ?? null },
    });
  });
}

export type DelegatedAccess = {
  grantId: string;
  grantorOrgId: string;
  grantorName: string;
  operations: GrantOperation[];
  /** Registers of sector functions the delegation covers besides the practices. */
  registers: string[];
  /** Whether it covers the company profile of the grantor (Fase 1C). */
  profile: boolean;
  /** Whether it covers the archive of documents of the grantor (Fase 2A). */
  documents: boolean;
  /** Whether it covers the land of the grantor (Fase 3A). */
  land: boolean;
  /** Whether it covers the CAP campaigns of the grantor (Fase 5A). */
  pac: boolean;
  /** Whether it covers the calls for grants of the grantor (Fase 7A-1). */
  calls: boolean;
  /** Whether it covers waste and RENTRI of the grantor (Fase 7B-3). */
  waste: boolean;
  /** Whether it covers food safety (HACCP) of the grantor (Fase 7C-1). */
  foodSafety: boolean;
  /** Whether the cellar of the grantor is covered (Fase 7D-1). */
  winery: boolean;
  /** Whether the vehicles and km of the excise refund are covered (Fase ART-A1-2b). */
  excise: boolean;
  validUntil: Date;
};

/**
 * Whether the person may do `operation` through the delegation now (§2.4, point 5): delegation
 * active and not expired, organization of the grantor active with delegations on (A03), operation
 * included; for a
 * delegation to a person, that person; for one to an organization, an approved and active
 * beneficiary who works now for that organization. Anything else looks like a missing delegation.
 */
export async function resolveDelegatedAccess(
  prisma: PrismaLike,
  input: { grantId: string; userId: string; currentOrgId: string; operation: GrantOperation },
): Promise<DelegatedAccess> {
  const now = new Date();
  const grant = await prisma.accessGrant.findFirst({
    where: {
      id: input.grantId,
      status: 'ACTIVE',
      validFrom: { lte: now },
      validUntil: { gt: now },
      // A03: a grantor that turned delegations off gives nothing through them, like a suspended one.
      grantor: { status: 'ACTIVE', NOT: { disabledFeatures: { has: 'delegations' } } },
      OR: [
        { granteeType: 'USER', granteeUserId: input.userId, granteeUser: { status: 'ACTIVE' } },
        {
          granteeType: 'ORGANIZATION',
          granteeOrgId: input.currentOrgId,
          beneficiaries: {
            some: { userId: input.userId, status: 'ACTIVE', user: { status: 'ACTIVE' } },
          },
        },
      ],
    },
    select: {
      id: true,
      grantorOrgId: true,
      operations: true,
      scope: true,
      validUntil: true,
      grantor: { select: { name: true } },
    },
  });
  if (!grant) throw new NotFoundError('Delegation not found');
  if (!grant.operations.includes(input.operation)) {
    throw new DelegationError(
      'Questa operazione non è compresa nella delega',
      403,
      'OPERATION_NOT_DELEGATED',
    );
  }
  return {
    grantId: grant.id,
    grantorOrgId: grant.grantorOrgId,
    grantorName: grant.grantor.name,
    operations: grant.operations,
    registers: registersOf(grant.scope),
    profile: coversProfile(grant.scope),
    documents: coversDocuments(grant.scope),
    land: coversLand(grant.scope),
    pac: coversPac(grant.scope),
    calls: coversCalls(grant.scope),
    waste: coversWaste(grant.scope),
    foodSafety: coversFoodSafety(grant.scope),
    winery: coversWinery(grant.scope),
    excise: coversExcise(grant.scope),
    validUntil: grant.validUntil,
  };
}

/**
 * AGX-04: whose practice a practice created through a delegation is. The person who acts is not a
 * member of the grantor, so the practice belongs to whoever issued the delegation while they are
 * still an active member, otherwise to the oldest active administrator of the grantor. The
 * company can then choose a holder (AGX-03). The list of its members is never shown to the
 * delegated person.
 */
export async function delegatedPracticeOwner(
  prisma: PrismaLike,
  access: Pick<DelegatedAccess, 'grantId' | 'grantorOrgId'>,
): Promise<string> {
  const grant = await prisma.accessGrant.findUnique({
    where: { id: access.grantId },
    select: { createdBy: true },
  });
  const active = {
    orgId: access.grantorOrgId,
    status: 'ACTIVE' as const,
    user: { status: 'ACTIVE' as const },
  };
  if (grant?.createdBy) {
    const issuer = await prisma.membership.findFirst({
      where: { ...active, userId: grant.createdBy },
      select: { userId: true },
    });
    if (issuer) return issuer.userId;
  }
  const admin = await prisma.membership.findFirst({
    where: { ...active, role: 'ADMIN' },
    orderBy: { createdAt: 'asc' },
    select: { userId: true },
  });
  if (!admin) {
    throw new DelegationError(
      'L’organizzazione che ha dato la delega non ha un amministratore attivo a cui intestare la pratica',
      409,
      'NO_PRACTICE_OWNER',
    );
  }
  return admin.userId;
}

/** Records a use of a delegation in the log of the organization that gave it. */
export async function auditDelegatedUse(
  prisma: PrismaLike,
  access: DelegatedAccess,
  userId: string,
  action: string,
  extra: Record<string, string> = {},
): Promise<void> {
  await new AuditService(prisma).logEvent({
    tenantId: access.grantorOrgId,
    userId,
    eventType: 'DELEGATED_ACCESS',
    payload: { grantId: access.grantId, action, ...extra },
  });
}

/** Days left, rounded up, for the reminders. */
export function daysLeft(validUntil: Date, now = new Date()): number {
  return Math.ceil((validUntil.getTime() - now.getTime()) / DAY_MS);
}
