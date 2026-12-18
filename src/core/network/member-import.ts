import { z } from 'zod';

import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { headerKey, rowsOf } from '../land/land-import.js';
import { LandError } from '../land/land.service.js';
import {
  CompanyIdentifiersError,
  normalizeTaxCode,
  normalizeVatNumber,
} from '../organization/company-identifiers.js';

import { requireManager, type ManagerKind } from './member-modules.service.js';
import { inviteMemberInTx, NetworkError } from './network.service.js';

import type { PrismaClient } from '@prisma/client';

/**
 * Fase IMP-1: the member companies of an association from a file (CSV or Excel, from our
 * template). This phase only reads the file and says, row by row, what an import would do;
 * nothing is saved.
 *
 * Who sees what. The association and the platform import with the same rules, but the
 * association never learns whether a company already uses SinfonIA: a new company and one
 * already on the platform both show as «invito di adesione» (`INVITE`). Only the platform sees
 * which one it is (`existing`). A company already in the association (member or invited) shows
 * as such to both, since the association sees its own members anyway. A company already on the
 * platform is never changed by an import.
 */

export const MAX_MEMBER_ROWS = 2000;

export const MEMBER_TEMPLATE_HEADERS = [
  'Ragione sociale',
  'Partita IVA',
  'Codice fiscale',
  'Comune',
  'Settore',
  'Email referente',
];

/** The template, with one example row, as CSV (semicolon, for Italian spreadsheets). */
export function memberTemplateCsv(): string {
  return (
    String.fromCharCode(0xfeff) +
    [
      MEMBER_TEMPLATE_HEADERS.join(';'),
      'Esempio Trasporti srl;01234567897;;Portogruaro;Autotrasporto;referente@esempio.it',
    ].join('\r\n') +
    '\r\n'
  );
}

type MemberRow = {
  name: string;
  vatNumber: string;
  taxCode: string;
  municipality: string;
  sector: string;
  email: string;
};

/** The column of each field, found by its header (accents, case and spaces ignored). */
const COLUMNS: Record<string, keyof MemberRow> = {
  ragionesociale: 'name',
  denominazione: 'name',
  nome: 'name',
  impresa: 'name',
  azienda: 'name',
  partitaiva: 'vatNumber',
  piva: 'vatNumber',
  codicefiscale: 'taxCode',
  cf: 'taxCode',
  comune: 'municipality',
  settore: 'sector',
  emailreferente: 'email',
  email: 'email',
  emailamministratore: 'email',
};

export type MemberImportStatus =
  /** Will be invited: created first if it is not on the platform (only the platform sees which). */
  | 'INVITE'
  /** Already a member of the association (for a CAA: it already delegates the CAA). */
  | 'MEMBER'
  /** Already invited, waiting for the company. */
  | 'PENDING'
  /** The same partita IVA earlier in the file. */
  | 'REPEATED'
  /** Cannot be imported as it is: the platform has to look at it (reason shown to the platform). */
  | 'CHECK'
  | 'ERROR';

export type MemberImportRow = {
  /** The line of the file (the header is line 1). */
  line: number;
  name: string | null;
  vatNumber: string | null;
  status: MemberImportStatus;
  errors: string[];
  /** Platform only: the company is already on the platform (never changed by the import). */
  existing?: boolean;
};

export type MemberImportPreview = {
  network: string;
  /** Fase IMP-CAA: an association (members) or a CAA (companies that delegate it). */
  kind: ManagerKind;
  rows: MemberImportRow[];
  counts: Record<MemberImportStatus, number>;
  /** Platform only: of the rows to invite, how many companies would be created. */
  newCompanies?: number;
};

export type MemberImportViewer = 'network' | 'platform';

type Clean = {
  name: string;
  vatNumber: string;
  taxCode: string | null;
  municipality: string | null;
  sector: string | null;
  email: string;
};

type Parsed = { line: number; name: string | null; vat: string | null } & (
  { clean: Clean; errors: [] } | { clean: null; errors: string[] }
);

const Email = z.string().email().max(254);

function identifierError(err: unknown): string {
  return err instanceof CompanyIdentifiersError ? err.message : 'Valore non valido';
}

