import { z } from 'zod';

import { headerKey, rowsOf } from '../land/land-import.js';
import { LandError } from '../land/land.service.js';
import {
  CompanyIdentifiersError,
  normalizeTaxCode,
  normalizeVatNumber,
} from '../organization/company-identifiers.js';

import { requireManager, type ManagerKind } from './member-modules.service.js';
import { NetworkError } from './network.service.js';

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
