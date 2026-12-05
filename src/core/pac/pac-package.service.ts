import { createHash } from 'node:crypto';

import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { tableFileName } from '../../shared/table-file.js';
import { zip, type ZipEntry } from '../../shared/zip.js';
import { coversDocuments, coversPac } from '../delegation/delegation.service.js';
import { personLabel } from '../sector/sector-records.service.js';

import { createDossier, type DossierDocument } from './pac-dossier.service.js';
import { PacError } from './pac-interventions.js';

import type { Actor, PacReach } from './pac-campaign.service.js';
import type { StorageService } from '../../data/storage/storage.service.js';
import type { PrismaLike } from '../../data/types/prisma.js';
import type { DocumentReach } from '../land/land-tenure.js';
import type { PacPackageState, PrismaClient } from '@prisma/client';

/**
 * Fase 5E-1 (PAC-07): the package a company delivers to whom it delegated its CAP campaign (a
 * CAA). A ZIP with the dossier of the campaign, the files of the current version of the documents
 * the dossier cites, a manifest (`manifest.json`, with version, SHA-256 and provenance of each
 * file) and the same index to read (`INDICE.txt`). Only what the delegation lets the recipient
 * see goes in: the other documents are listed as «documento riservato», without title or file.
 *
 * Prepared by who works in the company or by the delegate (with «esportare»), approved by an
 * administrator of the company, received when an approved person of the delegate downloads it:
 * that is the receipt, recorded on both sides, and a proof for «consegnata». Withdrawn before it is
 * received. SinfonIA never sends anything to the paying agency: the package is for the delegate.
 */

export const PAC_PACKAGE_FEATURE = 'pac_package';
export const PAC_PACKAGE_MAX_FILES = 300;
export const PAC_PACKAGE_MAX_BYTES = 250 * 1024 * 1024;
const MAX_REASON = 500;

export const PAC_PACKAGE_STATE_LABELS: Record<PacPackageState, string> = {
  PREPARED: 'Da approvare',
  APPROVED: 'Approvato, da scaricare',
  RECEIVED: 'Ricevuto',
  WITHDRAWN: 'Ritirato',
};

export type PackageActor = Actor & { reach: PacReach };

export type PackageRecipient = { grantId: string; name: string; validUntil: Date };

export type PackageView = {
  id: string;
  state: PacPackageState;
  stateLabel: string;
  recipient: string;
  grantId: string;
  fileName: string;
  sha256: string;
  fileSize: number;
  files: number;
  reserved: number;
  createdAt: Date;
  preparedBy: string | null;
  byDelegation: boolean;
  approvedAt: Date | null;
  approvedBy: string | null;
  receivedAt: Date | null;
  receivedBy: string | null;
  withdrawnAt: Date | null;
  withdrawReason: string | null;
};

export type PackageFile = { fileName: string; content: Buffer; sha256: string };

const REACH_ORDER: DocumentReach[] = ['none', 'organization', 'all'];
const narrower = (a: DocumentReach, b: DocumentReach): DocumentReach =>
  REACH_ORDER.indexOf(a) <= REACH_ORDER.indexOf(b) ? a : b;

const italianDateTime = (d: Date) => {
  const [day, time] = d
    .toLocaleString('sv-SE', { timeZone: 'Europe/Rome', hour12: false })
    .split(' ');
  return `${day.split('-').reverse().join('/')} ${time.slice(0, 5)}`;
};

