import { createHash } from 'node:crypto';

import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { sectionsPdf, tableFileName, type PdfSection } from '../../shared/table-file.js';
import { todayInRome } from '../compliance/compliance.dates.js';
import { italianDateTime } from '../documents/dossier-documents.js';
import { csvText } from '../sector/sector-records.export.js';

import {
  listNonConformities,
  listReadings,
  rangeOf,
  type NcView,
  type ReadingView,
} from './food-readings.service.js';
import { NC_STATE_LABELS, PRODUCT_DECISION_LABELS } from './food-safety.catalog.js';
import { FoodSafetyError, requireFoodSafety, type FoodSafetyActor } from './food-safety.service.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { PrismaClient } from '@prisma/client';

/**
 * Fase 7C-2 (AGR-07): the registers that leave SinfonIA, as CSV or PDF.
 * - The register of the readings of a plant in a period (at most a year): every reading with the
 *   limits in force when it was measured, the voided ones with their reason.
 * - The register of the non-conformities of a plant (or all) in a year, with their steps.
 * The PDF says on its first page that it is kept with SinfonIA and that conformity is not
 * verified, with the responsible of the plan in force. Every file is recorded with its SHA-256:
 * «Verifica un file» says whether a file is one of them, unchanged.
 */

export const FOOD_READINGS_FEATURE = 'FOOD_READINGS';
export const FOOD_NC_FEATURE = 'FOOD_NC';
/** Fase 7C-3b-2: the dossier for an audit (food-safety-dossier.service.ts), its PDF and ZIP. */
const FOOD_DOSSIER = 'FOOD_DOSSIER';
const FOOD_PACKAGE = 'FOOD_PACKAGE';
const FOOD_FEATURES = [FOOD_READINGS_FEATURE, FOOD_NC_FEATURE, FOOD_DOSSIER, FOOD_PACKAGE];
const KIND_OF: Record<string, FoodExportRow['kind']> = {
  [FOOD_READINGS_FEATURE]: 'readings',
  [FOOD_NC_FEATURE]: 'nc',
  [FOOD_DOSSIER]: 'dossier',
  [FOOD_PACKAGE]: 'package',
};

export type FoodFileFormat = 'csv' | 'pdf';
export type FoodFile = { fileName: string; mimeType: string; content: Buffer; sha256: string };

const DISCLAIMER = 'Registro tenuto con SinfonIA — conformità non verificata.';
const it = (d: string) => d.split('-').reverse().join('/');
/** «6,8»: the decimal comma, as people write it. */
const num = (v: string) => v.replace('.', ',');
const limits = (r: { minValue: string | null; maxValue: string | null; unit: string | null }) => {
  const u = r.unit ? ` ${r.unit}` : '';
  if (r.minValue !== null && r.maxValue !== null)
    return `${num(r.minValue)}–${num(r.maxValue)}${u}`;
  if (r.maxValue !== null) return `≤ ${num(r.maxValue)}${u}`;
  if (r.minValue !== null) return `≥ ${num(r.minValue)}${u}`;
  return '';
};
const pointName = (p: { code: string | null; name: string }) =>
  `${p.code ? `${p.code} · ` : ''}${p.name}`;

function requireAll(actor: FoodSafetyActor): void {
  if (!actor.seesAll) {
    throw new FoodSafetyError(
      'I registri si esportano da chi vede tutto l’HACCP dell’azienda',
      403,
      'FOOD_SAFETY_FORBIDDEN',
    );
  }
}

async function companyName(db: PrismaLike, orgId: string): Promise<string> {
  const t = await db.tenant.findUnique({ where: { id: orgId }, select: { name: true } });
  return t?.name ?? '';
}

async function establishmentOf(db: PrismaLike, actor: FoodSafetyActor, id: string) {
  const est = await db.foodEstablishment.findFirst({
    where: { id, orgId: actor.orgId },
    include: { plans: { where: { state: 'APPROVED' }, take: 1 } },
  });
  if (!est) throw new FoodSafetyError('Stabilimento non trovato', 404, 'FOOD_SAFETY_NOT_FOUND');
  return est;
}

