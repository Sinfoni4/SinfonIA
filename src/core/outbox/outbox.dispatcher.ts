import { OutboxRepository } from '../../data/repositories/outbox.repository.js';
import { errorLabel } from '../../shared/errors.js';
import { isPersonTarget, NEVER_HELD_EVENTS } from '../notifications/quiet-hours.js';

import { DeliveryError } from './outbox.delivery.js';

import type { OutboxDelivery, OutboxEventHandler } from './outbox.delivery.js';
import type { ClaimedOutboxMessage } from '../../data/repositories/outbox.repository.js';
import type { SendLogEntry, SendLogWriter } from '../notifications/notification-log.service.js';
import type { PrismaClient } from '@prisma/client';

export type OutboxDispatcherOptions = {
  handlers: OutboxEventHandler[];
  /**
   * The event types this dispatcher leaves to another one (e.g. the slow document reads): it
   * never claims them, so it never dead-letters them for want of a handler. A dispatcher with
   * `only` claims just the types of its handlers.
   */
  except?: readonly string[];
  only?: boolean;
  maxAttempts?: number;
  batchSize?: number;
  leaseMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  now?: () => Date;
  random?: () => number;
  /**
   * Fase 2C: until when the notices of an organization to people wait (its quiet hours), or null
   * to send them now. Without it nothing is held.
   */
  quietHours?: (tenantId: string, now: Date) => Promise<Date | null>;
  /** Fase 2C: where every attempt to reach a recipient is recorded (never the text). */
  sendLog?: SendLogWriter;
  log?: {
    warn: (obj: object, msg: string) => void;
    error: (obj: object, msg: string) => void;
  };
};

export type DispatchStats = {
  claimed: number;
  delivered: number;
  retried: number;
  deadLettered: number;
  /** Fase 2C: put back to wait for the end of the quiet hours. */
  held: number;
};

// 'lost': the claim expired and another dispatcher took the message over.
type Outcome = 'delivered' | 'retried' | 'deadLettered' | 'held' | 'lost';

export const NO_HANDLER = 'NO_HANDLER';
export const NO_RECIPIENTS = 'NO_RECIPIENTS';

/**
 * Exponential backoff with ±20% jitter: base · 2^(attempt-1). A receiver-provided retry-after
 * wins when it is longer. Both are capped, so a receiver cannot park a message for years.
 */
export function computeBackoffMs(
  attempt: number,
  options: { baseMs: number; maxMs: number; random?: () => number; retryAfterMs?: number },
): number {
  const exponential = Math.min(options.maxMs, options.baseMs * 2 ** Math.max(0, attempt - 1));
  const jitter = 0.8 + 0.4 * (options.random ?? Math.random)();
  return Math.min(
    options.maxMs,
    Math.max(Math.round(exponential * jitter), options.retryAfterMs ?? 0),
  );
}

/**
 * Delivers outbox messages at least once per target. Several dispatchers may run against the same
 * database: claims never overlap, and a dispatcher that dies loses its claim when the lease expires.
 */
export class OutboxDispatcher {
  private readonly repo: OutboxRepository;
  private readonly handlers: Map<string, OutboxEventHandler>;
  private readonly maxAttempts: number;
  private readonly batchSize: number;
  private readonly leaseMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly now: () => Date;
  private readonly random: () => number;
  private readonly log: OutboxDispatcherOptions['log'];
  private readonly only: readonly string[] | undefined;
  private readonly except: readonly string[] | undefined;
  private readonly quietHours: OutboxDispatcherOptions['quietHours'];
  private readonly sendLog: SendLogWriter | undefined;

  constructor(prisma: PrismaClient, options: OutboxDispatcherOptions) {
    this.repo = new OutboxRepository(prisma);
    this.handlers = new Map(options.handlers.map((h) => [h.eventType, h]));
    this.only = options.only ? [...this.handlers.keys()] : undefined;
    this.except = options.except;
    this.maxAttempts = options.maxAttempts ?? 8;
    this.batchSize = options.batchSize ?? 20;
    this.leaseMs = options.leaseMs ?? 5 * 60_000;
    this.baseBackoffMs = options.baseBackoffMs ?? 30_000;
    this.maxBackoffMs = options.maxBackoffMs ?? 60 * 60_000;
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? Math.random;
    this.log = options.log;
    this.quietHours = options.quietHours;
    this.sendLog = options.sendLog;
  }

  async dispatchOnce(): Promise<DispatchStats> {
    const claimed = await this.repo.claimDue({
      now: this.now(),
      leaseMs: this.leaseMs,
      limit: this.batchSize,
      ...(this.only ? { only: this.only } : {}),
      ...(this.except ? { except: this.except } : {}),
    });
    const stats: DispatchStats = {
      claimed: claimed.length,
      delivered: 0,
      retried: 0,
      deadLettered: 0,
      held: 0,
    };

    for (const message of claimed) {
      try {
        // The batch lease started at claim time: renew it so this message gets a full lease even
        // late in a slow batch, and skip it if another dispatcher already took it over.
        const leaseUntil = new Date(this.now().getTime() + this.leaseMs);
        if (!(await this.repo.extendLease(message, leaseUntil))) continue;
        const outcome = await this.process(message);
        if (outcome !== 'lost') stats[outcome]++;
      } catch (err: unknown) {
        // One failing message (e.g. a database error) must not stall the rest of the batch;
        // it stays claimed and is retried when its lease expires.
        this.log?.error(
          { outboxId: message.id, eventType: message.eventType, error: errorLabel(err) },
          'Outbox message processing failed',
        );
      }
    }
    return stats;
  }