/** A name that is safe inside a ZIP on every system: no folders, no reserved characters. */
function safeName(name: string): string {
  const cleaned = [...name]
    .map((ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? '_' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150);
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? 'file' : cleaned;
}

/** The delegations of a company a package can be for: active, covering the CAP campaigns. */
export async function packageRecipients(
  db: PrismaLike,
  orgId: string,
  now = new Date(),
): Promise<PackageRecipient[]> {
  const grants = await db.accessGrant.findMany({
    where: {
      grantorOrgId: orgId,
      status: 'ACTIVE',
      validFrom: { lte: now },
      validUntil: { gt: now },
    },
    select: {
      id: true,
      scope: true,
      validUntil: true,
      granteeOrg: { select: { name: true } },
      granteeUser: { select: { id: true, email: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
  return grants
    .filter((g) => coversPac(g.scope))
    .map((g) => ({
      grantId: g.id,
      name: g.granteeOrg?.name ?? (g.granteeUser ? personLabel(g.granteeUser) : 'delegato'),
      validUntil: g.validUntil,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'it'));
}

/** The delegation a package is for, checked now: active and covering the campaigns. */
async function recipientGrant(db: PrismaLike, orgId: string, grantId: string, now: Date) {
  const grant = await db.accessGrant.findFirst({
    where: {
      id: grantId,
      grantorOrgId: orgId,
      status: 'ACTIVE',
      validFrom: { lte: now },
      validUntil: { gt: now },
    },
    select: {
      id: true,
      scope: true,
      granteeOrgId: true,
      granteeOrg: { select: { name: true } },
      granteeUser: { select: { id: true, email: true } },
    },
  });
  if (!grant || !coversPac(grant.scope)) {
    throw new PacError(
      'La delega non è attiva o non comprende le campagne PAC',
      409,
      'PAC_PACKAGE_GRANT',
    );
  }
  return {
    ...grant,
    name:
      grant.granteeOrg?.name ?? (grant.granteeUser ? personLabel(grant.granteeUser) : 'delegato'),
  };
}

function manifestOf(input: {
  company: string;
  year: number;
  recipient: string;
  preparedBy: string;
  createdAt: Date;
  dossier: { fileName: string; sha256: string };
  documents: Array<DossierDocument & { path: string | null }>;
  reserved: number;
}) {
  return {
    format: 'sinfonia-pac-package/1',
    company: input.company,
    campaign: input.year,
    recipient: input.recipient,
    preparedBy: input.preparedBy,
    createdAt: input.createdAt.toISOString(),
    notice:
      'Estratto di SinfonIA per chi ha la delega: non è un invio all’organismo pagatore e non è un attestato di conformità.',
    dossier: { path: input.dossier.fileName, sha256: input.dossier.sha256 },
    documents: input.documents.map((d) => ({
      ref: d.ref,
      title: d.title,
      verification: d.verification,
      archived: d.archived,
      citedIn: d.citedIn,
      path: d.path,
      version: d.file?.version ?? null,
      originalName: d.file?.fileName ?? null,
      mimeType: d.file?.mimeType ?? null,
      size: d.file?.fileSize ?? null,
      sha256: d.file?.sha256 ?? null,
      uploadedAt: d.file?.uploadedAt.toISOString() ?? null,
    })),
    reservedDocuments: input.reserved,
  };
}

function indexText(manifest: ReturnType<typeof manifestOf>): string {
  const lines = [
    `Pacchetto della campagna PAC ${manifest.campaign} – ${manifest.company}`,
    `Per: ${manifest.recipient}`,
    `Preparato da ${manifest.preparedBy} il ${italianDateTime(new Date(manifest.createdAt))}`,
    '',
    manifest.notice,
    'L’impronta SHA-256 di ogni file, ricalcolata su una copia, dice se è lo stesso file.',
    '',
    `Dossier: ${manifest.dossier.path}`,
    `  SHA-256 ${manifest.dossier.sha256}`,
    '',
    'Documenti:',
    ...manifest.documents.flatMap((d) => [
      `${d.ref} ${d.title}${d.archived ? ' (archiviato)' : ''}`,
      d.path
        ? `  file: ${d.path} · versione ${d.version} · SHA-256 ${d.sha256}`
        : '  file: nessun file',
      `  citato in: ${d.citedIn.join(', ')}`,
    ]),
    ...(manifest.reservedDocuments > 0
      ? [
          '',
          manifest.reservedDocuments === 1
            ? 'È citato anche un documento riservato, che la delega non comprende: non è nel pacchetto.'
            : `Sono citati anche ${manifest.reservedDocuments} documenti riservati, che la delega non comprende: non sono nel pacchetto.`,
        ]
      : []),
  ];
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Prepares a package of the campaign for a delegation (`grantId`; a delegate prepares it for its
 * own). It holds only what both the person preparing it and the delegation may see.
 */
export async function preparePackage(
  db: PrismaLike,
  storage: StorageService,
  actor: PackageActor,
  campaignId: string,
  grantId: string,
  now = new Date(),
): Promise<{ id: string; sha256: string; files: number; reserved: number }> {
  const grant = await recipientGrant(db, actor.orgId, grantId, now);
  const reach: PacReach = {
    ...actor.reach,
    documents: narrower(
      actor.reach.documents,
      coversDocuments(grant.scope) ? 'organization' : 'none',
    ),
  };
  const dossier = await createDossier(db, { ...actor, reach }, campaignId, now);
  const withFile = dossier.documents.filter((d) => d.file);
  if (withFile.length > PAC_PACKAGE_MAX_FILES) {
    throw new PacError(
      `Il pacchetto avrebbe troppi file (${withFile.length}, al massimo ${PAC_PACKAGE_MAX_FILES})`,
      409,
      'PAC_PACKAGE_TOO_LARGE',
    );
  }
  const bytes = withFile.reduce((sum, d) => sum + (d.file?.fileSize ?? 0), dossier.content.length);
  if (bytes > PAC_PACKAGE_MAX_BYTES) {
    throw new PacError(
      `Il pacchetto sarebbe troppo grande (${Math.ceil(bytes / 1024 / 1024)} MB, al massimo ${
        PAC_PACKAGE_MAX_BYTES / 1024 / 1024
      } MB)`,
      409,
      'PAC_PACKAGE_TOO_LARGE',
    );
  }

  const entries: ZipEntry[] = [{ name: dossier.fileName, content: dossier.content }];
  const documents: Array<DossierDocument & { path: string | null }> = [];
  for (const d of dossier.documents) {
    if (!d.file) {
      documents.push({ ...d, path: null });
      continue;
    }
    const content = await storage.read(actor.orgId, d.file.storagePath);
    // The file must be the one recorded: a changed or damaged copy never leaves.
    if (createHash('sha256').update(content).digest('hex') !== d.file.sha256) {
      throw new PacError(
        `Il file del documento ${d.ref} non corrisponde all’impronta registrata: il pacchetto non è stato preparato`,
        409,
        'PAC_PACKAGE_FILE_CHANGED',
      );
    }
    const path = `documenti/${d.ref} ${safeName(d.file.fileName)}`;
    entries.push({ name: path, content });
    documents.push({ ...d, path });
  }
  const author = await db.user.findUnique({
    where: { id: actor.userId },
    select: { id: true, email: true },
  });
  const delegate = actor.actorOrgId
    ? await db.tenant.findUnique({ where: { id: actor.actorOrgId }, select: { name: true } })
    : null;
  const manifest = manifestOf({
    company: dossier.companyName,
    year: dossier.year,
    recipient: grant.name,
    preparedBy: `${author ? personLabel(author) : 'una persona'}${
      delegate ? ` tramite la delega a ${delegate.name}` : ''
    }`,
    createdAt: now,
    dossier,
    documents,
    reserved: dossier.reserved,
  });
  entries.push(
    { name: 'manifest.json', content: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') },
    { name: 'INDICE.txt', content: Buffer.from(indexText(manifest), 'utf8') },
  );
  const content = zip(entries, now);
  const sha256 = createHash('sha256').update(content).digest('hex');
  const fileName = `${tableFileName(
    `Pacchetto PAC ${dossier.year} ${dossier.companyName} ${now.toISOString().slice(0, 10)}`,
    'pdf',
  )
    .slice(0, -'.pdf'.length)
    .slice(0, 190)}.zip`;
  const stored = await storage.save(actor.orgId, fileName, content, 'application/zip');
  const row = await db.pacPackage.create({
    data: {
      orgId: actor.orgId,
      campaignId,
      grantId: grant.id,
      recipientName: grant.name,
      fileName,
      storagePath: stored.storagePath,
      sha256,
      fileSize: content.length,
      files: withFile.length,
      manifest: manifest,
      preparedBy: actor.userId,
      byDelegation: Boolean(actor.actorOrgId),
    },
    select: { id: true },
  });
  await db.registerExport.create({
    data: {
      orgId: actor.orgId,
      feature: PAC_PACKAGE_FEATURE,
      format: 'zip',
      fileName,
      sha256,
      rows: withFile.length,
      filters: { campaignId, year: dossier.year, packageId: row.id, grantId: grant.id },
      createdBy: actor.userId,
    },
  });
  await new AuditService(db).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType: 'PAC_PACKAGE_PREPARED',
    payload: {
      campaignId,
      packageId: row.id,
      year: dossier.year,
      recipient: grant.name,
      files: withFile.length,
      reserved: dossier.reserved,
      sha256,
      ...(actor.actorOrgId ? { byDelegation: true } : {}),
    },
  });
  return { id: row.id, sha256, files: withFile.length, reserved: dossier.reserved };
}

/**
 * The packages of a campaign, newest first. A delegate sees only those for its delegation that the
 * company approved, and those it prepared.
 */
export async function listPackages(
  db: PrismaLike,
  orgId: string,
  campaignId: string,
  options: { people: boolean; grantId?: string },
): Promise<PackageView[]> {
  const campaign = await db.pacCampaign.findFirst({
    where: { id: campaignId, orgId },
    select: { id: true },
  });
  if (!campaign) throw new NotFoundError('Campaign not found');
  const rows = await db.pacPackage.findMany({
    where: {
      orgId,
      campaignId,
      // A delegate sees what the company approved for it, and what it prepared itself.
      ...(options.grantId
        ? {
            grantId: options.grantId,
            OR: [{ state: { in: ['APPROVED', 'RECEIVED'] } }, { byDelegation: true }],
          }
        : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  const ids = [
    ...new Set(
      rows
        .flatMap((r) => [r.preparedBy, r.approvedBy, r.receivedBy])
        .filter((x): x is string => !!x),
    ),
  ];
  const users =
    options.people && ids.length > 0
      ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } })
      : [];
  const who = new Map(users.map((u) => [u.id, personLabel(u)]));
  const name = (id: string | null) => (id ? (who.get(id) ?? null) : null);
  return rows.map((r) => ({
    id: r.id,
    state: r.state,
    stateLabel: PAC_PACKAGE_STATE_LABELS[r.state],
    recipient: r.recipientName,
    grantId: r.grantId,
    fileName: r.fileName,
    sha256: r.sha256,
    fileSize: r.fileSize,
    files: r.files,
    reserved: Number((r.manifest as { reservedDocuments?: unknown }).reservedDocuments ?? 0),
    createdAt: r.createdAt,
    preparedBy: name(r.preparedBy),
    byDelegation: r.byDelegation,
    approvedAt: r.approvedAt,
    approvedBy: name(r.approvedBy),
    receivedAt: r.receivedAt,
    receivedBy: name(r.receivedBy),
    withdrawnAt: r.withdrawnAt,
    withdrawReason: r.withdrawReason,
  }));
}

async function packageRow(db: PrismaLike, orgId: string, campaignId: string, id: string) {
  const row = await db.pacPackage.findFirst({ where: { id, orgId, campaignId } });
  if (!row) throw new NotFoundError('Package not found');
  return row;
}

/** An administrator of the company approves a prepared package: the delegate may download it. */
export async function approvePackage(
  prisma: PrismaClient,
  actor: Actor,
  campaignId: string,
  id: string,
  now = new Date(),
): Promise<{ state: PacPackageState }> {
  return withTransaction(prisma, async (tx) => {
    const row = await packageRow(tx, actor.orgId, campaignId, id);
    if (row.state !== 'PREPARED') {
      throw new PacError(
        `Il pacchetto è «${PAC_PACKAGE_STATE_LABELS[row.state]}»: si approva solo da approvare`,
        409,
        'PAC_PACKAGE_STATE',
      );
    }
    await recipientGrant(tx, actor.orgId, row.grantId, now);
    const changed = await tx.pacPackage.updateMany({
      where: { id, state: 'PREPARED' },
      data: { state: 'APPROVED', approvedBy: actor.userId, approvedAt: now },
    });
    if (changed.count !== 1)
      throw new PacError('Il pacchetto è già cambiato', 409, 'PAC_PACKAGE_STATE');
    await new AuditService(tx).logEvent({
      tenantId: actor.orgId,
      userId: actor.userId,
      eventType: 'PAC_PACKAGE_APPROVED',
      payload: { campaignId, packageId: id, recipient: row.recipientName, sha256: row.sha256 },
    });
    return { state: 'APPROVED' as const };
  });
}

/** The company withdraws a package not received yet: nobody downloads it any more. */
export async function withdrawPackage(
  prisma: PrismaClient,
  actor: Actor,
  campaignId: string,
  id: string,
  reason: string | null | undefined,
  now = new Date(),
): Promise<{ state: PacPackageState }> {
  const why = reason?.trim().slice(0, MAX_REASON) || null;
  return withTransaction(prisma, async (tx) => {
    const row = await packageRow(tx, actor.orgId, campaignId, id);
    if (row.state !== 'PREPARED' && row.state !== 'APPROVED') {
      throw new PacError(
        row.state === 'RECEIVED'
          ? 'Il pacchetto è già stato ricevuto: non si può più ritirare'
          : 'Il pacchetto è già ritirato',
        409,
        'PAC_PACKAGE_STATE',
      );
    }
    const changed = await tx.pacPackage.updateMany({
      where: { id, state: { in: ['PREPARED', 'APPROVED'] } },
      data: {
        state: 'WITHDRAWN',
        withdrawnBy: actor.userId,
        withdrawnAt: now,
        withdrawReason: why,
      },
    });
    if (changed.count !== 1)
      throw new PacError('Il pacchetto è già cambiato', 409, 'PAC_PACKAGE_STATE');
    await new AuditService(tx).logEvent({
      tenantId: actor.orgId,
      userId: actor.userId,
      eventType: 'PAC_PACKAGE_WITHDRAWN',
      payload: { campaignId, packageId: id, recipient: row.recipientName, reason: why },
    });
    return { state: 'WITHDRAWN' as const };
  });
}

/**
 * The file of a package. Who works in the company downloads any (no receipt). A delegate
 * downloads only one for its delegation, approved or received: the first download is the receipt,
 * recorded in the log of the company and of the delegate.
 */
export async function downloadPackage(
  prisma: PrismaClient,
  storage: StorageService,
  actor: Actor,
  campaignId: string,
  id: string,
  delegation: { grantId: string } | null,
  now = new Date(),
): Promise<PackageFile & { received: boolean }> {
  const row = await packageRow(prisma, actor.orgId, campaignId, id);
  let received = false;
  if (delegation) {
    if (
      row.grantId !== delegation.grantId ||
      (row.state !== 'APPROVED' && row.state !== 'RECEIVED')
    ) {
      throw new NotFoundError('Package not found');
    }
  }
  const content = await storage.read(actor.orgId, row.storagePath);
  if (createHash('sha256').update(content).digest('hex') !== row.sha256) {
    throw new PacError(
      'Il file del pacchetto non corrisponde all’impronta registrata',
      409,
      'PAC_PACKAGE_FILE_CHANGED',
    );
  }
  if (delegation && row.state === 'APPROVED') {
    received = await withTransaction(prisma, async (tx) => {
      const changed = await tx.pacPackage.updateMany({
        where: { id, state: 'APPROVED' },
        data: { state: 'RECEIVED', receivedBy: actor.userId, receivedAt: now },
      });
      if (changed.count !== 1) return false;
      const audit = new AuditService(tx);
      const payload = {
        campaignId,
        packageId: id,
        recipient: row.recipientName,
        sha256: row.sha256,
      };
      await audit.logEvent({
        tenantId: actor.orgId,
        userId: null,
        eventType: 'PAC_PACKAGE_RECEIVED',
        payload: { ...payload, byDelegation: true },
      });
      if (actor.actorOrgId) {
        const company = await tx.tenant.findUnique({
          where: { id: actor.orgId },
          select: { name: true },
        });
        await audit.logEvent({
          tenantId: actor.actorOrgId,
          userId: actor.userId,
          eventType: 'PAC_PACKAGE_RECEIVED',
          payload: { ...payload, company: company?.name ?? null },
        });
      }
      return true;
    });
  }
  return { fileName: row.fileName, content, sha256: row.sha256, received };
}
