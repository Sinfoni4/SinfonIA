import { SchedulerRepository } from '../../data/repositories/scheduler.repository.js';
import { errorLabel } from '../../shared/errors.js';
import { log } from '../../shared/log.js';
import { ComplianceService } from '../compliance/compliance.service.js';
import { reconcileLinkedDeadlines } from '../compliance/linked-deadlines.js';
import { GrantExpiryTask } from '../delegation/grant-reminders.js';
import { syncExciseDeadlines } from '../excise/excise-deadlines.js';
import { checkExciseNotices } from '../excise/excise-notices.js';
import { featureEnabled, type Feature } from '../features/features.js';
import { DAILY_CHECK_HOUR, romeClock } from '../notifications/quiet-hours.js';
import { FoodReadingsDueTask } from '../outbox/food-safety.handler.js';
import { PacRequestDueTask } from '../outbox/pac-request.handler.js';
import { syncOrganizationChecklists } from '../pac/pac-checklist.service.js';
import { DocumentRequestDueTask } from '../practice/request-reminders.js';
import { defaultSchedulerTasks, getAllTenants } from '../tenant/tenant.store.js';
import { UsageQuotasTask } from '../usage/usage-quota.task.js';
import { syncWineObligations } from '../winery/winery-deadlines.js';

import { ComplianceDeadlinesTask, ExportPracticesTask } from './scheduler.tasks.js';

import type { SchedulerTaskContext, SchedulerTaskHandler } from './scheduler.tasks.js';
import type { PracticeApplicationService } from '../practice/practice.application.service.js';
import type {
  SchedulerFrequency,
  SchedulerTask,
  SchedulerTaskType,
  Tenant,
} from '../tenant/tenant.store.js';
import type { PrismaClient } from '@prisma/client';

export function resolveDynamicPayload(
  payload: Record<string, unknown>,
  now = new Date(),
): Record<string, unknown> {
  function resolve(value: unknown): unknown {
    if (typeof value === 'string') {
      if (value === 'dynamic:currentYear') {
        return now.getFullYear();
      }
      if (value === 'dynamic:currentMonth') {
        return now.getMonth() + 1;
      }
      if (value === 'dynamic:today') {
        return now.toISOString().slice(0, 10);
      }
    }

    if (Array.isArray(value)) {
      return value.map(resolve);
    }

    if (value && typeof value === 'object') {
      const result: Record<string, unknown> = {};
      for (const [key, nested] of Object.entries(value)) {
        result[key] = resolve(nested);
      }
      return result;
    }

    return value;
  }

  const resolved = resolve(payload);
  return resolved && typeof resolved === 'object' && !Array.isArray(resolved)
    ? (resolved as Record<string, unknown>)
    : payload;
}

export function computePeriodKey(frequency: SchedulerFrequency, now: Date): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');

  switch (frequency) {
    case 'daily':
      return `${year}-${month}-${day}`;
    case 'weekly': {
      const startOfYear = new Date(year, 0, 1);
      const weekNumber = Math.ceil(
        ((now.getTime() - startOfYear.getTime()) / 86400000 + startOfYear.getDay() + 1) / 7,
      );
      return `${year}-W${String(weekNumber).padStart(2, '0')}`;
    }
    case 'monthly':
      return `${year}-${month}`;
  }
}

export function computeNextRun(frequency: SchedulerFrequency, now: Date): Date {
  const next = new Date(now);
  switch (frequency) {
    case 'daily':
      next.setDate(next.getDate() + 1);
      next.setHours(0, 0, 0, 0);
      return next;
    case 'weekly':
      next.setDate(next.getDate() + 7);
      next.setHours(0, 0, 0, 0);
      return next;
    case 'monthly':
      next.setMonth(next.getMonth() + 1);
      next.setDate(1);
      next.setHours(0, 0, 0, 0);
      return next;
  }
}

export function computeIdempotencyKey(
  tenantId: string,
  taskType: string,
  frequency: SchedulerFrequency,
  now: Date,
): string {
  const period = computePeriodKey(frequency, now);
  return `${tenantId}:${taskType}:${frequency}:${period}`;
}

/**
 * Tasks every tenant gets, with their own frequency, whatever its scheduler settings: compliance
 * reminders must not depend on the tenant having enabled scheduled exports.
 *
 * Fase 2C: they are reminders to people, so they run once a day from 8:00 in Rome (the day is the
 * day in Rome), never at night.
 */