function parse(rows: string[][]): Parsed[] {
  const [header, ...data] = rows;
  if (!header) throw new NetworkError('Il file è vuoto');
  const columns = header.map((h) => COLUMNS[headerKey(h)]);
  if (!columns.includes('name') || !columns.includes('vatNumber') || !columns.includes('email')) {
    throw new NetworkError(
      'Mancano le colonne Ragione sociale, Partita IVA ed Email referente: usa il modello',
    );
  }
  const filled = data.filter((cells) => cells.some((c) => c.trim() !== ''));
  if (filled.length === 0) throw new NetworkError('Il file non ha righe da importare');
  if (filled.length > MAX_MEMBER_ROWS) {
    throw new NetworkError(`Al massimo ${MAX_MEMBER_ROWS} righe per file`);
  }
  return data.flatMap((cells, i): Parsed[] => {
    if (!cells.some((c) => c.trim() !== '')) return [];
    const row: Partial<MemberRow> = {};
    columns.forEach((c, j) => {
      if (c) row[c] = (cells[j] ?? '').trim();
    });
    const errors: string[] = [];
    const name = (row.name ?? '').replace(/\s+/g, ' ');
    if (name.length < 2 || name.length > 120) {
      errors.push(name ? 'Ragione sociale: da 2 a 120 caratteri' : 'Ragione sociale mancante');
    }
    let vatNumber: string | null = null;
    if (!row.vatNumber) errors.push('Partita IVA mancante');
    else {
      try {
        vatNumber = normalizeVatNumber(row.vatNumber) ?? null;
      } catch (err) {
        errors.push(identifierError(err));
      }
    }
    let taxCode: string | null = null;
    try {
      taxCode = normalizeTaxCode(row.taxCode || null) ?? null;
    } catch (err) {
      errors.push(identifierError(err));
    }
    const email = (row.email ?? '').toLowerCase();
    if (!email) errors.push('Email del referente mancante');
    else if (!Email.safeParse(email).success || /@local\.invalid$/.test(email)) {
      errors.push('Email del referente non valida');
    }
    const municipality = row.municipality || null;
    const sector = row.sector || null;
    if (municipality && municipality.length > 200) errors.push('Comune: al massimo 200 caratteri');
    if (sector && sector.length > 200) errors.push('Settore: al massimo 200 caratteri');
    const base = { line: i + 2, name: name || null, vat: vatNumber ?? row.vatNumber ?? null };
    if (errors.length || !vatNumber) return [{ ...base, clean: null, errors }];
    return [
      {
        ...base,
        clean: { name, vatNumber, taxCode, municipality, sector, email },
        errors: [],
      },
    ];
  });
}

