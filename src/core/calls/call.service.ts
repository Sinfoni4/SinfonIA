import { createHash } from 'node:crypto';

import { detectFileKind } from '../../ai/ocr/text-extraction.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { regionLabel } from '../../modules/italian-regions.js';
import { NETWORK_TYPES } from '../network/network.service.js';
import { describeCondition } from '../pac/pac-rule-engine.js';

import { notifyCompatibleCompanies } from './call-company.service.js';
import {
  CALL_SECTOR_LABELS,
  CallError,
  missingToPublish,
  parseCallContent,
  type CallDocument,
  type CallExpenseCategory,
  type CallRequirement,
  type CallSector,
} from './call-content.js';

import type { StorageService } from '../../data/storage/storage.service.js';
import type { PrismaLike } from '../../data/types/prisma.js';
import type {
  GrantCallState,
  GrantCallVersion,
  OrganizationType,
  PrismaClient,
} from '@prisma/client';

/**
 * Fase 7A-1 (AGR-11): the calls for grants of who publishes them.
 * - the platform (console): a version is published by a person other than who wrote it;
 * - a network or a CAA, for its member or assisted companies: published by a person of its own,
 *   named in the history;
 * - a published version never changes (also a database trigger): a correction is a new version,
 *   and the previous one becomes «sostituita»; a version can be withdrawn with a reason;
 * - to publish: title, sector, closing date, at least one requirement, the official source (address
 *   and PDF document).
 */

/** Who acts on the calls: an organization (network, CAA) or the platform (orgId null). */
export type CallOwner = { orgId: string | null; userId: string };

const SOURCE_MAX_BYTES = 20 * 1024 * 1024;
const PUBLISHER_TYPES: readonly OrganizationType[] = [...NETWORK_TYPES, 'CAA'];

export const CALL_STATE_LABELS: Record<GrantCallState, string> = {
  DRAFT: 'Bozza',
  PUBLISHED: 'Pubblicato',
  SUPERSEDED: 'Sostituito da una versione nuova',
  WITHDRAWN: 'Ritirato',
};

export type CallVersionView = {
  id: string;
  callId: string;
  version: number;
  state: GrantCallState;
  stateLabel: string;
  title: string;
  funder: string;
  summary: string;
  region: string | null;
  regionLabel: string;
  sectors: CallSector[];
  sectorLabels: string[];
  opensOn: string | null;
  closesOn: string | null;
  totalBudget: string | null;
  ratePercent: string | null;
  maxGrant: string | null;
  expenseCategories: CallExpenseCategory[];
  documents: CallDocument[];
  requirements: Array<CallRequirement & { conditionText: string | null }>;
  sourceUrl: string;
  source: { fileName: string; size: number; sha256: string } | null;
  publishedAt: Date | null;
  withdrawnAt: Date | null;
  withdrawReason: string | null;
  /** For a draft: what is still missing to publish it. */
  missing: string[];
};

const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const money = (d: { toFixed: (n: number) => string } | null) => (d ? d.toFixed(2) : null);

export function versionView(v: GrantCallVersion): CallVersionView {
  const requirements = (Array.isArray(v.requirements) ? v.requirements : []) as CallRequirement[];
  const sectors = v.sectors.filter((s): s is CallSector => s in CALL_SECTOR_LABELS);
  return {
    id: v.id,
    callId: v.callId,
    version: v.version,
    state: v.state,
    stateLabel: CALL_STATE_LABELS[v.state],
    title: v.title,
    funder: v.funder,
    summary: v.summary,
    region: v.region,
    regionLabel: v.region ? regionLabel(v.region) : 'Tutta Italia',
    sectors,
    sectorLabels: sectors.map((s) => CALL_SECTOR_LABELS[s]),
    opensOn: iso(v.opensOn),
    closesOn: iso(v.closesOn),
    totalBudget: money(v.totalBudget),
    ratePercent: money(v.ratePercent),
    maxGrant: money(v.maxGrant),
    expenseCategories: (Array.isArray(v.expenseCategories)
      ? v.expenseCategories
      : []) as CallExpenseCategory[],
    documents: (Array.isArray(v.documents) ? v.documents : []) as CallDocument[],
    requirements: requirements.map((r) => ({
      ...r,
      conditionText: r.condition ? describeCondition(r.condition) : null,
    })),
    sourceUrl: v.sourceUrl,
    source:
      v.sourceStoragePath && v.sourceFileName && v.sourceSha256
        ? { fileName: v.sourceFileName, size: v.sourceSize ?? 0, sha256: v.sourceSha256 }
        : null,
    publishedAt: v.publishedAt,
    withdrawnAt: v.withdrawnAt,
    withdrawReason: v.withdrawReason,
    missing: v.state === 'DRAFT' ? missingToPublish(v) : [],
  };
}