const SYSTEM_TASKS: Array<{ task: SchedulerTask; frequency: SchedulerFrequency }> = [
  { task: { type: 'CHECK_COMPLIANCE_DEADLINES' }, frequency: 'daily' },
  // MF8 (D3.4): reminders of delegations that end within 30 or 7 days.
  { task: { type: 'CHECK_GRANT_EXPIRY' }, frequency: 'daily' },
  // Reminders of the documents asked for with a date (two days before, and on the day).
  { task: { type: 'CHECK_DOCUMENT_REQUESTS_DUE' }, frequency: 'daily' },
  // Fase 2E-2: the administrators hear when a monthly quota is at 80% or 100%.
  { task: { type: 'CHECK_USAGE_QUOTAS' }, frequency: 'daily' },
  // Fase 5E-2: the dates of the requests on CAP campaigns (the day before, and on the day).
  { task: { type: 'CHECK_PAC_REQUESTS_DUE' }, frequency: 'daily' },
  // Fase 7C-2: the HACCP readings missed in the period just closed.
  { task: { type: 'CHECK_FOOD_READINGS_DUE' }, frequency: 'daily' },
  // Fase ART-A5: the invoices to review and the km asked to the company, in chat.
  { task: { type: 'CHECK_EXCISE_NOTICES' }, frequency: 'daily' },
];
const SYSTEM_TASK_TYPES = new Set<SchedulerTaskType>(SYSTEM_TASKS.map((s) => s.task.type));

/** A03: the function each task belongs to; a task of a function turned off does not run. */
const TASK_FEATURES: Record<SchedulerTaskType, Feature | null> = {
  EXPORT_PRACTICES: 'exports',
  CHECK_COMPLIANCE_DEADLINES: 'deadlines',
  CHECK_GRANT_EXPIRY: 'delegations',
  CHECK_DOCUMENT_REQUESTS_DUE: 'documents',
  // Not a function the platform turns off.
  CHECK_USAGE_QUOTAS: null,
  // «Campagne PAC» is a function of the sector: without it there are no requests.
  CHECK_PAC_REQUESTS_DUE: null,
  // «HACCP e autocontrollo» is a function of the sector: the task checks it itself.
  CHECK_FOOD_READINGS_DUE: null,
  // «Rimborso accise gasolio» is a function of the sector: the task checks it itself.
  CHECK_EXCISE_NOTICES: null,
};

/** Fase ART-A5: the daily notices of the excise refund of a company (from 8:00 in Rome). */
class ExciseNoticesTask implements SchedulerTaskHandler {
  readonly type = 'CHECK_EXCISE_NOTICES' as const;

  constructor(private readonly prisma: PrismaClient) {}

  async run({ tenant, now }: SchedulerTaskContext): Promise<Record<string, unknown>> {
    return checkExciseNotices(this.prisma, tenant.id, now);
  }
}

export class SchedulerService {
  private readonly schedulerRepo: SchedulerRepository;
  private readonly handlers: Map<SchedulerTaskType, SchedulerTaskHandler>;

  constructor(
    private readonly prisma: PrismaClient,
    practiceService: Pick<PracticeApplicationService, 'exportPractices'>,
    options: {
      /** Replaces the default task handlers (export and compliance check). */
      handlers?: SchedulerTaskHandler[];
      complianceService?: Pick<ComplianceService, 'sendDueReminders'>;
    } = {},
  ) {
    this.schedulerRepo = new SchedulerRepository(prisma);
    const handlers = options.handlers ?? [
      new ExportPracticesTask(prisma, practiceService),
      new ComplianceDeadlinesTask(
        options.complianceService ?? new ComplianceService(prisma),
        // Fase 2C: the deadlines that follow documents and practices are brought up to date first.
        // Fase 5C: and the checklists of the open CAP campaigns, whose data may change anywhere.
        async (tenantId, now) => {
          let pacCampaigns = 0;
          try {
            pacCampaigns = await syncOrganizationChecklists(prisma, tenantId, now);
          } catch (err: unknown) {
            log.error({ tenantId, error: errorLabel(err) }, 'Scheduler: PAC checklist sync failed');
          }
          // Fase 7D-3b: the yearly deadlines of the published rules on the cellar.
          let wineObligations = 0;
          try {
            wineObligations = await syncWineObligations(prisma, tenantId, now);
          } catch (err: unknown) {
            log.error(
              { tenantId, error: errorLabel(err) },
              'Scheduler: wine deadlines sync failed',
            );
          }
          // ART-A5: the ADM window of the excise declaration of the quarter.
          let exciseWindows = 0;
          try {
            exciseWindows = await syncExciseDeadlines(prisma, tenantId, now);
          } catch (err: unknown) {
            log.error(
              { tenantId, error: errorLabel(err) },
              'Scheduler: excise deadlines sync failed',
            );
          }
          return {
            ...(await reconcileLinkedDeadlines(prisma, tenantId, now)),
            pacCampaigns,
            wineObligations,
            exciseWindows,
          };
        },
      ),
      new GrantExpiryTask(prisma),
      new DocumentRequestDueTask(prisma),
      new UsageQuotasTask(prisma),
      new PacRequestDueTask(prisma),
      new FoodReadingsDueTask(prisma),
      new ExciseNoticesTask(prisma),
    ];
    this.handlers = new Map(handlers.map((h) => [h.type, h]));
  }

