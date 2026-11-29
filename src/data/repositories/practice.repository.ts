import { Prisma } from '@prisma/client';

import { DatabaseError, NotFoundError } from '../errors/errors.js';
import { requireTenantId } from '../guard/tenant.js';

import type { PracticeDTO } from '../types/domain.js';
import type { PrismaLike } from '../types/prisma.js';
import type { PracticePriority, PracticeStatus } from '@prisma/client';

/**
 * AGX-03: the practices of a person, those they created and those opened for them (holder). Every
 * "own" filter on practices goes through these two, so the holder reaches what the creator does.
 */
export function personPracticesWhere(userId: string): Prisma.PracticeWhereInput {
  return { OR: [{ userId }, { holderUserId: userId }] };
}

export function personPracticesSql(userId: string): Prisma.Sql {
  return Prisma.sql`("user_id" = ${userId}::uuid OR "holder_user_id" = ${userId}::uuid)`;
}

/** B2 `assigned` scope: the person's practices and those they follow. */
function reachableWhere(userId: string): Prisma.PracticeWhereInput {
  return { OR: [{ userId }, { holderUserId: userId }, { assignedTo: userId }] };
}

/**
 * Fase 2B: «in attesa dell'azienda» — a practice not closed with an open document request, or
 * sent with the integration asked for (sub-state). Computed, never stored: it ends by itself when
 * the documents arrive.
 */
export const WAITING_SQL = Prisma.sql`("status" NOT IN ('COMPLETED', 'FAILED', 'CANCELLED') AND (
  EXISTS (SELECT 1 FROM "document_request" r
          WHERE r."tenant_id" = "practice"."tenant_id" AND r."practice_id" = "practice"."id"
            AND r."status" = 'OPEN')
  OR ("status" = 'SUBMITTED' AND "payload"->>'subState' = 'integration_requested')))`;

export type PracticeListFilter = {
  /** The practices of this person: created by them or opened for them (AGX-03). */
  userId?: string;
  /** B2: practices of this person or assigned to them. */
  reachableBy?: string;
  /** A4: practices followed by this person, or `none` for those followed by nobody. */
  assignedTo?: string;
  status?: PracticeStatus;
  /** Fase 2B: only this priority. */
  priority?: PracticePriority;
  /** Fase 2B: only the practices waiting for the company. */
  waiting?: boolean;
  search?: string;
  page?: number;
  limit?: number;
  /** Fase 2B: `priority` sorts the most urgent first, then the latest updated. */
  sortBy?: 'createdAt' | 'updatedAt' | 'priority';
  sortOrder?: 'asc' | 'desc';
};

/** One row of a CSV export: no payload (it can hold OCR results). */
export type ExportRow = {
  id: string;
  name: string | null;
  createdAt: Date;
  status: PracticeStatus;
  priority: PracticePriority;
};

export type PaginatedResult<T> = {
  items: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
};

type PracticeRow = {
  id: string;
  tenantId: string;
  userId: string;
  status: PracticeStatus;
  version: number;
  payload: unknown;
  createdAt: Date;
  updatedAt: Date;
  assignedTo?: string | null;
  holderUserId?: string | null;
  priority?: PracticePriority;
  cancelledAt?: Date | null;
  cancelReason?: string | null;
  waiting?: boolean;
};

function toPracticeDTO(row: PracticeRow): PracticeDTO {
  return {
    id: row.id,
    tenantId: row.tenantId,
    userId: row.userId,
    status: row.status,
    version: row.version,
    payload: row.payload,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    assignedTo: row.assignedTo ?? null,
    holderUserId: row.holderUserId ?? null,
    priority: row.priority ?? 'NORMAL',
    cancelledAt: row.cancelledAt ?? null,
    cancelReason: row.cancelReason ?? null,
    ...(row.waiting === undefined ? {} : { waiting: row.waiting }),
  };
}

export class PracticeRepository {
  constructor(private readonly prisma: PrismaLike) {}