/** A network, a consortium, an association or a CAA: the organizations that publish calls. */
export async function requirePublisher(db: PrismaLike, orgId: string): Promise<void> {
  const org = await db.tenant.findUnique({ where: { id: orgId }, select: { type: true } });
  if (!org || !PUBLISHER_TYPES.includes(org.type)) {
    throw new CallError(
      'Pubblicano bandi solo la piattaforma, le reti, le associazioni e i CAA',
      403,
      'CALL_NOT_PUBLISHER',
    );
  }
}

async function record(
  db: PrismaLike,
  owner: CallOwner,
  action: string,
  payload: Record<string, string | number | null>,
) {
  if (owner.orgId === null) {
    await db.platformAuditLog.create({
      data: { actorUserId: owner.userId, action, orgId: null, payload },
    });
  } else {
    await new AuditService(db).logEvent({
      tenantId: owner.orgId,
      userId: owner.userId,
      eventType: action,
      payload,
    });
  }
}

async function ownedCall(db: PrismaLike, owner: CallOwner, callId: string) {
  const call = await db.grantCall.findFirst({
    where: { id: callId, ownerOrgId: owner.orgId },
    select: { id: true },
  });
  if (!call) throw new CallError('Bando non trovato', 404, 'CALL_NOT_FOUND');
  return call;
}

async function ownedVersion(db: PrismaLike, owner: CallOwner, versionId: string) {
  const v = await db.grantCallVersion.findFirst({
    where: { id: versionId, call: { ownerOrgId: owner.orgId } },
  });
  if (!v) throw new CallError('Versione del bando non trovata', 404, 'CALL_NOT_FOUND');
  return v;
}

/** Serializes the writes on one call (versions, states). */
async function lockCall(tx: PrismaLike, callId: string) {
  await tx.$queryRaw`SELECT id FROM grant_call WHERE id = ${callId}::uuid FOR UPDATE`;
}

const contentData = (c: ReturnType<typeof parseCallContent>) => ({
  title: c.title,
  funder: c.funder,
  summary: c.summary,
  region: c.region,
  sectors: c.sectors,
  opensOn: c.opensOn ? new Date(`${c.opensOn}T00:00:00Z`) : null,
  closesOn: c.closesOn ? new Date(`${c.closesOn}T00:00:00Z`) : null,
  totalBudget: c.totalBudget,
  ratePercent: c.ratePercent,
  maxGrant: c.maxGrant,
  expenseCategories: c.expenseCategories,
  documents: c.documents,
  requirements: c.requirements,
  sourceUrl: c.sourceUrl,
});

export type OwnedCallSummary = {
  id: string;
  current: CallVersionView;
  draft: boolean;
  followers: number;
  createdAt: Date;
};

export async function listOwnedCalls(
  db: PrismaLike,
  owner: CallOwner,
): Promise<OwnedCallSummary[]> {
  const calls = await db.grantCall.findMany({
    where: { ownerOrgId: owner.orgId },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      createdAt: true,
      versions: { orderBy: { version: 'desc' } },
      _count: { select: { interests: true } },
    },
  });
  return calls
    .filter((c) => c.versions.length > 0)
    .map((c) => {
      const shown = c.versions.find((v) => v.state === 'PUBLISHED') ?? c.versions[0];
      return {
        id: c.id,
        current: versionView(shown),
        draft: c.versions.some((v) => v.state === 'DRAFT'),
        followers: c._count.interests,
        createdAt: c.createdAt,
      };
    });
}

export type OwnedCall = {
  id: string;
  versions: CallVersionView[];
  /** The companies that follow it: names only for a network or a CAA, the number for the platform. */
  followers: number;
  companies: Array<{ orgId: string; name: string; since: Date; version: number }> | null;
};

export async function getOwnedCall(
  db: PrismaLike,
  owner: CallOwner,
  callId: string,
): Promise<OwnedCall> {
  await ownedCall(db, owner, callId);
  const [versions, interests] = await Promise.all([
    db.grantCallVersion.findMany({ where: { callId }, orderBy: { version: 'desc' } }),
    db.grantInterest.findMany({
      where: { callId },
      orderBy: { createdAt: 'asc' },
      select: {
        orgId: true,
        createdAt: true,
        org: { select: { name: true } },
        version: { select: { version: true } },
      },
    }),
  ]);
  return {
    id: callId,
    versions: versions.map(versionView),
    followers: interests.length,
    // The platform administrators do not get the content of the companies (spec §9, test 3).
    companies:
      owner.orgId === null
        ? null
        : interests.map((i) => ({
            orgId: i.orgId,
            name: i.org.name,
            since: i.createdAt,
            version: i.version.version,
          })),
  };
}