/** What the import would do with each row, with the reasons the platform alone may read. */
async function check(
  prisma: PrismaClient,
  manager: { id: string; kind: ManagerKind },
  parsed: Parsed[],
  now: Date,
): Promise<Array<MemberImportRow & { reason?: string; existing?: boolean }>> {
  const vats = [...new Set(parsed.flatMap((p) => (p.clean ? [p.clean.vatNumber] : [])))];
  const companies = vats.length
    ? await prisma.tenant.findMany({
        where: { vatNumber: { in: vats } },
        select: { id: true, name: true, status: true, vatNumber: true },
      })
    : [];
  const byVat = new Map<string, typeof companies>();
  for (const c of companies) {
    const list = byVat.get(c.vatNumber!) ?? [];
    list.push(c);
    byVat.set(c.vatNumber!, list);
  }
  const networkId = manager.id;
  const membership = new Map<string, string>();
  if (companies.length && manager.kind === 'network') {
    const relations = await prisma.organizationRelation.findMany({
      where: {
        parentOrgId: networkId,
        relationType: 'MEMBER_OF',
        childOrgId: { in: companies.map((c) => c.id) },
      },
      select: { childOrgId: true, status: true },
    });
    for (const r of relations) membership.set(r.childOrgId, r.status);
  } else if (companies.length) {
    // Fase IMP-CAA: a company that delegates the CAA now counts as already followed.
    const grants = await prisma.accessGrant.findMany({
      where: {
        granteeOrgId: networkId,
        grantorOrgId: { in: companies.map((c) => c.id) },
        status: 'ACTIVE',
        validFrom: { lte: now },
        validUntil: { gt: now },
      },
      select: { grantorOrgId: true },
    });
    for (const g of grants) membership.set(g.grantorOrgId, 'ACTIVE');
    // Fase IMP-2: a company the CAA already imported waits for its delegation.
    const imported = await prisma.memberImportCompany.findMany({
      where: {
        managerOrgId: networkId,
        orgId: { in: companies.map((c) => c.id) },
        withdrawnAt: null,
      },
      select: { orgId: true },
    });
    for (const i of imported) {
      if (!membership.has(i.orgId)) membership.set(i.orgId, 'PENDING');
    }
  }
  // A new company takes the name from the file, and names are unique on the platform.
  const names = [
    ...new Set(
      parsed.flatMap((p) => (p.clean && !byVat.has(p.clean.vatNumber) ? [p.clean.name] : [])),
    ),
  ].map((n) => n.toLowerCase());
  const takenNames = new Set(
    names.length
      ? (
          await prisma.$queryRaw<Array<{ name: string }>>`
            SELECT lower(name) AS name FROM tenant WHERE lower(name) = ANY(${names})`
        ).map((r) => r.name)
      : [],
  );

  const seenVat = new Set<string>();
  const seenName = new Set<string>();
  return parsed.map((p) => {
    const base = { line: p.line, name: p.name, vatNumber: p.vat };
    if (!p.clean) return { ...base, status: 'ERROR' as const, errors: p.errors };
    const { vatNumber, name } = p.clean;
    if (seenVat.has(vatNumber)) {
      return { ...base, status: 'REPEATED' as const, errors: [] };
    }
    seenVat.add(vatNumber);
    const matches = byVat.get(vatNumber) ?? [];
    if (matches.length > 1) {
      return {
        ...base,
        status: 'CHECK' as const,
        errors: [],
        existing: true,
        reason: `Partita IVA di ${matches.length} organizzazioni: invita dalla scheda giusta`,
      };
    }
    const match = matches[0];
    if (match) {
      if (match.id === networkId) {
        return {
          ...base,
          status: 'ERROR' as const,
          errors: [
            manager.kind === 'caa'
              ? 'È la partita IVA del CAA stesso'
              : "È la partita IVA dell'associazione stessa",
          ],
        };
      }
      const status = membership.get(match.id);
      if (status === 'ACTIVE') return { ...base, status: 'MEMBER' as const, errors: [] };
      if (status === 'PENDING') return { ...base, status: 'PENDING' as const, errors: [] };
      if (match.status !== 'ACTIVE') {
        return {
          ...base,
          status: 'CHECK' as const,
          errors: [],
          existing: true,
          reason: `${match.name}: organizzazione non attiva sulla piattaforma`,
        };
      }
      return { ...base, status: 'INVITE' as const, errors: [], existing: true };
    }
    const key = name.toLowerCase();
    if (takenNames.has(key) || seenName.has(key)) {
      return {
        ...base,
        status: 'CHECK' as const,
        errors: [],
        existing: false,
        reason: takenNames.has(key)
          ? 'Nome già usato da un’altra organizzazione con un’altra partita IVA'
          : 'Stesso nome di una riga precedente con un’altra partita IVA',
      };
    }
    seenName.add(key);
    return { ...base, status: 'INVITE' as const, errors: [], existing: false };
  });
}

function view(
  network: string,
  kind: ManagerKind,
  rows: Array<MemberImportRow & { reason?: string; existing?: boolean }>,
  viewer: MemberImportViewer,
): MemberImportPreview {
  const counts: Record<MemberImportStatus, number> = {
    INVITE: 0,
    MEMBER: 0,
    PENDING: 0,
    REPEATED: 0,
    CHECK: 0,
    ERROR: 0,
  };
  for (const r of rows) counts[r.status]++;
  if (viewer === 'network') {
    return {
      network,
      kind,
      counts,
      rows: rows.map(({ line, name, vatNumber, status, errors }) => ({
        line,
        name,
        vatNumber,
        status,
        // The association reads only what it can fix itself, never why the platform has to look.
        errors: status === 'CHECK' ? ['Da verificare con la piattaforma'] : errors,
      })),
    };
  }
  return {
    network,
    kind,
    counts,
    newCompanies: rows.filter((r) => r.status === 'INVITE' && r.existing === false).length,
    rows: rows.map(({ line, name, vatNumber, status, errors, reason, existing }) => ({
      line,
      name,
      vatNumber,
      status,
      errors: reason ? [...errors, reason] : errors,
      ...(existing === undefined ? {} : { existing }),
    })),
  };
}

/** The file read as rows, with the reading errors in the words of this import. */
async function readRows(file: { fileName: string; content: Buffer }): Promise<string[][]> {
  try {
    return await rowsOf(file);
  } catch (err) {
    if (err instanceof LandError) throw new NetworkError(err.message);
    throw new NetworkError('File non leggibile: usa il modello CSV o un file Excel (.xlsx)');
  }
}