/** The lines on the first page of a PDF: company, plant, responsible of the plan in force. */
function coverOf(
  company: string,
  est: Awaited<ReturnType<typeof establishmentOf>> | null,
  period: string,
  createdAt: string,
): string[] {
  const plan = est?.plans[0];
  return [
    DISCLAIMER,
    `Azienda: ${company}`,
    ...(est
      ? [
          `Stabilimento: ${est.name}${
            est.registrationNumber ? ` – registrazione ${est.registrationNumber}` : ''
          }${est.approvalNumber ? ` – riconoscimento ${est.approvalNumber}` : ''}`,
          plan
            ? `Piano di autocontrollo in vigore: versione ${plan.version}, responsabile ${
                plan.responsibleName ?? '—'
              }${plan.responsibleRole ? ` (${plan.responsibleRole})` : ''}${
                plan.approvedOn
                  ? `, approvato il ${it(plan.approvedOn.toISOString().slice(0, 10))}`
                  : ''
              }`
            : 'Piano di autocontrollo in vigore: nessun piano approvato registrato.',
        ]
      : ['Stabilimenti: tutti']),
    period,
    `Creato il ${createdAt}`,
    'I limiti sono quelli scritti dal responsabile nel piano, nella versione del punto valida al momento della misura. Le righe annullate restano con il motivo.',
    'L’impronta SHA-256 di questo file resta registrata in SinfonIA: «Verifica un file» nella pagina HACCP dice se un file è questo, senza modifiche.',
  ];
}

async function record(
  db: PrismaClient,
  actor: FoodSafetyActor,
  row: { feature: string; format: string; fileName: string; sha256: string; rows: number },
  filters: Record<string, unknown>,
  eventType: string,
) {
  const by = actor.actorOrgId ? { actorOrgId: actor.actorOrgId } : {};
  await withTransaction(db, async (tx) => {
    await tx.registerExport.create({
      data: { orgId: actor.orgId, ...row, filters: { ...filters, ...by }, createdBy: actor.userId },
    });
    await new AuditService(tx).logEvent({
      tenantId: actor.orgId,
      userId: actor.userId,
      eventType,
      payload: { ...filters, ...by, fileName: row.fileName, sha256: row.sha256, rows: row.rows },
    });
  });
}

async function asFile(
  title: string,
  rows: string[][],
  format: FoodFileFormat,
  pdf: () => Promise<Buffer>,
): Promise<Omit<FoodFile, 'sha256'>> {
  if (format === 'csv') {
    return {
      fileName: tableFileName(title, 'pdf').replace(/\.pdf$/, '.csv'),
      mimeType: 'text/csv; charset=utf-8',
      content: Buffer.from(csvText(rows), 'utf8'),
    };
  }
  return {
    fileName: tableFileName(title, 'pdf'),
    mimeType: 'application/pdf',
    content: await pdf(),
  };
}

// --- the register of the readings ----------------------------------------------------------------

const READING_HEADER = [
  'Data e ora',
  'Punto',
  'Lotto',
  'Valore',
  'Limiti (dal piano)',
  'Esito',
  'Registrata in ritardo',
  'Registrata da',
  'Note',
  'Non conformità',
  'Annullata il',
  'Motivo dell’annullamento',
];

function readingRow(r: ReadingView, withPoint: boolean): string[] {
  const row = [
    italianDateTime(r.measuredAt),
    pointName(r.point),
    r.lot?.code ?? '',
    r.value !== null ? `${num(r.value)}${r.unit ? ` ${r.unit}` : ''}` : '',
    limits(r),
    r.conform ? 'conforme' : 'NON conforme',
    r.late ? `sì (il ${italianDateTime(r.createdAt)})` : 'no',
    r.viaDelegation ? 'con una delega' : (r.by ?? ''),
    r.notes ?? '',
    r.nonConformity ? `${r.nonConformity.number}/${r.nonConformity.year}` : '',
    r.voided ? italianDateTime(r.voided.at) : '',
    r.voided?.reason ?? '',
  ];
  return withPoint ? row : row.filter((_, i) => i !== 1);
}

