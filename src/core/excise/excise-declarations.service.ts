import { createHash, randomUUID } from 'node:crypto';

import { z } from 'zod';

import { tableFileName, type TableFormat } from '../../shared/table-file.js';
import { todayInRome } from '../compliance/compliance.dates.js';

import { exciseDeclarationRejected, exciseDeclarationSent } from './excise-deadlines.js';
import { ExciseError, isQuarter } from './excise-rates.js';
import {
  computeRefund,
  declarationsOf,
  quarterLabel,
  renderRefund,
  STATEMENT,
  XLSX_MIME,
  type Approval,
  type DeclarationSummary,
  type RefundCalc,
} from './excise-refund.service.js';
import { audit, requireExcise, type ExciseActor } from './excise-vehicles.service.js';
import { EDI_ONLY_FROM } from './excise-window.js';

import type { PrismaClient } from '@prisma/client';

/**
 * Fase ART-A4a (ART-32): from the calculation of the quarter to the declaration.
 *
 * - The km of each quadro are confirmed (or corrected) by a person; they must add up to the km of
 *   the quarter read on the meter.
 * - The declaration is approved only with no blocking anomaly and a published rate table, by an
 *   administrator of the company or through a delegation with APPROVE (checked by the route). The
 *   person chooses F24 or money and accepts the statement; with a table not verified they also
 *   declare they checked the rates.
 * - What is approved is a snapshot (rows, invoice lines, table, PDF with its SHA-256) that never
 *   changes (trigger). A change afterwards is a new version with its reason; the one before stays,
 *   superseded.
 * - Sending is done by hand: the date, the channel and the protocol are noted, then the outcome.
 */