export async function createCall(
  db: PrismaClient,
  owner: CallOwner,
  input: unknown,
): Promise<{ callId: string; versionId: string }> {
  if (owner.orgId) await requirePublisher(db, owner.orgId);
  const content = parseCallContent(input);
  return withTransaction(db, async (tx) => {
    const call = await tx.grantCall.create({
      data: { ownerOrgId: owner.orgId, createdBy: owner.userId },
      select: { id: true },
    });
    const version = await tx.grantCallVersion.create({
      data: { callId: call.id, version: 1, authorId: owner.userId, ...contentData(content) },
      select: { id: true },
    });
    await record(tx, owner, 'GRANT_CALL_CREATED', { callId: call.id, title: content.title });
    return { callId: call.id, versionId: version.id };
  });
}

/** A new draft from the latest version (with its source): only one draft at a time. */
export async function newDraft(
  db: PrismaClient,
  owner: CallOwner,
  callId: string,
): Promise<{ versionId: string }> {
  await ownedCall(db, owner, callId);
  return withTransaction(db, async (tx) => {
    await lockCall(tx, callId);
    const versions = await tx.grantCallVersion.findMany({
      where: { callId },
      orderBy: { version: 'desc' },
    });
    if (versions.some((v) => v.state === 'DRAFT')) {
      throw new CallError('C’è già una bozza di questo bando', 409, 'CALL_DRAFT_EXISTS');
    }
    const last = versions[0];
    const created = await tx.grantCallVersion.create({
      data: {
        callId,
        version: last.version + 1,
        authorId: owner.userId,
        title: last.title,
        funder: last.funder,
        summary: last.summary,
        region: last.region,
        sectors: last.sectors,
        opensOn: last.opensOn,
        closesOn: last.closesOn,
        totalBudget: last.totalBudget,
        ratePercent: last.ratePercent,
        maxGrant: last.maxGrant,
        expenseCategories: last.expenseCategories ?? [],
        documents: last.documents ?? [],
        requirements: last.requirements ?? [],
        sourceUrl: last.sourceUrl,
        sourceFileName: last.sourceFileName,
        sourceStoragePath: last.sourceStoragePath,
        sourceSha256: last.sourceSha256,
        sourceMimeType: last.sourceMimeType,
        sourceSize: last.sourceSize,
      },
      select: { id: true },
    });
    await record(tx, owner, 'GRANT_CALL_VERSION_CREATED', { callId, version: last.version + 1 });
    return { versionId: created.id };
  });
}

export async function updateDraft(
  db: PrismaLike,
  owner: CallOwner,
  versionId: string,
  input: unknown,
): Promise<CallVersionView> {
  const v = await ownedVersion(db, owner, versionId);
  if (v.state !== 'DRAFT') {
    throw new CallError('Si modifica solo una bozza: crea una versione nuova', 409, 'CALL_LOCKED');
  }
  const content = parseCallContent(input);
  const updated = await db.grantCallVersion.update({
    where: { id: versionId },
    data: { ...contentData(content), authorId: owner.userId },
  });
  return versionView(updated);
}

/** The official document of the call (PDF only, checked by its content), on a draft. */
export async function setSource(
  db: PrismaLike,
  storage: StorageService,
  owner: CallOwner,
  versionId: string,
  file: { fileName: string; content: Buffer },
): Promise<CallVersionView> {
  const v = await ownedVersion(db, owner, versionId);
  if (v.state !== 'DRAFT') {
    throw new CallError('Si modifica solo una bozza: crea una versione nuova', 409, 'CALL_LOCKED');
  }
  if (file.content.length === 0 || file.content.length > SOURCE_MAX_BYTES) {
    throw new CallError('Il documento deve essere un PDF fino a 20 MB');
  }
  if (detectFileKind(file.content) !== 'pdf') {
    throw new CallError('Il documento ufficiale del bando deve essere un PDF');
  }
  const saved = await storage.save(
    owner.orgId ?? 'platform',
    file.fileName,
    file.content,
    'application/pdf',
  );
  const updated = await db.grantCallVersion.update({
    where: { id: versionId },
    data: {
      sourceFileName: file.fileName.slice(0, 200),
      sourceStoragePath: saved.storagePath,
      sourceSha256: createHash('sha256').update(file.content).digest('hex'),
      sourceMimeType: 'application/pdf',
      sourceSize: file.content.length,
    },
  });
  return versionView(updated);
}