/** The register of the readings of a plant in a period, as a file recorded among the exports. */
export async function exportReadings(
  db: PrismaClient,
  actor: FoodSafetyActor,
  input: { establishmentId: string; from?: string; to?: string; format: FoodFileFormat },
  now = new Date(),
): Promise<FoodFile> {
  await requireFoodSafety(db, actor.orgId);
  requireAll(actor);
  const range = rangeOf(input, now);
  if (range.to > todayInRome(now))
    throw new FoodSafetyError('Il periodo non può finire nel futuro');
  const est = await establishmentOf(db, actor, input.establishmentId);
  const readings = (
    await listReadings(db, actor, { establishmentId: est.id, from: range.from, to: range.to }, now)
  ).sort((a, b) => a.measuredAt.getTime() - b.measuredAt.getTime());
  const company = await companyName(db, actor.orgId);
  const period = `Periodo: dal ${it(range.from)} al ${it(range.to)}`;
  const title = `Registro delle rilevazioni HACCP ${est.name} dal ${it(range.from)} al ${it(range.to)}`;
  const createdAt = italianDateTime(now);
  const file = await asFile(
    title,
    [READING_HEADER, ...readings.map((r) => readingRow(r, true))],
    input.format,
    async () => {
      // One section per point, in the order of the points.
      const byPoint = new Map<string, { name: string; rows: ReadingView[] }>();
      for (const r of readings) {
        const entry = byPoint.get(r.point.id) ?? { name: pointName(r.point), rows: [] };
        entry.rows.push(r);
        byPoint.set(r.point.id, entry);
      }
      const header = READING_HEADER.filter((_, i) => i !== 1);
      const sections: PdfSection[] = [...byPoint.values()]
        .sort((a, b) => a.name.localeCompare(b.name, 'it'))
        .map((p) => ({
          heading: p.name,
          rows: [header, ...p.rows.map((r) => readingRow(r, false))],
        }));
      if (sections.length === 0) {
        sections.push({ heading: 'Rilevazioni', rows: [header] });
      }
      return sectionsPdf({
        title,
        cover: coverOf(company, est, period, createdAt),
        footer: `${title} – creato il ${createdAt} – ${DISCLAIMER}`,
        sections,
      });
    },
  );
  const sha256 = createHash('sha256').update(file.content).digest('hex');
  await record(
    db,
    actor,
    {
      feature: FOOD_READINGS_FEATURE,
      format: input.format,
      fileName: file.fileName,
      sha256,
      rows: readings.length,
    },
    { establishmentId: est.id, from: range.from, to: range.to },
    'FOOD_READINGS_EXPORTED',
  );
  return { ...file, sha256 };
}

// --- the register of the non-conformities --------------------------------------------------------

const NC_HEADER = [
  'N.',
  'Aperta il',
  'Punto',
  'Descrizione',
  'Stato',
  'Azione fatta',
  'Prodotto',
  'Chiusa il',
  'Passaggi',
];

function ncRow(nc: NcView): string[] {
  return [
    `${nc.number}/${nc.year}`,
    // Opened from a reading: when it was measured, then when it was recorded.
    nc.reading
      ? `${italianDateTime(nc.reading.measuredAt)} (misura; registrata il ${italianDateTime(nc.openedAt)})`
      : italianDateTime(nc.openedAt),
    nc.point ? pointName(nc.point) : '',
    nc.description,
    NC_STATE_LABELS[nc.state],
    nc.actionTaken ?? '',
    nc.productDecision
      ? `${PRODUCT_DECISION_LABELS[nc.productDecision]}${nc.productNotes ? `: ${nc.productNotes}` : ''}`
      : '',
    nc.closedAt ? italianDateTime(nc.closedAt) : '',
    nc.events
      .map(
        (e) =>
          `${italianDateTime(e.createdAt)} ${NC_STATE_LABELS[e.state]}${e.note ? `: ${e.note}` : ''}${
            e.viaDelegation ? ' (con una delega)' : e.by ? ` (${e.by})` : ''
          }`,
      )
      .join(' | '),
  ];
}