export type KmQuadriInput = z.infer<typeof KmQuadriInput>;
export const KmQuadriInput = z
  .object({
    quarter: z.string().max(7),
    plate: z.string().min(1).max(20),
    km: z
      .array(
        z
          .object({
            quadro: z.string().max(6),
            km: z.number().int().min(0).max(10_000_000),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict();

/** Confirms or corrects the km of a vehicle in each quadro of a quarter. */
export async function saveKmQuadri(
  db: PrismaClient,
  actor: ExciseActor,
  input: KmQuadriInput,
): Promise<{ plate: string; quarter: string; km: Array<{ quadro: string; km: number }> }> {
  await requireExcise(db, actor.orgId);
  if (!isQuarter(input.quarter))
    throw new ExciseError('Trimestre come «2026-Q3»', 'EXCISE_INVALID');
  const calc = await computeRefund(db, actor, input.quarter);
  const plan = calc.kmPlan.find((k) => k.plate === input.plate.toUpperCase().replace(/\s+/g, ''));
  if (!plan) {
    throw new ExciseError(
      `Il mezzo ${input.plate} non ha rifornimenti nel ${quarterLabel(input.quarter)}`,
      'EXCISE_INVALID',
    );
  }
  if (plan.total === null) {
    throw new ExciseError(
      `Prima inserisci i ${plan.unit} del trimestre di ${plan.plate} nella scheda «Km del trimestre»`,
      'EXCISE_KM_MISSING',
      409,
    );
  }
  const expected = plan.quadri.map((q) => q.quadro).sort();
  const given = input.km.map((k) => k.quadro).sort();
  if (expected.join() !== given.join()) {
    throw new ExciseError(
      `Servono i ${plan.unit} di tutti e soli i quadri di ${plan.plate}: ${expected.join(', ')}`,
      'EXCISE_INVALID',
    );
  }
  const sum = input.km.reduce((s, k) => s + k.km, 0);
  if (sum !== plan.total) {
    throw new ExciseError(
      `I ${plan.unit} per quadro fanno ${sum}, ma quelli del trimestre di ${plan.plate} sono ${plan.total}`,
      'EXCISE_KM_SUM',
    );
  }
  const vehicle = await db.exciseVehicle.findFirst({
    where: { orgId: actor.orgId, plate: plan.plate },
    select: { id: true },
  });
  if (!vehicle) throw new ExciseError('Mezzo non trovato', 'EXCISE_NOT_FOUND', 404);
  const before = plan.quadri.map((q) => ({ quadro: q.quadro, km: q.km, source: plan.source }));
  await db.$transaction(async (tx) => {
    await tx.exciseKmQuadro.deleteMany({
      where: { orgId: actor.orgId, vehicleId: vehicle.id, quarter: input.quarter },
    });
    await tx.exciseKmQuadro.createMany({
      data: input.km.map((k) => ({
        orgId: actor.orgId,
        vehicleId: vehicle.id,
        quarter: input.quarter,
        quadro: k.quadro,
        km: k.km,
        enteredBy: actor.userId,
        actorOrgId: actor.actorOrgId ?? null,
      })),
    });
    await audit(tx, actor, 'excise.km_quadro.saved', {
      quarter: input.quarter,
      plate: plan.plate,
      before,
      after: input.km,
    });
  });
  return { plate: plan.plate, quarter: input.quarter, km: input.km };
}

export type ApproveInput = z.infer<typeof ApproveInput>;
export const ApproveInput = z
  .object({
    quarter: z.string().max(7),
    /** The fingerprint of the calculation the person looked at. */
    fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    mode: z.enum(['COMPENSATION', 'CASH']),
    statement: z.literal(true),
    ratesChecked: z.boolean().optional(),
    reason: z.string().max(500).nullable().optional(),
  })
  .strict();

export type ApprovalActor = ExciseActor & { grantId?: string };

/**
 * Approves the declaration of a quarter. The route checks who may approve; here: the calculation
 * is the one the person saw, nothing blocks it, and a second version has its reason.
 * `archive` stores the PDF in the archive of the company (null: not stored there).
 */
export async function approveDeclaration(
  db: PrismaClient,
  actor: ApprovalActor,
  input: ApproveInput,
  archive?: (file: { fileName: string; content: Buffer }) => Promise<string | null>,
): Promise<DeclarationSummary> {
  await requireExcise(db, actor.orgId);
  if (!isQuarter(input.quarter))
    throw new ExciseError('Trimestre come «2026-Q3»', 'EXCISE_INVALID');
  const calc = await computeRefund(db, actor, input.quarter);
  if (!calc.rateTable) {
    throw new ExciseError(
      `Nessuna tabella aliquote pubblicata per il ${quarterLabel(calc.quarter)}`,
      'EXCISE_NO_RATE_TABLE',
      409,
    );
  }
  if (calc.fingerprint !== input.fingerprint) {
    throw new ExciseError(
      'Il calcolo è cambiato da quando hai aperto la scheda: ricontrollalo prima di approvare',
      'EXCISE_CHANGED',
      409,
    );
  }
  if (calc.blocking > 0) {
    throw new ExciseError(
      `Restano ${calc.blocking} anomalie da risolvere prima della dichiarazione`,
      'EXCISE_BLOCKED',
      409,
    );
  }
  if (calc.rows.length === 0) {
    throw new ExciseError('Nessun rifornimento da dichiarare nel trimestre', 'EXCISE_BLOCKED', 409);
  }
  const ratesChecked = input.ratesChecked === true;
  if (!calc.rateTable.verified && !ratesChecked) {
    throw new ExciseError(
      'La tabella aliquote non è ancora verificata: conferma di averle controllate sull’informativa ADM',
      'EXCISE_RATES_NOT_CHECKED',
    );
  }
  const previous = await db.exciseDeclaration.findFirst({
    where: { orgId: actor.orgId, quarter: calc.quarter },
    orderBy: { version: 'desc' },
    select: { id: true, version: true, fingerprint: true, supersededAt: true },
  });
  const current = previous && previous.supersededAt === null ? previous : null;
  if (current && current.fingerprint === calc.fingerprint) {
    throw new ExciseError(
      `La versione ${current.version} approvata dice già questo: nulla da approvare`,
      'EXCISE_UNCHANGED',
      409,
    );
  }
  const reason = input.reason?.trim() || null;
  if (current && (!reason || reason.length < 3)) {
    throw new ExciseError(
      `Scrivi perché la versione ${current.version} approvata va sostituita`,
      'EXCISE_REASON_REQUIRED',
    );
  }
  const version = (previous?.version ?? 0) + 1;
  const approval: Approval = {
    version,
    approvedAt: new Date(),
    approvedBy: await approverLabel(db, actor),
    mode: input.mode,
    reason: version > 1 ? reason : null,
    ratesChecked,
  };
  const pdf = await renderRefund(calc, 'pdf', approval);
  const pdfSha256 = createHash('sha256').update(pdf.content).digest('hex');
  const id = randomUUID();
  const table = await db.exciseRateTable.findFirst({
    where: {
      quarter: calc.rateTable.quarter,
      version: calc.rateTable.version,
      state: 'PUBLISHED',
    },
    select: { id: true },
  });
  if (!table) {
    throw new ExciseError(
      'La tabella aliquote è cambiata: riapri la scheda',
      'EXCISE_CHANGED',
      409,
    );
  }
  const snapshot: RefundCalc & { statement: string } = { ...calc, statement: STATEMENT };
  try {
    await db.$transaction(async (tx) => {
      if (current) {
        await tx.exciseDeclaration.update({
          where: { id: current.id },
          data: { supersededAt: approval.approvedAt, supersededById: id },
        });
      }
      await tx.exciseDeclaration.create({
        data: {
          id,
          orgId: actor.orgId,
          quarter: calc.quarter,
          version,
          rateTableId: table.id,
          rateTableVersion: calc.rateTable!.version,
          rateTableVerified: calc.rateTable!.verified,
          ratesChecked,
          rounding: calc.rounding,
          mode: input.mode,
          totalLiters: calc.totals.liters,
          totalRefund: calc.totals.refund,
          fingerprint: calc.fingerprint,
          snapshot: snapshot,
          pdf: new Uint8Array(pdf.content),
          pdfSha256,
          reason: approval.reason,
          approvedBy: actor.userId,
          actorOrgId: actor.actorOrgId ?? null,
          grantId: actor.grantId ?? null,
          approvedAt: approval.approvedAt,
          rows: {
            create: calc.rows.map((r) => ({
              orgId: actor.orgId,
              quadro: r.quadro,
              plate: r.plate,
              possessionFrom: new Date(`${r.possessionFrom}T00:00:00Z`),
              possessionTo: new Date(`${r.possessionTo}T00:00:00Z`),
              special: r.special,
              liters: r.liters,
              km: r.km ?? 0,
              refundPer1000L: r.refundPer1000L,
              refund: r.refund,
              lineIds: r.lines.map((l) => l.lineId),
            })),
          },
        },
      });
      await audit(tx, actor, 'excise.declaration.approved', {
        declarationId: id,
        quarter: calc.quarter,
        version,
        mode: input.mode,
        rateTable: `${calc.rateTable!.quarter} v${calc.rateTable!.version}`,
        ratesVerified: calc.rateTable!.verified,
        ratesChecked,
        liters: calc.totals.liters,
        refund: calc.totals.refund,
        fingerprint: calc.fingerprint,
        pdfSha256,
        ...(approval.reason ? { reason: approval.reason } : {}),
        ...(current ? { supersedes: current.id } : {}),
        ...(actor.grantId ? { grantId: actor.grantId } : {}),
      });
    });
  } catch (err: unknown) {
    // Two approvals at the same time: the second finds the version (or the current one) taken.
    if ((err as { code?: string }).code === 'P2002') {
      throw new ExciseError(
        'Un’altra approvazione è appena stata registrata: riapri la scheda',
        'EXCISE_CHANGED',
        409,
      );
    }
    throw err;
  }
  if (archive) {
    const documentId = await archive({ fileName: pdf.fileName, content: pdf.content });
    if (documentId) {
      await db.exciseDeclaration.update({ where: { id }, data: { documentId } });
    }
  }
  const summary = (await declarationsOf(db, actor.orgId, calc.quarter)).find((d) => d.id === id);
  if (!summary) throw new ExciseError('Dichiarazione non trovata', 'EXCISE_NOT_FOUND', 404);
  return summary;
}

async function approverLabel(db: PrismaClient, actor: ExciseActor): Promise<string> {
  if (actor.actorOrgId) {
    const org = await db.tenant.findUnique({
      where: { id: actor.actorOrgId },
      select: { name: true },
    });
    return `${org?.name ?? 'associazione'} (con delega)`;
  }
  const user = await db.user.findUnique({ where: { id: actor.userId }, select: { email: true } });
  return user?.email ?? 'amministratore';
}

async function findDeclaration(db: PrismaClient, actor: ExciseActor, id: string) {
  await requireExcise(db, actor.orgId);
  const found = await db.exciseDeclaration.findFirst({
    where: { id, orgId: actor.orgId },
    select: {
      id: true,
      quarter: true,
      version: true,
      approvedAt: true,
      supersededAt: true,
      sentAt: true,
      outcome: true,
      mode: true,
    },
  });
  if (!found) throw new ExciseError('Dichiarazione non trovata', 'EXCISE_NOT_FOUND', 404);
  return found;
}

const summaryOf = async (db: PrismaClient, orgId: string, quarter: string, id: string) => {
  const s = (await declarationsOf(db, orgId, quarter)).find((d) => d.id === id);
  if (!s) throw new ExciseError('Dichiarazione non trovata', 'EXCISE_NOT_FOUND', 404);
  return s;
};

export type SentInput = z.infer<typeof SentInput>;
export const SentInput = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    channel: z.enum(['EDI', 'PEC', 'PAPER']),
    protocol: z.string().trim().max(80).nullable().optional(),
  })
  .strict();

/** Notes that the declaration in force was sent by hand: once. */
export async function markSent(
  db: PrismaClient,
  actor: ExciseActor,
  id: string,
  input: SentInput,
): Promise<DeclarationSummary> {
  const d = await findDeclaration(db, actor, id);
  if (d.supersededAt) {
    throw new ExciseError(
      `La versione ${d.version} è stata sostituita: si invia quella in vigore`,
      'EXCISE_SUPERSEDED',
      409,
    );
  }
  if (d.sentAt) throw new ExciseError('Già segnata come inviata', 'EXCISE_ALREADY_SENT', 409);
  const approvedDay = d.approvedAt.toISOString().slice(0, 10);
  if (input.date > todayInRome() || input.date < approvedDay) {
    throw new ExciseError(
      'La data di invio va dal giorno dell’approvazione a oggi',
      'EXCISE_INVALID',
    );
  }
  // ART-A5: the channel goes with the choice. The compensation in F24 never by PEC (it is for the
  // refund in money), and from 01/10/2026 only through the E.D.I. service.
  if (d.mode === 'COMPENSATION' && input.channel === 'PEC') {
    throw new ExciseError(
      'Con la compensazione in F24 la dichiarazione non si invia via PEC: la PEC vale solo per il rimborso in denaro',
      'EXCISE_INVALID',
    );
  }
  if (d.mode === 'COMPENSATION' && input.channel !== 'EDI' && input.date >= EDI_ONLY_FROM) {
    throw new ExciseError(
      'Dal 01/10/2026 la compensazione in F24 si chiede solo con il servizio telematico E.D.I.',
      'EXCISE_INVALID',
    );
  }
  await db.$transaction(async (tx) => {
    await tx.exciseDeclaration.update({
      where: { id },
      data: {
        sentAt: new Date(`${input.date}T00:00:00Z`),
        sentChannel: input.channel,
        sentProtocol: input.protocol?.trim() || null,
        sentBy: actor.userId,
      },
    });
    await audit(tx, actor, 'excise.declaration.sent', {
      declarationId: id,
      quarter: d.quarter,
      version: d.version,
      date: input.date,
      channel: input.channel,
      protocol: input.protocol?.trim() || null,
    });
    await exciseDeclarationSent(tx, {
      orgId: actor.orgId,
      userId: actor.userId,
      declarationId: id,
      quarter: d.quarter,
      mode: d.mode,
      sentOn: input.date,
    });
  });
  return summaryOf(db, actor.orgId, d.quarter, id);
}

export const OutcomeInput = z
  .object({
    outcome: z.string().trim().min(3).max(1000),
    /** ART-A5: ADM rejected it: the deadlines of its credit close. */
    rejected: z.boolean().optional(),
  })
  .strict();

/** Notes what ADM answered, after the sending: once. */
export async function recordOutcome(
  db: PrismaClient,
  actor: ExciseActor,
  id: string,
  input: z.infer<typeof OutcomeInput>,
): Promise<DeclarationSummary> {
  const d = await findDeclaration(db, actor, id);
  if (!d.sentAt) {
    throw new ExciseError('Prima segna la dichiarazione come inviata', 'EXCISE_NOT_SENT', 409);
  }
  if (d.outcome) throw new ExciseError('L’esito è già annotato', 'EXCISE_ALREADY_SENT', 409);
  await db.$transaction(async (tx) => {
    await tx.exciseDeclaration.update({
      where: { id },
      data: { outcome: input.outcome, outcomeAt: new Date(), outcomeBy: actor.userId },
    });
    await audit(tx, actor, 'excise.declaration.outcome', {
      declarationId: id,
      quarter: d.quarter,
      version: d.version,
      outcome: input.outcome,
      rejected: input.rejected === true,
    });
    if (input.rejected) {
      await exciseDeclarationRejected(tx, {
        orgId: actor.orgId,
        userId: actor.userId,
        declarationId: id,
      });
    }
  });
  return summaryOf(db, actor.orgId, d.quarter, id);
}

/** An approved declaration as it was approved, with the history of its quarter. */
export async function getDeclaration(
  db: PrismaClient,
  actor: ExciseActor,
  id: string,
): Promise<{ declaration: DeclarationSummary; calc: RefundCalc }> {
  const d = await findDeclaration(db, actor, id);
  const row = await db.exciseDeclaration.findUniqueOrThrow({
    where: { id },
    select: { snapshot: true },
  });
  return {
    declaration: await summaryOf(db, actor.orgId, d.quarter, id),
    calc: row.snapshot as unknown as RefundCalc,
  };
}

/** The PDF as approved (the same bytes), or the Excel of the snapshot; to the activity log. */
export async function exportDeclaration(
  db: PrismaClient,
  actor: ExciseActor,
  id: string,
  format: TableFormat | null,
): Promise<{ fileName: string; mimeType: string; content: Buffer; sha256: string }> {
  await findDeclaration(db, actor, id);
  if (!format) throw new ExciseError('Formato pdf o xlsx', 'EXCISE_INVALID');
  const row = await db.exciseDeclaration.findUniqueOrThrow({
    where: { id },
    select: {
      quarter: true,
      version: true,
      approvedAt: true,
      approvedBy: true,
      actorOrgId: true,
      mode: true,
      reason: true,
      ratesChecked: true,
      snapshot: true,
      pdf: true,
      pdfSha256: true,
    },
  });
  const calc = row.snapshot as unknown as RefundCalc;
  let file: { fileName: string; mimeType: string; content: Buffer };
  if (format === 'pdf') {
    const title = `Dichiarazione accise ${row.quarter} v${row.version} ${calc.orgName}`;
    file = {
      fileName: tableFileName(title, 'pdf'),
      mimeType: 'application/pdf',
      content: Buffer.from(row.pdf),
    };
  } else {
    const summary = await summaryOf(db, actor.orgId, row.quarter, id);
    file = await renderRefund(calc, 'xlsx', {
      version: row.version,
      approvedAt: row.approvedAt,
      approvedBy: summary.approvedBy,
      mode: row.mode,
      reason: row.reason,
      ratesChecked: row.ratesChecked,
    });
    file.mimeType = XLSX_MIME;
  }
  const sha256 = createHash('sha256').update(file.content).digest('hex');
  await audit(db, actor, 'excise.declaration.exported', {
    declarationId: id,
    quarter: row.quarter,
    version: row.version,
    format,
    sha256,
  });
  return { ...file, sha256 };
}
