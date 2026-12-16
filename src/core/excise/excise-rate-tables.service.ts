import { z } from 'zod';

import {
  checkRateTable,
  compareQuadri,
  EXCISE_PRODUCT_CLASSES,
  ExciseError,
  isQuarter,
  PRODUCT_CLASS_LABELS,
  type ExciseRateRow,
  type ExciseRateTable,
} from './excise-rates.js';

import type { ExciseRateState, Prisma, PrismaClient } from '@prisma/client';

/**
 * Fase ART-A1-2a (ART-32): the tables of the excise refund rates in the platform console.
 *
 * - A table belongs to a quarter and has versions. A version is loaded from a file as a draft, sent
 *   to review only when it passes every check of src/core/excise/excise-rates.ts, and published by
 *   another person: never by its author. Once sent to review its content never changes (the
 *   database refuses it too); it can only go back to draft or be rejected, with a reason.
 * - Publishing a version replaces the published one of its quarter, which stays as «sostituita».
 * - «Verificata» says whether it was read on the official «informativa» of ADM: a table not
 *   verified can be published, and every calculation made with it says so.
 * - Every step is in the history of the version and in the platform audit log.
 */

type Db = PrismaClient;
type Tx = Prisma.TransactionClient;

export type ExciseActor = { userId: string };

export const RATE_STATE_LABELS: Record<ExciseRateState, string> = {
  DRAFT: 'Bozza',
  IN_REVIEW: 'In revisione',
  PUBLISHED: 'Pubblicata',
  SUPERSEDED: 'Sostituita',
  REJECTED: 'Respinta',
};

/** Where a version can go, and whether a reason is needed. */
const TRANSITIONS: Partial<
  Record<ExciseRateState, Array<{ to: ExciseRateState; reason: boolean }>>
> = {
  DRAFT: [{ to: 'IN_REVIEW', reason: false }],
  IN_REVIEW: [
    { to: 'PUBLISHED', reason: false },
    { to: 'DRAFT', reason: true },
    { to: 'REJECTED', reason: true },
  ],
};

/** Only someone other than the author takes these steps. */
const VALIDATOR_ONLY: ExciseRateState[] = ['PUBLISHED', 'REJECTED'];

const STATE_ACTIONS: Partial<Record<ExciseRateState, string>> = {
  IN_REVIEW: 'EXCISE_RATES_SUBMITTED',
  DRAFT: 'EXCISE_RATES_RETURNED',
  REJECTED: 'EXCISE_RATES_REJECTED',
  PUBLISHED: 'EXCISE_RATES_PUBLISHED',
};

// --- the file -------------------------------------------------------------------------------------

const Amount = z
  .string()
  .trim()
  .regex(/^\d+(\.\d{1,2})?$/, 'Importo con al massimo due decimali');
const Day = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data come AAAA-MM-GG');

const RowInput = z.object({
  productClass: z.enum(EXCISE_PRODUCT_CLASSES),
  quadro: z
    .string()
    .trim()
    .regex(/^A-\d{1,2}$/, 'Quadro come «A-1»'),
  from: Day,
  to: Day,
  normalRatePer1000L: Amount,
  refundPer1000L: Amount,
});

/**
 * A table as loaded from a file: the files of docs/ and tests/fixtures/excise/ are accepted as they
 * are (their notes and their version number are ignored: the version is given here).
 */
export const RateTableInput = z.object({
  quarter: z.string().trim().refine(isQuarter, 'Trimestre come «2026-Q3»'),
  reducedRatePer1000L: Amount,
  verified: z.boolean(),
  source: z.string().trim().min(3, 'Scrivi la fonte').max(500),
  sourceUrl: z.string().trim().url().max(500).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  rows: z.array(RowInput).min(1, 'La tabella non ha righe').max(200),
});
export type RateTableInput = z.infer<typeof RateTableInput>;

// --- views ----------------------------------------------------------------------------------------

export type RateTableSummaryView = {
  id: string;
  quarter: string;
  version: number;
  state: ExciseRateState;
  verified: boolean;
  source: string;
  createdBy: string | null;
  publishedBy: string | null;
  publishedAt: string | null;
  createdAt: string;
};

export type RateTableDetailView = RateTableSummaryView & {
  reducedRatePer1000L: string;
  sourceUrl: string | null;
  notes: string | null;
  rows: Array<ExciseRateRow & { productLabel: string }>;
  /** What the checks find wrong: empty when the version can go to review. */
  problems: string[];
  /** Whether the person asking wrote it: they cannot publish or reject it. */
  isAuthor: boolean;
  next: Array<{ to: ExciseRateState; reason: boolean }>;
  events: Array<{
    fromState: ExciseRateState | null;
    toState: ExciseRateState;
    reason: string | null;
    changedBy: string | null;
    at: string;
  }>;
};

type TableRow = Prisma.ExciseRateTableGetPayload<object>;

function rowsOf(t: Pick<TableRow, 'rows'>): ExciseRateRow[] {
  return Array.isArray(t.rows) ? (t.rows as unknown as ExciseRateRow[]) : [];
}