/** The register of the non-conformities of a year, of a plant or of all. */
export async function exportNonConformities(
  db: PrismaClient,
  actor: FoodSafetyActor,
  input: { year: number; establishmentId?: string; format: FoodFileFormat },
  now = new Date(),
): Promise<FoodFile> {
  await requireFoodSafety(db, actor.orgId);
  requireAll(actor);
  const current = Number(todayInRome(now).slice(0, 4));
  if (!Number.isInteger(input.year) || input.year < 2000 || input.year > current) {
    throw new FoodSafetyError(`Anno non valido: scegli un anno fino al ${current}`);
  }
  const est = input.establishmentId
    ? await establishmentOf(db, actor, input.establishmentId)
    : null;
  const ncs = (
    await listNonConformities(db, actor, {
      year: input.year,
      ...(est ? { establishmentId: est.id } : {}),
    })
  ).sort((a, b) => a.number - b.number);
  const company = await companyName(db, actor.orgId);
  const title = `Registro delle non conformità HACCP ${input.year} ${est?.name ?? 'tutti gli stabilimenti'}`;
  const createdAt = italianDateTime(now);
  const rows = [NC_HEADER, ...ncs.map(ncRow)];
  const file = await asFile(title, rows, input.format, () =>
    sectionsPdf({
      title,
      cover: coverOf(company, est, `Anno: ${input.year}`, createdAt),
      footer: `${title} – creato il ${createdAt} – ${DISCLAIMER}`,
      sections: [{ heading: 'Non conformità', rows }],
    }),
  );
  const sha256 = createHash('sha256').update(file.content).digest('hex');
  await record(
    db,
    actor,
    {
      feature: FOOD_NC_FEATURE,
      format: input.format,
      fileName: file.fileName,
      sha256,
      rows: ncs.length,
    },
    { year: input.year, establishmentId: est?.id ?? null },
    'FOOD_NC_EXPORTED',
  );
  return { ...file, sha256 };
}

// --- the exports and their check ------------------------------------------------------------------

export type FoodExportRow = {
  id: string;
  kind: 'readings' | 'nc' | 'dossier' | 'package';
  fileName: string;
  format: string;
  sha256: string;
  createdAt: string;
  by: string | null;
};

/** The files created about HACCP, newest first; who made them only for the company itself. */
export async function listFoodExports(
  db: PrismaLike,
  actor: FoodSafetyActor,
): Promise<FoodExportRow[]> {
  await requireFoodSafety(db, actor.orgId);
  requireAll(actor);
  const rows = await db.registerExport.findMany({
    where: { orgId: actor.orgId, feature: { in: FOOD_FEATURES } },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  const ids = [...new Set(rows.map((r) => r.createdBy).filter((x): x is string => !!x))];
  const users =
    !actor.actorOrgId && ids.length > 0
      ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } })
      : [];
  const who = new Map(users.map((u) => [u.id, u.email]));
  return rows.map((r) => {
    const filters = (r.filters ?? {}) as { actorOrgId?: unknown };
    return {
      id: r.id,
      kind: KIND_OF[r.feature] ?? 'readings',
      fileName: r.fileName,
      format: r.format,
      sha256: r.sha256,
      createdAt: r.createdAt.toISOString(),
      by: filters.actorOrgId
        ? 'con una delega'
        : r.createdBy
          ? (who.get(r.createdBy) ?? null)
          : null,
    };
  });
}

/** Whether a file is one of those created about HACCP: the same SHA-256. */
export async function verifyFoodFile(
  db: PrismaLike,
  actor: FoodSafetyActor,
  content: Buffer,
): Promise<{ sha256: string; match: { fileName: string; createdAt: string } | null }> {
  await requireFoodSafety(db, actor.orgId);
  const sha256 = createHash('sha256').update(content).digest('hex');
  const found = await db.registerExport.findFirst({
    where: { orgId: actor.orgId, feature: { in: FOOD_FEATURES }, sha256 },
    orderBy: { createdAt: 'asc' },
  });
  return {
    sha256,
    match: found ? { fileName: found.fileName, createdAt: found.createdAt.toISOString() } : null,
  };
}
