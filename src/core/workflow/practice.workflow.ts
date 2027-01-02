import { NotFoundError } from '../../data/errors/errors.js';
import { OutboxRepository } from '../../data/repositories/outbox.repository.js';
import { PracticeRepository } from '../../data/repositories/practice.repository.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { requireDatabase } from '../../runtime/runtime.guard.js';
import { practiceDueDate, syncPracticeDeadline } from '../compliance/linked-deadlines.js';
import { ConcurrencyError } from '../errors/concurrency.errors.js';
import { InvalidStateTransitionError } from '../errors/workflow.errors.js';
import { PRACTICE_STATUS_CHANGED } from '../outbox/practice-status.handler.js';
import {
  isPersonPractice,
  notifyNewHolder,
  practiceRecipient,
  requireHolder,
} from '../practice/practice-holder.js';
import { buildPracticePayload } from '../practice/practice.payload.js';
import { recordUsage } from '../usage/usage.service.js';

import { canCancel, canTransition } from './state-machine.js';

import type { TransactionHost } from '../../data/transactions/transaction.js';
import type { PracticeDTO } from '../../data/types/domain.js';
import type { PrismaTx } from '../../data/types/prisma.js';
import type {
  CreatePracticeInput,
  PracticeState,
  TransitionInput,
} from '../types/workflow.types.js';
import type { PracticePriority } from '@prisma/client';

export function validateTransition(currentState: PracticeState, nextState: PracticeState): void {
  if (!canTransition(currentState, nextState)) {
    throw new InvalidStateTransitionError(currentState, nextState);
  }
}

// Deterministic workflow service: state machine + transactional persistence + audit.
export class PracticeWorkflow {
  constructor(private readonly txHost: TransactionHost) {}

  async createPractice(input: CreatePracticeInput): Promise<PracticeDTO> {
    requireDatabase();
    const name = input.name.trim();
    if (name.length === 0) {
      throw new NotFoundError('Practice name is required');
    }

    return withTransaction(this.txHost, async (tx: PrismaTx) => {
      const repo = new PracticeRepository(tx);
      const audit = new AuditService(tx);

      const kind = input.kind ?? 'generic';
      // AGX-03: opened for someone else; for the creator themselves there is no holder.
      const holderUserId =
        input.holderUserId && input.holderUserId !== input.userId ? input.holderUserId : null;
      if (holderUserId) await requireHolder(tx, input.tenantId, holderUserId);
      const created = await repo.createPractice(input.tenantId, {
        userId: input.userId,
        holderUserId,
        payload: buildPracticePayload(kind, name, input.metadata),
        ...(input.draft ? { status: 'DRAFT' as const } : {}),
      });

      await audit.logEvent({
        tenantId: input.tenantId,
        userId: input.actorUserId ?? input.userId,
        eventType: 'PRACTICE_CREATED',
        payload: {
          practiceId: created.id,
          ...(holderUserId ? { targetUserId: holderUserId } : {}),
          ...(input.draft ? { draft: true } : {}),
        },
      });
      // AGX-07: one practice opened, in the same transaction. Fase 2B: a draft only when opened.
      if (!input.draft) {
        await recordUsage(tx, [
          {
            key: `practice.opened:${created.id}`,
            tenantId: input.tenantId,
            kind: 'PRACTICE_OPENED',
            actorOrgId: input.actorOrgId,
            userId: input.actorUserId ?? input.userId,
            practiceId: created.id,
          },
        ]);
      }
      if (holderUserId) {
        await notifyNewHolder(tx, {
          tenantId: input.tenantId,
          practiceId: created.id,
          holderUserId,
          actorUserId: input.actorUserId ?? input.userId,
        });
      }
      // Fase 2C: its «termine di presentazione» goes in the deadlines (a draft once opened).
      if (!input.draft && practiceDueDate(created.payload)) {
        await syncPracticeDeadline(tx, {
          tenantId: input.tenantId,
          practiceId: created.id,
          actorUserId: input.actorUserId ?? input.userId,
        });
      }

      return created;
    });
  }