/** The version as the engine reads it. */
export function engineTable(t: TableRow): ExciseRateTable {
  return {
    quarter: t.quarter,
    version: t.version,
    reducedRatePer1000L: t.reducedRatePer1000L.toFixed(2),
    verified: t.verified,
    source: t.source,
    rows: rowsOf(t),
  };
}

async function emailsOf(db: Db | Tx, ids: Array<string | null>): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (wanted.length === 0) return new Map();
  const users = await db.user.findMany({
    where: { id: { in: wanted } },
    select: { id: true, email: true },
  });
  return new Map(users.map((u) => [u.id, u.email]));
}

function summary(t: TableRow, emails: Map<string, string>): RateTableSummaryView {
  return {
    id: t.id,
    quarter: t.quarter,
    version: t.version,
    state: t.state,
    verified: t.verified,
    source: t.source,
    createdBy: t.createdBy ? (emails.get(t.createdBy) ?? null) : null,
    publishedBy: t.publishedBy ? (emails.get(t.publishedBy) ?? null) : null,
    publishedAt: t.publishedAt?.toISOString() ?? null,
    createdAt: t.createdAt.toISOString(),
  };
}

// --- reading --------------------------------------------------------------------------------------

/** Every version, the most recent quarter first. */
export async function listRateTables(db: Db): Promise<RateTableSummaryView[]> {
  const tables = await db.exciseRateTable.findMany({
    orderBy: [{ quarter: 'desc' }, { version: 'desc' }],
  });
  const emails = await emailsOf(
    db,
    tables.flatMap((t) => [t.createdBy, t.publishedBy]),
  );
  return tables.map((t) => summary(t, emails));
}

export async function getRateTable(
  db: Db,
  actor: ExciseActor,
  id: string,
): Promise<RateTableDetailView> {
  const t = await db.exciseRateTable.findUnique({
    where: { id },
    include: { events: { orderBy: { createdAt: 'asc' } } },
  });
  if (!t) throw new ExciseError('Tabella aliquote non trovata', 'EXCISE_RATES_NOT_FOUND', 404);
  const emails = await emailsOf(db, [
    t.createdBy,
    t.publishedBy,
    ...t.events.map((e) => e.changedBy),
  ]);
  const isAuthor = t.createdBy !== null && t.createdBy === actor.userId;
  return {
    ...summary(t, emails),
    reducedRatePer1000L: t.reducedRatePer1000L.toFixed(2),
    sourceUrl: t.sourceUrl,
    notes: t.notes,
    rows: [...rowsOf(t)]
      .sort(
        (a, b) =>
          EXCISE_PRODUCT_CLASSES.indexOf(a.productClass) -
            EXCISE_PRODUCT_CLASSES.indexOf(b.productClass) ||
          a.from.localeCompare(b.from) ||
          compareQuadri(a.quadro, b.quadro),
      )
      .map((r) => ({ ...r, productLabel: PRODUCT_CLASS_LABELS[r.productClass] })),
    problems: checkRateTable(engineTable(t)),
    isAuthor,
    next: (TRANSITIONS[t.state] ?? []).filter((s) => !(VALIDATOR_ONLY.includes(s.to) && isAuthor)),
    events: t.events.map((e) => ({
      fromState: e.fromState,
      toState: e.toState,
      reason: e.reason,
      changedBy: e.changedBy ? (emails.get(e.changedBy) ?? null) : null,
      at: e.createdAt.toISOString(),
    })),
  };
}

/** The published version of a quarter, as the engine reads it; null when there is none. */
export async function publishedRateTable(db: Db, quarter: string): Promise<ExciseRateTable | null> {
  const t = await db.exciseRateTable.findFirst({ where: { quarter, state: 'PUBLISHED' } });
  return t ? engineTable(t) : null;
}

// --- writing --------------------------------------------------------------------------------------

async function logPlatform(
  tx: Tx,
  actor: ExciseActor,
  action: string,
  payload: Record<string, string | null>,
) {
  await tx.platformAuditLog.create({
    data: { actorUserId: actor.userId, action, orgId: null, payload },
  });
}

const label = (t: { quarter: string; version: number }) =>
  `Aliquote accise ${t.quarter} v${t.version}`;