/**
 * Fase IMP-1: what the import of the file would do, row by row. Nothing is saved. Fase IMP-CAA:
 * for a CAA too, with the companies that already delegate it in place of the members.
 */
export async function previewMemberImport(
  prisma: PrismaClient,
  input: {
    networkId: string;
    viewer: MemberImportViewer;
    file: { fileName: string; content: Buffer };
  },
): Promise<MemberImportPreview> {
  const manager = await requireManager(prisma, input.networkId);
  const rows = await check(prisma, manager, parse(await readRows(input.file)), new Date());
  return view(manager.name, manager.kind, rows, input.viewer);
}

// --- Fase IMP-2: the import ----------------------------------------------------------------------

/** The outbox event of the invitation of the referent of a company created by an import. */
export const MEMBER_IMPORT_INVITATION = 'MEMBER_IMPORT_INVITATION';

/** The sectors a company created by an import can get (none of its functions is turned on). */
export const IMPORT_MODULES = ['generic', 'agri', 'artisan'] as const;
export type ImportModule = (typeof IMPORT_MODULES)[number];

/**
 * What the import did. Fase IMP-3: one count of the companies invited, as the preview says: the
 * network or CAA does not learn which ones were already on the platform (the platform does, in
 * `member_import.created`).
 */
export type MemberImportResult = {
  importId: string;
  /** Companies invited: created with an invitation to the referent, or already on the platform. */
  invited: number;
  /** Rows that changed since the preview and were left out (they show in a new preview). */
  skipped: number;
};

type RowOutcome = 'created' | 'invited' | 'skipped';

/**
 * Fase IMP-2: imports the rows «invito di adesione» of the file. The file is checked again from
 * the start: the other rows are left out, as the preview said.
 *
 * - A new company is created with the name, identifiers, municipality and sector of the file and
 *   the sector chosen for the import, with no function turned on. Its referent gets a normal
 *   invitation as first administrator, by email, from a queue (`emailsPerMinute`): no account is
 *   created for anyone. For a network the membership starts «in attesa», confirmed by the company.
 * - A company already on the platform is never changed and its referent gets nothing: for a
 *   network its administrators find the invitation in «Adesioni»; for a CAA, a request of the
 *   delegation in their log. Only the company grants a delegation.
 * - Importing the same file again creates nothing twice: a company is found by its partita IVA,
 *   and each one is recorded once per network or CAA.
 */