  async createPractice(
    tenantId: string,
    data: {
      userId: string;
      status?: PracticeStatus;
      payload: unknown;
      /** AGX-03: checked by the caller (an active member of the organization). */
      holderUserId?: string | null;
    },
  ): Promise<PracticeDTO> {
    requireTenantId(tenantId);
    try {
      const owner = await this.prisma.membership.findFirst({
        where: { orgId: tenantId, userId: data.userId, status: 'ACTIVE' },
        select: { id: true },
      });
      if (!owner) {
        throw new NotFoundError('User not found in tenant');
      }

      const row = await this.prisma.practice.create({
        data: {
          tenantId,
          userId: data.userId,
          holderUserId: data.holderUserId ?? null,
          status: data.status ?? 'CREATED',
          payload: data.payload as never,
        },
      });
      return toPracticeDTO(row);
    } catch (err: unknown) {
      if (err instanceof NotFoundError) throw err;
      throw new DatabaseError('Failed to create practice', err);
    }
  }

  async getPracticeById(tenantId: string, id: string): Promise<PracticeDTO> {
    requireTenantId(tenantId);
    try {
      const row = await this.prisma.practice.findFirst({
        where: { tenantId, id },
      });
      if (!row) throw new NotFoundError('Practice not found');
      return toPracticeDTO(row);
    } catch (err: unknown) {
      if (err instanceof NotFoundError) throw err;
      throw new DatabaseError('Failed to get practice', err);
    }
  }

