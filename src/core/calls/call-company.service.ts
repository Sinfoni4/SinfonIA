import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { regionLabel } from '../../modules/italian-regions.js';
import { sectorFeatureApplies } from '../../modules/registry.js';
import { todayInRome } from '../compliance/compliance.dates.js';
import { auditDelegatedUse, type DelegatedAccess } from '../delegation/delegation.service.js';
import { companyBaseFacts } from '../pac/pac-checklist.service.js';
import { evalCondition, factDefinition, type Facts } from '../pac/pac-rule-engine.js';

import { CallError, type CallRequirement } from './call-content.js';
import { deadlineTitle, readSource, versionView, type CallVersionView } from './call.service.js';

import type { StorageService } from '../../data/storage/storage.service.js';
import type { PrismaLike } from '../../data/types/prisma.js';
import type { GrantCallVersion, Prisma, PrismaClient } from '@prisma/client';

/**
 * Fase 7A-1 (AGR-11): the calls for grants a company sees, and whether they may suit it.
 * - it sees the calls of the platform for its sector, those of the networks it is a member of and
 *   those of the CAAs it delegated, when the function «Bandi e contributi» is on;
 * - compatibility is only an indication: every requirement is «soddisfatto», «non soddisfatto» or
 *   «da verificare» (a datum missing, or a requirement that only a person can check), and an
 *   operator always confirms it. Never a statement of eligibility;
 * - «mi interessa»: who published the call sees it, and the closing date enters the deadlines of
 *   the company as «da verificare»;
 * - the chat notice of a call that may suit the company is sent once per company and call.
 */

export const GRANTS_FEATURE = 'grants';
export const GRANT_CALL_PUBLISHED = 'GRANT_CALL_PUBLISHED';

export type GrantCallNoticePayload = { callId: string; title: string; closesOn: string | null };

export type RequirementResult = 'MET' | 'NOT_MET' | 'TO_VERIFY';
export type CallCompatibility = 'COMPATIBLE' | 'TO_VERIFY' | 'NOT_COMPATIBLE';

export const COMPATIBILITY_LABELS: Record<CallCompatibility, string> = {
  COMPATIBLE: 'Potenzialmente compatibile',
  TO_VERIFY: 'Da verificare',
  NOT_COMPATIBLE: 'Non compatibile',
};

export type CompatibilityView = {
  outcome: CallCompatibility;
  label: string;
  requirements: Array<{ id: string; text: string; result: RequirementResult; reason: string }>;
};

/** Whether the requirements of a version are met by the facts of a company. */
export function compatibilityOf(
  v: Pick<GrantCallVersion, 'region' | 'requirements'>,
  facts: Facts,
): CompatibilityView {
  const out: CompatibilityView['requirements'] = [];
  if (v.region) {
    const region = facts['company.region'];
    out.push({
      id: 'region',
      text: `Sede dell’azienda in ${regionLabel(v.region)}`,
      ...(typeof region !== 'string'
        ? { result: 'TO_VERIFY', reason: 'La regione della sede non è nel profilo aziendale' }
        : region === v.region
          ? { result: 'MET', reason: `Sede in ${regionLabel(region)}` }
          : { result: 'NOT_MET', reason: `Sede in ${regionLabel(region)}` }),
    });
  }
  const requirements = (Array.isArray(v.requirements) ? v.requirements : []) as CallRequirement[];
  for (const r of requirements) {
    if (!r.condition) {
      out.push({
        id: r.id,
        text: r.text,
        result: 'TO_VERIFY',
        reason: 'Da verificare sul testo del bando',
      });
      continue;
    }
    const missing = new Set<string>();
    const value = evalCondition(r.condition, facts, missing);
    const labels = [...missing].map((f) => factDefinition(f)?.label ?? f);
    out.push({
      id: r.id,
      text: r.text,
      result: value === true ? 'MET' : value === false ? 'NOT_MET' : 'TO_VERIFY',
      reason:
        value === true
          ? 'Risulta dai dati dell’azienda'
          : value === false
            ? 'Dai dati dell’azienda risulta di no'
            : `Mancano dei dati: ${labels.join(', ') || 'da verificare'}`,
    });
  }
  const outcome: CallCompatibility = out.some((r) => r.result === 'NOT_MET')
    ? 'NOT_COMPATIBLE'
    : out.length > 0 && out.every((r) => r.result === 'MET')
      ? 'COMPATIBLE'
      : 'TO_VERIFY';
  return { outcome, label: COMPATIBILITY_LABELS[outcome], requirements: out };
}