  /**
   * Main durable scheduler tick.
   * Scans all tenants (or a specific tenant if provided) and executes due jobs idempotently under PostgreSQL advisory locks.
   */
  async tick(
    now = new Date(),
    tenantId?: string,
  ): Promise<{ triggeredCount: number; skippedCount: number }> {
    let triggeredCount = 0;
    let skippedCount = 0;

    // Suspended or deactivated organizations get no scheduled task (MF5).
    const active = new Set(
      (
        await this.prisma.tenant.findMany({ where: { status: 'ACTIVE' }, select: { id: true } })
      ).map((t) => t.id),
    );
    let tenants = (await getAllTenants(this.prisma)).filter((t) => active.has(t.id));
    if (tenantId) {
      tenants = tenants.filter((t) => t.id === tenantId);
    }

    for (const tenant of tenants) {
      const configured = tenant.scheduler?.enabled
        ? (tenant.tasks ?? defaultSchedulerTasks)
            .filter((task) => !SYSTEM_TASK_TYPES.has(task.type))
            .map((task) => ({ task, frequency: tenant.scheduler.frequency ?? 'monthly' }))
        : [];

      const rome = romeClock(now);
      for (const { task, frequency } of [...configured, ...SYSTEM_TASKS]) {
        const feature = TASK_FEATURES[task.type];
        if (feature && !featureEnabled(tenant.disabledFeatures, feature)) {
          skippedCount++;
          continue;
        }
        const system = SYSTEM_TASK_TYPES.has(task.type);
        if (system && rome.hour < DAILY_CHECK_HOUR) {
          skippedCount++;
          continue;
        }
        const executed = await this.executeTenantTask(
          tenant,
          task,
          frequency,
          now,
          system ? `${tenant.id}:${task.type}:${frequency}:${rome.day}` : undefined,
        );
        if (executed) {
          triggeredCount++;
        } else {
          skippedCount++;
        }
      }
    }

    return { triggeredCount, skippedCount };
  }

  private async executeTenantTask(
    tenant: Tenant,
    task: SchedulerTask,
    frequency: SchedulerFrequency,
    now: Date,
    /** Fase 2C: the key of the period, when it is not the server's calendar (the day in Rome). */
    periodKey?: string,
  ): Promise<boolean> {
    const handler = this.handlers.get(task.type);
    if (!handler) {
      log.warn({ task: task.type, tenantId: tenant.id }, 'Scheduler: no handler for task');
      return false;
    }
    const idempotencyKey = periodKey ?? computeIdempotencyKey(tenant.id, task.type, frequency, now);

    // 1. Fast check: has this already succeeded in PostgreSQL for this period?
    const alreadyCompleted = await this.schedulerRepo.hasSuccessfulRun(idempotencyKey);
    if (alreadyCompleted) {
      return false;
    }

    // 2. Ensure durable job record exists in scheduler_job
    const job = await this.schedulerRepo.findOrCreateJob({
      tenantId: tenant.id,
      taskType: task.type,
      frequency,
      payload: task.payload,
    });

    // 3. Acquire PostgreSQL advisory lock to prevent duplicate runs across workers
    const lockKey = `scheduler:${tenant.id}:${task.type}`;
    const { executed, result } = await this.schedulerRepo.withAdvisoryLock(lockKey, async () => {
      // Double check idempotency inside lock
      if (await this.schedulerRepo.hasSuccessfulRun(idempotencyKey)) {
        return false;
      }

      // Create RUNNING run record (unique idempotencyKey ensures DB constraint safety)
      const run = await this.schedulerRepo.createRun({
        tenantId: tenant.id,
        jobId: job.id,
        idempotencyKey,
      });

      try {
        // A system identity limited to this organization, not "the first ADMIN" (§5): tasks do not
        // depend on a person, and suspended organizations are already excluded by tick().
        const runResult = await handler.run({
          tenant,
          payload: resolveDynamicPayload(task.payload ?? {}, now),
          now,
          actor: { kind: 'system', orgId: tenant.id, task: task.type },
        });

        // Mark run as COMPLETED
        await this.schedulerRepo.completeRun(run.id, runResult);

        // Update job timestamps
        const nextRunAt = computeNextRun(frequency, now);
        await this.schedulerRepo.updateJobRunTimestamps(job.id, now, nextRunAt);

        return true;
      } catch (err: unknown) {
        await this.schedulerRepo.failRun(run.id, errorLabel(err));
        throw err;
      }
    });

    return Boolean(executed && result);
  }
}