  async listPractices(
    tenantId: string,
    filter?: {
      userId?: string;
      reachableBy?: string;
      assignedTo?: string;
      status?: PracticeStatus;
      search?: string;
      limit?: number;
    },
  ): Promise<PracticeDTO[]> {
    requireTenantId(tenantId);
    try {
      const search = filter?.search?.trim();
      const isUuid =
        Boolean(search) &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(search!);

      const where: Prisma.PracticeWhereInput = {
        tenantId,
        // AND keeps these ORs apart from the search OR below.
        AND: [
          ...(filter?.userId ? [personPracticesWhere(filter.userId)] : []),
          ...(filter?.reachableBy ? [reachableWhere(filter.reachableBy)] : []),
        ],
        ...(filter?.assignedTo
          ? { assignedTo: filter.assignedTo === 'none' ? null : filter.assignedTo }
          : {}),
        ...(filter?.status ? { status: filter.status } : {}),
        ...(search
          ? isUuid
            ? {
                OR: [
                  { id: search },
                  {
                    payload: {
                      path: ['name'],
                      string_contains: search,
                      mode: 'insensitive',
                    },
                  },
                ],
              }
            : {
                payload: {
                  path: ['name'],
                  string_contains: search,
                  mode: 'insensitive',
                },
              }
          : {}),
      };

      const rows = await this.prisma.practice.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        ...(filter?.limit ? { take: filter.limit } : {}),
      });
      return rows.map(toPracticeDTO);
    } catch (err: unknown) {
      throw new DatabaseError('Failed to list practices', err);
    }
  }

  /**
   * One batch of practices for an export, most recent first, after the given cursor. Only id,
   * name and creation date are read: payloads (which can hold OCR results) stay in the database.
   */
  async findExportBatch(
    tenantId: string,
    options: {
      userId?: string;
      from?: Date;
      to?: Date;
      after?: { createdAt: Date; id: string };
      take: number;
    },
  ): Promise<ExportRow[]> {
    requireTenantId(tenantId);
    const conditions: Prisma.Sql[] = [Prisma.sql`"tenant_id" = ${tenantId}::uuid`];
    if (options.userId) conditions.push(personPracticesSql(options.userId));
    if (options.from) conditions.push(Prisma.sql`"created_at" >= ${options.from}`);
    if (options.to) conditions.push(Prisma.sql`"created_at" < ${options.to}`);
    if (options.after) {
      conditions.push(
        Prisma.sql`("created_at", "id") < (${options.after.createdAt}, ${options.after.id}::uuid)`,
      );
    }
    try {
      return await this.prisma.$queryRaw<ExportRow[]>`
        SELECT "id", "payload"->>'name' AS "name", "created_at" AS "createdAt", "status",
               "priority"
        FROM "practice"
        WHERE ${Prisma.join(conditions, ' AND ')}
        ORDER BY "created_at" DESC, "id" DESC
        LIMIT ${options.take}`;
    } catch (err: unknown) {
      throw new DatabaseError('Failed to read practices for export', err);
    }
  }

  async findPracticesPaginated(
    tenantId: string,
    filter?: PracticeListFilter,
  ): Promise<PaginatedResult<PracticeDTO>> {
    requireTenantId(tenantId);
    try {
      const page = Math.max(1, filter?.page ?? 1);
      const limit = Math.min(100, Math.max(1, filter?.limit ?? 20));
      const skip = (page - 1) * limit;
      const sortField = filter?.sortBy ?? 'createdAt';
      const sortOrder = filter?.sortOrder ?? 'desc';
      const search = filter?.search?.trim();
      const isUuid =
        Boolean(search) &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(search!);

      // Rows and total in one query (one connection instead of two in parallel): under concurrent
      // load the second connection made requests wait for the pool.
      const conditions: Prisma.Sql[] = [Prisma.sql`"tenant_id" = ${tenantId}::uuid`];
      if (filter?.userId) conditions.push(personPracticesSql(filter.userId));
      if (filter?.reachableBy) {
        conditions.push(
          Prisma.sql`(${personPracticesSql(filter.reachableBy)} OR "assigned_to" = ${filter.reachableBy}::uuid)`,
        );
      }
      if (filter?.assignedTo === 'none') conditions.push(Prisma.sql`"assigned_to" IS NULL`);
      else if (filter?.assignedTo) {
        conditions.push(Prisma.sql`"assigned_to" = ${filter.assignedTo}::uuid`);
      }
      if (filter?.status) {
        conditions.push(Prisma.sql`"status" = ${filter.status}::"PracticeStatus"`);
      }
      if (filter?.priority) {
        conditions.push(Prisma.sql`"priority" = ${filter.priority}::"PracticePriority"`);
      }
      if (filter?.waiting) conditions.push(WAITING_SQL);
      if (search) {
        const byName = Prisma.sql`("payload"->>'name') ILIKE ${`%${search}%`}`;
        conditions.push(isUuid ? Prisma.sql`("id" = ${search}::uuid OR ${byName})` : byName);
      }
      const orderDirection = Prisma.raw(sortOrder === 'asc' ? 'ASC' : 'DESC');
      // Fase 2B: the enum sorts LOW < NORMAL < HIGH < URGENT; the latest updated break the ties.
      const order =
        sortField === 'priority'
          ? Prisma.sql`"priority" ${orderDirection}, "updated_at" DESC`
          : Prisma.sql`${Prisma.raw(sortField === 'updatedAt' ? '"updated_at"' : '"created_at"')} ${orderDirection}`;
      const rows = await this.prisma.$queryRaw<Array<PracticeRow & { total: bigint }>>`
        SELECT "id", "tenant_id" AS "tenantId", "user_id" AS "userId", "status", "version",
               "payload", "created_at" AS "createdAt", "updated_at" AS "updatedAt",
               "assigned_to" AS "assignedTo", "holder_user_id" AS "holderUserId",
               "priority", "cancelled_at" AS "cancelledAt", "cancel_reason" AS "cancelReason",
               ${WAITING_SQL} AS "waiting",
               count(*) OVER () AS "total"
        FROM "practice"
        WHERE ${Prisma.join(conditions, ' AND ')}
        ORDER BY ${order}
        OFFSET ${skip} LIMIT ${limit}`;
      // A page past the end has no rows to carry the total: count separately (rare).
      const total =
        rows.length > 0
          ? Number(rows[0].total)
          : skip > 0
            ? Number(
                (
                  await this.prisma.$queryRaw<Array<{ total: bigint }>>`
                    SELECT count(*) AS "total" FROM "practice"
                    WHERE ${Prisma.join(conditions, ' AND ')}`
                )[0]?.total ?? 0,
              )
            : 0;

      return {
        items: rows.map(toPracticeDTO),
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      };
    } catch (err: unknown) {
      throw new DatabaseError('Failed to find paginated practices', err);
    }
  }

  async updatePracticeStatus(
    tenantId: string,
    id: string,
    nextStatus: PracticeStatus,
  ): Promise<PracticeDTO> {
    requireTenantId(tenantId);
    try {
      const res = await this.prisma.practice.updateMany({
        where: { tenantId, id },
        data: { status: nextStatus },
      });
      if (res.count !== 1) {
        throw new NotFoundError('Practice not found');
      }
      // Re-read inside the same transaction context (tx or client).
      const row = await this.prisma.practice.findFirst({ where: { tenantId, id } });
      if (!row) throw new NotFoundError('Practice not found');
      return toPracticeDTO(row);
    } catch (err: unknown) {
      if (err instanceof NotFoundError) throw err;
      throw new DatabaseError('Failed to update practice status', err);
    }
  }

  async updatePracticeStatusWithVersion(input: {
    tenantId: string;
    id: string;
    nextStatus: PracticeStatus;
    currentVersion: number;
  }): Promise<PracticeDTO> {
    requireTenantId(input.tenantId);
    try {
      const res = await this.prisma.practice.updateMany({
        where: { tenantId: input.tenantId, id: input.id, version: input.currentVersion },
        data: { status: input.nextStatus, version: { increment: 1 } },
      });
      if (res.count !== 1) {
        // caller distinguishes this case as concurrency conflict
        throw new NotFoundError('Practice not found or version mismatch');
      }
      const row = await this.prisma.practice.findFirst({
        where: { tenantId: input.tenantId, id: input.id },
      });
      if (!row) throw new NotFoundError('Practice not found');
      return toPracticeDTO(row);
    } catch (err: unknown) {
      if (err instanceof NotFoundError) throw err;
      throw new DatabaseError('Failed to update practice status with version', err);
    }
  }

  /** Fase 2B: whether one practice waits for the company (see WAITING_SQL). */
  async isWaiting(tenantId: string, id: string): Promise<boolean> {
    requireTenantId(tenantId);
    const rows = await this.prisma.$queryRaw<Array<{ waiting: boolean }>>`
      SELECT ${WAITING_SQL} AS "waiting" FROM "practice"
      WHERE "tenant_id" = ${tenantId}::uuid AND "id" = ${id}::uuid`;
    return rows[0]?.waiting === true;
  }

  async deletePracticeById(tenantId: string, id: string): Promise<void> {
    requireTenantId(tenantId);
    try {
      const res = await this.prisma.practice.deleteMany({ where: { tenantId, id } });
      if (res.count !== 1) {
        throw new NotFoundError('Practice not found');
      }
    } catch (err: unknown) {
      if (err instanceof NotFoundError) throw err;
      throw new DatabaseError('Failed to delete practice', err);
    }
  }

  async updatePracticePayload(
    tenantId: string,
    id: string,
    payload: unknown,
  ): Promise<PracticeDTO> {
    requireTenantId(tenantId);
    try {
      const res = await this.prisma.practice.updateMany({
        where: { tenantId, id },
        data: { payload: payload as never },
      });
      if (res.count !== 1) {
        throw new NotFoundError('Practice not found');
      }
      const row = await this.prisma.practice.findFirst({
        where: { tenantId, id },
      });
      if (!row) throw new NotFoundError('Practice not found');
      return toPracticeDTO(row);
    } catch (err: unknown) {
      if (err instanceof NotFoundError) throw err;
      throw new DatabaseError('Failed to update practice payload', err);
    }
  }
}