/** Serializes the versions of one quarter (numbers, publishing). */
async function lockQuarter(tx: Tx, quarter: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`excise_rates:${quarter}`}))`;
}

/** A new draft from a file. The version number is the next of its quarter. */
export async function importRateTable(
  db: Db,
  actor: ExciseActor,
  raw: unknown,
): Promise<{ id: string; quarter: string; version: number; problems: string[] }> {
  const parsed = RateTableInput.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ExciseError(
      `File non valido${first?.path.length ? ` (${first.path.join('.')})` : ''}: ${first?.message ?? 'formato sconosciuto'}`,
      'EXCISE_RATES_INVALID',
    );
  }
  const input = parsed.data;
  return db.$transaction(async (tx) => {
    await lockQuarter(tx, input.quarter);
    const last = await tx.exciseRateTable.findFirst({
      where: { quarter: input.quarter },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const version = (last?.version ?? 0) + 1;
    const created = await tx.exciseRateTable.create({
      data: {
        quarter: input.quarter,
        version,
        reducedRatePer1000L: input.reducedRatePer1000L,
        verified: input.verified,
        source: input.source,
        sourceUrl: input.sourceUrl ?? null,
        notes: input.notes ?? null,
        rows: input.rows,
        createdBy: actor.userId,
      },
    });
    await tx.exciseRateTableEvent.create({
      data: { tableId: created.id, fromState: null, toState: 'DRAFT', changedBy: actor.userId },
    });
    await logPlatform(tx, actor, 'EXCISE_RATES_CREATED', { name: label(created), reason: null });
    return {
      id: created.id,
      quarter: created.quarter,
      version,
      problems: checkRateTable(engineTable(created)),
    };
  });
}

/** Only a draft is deleted; its history goes with it. */
export async function deleteRateDraft(
  db: Db,
  actor: ExciseActor,
  id: string,
): Promise<{ id: string }> {
  return db.$transaction(async (tx) => {
    const t = await tx.exciseRateTable.findUnique({ where: { id } });
    if (!t) throw new ExciseError('Tabella aliquote non trovata', 'EXCISE_RATES_NOT_FOUND', 404);
    if (t.state !== 'DRAFT') {
      throw new ExciseError(
        'Solo una bozza si può eliminare: questa versione è già stata inviata in revisione',
        'EXCISE_RATES_LOCKED',
        409,
      );
    }
    await tx.exciseRateTable.delete({ where: { id } });
    await logPlatform(tx, actor, 'EXCISE_RATES_DELETED', { name: label(t), reason: null });
    return { id };
  });
}

export const RateStateInput = z.object({
  to: z.enum(['IN_REVIEW', 'PUBLISHED', 'DRAFT', 'REJECTED']),
  reason: z.string().trim().max(1000).nullable().optional(),
});
export type RateStateInput = z.infer<typeof RateStateInput>;

export async function changeRateTableState(
  db: Db,
  actor: ExciseActor,
  id: string,
  input: RateStateInput,
): Promise<{ id: string; state: ExciseRateState }> {
  const reason = input.reason?.trim() || null;
  const first = await db.exciseRateTable.findUnique({ where: { id }, select: { quarter: true } });
  if (!first) throw new ExciseError('Tabella aliquote non trovata', 'EXCISE_RATES_NOT_FOUND', 404);
  return db.$transaction(async (tx) => {
    await lockQuarter(tx, first.quarter);
    const t = await tx.exciseRateTable.findUnique({ where: { id } });
    if (!t) throw new ExciseError('Tabella aliquote non trovata', 'EXCISE_RATES_NOT_FOUND', 404);
    const step = (TRANSITIONS[t.state] ?? []).find((s) => s.to === input.to);
    if (!step) {
      throw new ExciseError(
        `Da «${RATE_STATE_LABELS[t.state]}» non si passa a «${RATE_STATE_LABELS[input.to]}»`,
        'EXCISE_RATES_TRANSITION',
        409,
      );
    }
    if (step.reason && !reason) {
      throw new ExciseError('Scrivi il motivo', 'EXCISE_RATES_REASON');
    }
    if (VALIDATOR_ONLY.includes(input.to) && t.createdBy === actor.userId) {
      throw new ExciseError(
        'Chi ha caricato la tabella non può pubblicarla né respingerla: serve un’altra persona',
        'EXCISE_RATES_SAME_PERSON',
        409,
      );
    }
    if (input.to === 'IN_REVIEW' || input.to === 'PUBLISHED') {
      const problems = checkRateTable(engineTable(t));
      if (problems.length > 0) {
        throw new ExciseError(
          `La tabella non supera i controlli: ${problems.join(' ')}`,
          'EXCISE_RATES_INCOHERENT',
          409,
        );
      }
    }
    if (input.to === 'PUBLISHED') {
      const current = await tx.exciseRateTable.findFirst({
        where: { quarter: t.quarter, state: 'PUBLISHED' },
      });
      if (current) {
        await tx.exciseRateTable.update({
          where: { id: current.id },
          data: { state: 'SUPERSEDED' },
        });
        await tx.exciseRateTableEvent.create({
          data: {
            tableId: current.id,
            fromState: 'PUBLISHED',
            toState: 'SUPERSEDED',
            reason: `Sostituita dalla versione ${t.version}`,
            changedBy: actor.userId,
          },
        });
      }
    }
    await tx.exciseRateTable.update({
      where: { id: t.id },
      data: {
        state: input.to,
        ...(input.to === 'PUBLISHED' ? { publishedBy: actor.userId, publishedAt: new Date() } : {}),
      },
    });
    await tx.exciseRateTableEvent.create({
      data: {
        tableId: t.id,
        fromState: t.state,
        toState: input.to,
        reason,
        changedBy: actor.userId,
      },
    });
    await logPlatform(tx, actor, STATE_ACTIONS[input.to] ?? 'EXCISE_RATES_STATE_CHANGED', {
      name: label(t),
      reason,
    });
    return { id: t.id, state: input.to };
  });
}