/** The official document of a version, for who may see the call. */
export async function readSource(
  storage: StorageService,
  v: Pick<GrantCallVersion, 'sourceStoragePath' | 'sourceFileName'> & {
    call: { ownerOrgId: string | null };
  },
): Promise<{ fileName: string; mimeType: string; content: Buffer }> {
  if (!v.sourceStoragePath || !v.sourceFileName) {
    throw new CallError('Il bando non ha un documento allegato', 404, 'CALL_NO_SOURCE');
  }
  const content = await storage.read(v.call.ownerOrgId ?? 'platform', v.sourceStoragePath);
  return { fileName: v.sourceFileName, mimeType: 'application/pdf', content };
}

export async function ownedSource(
  db: PrismaLike,
  storage: StorageService,
  owner: CallOwner,
  versionId: string,
) {
  await ownedVersion(db, owner, versionId);
  const v = await db.grantCallVersion.findUniqueOrThrow({
    where: { id: versionId },
    select: {
      sourceStoragePath: true,
      sourceFileName: true,
      call: { select: { ownerOrgId: true } },
    },
  });
  return readSource(storage, v);
}

/**
 * Publishes a draft: the previous published version becomes «sostituita», the companies that
 * follow the call keep their version and get the new closing date (to verify). Then the notice to
 * the companies it may suit, once per call.
 */
export async function publishVersion(
  db: PrismaClient,
  owner: CallOwner,
  versionId: string,
  now = new Date(),
): Promise<{ version: CallVersionView; notified: number }> {
  const draft = await ownedVersion(db, owner, versionId);
  const published = await withTransaction(db, async (tx) => {
    await lockCall(tx, draft.callId);
    const v = await tx.grantCallVersion.findUniqueOrThrow({ where: { id: versionId } });
    if (v.state !== 'DRAFT') {
      throw new CallError('Si pubblica solo una bozza', 409, 'CALL_LOCKED');
    }
    const missing = missingToPublish(v);
    if (missing.length > 0) {
      throw new CallError(`Per pubblicare manca: ${missing.join(', ')}`, 400, 'CALL_INCOMPLETE');
    }
    // The console: a second person checks what the first one wrote (as for the CAP rules).
    if (owner.orgId === null && v.authorId === owner.userId) {
      throw new CallError(
        'Pubblica una persona diversa da chi ha scritto il bando',
        403,
        'CALL_SAME_PERSON',
      );
    }
    await tx.grantCallVersion.updateMany({
      where: { callId: v.callId, state: 'PUBLISHED' },
      data: { state: 'SUPERSEDED' },
    });
    const done = await tx.grantCallVersion.update({
      where: { id: versionId },
      data: { state: 'PUBLISHED', publishedBy: owner.userId, publishedAt: now },
    });
    if (done.closesOn) {
      await tx.complianceDeadline.updateMany({
        where: { grantInterest: { callId: v.callId }, status: 'OPEN' },
        data: { dueDate: done.closesOn, certainty: 'TO_VERIFY', title: deadlineTitle(done.title) },
      });
    }
    await record(tx, owner, 'GRANT_CALL_PUBLISHED', {
      callId: v.callId,
      version: v.version,
      title: v.title,
    });
    return done;
  });
  const notified = await notifyCompatibleCompanies(db, published.callId, now);
  return { version: versionView(published), notified };
}

export function deadlineTitle(title: string): string {
  return `Bando «${title.length > 150 ? `${title.slice(0, 149)}…` : title}»: chiusura`;
}

export async function withdrawVersion(
  db: PrismaClient,
  owner: CallOwner,
  versionId: string,
  reason: unknown,
  now = new Date(),
): Promise<CallVersionView> {
  const why = typeof reason === 'string' ? reason.trim() : '';
  if (why.length < 3 || why.length > 500) {
    throw new CallError('Scrivi il motivo del ritiro (da 3 a 500 caratteri)');
  }
  const v = await ownedVersion(db, owner, versionId);
  return withTransaction(db, async (tx) => {
    await lockCall(tx, v.callId);
    const current = await tx.grantCallVersion.findUniqueOrThrow({ where: { id: versionId } });
    if (current.state !== 'PUBLISHED') {
      throw new CallError('Si ritira solo la versione pubblicata', 409, 'CALL_LOCKED');
    }
    const done = await tx.grantCallVersion.update({
      where: { id: versionId },
      data: {
        state: 'WITHDRAWN',
        withdrawnBy: owner.userId,
        withdrawnAt: now,
        withdrawReason: why,
      },
    });
    // The closing date no longer applies to the companies that followed it.
    await tx.complianceDeadline.updateMany({
      where: { grantInterest: { callId: v.callId }, status: 'OPEN' },
      data: { status: 'CLOSED', closedAt: now, notes: `Bando ritirato: ${why}` },
    });
    await record(tx, owner, 'GRANT_CALL_WITHDRAWN', { callId: v.callId, version: v.version });
    return versionView(done);
  });
}
