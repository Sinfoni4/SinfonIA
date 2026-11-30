import { checkQuotas } from './usage-quotas.js';

import type { SchedulerTaskContext, SchedulerTaskHandler } from '../scheduler/scheduler.tasks.js';
import type { PrismaClient } from '@prisma/client';

/** Fase 2E-2: the daily check of the monthly quotas of an organization (from 8:00 in Rome). */
export class UsageQuotasTask implements SchedulerTaskHandler {
  readonly type = 'CHECK_USAGE_QUOTAS' as const;

  constructor(private readonly prisma: PrismaClient) {}

  async run({ tenant, now }: SchedulerTaskContext): Promise<Record<string, unknown>> {
    return checkQuotas(this.prisma, tenant.id, now);
  }
}