/** The function «Bandi e contributi» on for the company. */
export async function requireGrants(
  db: PrismaLike,
  orgId: string,
): Promise<{ module: string; name: string }> {
  const org = await db.tenant.findUnique({
    where: { id: orgId },
    select: { module: true, name: true, enabledFeatures: true },
  });
  if (!org) throw new CallError('Organizzazione non trovata', 404, 'CALL_NOT_FOUND');
  const module = org.module ?? '';
  if (
    !org.enabledFeatures.includes(GRANTS_FEATURE) ||
    !sectorFeatureApplies(GRANTS_FEATURE, module)
  ) {
    throw new CallError(
      'La funzione «Bandi e contributi» non è attiva per questa organizzazione',
      403,
      'CALLS_OFF',
    );
  }
  return { module, name: org.name };
}

/** The organizations whose calls the company sees, besides the platform. */
async function publishersOf(db: PrismaLike, orgId: string, now: Date): Promise<string[]> {
  const [networks, grants] = await Promise.all([
    db.organizationRelation.findMany({
      where: { childOrgId: orgId, relationType: 'MEMBER_OF', status: 'ACTIVE', refused: false },
      select: { parentOrgId: true },
    }),
    db.accessGrant.findMany({
      where: {
        grantorOrgId: orgId,
        granteeType: 'ORGANIZATION',
        status: 'ACTIVE',
        validFrom: { lte: now },
        validUntil: { gt: now },
        granteeOrg: { type: 'CAA' },
      },
      select: { granteeOrgId: true },
    }),
  ]);
  return [
    ...new Set([
      ...networks.map((n) => n.parentOrgId),
      ...grants.map((g) => g.granteeOrgId).filter((id): id is string => id !== null),
    ]),
  ];
}

function visibleWhere(module: string, publishers: string[]): Prisma.GrantCallWhereInput {
  return {
    OR: [{ ownerOrgId: null }, { ownerOrgId: { in: publishers } }],
    versions: { some: { state: 'PUBLISHED', sectors: { has: module } } },
  };
}

