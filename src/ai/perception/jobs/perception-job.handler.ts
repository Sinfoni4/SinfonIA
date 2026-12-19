import { PERCEPTION_JOB_QUEUED } from './events.js';
import { processJob, type ProcessorDeps } from './job-processor.js';

import type { OutboxDelivery, OutboxEventHandler } from '../../../core/outbox/outbox.delivery.js';
import type { ClaimedOutboxMessage } from '../../../data/repositories/outbox.repository.js';
import type { PrismaClient } from '@prisma/client';

/**
 * SPE F2a (ADR-004): the outbox handler of the perception jobs, run by a dispatcher of its own
 * (src/index.ts) so a slow read never holds up the notices. One delivery per message: the read.
 */
export class PerceptionJobHandler implements OutboxEventHandler {
  readonly eventType = PERCEPTION_JOB_QUEUED;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly deps: ProcessorDeps,
  ) {}

  resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    return Promise.resolve([
      { target: 'read', send: () => processJob(this.prisma, message, this.deps) },
    ]);
  }
}