export async function runMemberImport(
  prisma: PrismaClient,
  input: {
    networkId: string;
    actorUserId: string;
    module: ImportModule;
    file: { fileName: string; content: Buffer };
    emailsPerMinute: number;
    now?: Date;
  },
): Promise<MemberImportResult> {
  const now = input.now ?? new Date();
  const manager = await requireManager(prisma, input.networkId);
  const parsed = parse(await readRows(input.file));
  const rows = await check(prisma, manager, parsed, now);
  const cleanByLine = new Map(parsed.flatMap((p) => (p.clean ? [[p.line, p.clean]] : [])));
  const todo = rows.flatMap((r) => {
    const clean = cleanByLine.get(r.line);
    return r.status === 'INVITE' && clean ? [{ line: r.line, clean }] : [];
  });
  if (todo.length === 0) {
    throw new NetworkError('Nel file non ci sono aziende da invitare');
  }
  const record = await prisma.memberImport.create({
    data: {
      managerOrgId: manager.id,
      createdBy: input.actorUserId,
      fileName: input.file.fileName.slice(0, 200),
      module: input.module,
      rows: todo.length,
      created: 0,
    },
    select: { id: true },
  });
  // The emails leave one at a time after those already queued, at the given pace.
  const gapMs = Math.ceil(60_000 / Math.max(1, input.emailsPerMinute));
  const last = await prisma.outboxMessage.aggregate({
    where: { eventType: MEMBER_IMPORT_INVITATION, status: 'PENDING' },
    _max: { nextAttemptAt: true },
  });
  let slot = Math.max(now.getTime(), (last._max.nextAttemptAt?.getTime() ?? 0) + gapMs);

  const counts: Record<RowOutcome, number> = { created: 0, invited: 0, skipped: 0 };
  // Each row in a transaction of its own: what was done stays, and is recorded, even if a later
  // row fails; importing the file again goes on from there.
  try {
    await importRows();
  } finally {
    await withTransaction(prisma, async (tx) => {
      await tx.memberImport.update({
        where: { id: record.id },
        data: { rows: counts.created + counts.invited, created: counts.created },
      });
      await new AuditService(tx).logEvent({
        tenantId: manager.id,
        userId: input.actorUserId,
        eventType: 'MEMBER_IMPORT_RUN',
        payload: {
          fileName: input.file.fileName.slice(0, 200),
          rows: counts.created + counts.invited,
        },
      });
    });
  }
  return {
    importId: record.id,
    invited: counts.created + counts.invited,
    skipped: counts.skipped,
  };

  async function importRows() {
    for (const { line, clean } of todo) {
      const outcome = await withTransaction(prisma, async (tx): Promise<RowOutcome> => {
        // Two imports of the same partita IVA at once: the second one waits and finds the company.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`member-import:${clean.vatNumber}`}))`;
        const found = await tx.tenant.findMany({
          where: { vatNumber: clean.vatNumber },
          select: { id: true, status: true },
          take: 2,
        });
        if (found.length > 1 || found[0]?.id === manager.id) return 'skipped';
        const audit = new AuditService(tx);
        const match = found[0];
        let orgId = match?.id;
        const created = !match;
        if (match) {
          if (match.status !== 'ACTIVE') return 'skipped';
        } else {
          const taken = await tx.tenant.count({
            where: { name: { equals: clean.name, mode: 'insensitive' } },
          });
          if (taken > 0) return 'skipped';
          const org = await tx.tenant.create({
            data: {
              name: clean.name,
              type: 'COMPANY',
              module: input.module,
              vatNumber: clean.vatNumber,
              taxCode: clean.taxCode,
              municipality: clean.municipality,
              sector: clean.sector,
            },
            select: { id: true },
          });
          orgId = org.id;
          await audit.logEvent({
            tenantId: orgId,
            userId: null,
            eventType: 'ORGANIZATION_CREATED',
            payload: { organization: manager.name, by: manager.kind },
          });
          // The platform sees every company created on it, and by whom.
          await tx.platformAuditLog.create({
            data: {
              actorUserId: input.actorUserId,
              action: 'ORGANIZATION_CREATED',
              orgId,
              payload: {
                name: clean.name,
                type: 'COMPANY',
                module: input.module,
                via: 'import',
                organization: manager.name,
              },
            },
          });
        }
        if (manager.kind === 'network') {
          try {
            await inviteMemberInTx(tx, {
              networkId: manager.id,
              childOrgId: orgId,
              actorUserId: input.actorUserId,
            });
          } catch (err) {
            // Invited or joined since the preview: nothing to do for this company.
            if (err instanceof NetworkError && !created) return 'skipped';
            throw err;
          }
        } else if (!created) {
          await audit.logEvent({
            tenantId: orgId,
            userId: null,
            eventType: 'CAA_DELEGATION_REQUESTED',
            payload: { organization: manager.name, code: manager.id },
          });
        }
        const company = await tx.memberImportCompany.upsert({
          where: { managerOrgId_orgId: { managerOrgId: manager.id, orgId } },
          create: {
            importId: record.id,
            managerOrgId: manager.id,
            orgId,
            line,
            created,
            ...(created ? { email: clean.email, emailStatus: 'QUEUED' as const } : {}),
          },
          update: { importId: record.id, line, withdrawnAt: null },
          select: { id: true },
        });
        if (created) {
          await tx.outboxMessage.create({
            data: {
              tenantId: orgId,
              eventType: MEMBER_IMPORT_INVITATION,
              payload: { importCompanyId: company.id },
              nextAttemptAt: new Date(slot),
            },
          });
          slot += gapMs;
        }
        return created ? 'created' : 'invited';
      });
      counts[outcome]++;
    }
  }
}

/** Fase IMP-2: the lines added to the invitation of the referent of a created company. */
export function importInvitationNote(manager: { id: string; name: string; type: string }) {
  return manager.type === 'CAA'
    ? [
        `${manager.name} (CAA) ha registrato la tua azienda su SinfonIA e ti chiede la delega per seguirne le pratiche.`,
        `Dopo l'accesso puoi concederla nella pagina «Deleghe», con il codice del CAA: ${manager.id}`,
        'Senza la tua delega il CAA non vede i dati della tua azienda.',
      ]
    : [
        `${manager.name} ha registrato la tua azienda su SinfonIA e ti invita ad aderire.`,
        "Dopo l'accesso puoi confermare o rifiutare l'adesione nella pagina «Adesioni».",
        "L'adesione non dà alla rete l'accesso ai dati della tua azienda.",
      ];
}