export type CompanyCallView = {
  callId: string;
  publisher: string;
  version: CallVersionView;
  compatibility: CompatibilityView;
  followed: { since: Date; version: number } | null;
  closed: boolean;
  daysLeft: number | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;

function view(
  call: {
    id: string;
    owner: { name: string } | null;
    versions: GrantCallVersion[];
    interests: Array<{ createdAt: Date; version: { version: number } }>;
  },
  facts: Facts,
  today: string,
): CompanyCallView | null {
  const shown =
    call.versions.find((v) => v.state === 'PUBLISHED') ??
    call.versions.find((v) => v.state !== 'DRAFT');
  if (!shown) return null;
  const closes = shown.closesOn ? shown.closesOn.toISOString().slice(0, 10) : null;
  const followed = call.interests[0];
  return {
    callId: call.id,
    publisher: call.owner?.name ?? 'SinfonIA',
    version: { ...versionView(shown), missing: [] },
    compatibility: compatibilityOf(shown, facts),
    followed: followed ? { since: followed.createdAt, version: followed.version.version } : null,
    closed: shown.state !== 'PUBLISHED' || (closes !== null && closes < today),
    daysLeft:
      closes === null
        ? null
        : Math.round(
            (Date.parse(`${closes}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS,
          ),
  };
}

const callSelect = (orgId: string) =>
  ({
    id: true,
    owner: { select: { name: true } },
    versions: { where: { state: { not: 'DRAFT' } }, orderBy: { version: 'desc' } },
    interests: {
      where: { orgId },
      select: { createdAt: true, version: { select: { version: true } } },
    },
  }) satisfies Prisma.GrantCallSelect;

/** The open calls the company sees, and those it follows; the closest closing date first. */
export async function listCallsForCompany(
  db: PrismaLike,
  orgId: string,
  now = new Date(),
): Promise<CompanyCallView[]> {
  const { module } = await requireGrants(db, orgId);
  const publishers = await publishersOf(db, orgId, now);
  const calls = await db.grantCall.findMany({
    where: { OR: [visibleWhere(module, publishers), { interests: { some: { orgId } } }] },
    select: callSelect(orgId),
  });
  const facts = await companyBaseFacts(db, orgId);
  const today = todayInRome(now);
  return calls
    .map((c) => view(c, facts, today))
    .filter((c): c is CompanyCallView => c !== null && (!c.closed || c.followed !== null))
    .sort(
      (a, b) =>
        Number(a.closed) - Number(b.closed) ||
        (a.version.closesOn ?? '9999').localeCompare(b.version.closesOn ?? '9999'),
    );
}

async function visibleCall(db: PrismaLike, orgId: string, callId: string, now: Date) {
  const { module } = await requireGrants(db, orgId);
  const publishers = await publishersOf(db, orgId, now);
  const call = await db.grantCall.findFirst({
    where: {
      id: callId,
      OR: [visibleWhere(module, publishers), { interests: { some: { orgId } } }],
    },
    select: callSelect(orgId),
  });
  if (!call) throw new CallError('Bando non trovato', 404, 'CALL_NOT_FOUND');
  return call;
}

export async function getCallForCompany(
  db: PrismaLike,
  orgId: string,
  callId: string,
  now = new Date(),
): Promise<CompanyCallView> {
  const call = await visibleCall(db, orgId, callId, now);
  const result = view(call, await companyBaseFacts(db, orgId), todayInRome(now));
  if (!result) throw new CallError('Bando non trovato', 404, 'CALL_NOT_FOUND');
  return result;
}

/** «Mi interessa»: who published it sees it; the closing date enters the deadlines (to verify). */
export async function followCall(
  db: PrismaClient,
  actor: { orgId: string; userId: string },
  callId: string,
  now = new Date(),
): Promise<CompanyCallView> {
  const call = await visibleCall(db, actor.orgId, callId, now);
  const current = call.versions.find((v) => v.state === 'PUBLISHED');
  const today = todayInRome(now);
  if (!current || (current.closesOn && current.closesOn.toISOString().slice(0, 10) < today)) {
    throw new CallError('Il bando è chiuso o ritirato', 409, 'CALL_CLOSED');
  }
  if (call.interests.length > 0) {
    throw new CallError('Segui già questo bando', 409, 'CALL_ALREADY_FOLLOWED');
  }
  await withTransaction(db, async (tx) => {
    const interest = await tx.grantInterest.create({
      data: { orgId: actor.orgId, callId, versionId: current.id, createdBy: actor.userId },
      select: { id: true },
    });
    if (current.closesOn) {
      await tx.complianceDeadline.create({
        data: {
          tenantId: actor.orgId,
          createdBy: actor.userId,
          category: 'BANDO',
          title: deadlineTitle(current.title),
          dueDate: current.closesOn,
          certainty: 'TO_VERIFY',
          notes: 'Data presa dal bando: verificala sul documento ufficiale.',
          grantInterestId: interest.id,
        },
      });
    }
    await new AuditService(tx).logEvent({
      tenantId: actor.orgId,
      userId: actor.userId,
      eventType: 'GRANT_CALL_FOLLOWED',
      payload: { callId, version: current.version, title: current.title },
    });
  });
  return getCallForCompany(db, actor.orgId, callId, now);
}

export async function unfollowCall(
  db: PrismaClient,
  actor: { orgId: string; userId: string },
  callId: string,
): Promise<void> {
  await requireGrants(db, actor.orgId);
  await withTransaction(db, async (tx) => {
    const interest = await tx.grantInterest.findUnique({
      where: { orgId_callId: { orgId: actor.orgId, callId } },
      select: { id: true },
    });
    if (!interest) throw new CallError('Non segui questo bando', 404, 'CALL_NOT_FOLLOWED');
    // Fase 7A-2a: the call stays followed while an application for it is in progress.
    const inProgress = await tx.grantApplication.findFirst({
      where: { orgId: actor.orgId, callId, state: { notIn: ['WITHDRAWN', 'CLOSED'] } },
      select: { id: true },
    });
    if (inProgress) {
      throw new CallError(
        'C’è una domanda in corso per questo bando: prima chiudila o rinuncia',
        409,
        'APPLICATION_IN_PROGRESS',
      );
    }
    // The closing date leaves the deadlines with it (cascade).
    await tx.grantInterest.delete({ where: { id: interest.id } });
    await new AuditService(tx).logEvent({
      tenantId: actor.orgId,
      userId: actor.userId,
      eventType: 'GRANT_CALL_UNFOLLOWED',
      payload: { callId },
    });
  });
}

export async function companySource(
  db: PrismaLike,
  storage: StorageService,
  orgId: string,
  callId: string,
  now = new Date(),
) {
  const call = await visibleCall(db, orgId, callId, now);
  const shown = call.versions.find((v) => v.state === 'PUBLISHED') ?? call.versions[0];
  if (!shown) throw new CallError('Bando non trovato', 404, 'CALL_NOT_FOUND');
  const owner = await db.grantCall.findUniqueOrThrow({
    where: { id: callId },
    select: { ownerOrgId: true },
  });
  return readSource(storage, { ...shown, call: owner });
}

/** Through a delegation with the scope «bandi» or the profile: the calls of the grantor. */
export async function listCallsForGrant(
  db: PrismaLike,
  access: DelegatedAccess,
  userId: string,
  now = new Date(),
): Promise<CompanyCallView[]> {
  if (!access.calls && !access.profile) {
    throw new CallError('La delega non comprende i bandi', 403, 'CALLS_NOT_DELEGATED');
  }
  const calls = await listCallsForCompany(db, access.grantorOrgId, now);
  await auditDelegatedUse(db, access, userId, 'calls.read');
  return calls;
}

/** The companies a call is for, with the function on: who may get its notice. */
async function audienceOf(
  db: PrismaLike,
  call: { ownerOrgId: string | null },
  sectors: string[],
  now: Date,
): Promise<string[]> {
  const base = {
    status: 'ACTIVE' as const,
    module: { in: sectors },
    enabledFeatures: { has: GRANTS_FEATURE },
  };
  if (call.ownerOrgId === null) {
    const orgs = await db.tenant.findMany({ where: base, select: { id: true } });
    return orgs.map((o) => o.id);
  }
  const ownerId = call.ownerOrgId;
  const orgs = await db.tenant.findMany({
    where: {
      ...base,
      OR: [
        {
          parentRelations: {
            some: {
              parentOrgId: ownerId,
              relationType: 'MEMBER_OF',
              status: 'ACTIVE',
              refused: false,
            },
          },
        },
        {
          grantsGiven: {
            some: {
              granteeOrgId: ownerId,
              granteeType: 'ORGANIZATION',
              status: 'ACTIVE',
              validFrom: { lte: now },
              validUntil: { gt: now },
            },
          },
        },
      ],
    },
    select: { id: true },
  });
  return orgs.map((o) => o.id);
}

/** The chat notice of a published call to the companies it may suit, once per company and call. */
export async function notifyCompatibleCompanies(
  db: PrismaClient,
  callId: string,
  now = new Date(),
): Promise<number> {
  const call = await db.grantCall.findUniqueOrThrow({
    where: { id: callId },
    select: {
      ownerOrgId: true,
      versions: { where: { state: 'PUBLISHED' }, take: 1 },
    },
  });
  const version = call.versions[0];
  if (!version) return 0;
  const closes = version.closesOn ? version.closesOn.toISOString().slice(0, 10) : null;
  if (closes !== null && closes < todayInRome(now)) return 0;
  const payload: GrantCallNoticePayload = { callId, title: version.title, closesOn: closes };
  let sent = 0;
  for (const orgId of await audienceOf(db, call, version.sectors, now)) {
    const result = compatibilityOf(version, await companyBaseFacts(db, orgId));
    if (result.outcome === 'NOT_COMPATIBLE') continue;
    const created = await withTransaction(db, async (tx) => {
      const already = await tx.grantCallNotice.findUnique({
        where: { orgId_callId: { orgId, callId } },
        select: { orgId: true },
      });
      if (already) return false;
      await tx.grantCallNotice.create({ data: { orgId, callId } });
      await tx.outboxMessage.create({
        data: { tenantId: orgId, eventType: GRANT_CALL_PUBLISHED, payload },
      });
      return true;
    });
    if (created) sent += 1;
  }
  return sent;
}

/** The short notice: the title, the closing date and where to look; never the requirements. */
export function formatCallNotice(payload: GrantCallNoticePayload, url?: string): string {
  const date = payload.closesOn ? payload.closesOn.split('-').reverse().join('/') : null;
  return [
    `📣 Nuovo bando che potrebbe interessare l’azienda: «${payload.title}»${date ? `, chiude il ${date}` : ''}.`,
    'La compatibilità è solo un’indicazione: va verificata sul testo del bando.',
    url ? `Aprilo in SinfonIA: ${url}` : 'Aprilo in SinfonIA, alla pagina «Bandi e contributi».',
  ].join('\n');
}