  private async process(message: ClaimedOutboxMessage): Promise<Outcome> {
    const handler = this.handlers.get(message.eventType);
    if (!handler) {
      return this.deadLetter(message, `${NO_HANDLER}: ${message.eventType}`);
    }

    let deliveries: OutboxDelivery[];
    try {
      deliveries = await handler.resolveDeliveries(message);
    } catch (err: unknown) {
      return this.retryOrDeadLetter(message, [errorLabel(err)], undefined);
    }
    if (deliveries.length === 0) {
      return this.deadLetter(message, NO_RECIPIENTS);
    }

    const delivered = new Set(message.deliveredTargets);
    const permanent: string[] = [];
    const transient: string[] = [];
    const deferred: string[] = [];
    const sent: SendLogEntry[] = [];
    let retryAfterMs: number | undefined;

    // Fase 2C: in the quiet hours of the organization, the chats of people wait; webhooks go.
    const holdUntil =
      this.quietHours && !NEVER_HELD_EVENTS.has(message.eventType)
        ? await this.quietHours(message.tenantId, this.now())
        : null;
    const entry = (target: string, outcome: SendLogEntry['outcome'], error?: string) =>
      sent.push({
        tenantId: message.tenantId,
        outboxMessageId: message.id,
        eventType: message.eventType,
        target,
        outcome,
        ...(error ? { error } : {}),
      });

    try {
      for (const delivery of deliveries) {
        if (delivered.has(delivery.target)) continue;
        if (holdUntil && isPersonTarget(delivery.target)) {
          deferred.push(delivery.target);
          entry(delivery.target, 'DEFERRED');
          continue;
        }
        try {
          await delivery.send();
          entry(delivery.target, 'SENT');
          if (!(await this.repo.recordDeliveredTarget(message, delivery.target))) {
            return 'lost';
          }
        } catch (err: unknown) {
          // DeliveryError messages are ours (status codes, Bot API descriptions); other errors may
          // carry payload data, so only their label is stored.
          const reason = err instanceof DeliveryError ? err.message : errorLabel(err);
          const label = `${delivery.target}: ${reason}`;
          if (err instanceof DeliveryError && err.permanent) {
            permanent.push(label);
            entry(delivery.target, 'FAILED', reason);
          } else {
            transient.push(label);
            entry(delivery.target, 'RETRY', reason);
            if (err instanceof DeliveryError && err.retryAfterMs !== undefined) {
              retryAfterMs = Math.max(retryAfterMs ?? 0, err.retryAfterMs);
            }
          }
        }
      }
    } finally {
      await this.recordSends(sent);
    }

    if (transient.length > 0) {
      return this.retryOrDeadLetter(message, [...permanent, ...transient], retryAfterMs);
    }
    // The chats waiting for the morning are still to deliver: a webhook that failed for good is
    // reported then, when the message is tried again.
    if (holdUntil && deferred.length > 0) {
      return (await this.repo.holdUntil(message, holdUntil)) ? 'held' : 'lost';
    }
    if (permanent.length > 0) {
      return this.deadLetter(message, permanent.join('; '));
    }
    return (await this.repo.completeClaim(message, this.now())) ? 'delivered' : 'lost';
  }

  /** The send log never stops a delivery: a failure to write it is only logged. */
  private async recordSends(entries: SendLogEntry[]): Promise<void> {
    if (!this.sendLog || entries.length === 0) return;
    try {
      await this.sendLog.record(entries);
    } catch (err: unknown) {
      this.log?.warn({ error: errorLabel(err) }, 'Send log not written');
    }
  }

  private async retryOrDeadLetter(
    message: ClaimedOutboxMessage,
    errors: string[],
    retryAfterMs: number | undefined,
  ): Promise<Outcome> {
    const error = errors.join('; ');
    if (message.attempts >= this.maxAttempts) {
      return this.deadLetter(message, `Tentativi esauriti (${message.attempts}): ${error}`);
    }
    const delayMs = computeBackoffMs(message.attempts, {
      baseMs: this.baseBackoffMs,
      maxMs: this.maxBackoffMs,
      random: this.random,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    });
    const nextAttemptAt = new Date(this.now().getTime() + delayMs);
    return (await this.repo.scheduleRetry(message, nextAttemptAt, error)) ? 'retried' : 'lost';
  }

  private async deadLetter(message: ClaimedOutboxMessage, error: string): Promise<Outcome> {
    this.log?.warn(
      { outboxId: message.id, tenantId: message.tenantId, eventType: message.eventType, error },
      'Outbox message moved to dead letter',
    );
    return (await this.repo.moveToDeadLetter(message, error)) ? 'deadLettered' : 'lost';
  }
}