  async transitionPractice(input: TransitionInput): Promise<PracticeDTO> {
    requireDatabase();

    return withTransaction(this.txHost, async (tx: PrismaTx) => {
      const repo = new PracticeRepository(tx);
      const audit = new AuditService(tx);

      const practice = await repo.getPracticeById(input.tenantId, input.practiceId);
      if (input.ownerUserId && !isPersonPractice(practice, input.ownerUserId)) {
        throw new NotFoundError('Practice not found');
      }
      const from = practice.status;
      const to = input.nextState;

      validateTransition(from, to);

      // Atomic update + audit append-only
      const updated = await repo
        .updatePracticeStatusWithVersion({
          tenantId: input.tenantId,
          id: input.practiceId,
          nextStatus: to,
          currentVersion: practice.version,
        })
        .catch((err: unknown) => {
          // Do not retry automatically; caller decides.
          if (err instanceof NotFoundError) {
            throw new ConcurrencyError('Practice was modified concurrently');
          }
          throw err;
        });

      await audit.logEvent({
        tenantId: input.tenantId,
        userId: input.userId,
        eventType: 'PRACTICE_STATE_CHANGED',
        payload: {
          practiceId: input.practiceId,
          from,
          to,
        },
      });

      // Fase 2B: a draft counts as opened when it is opened (the key keeps it to one event).
      if (from === 'DRAFT' && to === 'CREATED') {
        await recordUsage(tx, [
          {
            key: `practice.opened:${input.practiceId}`,
            tenantId: input.tenantId,
            kind: 'PRACTICE_OPENED',
            actorOrgId: input.actorOrgId,
            userId: input.userId,
            practiceId: input.practiceId,
          },
        ]);
      }

      // AGX-07: completion is final (no transition leaves COMPLETED), so it is counted once.
      if (to === 'COMPLETED') {
        await recordUsage(tx, [
          {
            key: `practice.completed:${input.practiceId}`,
            tenantId: input.tenantId,
            kind: 'PRACTICE_COMPLETED',
            actorOrgId: input.actorOrgId,
            userId: input.userId,
            practiceId: input.practiceId,
          },
        ]);
      }

      // A3: the owner hears in chat when someone else moves their practice, in the same
      // transaction, so a rolled-back change sends nothing. AGX-03: the holder, when there is one.
      const recipient = practiceRecipient(practice);
      if (recipient !== input.userId) {
        await new OutboxRepository(tx).createMessage({
          tenantId: input.tenantId,
          eventType: PRACTICE_STATUS_CHANGED,
          payload: { practiceId: input.practiceId, userId: recipient, from, to },
        });
      }
      // Fase 2C: opened, its term starts to count; sent or closed, its deadline closes.
      if (practiceDueDate(practice.payload)) {
        await syncPracticeDeadline(tx, {
          tenantId: input.tenantId,
          practiceId: input.practiceId,
          actorUserId: input.userId,
        });
      }

      return updated;
    }).catch((err: unknown) => {
      // Preserve semantic errors.
      if (err instanceof ConcurrencyError) throw err;
      if (err instanceof InvalidStateTransitionError) throw err;
      if (err instanceof NotFoundError) throw err;
      throw err;
    });
  }

  /**
   * Fase 2B: cancels a practice not closed yet, with a reason. The practice, its files and its
   * history stay; only its state changes, and the person it belongs to hears about it.
   */
  async cancelPractice(input: {
    tenantId: string;
    practiceId: string;
    userId: string;
    reason: string;
    actorOrgId?: string | null;
  }): Promise<PracticeDTO> {
    requireDatabase();
    return withTransaction(this.txHost, async (tx: PrismaTx) => {
      const repo = new PracticeRepository(tx);
      const practice = await repo.getPracticeById(input.tenantId, input.practiceId);
      const from = practice.status;
      if (!canCancel(from)) throw new InvalidStateTransitionError(from, 'CANCELLED');
      const res = await tx.practice.updateMany({
        where: { tenantId: input.tenantId, id: input.practiceId, version: practice.version },
        data: {
          status: 'CANCELLED',
          version: { increment: 1 },
          cancelledAt: new Date(),
          cancelledBy: input.userId,
          cancelReason: input.reason,
        },
      });
      if (res.count !== 1) throw new ConcurrencyError('Practice was modified concurrently');
      await new AuditService(tx).logEvent({
        tenantId: input.tenantId,
        userId: input.userId,
        eventType: 'PRACTICE_STATE_CHANGED',
        // The reason is the person's words: it stays on the practice, not in the activity log.
        payload: {
          practiceId: input.practiceId,
          from,
          to: 'CANCELLED',
          ...(input.actorOrgId ? { actorOrgId: input.actorOrgId } : {}),
        },
      });
      const recipient = practiceRecipient(practice);
      if (recipient !== input.userId) {
        await new OutboxRepository(tx).createMessage({
          tenantId: input.tenantId,
          eventType: PRACTICE_STATUS_CHANGED,
          payload: { practiceId: input.practiceId, userId: recipient, from, to: 'CANCELLED' },
        });
      }
      // Fase 2C: a cancelled practice has no term any more.
      if (practiceDueDate(practice.payload)) {
        await syncPracticeDeadline(tx, {
          tenantId: input.tenantId,
          practiceId: input.practiceId,
          actorUserId: input.userId,
        });
      }
      return repo.getPracticeById(input.tenantId, input.practiceId);
    });
  }

  /** Fase 2B: the priority of a practice; the version is not touched (not a state change). */
  async setPriority(input: {
    tenantId: string;
    practiceId: string;
    userId: string;
    priority: PracticePriority;
    actorOrgId?: string | null;
  }): Promise<PracticeDTO> {
    requireDatabase();
    return withTransaction(this.txHost, async (tx: PrismaTx) => {
      const repo = new PracticeRepository(tx);
      const practice = await repo.getPracticeById(input.tenantId, input.practiceId);
      if (practice.priority === input.priority) return practice;
      await tx.practice.updateMany({
        where: { tenantId: input.tenantId, id: input.practiceId },
        data: { priority: input.priority },
      });
      await new AuditService(tx).logEvent({
        tenantId: input.tenantId,
        userId: input.userId,
        eventType: 'PRACTICE_PRIORITY_CHANGED',
        payload: {
          practiceId: input.practiceId,
          from: practice.priority,
          to: input.priority,
          ...(input.actorOrgId ? { actorOrgId: input.actorOrgId } : {}),
        },
      });
      return repo.getPracticeById(input.tenantId, input.practiceId);
    });
  }
}
