import { errorLabel } from '../../../shared/errors.js';
import { log } from '../../../shared/log.js';

import { moveDraft, moveJob } from './jobs.service.js';

import type { StorageService } from '../../../data/storage/storage.service.js';
import type { PerceptionJobStatus, PrismaClient } from '@prisma/client';

/**
 * SPE F8a (ADR-011): the files of the perception jobs are deleted from the storage when they expire,
 * whatever became of the job: read, failed or never read, and also where the organization is
 * suspended or the engine has been turned off. The job, and a draft nobody closed, become EXPIRED.
 * The rows stay, as the history of what was read. A file that cannot be deleted now is tried again
 * at the next round.
 */

const BATCH = 100;

/** The states before EXPIRED: a job left PROCESSING by a server that stopped fails first. */
const TO_EXPIRED: Record<PerceptionJobStatus, PerceptionJobStatus[]> = {
  QUEUED: ['EXPIRED'],
  PROCESSING: ['FAILED', 'EXPIRED'],
  READ: ['EXPIRED'],
  FAILED: ['EXPIRED'],
  EXPIRED: [],
};

export type RetentionResult = { files: number; jobs: number; failed: number };

export async function deleteExpiredMedia(
  db: PrismaClient,
  storage: Pick<StorageService, 'delete'>,
  now = new Date(),
): Promise<RetentionResult> {
  const result: RetentionResult = { files: 0, jobs: 0, failed: 0 };
  const where = { expiresAt: { lte: now }, deletedAt: null, storageKey: { not: null } };
  let after: string | undefined;
  for (;;) {
    // By id, so a file that cannot be deleted does not come back in the same round.
    const media = await db.perceptionMedia.findMany({
      where: { ...where, ...(after ? { id: { gt: after } } : {}) },
      orderBy: { id: 'asc' },
      take: BATCH,
      select: { id: true, orgId: true, storageKey: true },
    });
    if (media.length === 0) break;
    after = media.at(-1)!.id;
    for (const m of media) {
      try {
        // The storage first: a row never says «deleted» of a file that is still there. A file
        // already gone is no error.
        await storage.delete(m.orgId, m.storageKey!);
        const { count } = await db.perceptionMedia.updateMany({
          where: { id: m.id, deletedAt: null },
          data: { deletedAt: now },
        });
        result.files += count;
      } catch (err: unknown) {
        result.failed += 1;
        log.error({ mediaId: m.id, error: errorLabel(err) }, 'Perception: file not deleted');
      }
    }
  }

  let afterJob: string | undefined;
  for (;;) {
    const jobs = await db.perceptionJob.findMany({
      where: {
        status: { not: 'EXPIRED' },
        // Every file of a job expires together; one still to delete keeps the job as it is.
        media: { some: { deletedAt: { not: null } }, none: where },
        ...(afterJob ? { id: { gt: afterJob } } : {}),
      },
      orderBy: { id: 'asc' },
      take: BATCH,
      select: {
        id: true,
        orgId: true,
        status: true,
        drafts: {
          where: { status: { in: ['EXTRACTED', 'NEEDS_CLARIFICATION', 'READY_FOR_REVIEW'] } },
          select: { id: true },
        },
      },
    });
    if (jobs.length === 0) break;
    afterJob = jobs.at(-1)!.id;
    for (const job of jobs) {
      const at = { orgId: job.orgId, userId: null };
      try {
        for (const draft of job.drafts) await moveDraft(db, { ...at, id: draft.id, to: 'EXPIRED' });
        for (const to of TO_EXPIRED[job.status]) {
          await moveJob(db, {
            ...at,
            id: job.id,
            to,
            ...(to === 'FAILED' ? { errorCode: 'expired' } : {}),
          });
        }
        result.jobs += 1;
      } catch (err: unknown) {
        result.failed += 1;
        log.error({ jobId: job.id, error: errorLabel(err) }, 'Perception: job not expired');
      }
    }
  }
  return result;
}
