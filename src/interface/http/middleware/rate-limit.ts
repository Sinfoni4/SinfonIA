import { networkOf } from '../../../core/identity/request-origin.js';
import { fail } from '../errors/http.errors.js';
import { isPagePath } from '../routes/web.routes.js';

import { getRequestContext } from './request-context.js';

import type { RateLimitPluginOptions } from '@fastify/rate-limit';
import type { FastifyReply, FastifyRequest } from 'fastify';

export type RateLimitOptions = {
  /** Requests per minute for one user (or one IP when unauthenticated). */
  perUserPerMinute: number;
  /** Requests per minute for one user on the AI endpoint, which calls the paid LLM. */
  aiPerMinute: number;
  /** Requests per minute for a whole tenant, all its users together. */
  perTenantPerMinute: number;
};

// Liveness/readiness probes and Meta's webhook (authenticated by signature) are not limited.
const UNLIMITED_PATHS = new Set(['/healthz', '/readyz', '/webhooks/whatsapp']);
/** Routes that may call the AI: their own, lower limit (the Mini App assistant too). */
const AI_PATHS: ReadonlySet<string> = new Set([
  '/ai/execute',
  '/miniapp/chat',
  '/voice/transcriptions',
]);
const WINDOW_MS = 60_000;

/** The route that answers, not the address as written: «/ai/%65xecute» is «/ai/execute» too. */
const routeOf = (req: FastifyRequest) => req.routeOptions.url ?? '';

function identityKey(req: FastifyRequest): string {
  const ctx = getRequestContext(req);
  return ctx?.tenantId && ctx.userId
    ? `user:${ctx.tenantId}:${ctx.userId}`
    : `ip:${networkOf(req.ip)}`;
}

/** The files of the dashboard and of SinfonIA Mobile: no data, and many people on one address. */
const isPage = (req: FastifyRequest) => isPagePath(routeOf(req));

const RATE_LIMITED = 'Troppe richieste: riprova tra poco.';

/** Counts by key in windows of one minute, in memory; the windows that are over are forgotten. */
export class MinuteWindows {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private swept = 0;

  constructor(
    private readonly perMinute: number,
    private readonly now: () => number = Date.now,
  ) {}

  get size(): number {
    return this.windows.size;
  }

  /** Counts one more; the seconds to wait when it is over the limit, null when it is not. */
  hit(key: string): number | null {
    const t = this.now();
    if (t - this.swept >= WINDOW_MS) {
      this.swept = t;
      for (const [k, w] of this.windows) if (t - w.start >= WINDOW_MS) this.windows.delete(k);
    }
    let window = this.windows.get(key);
    if (!window || t - window.start >= WINDOW_MS) {
      window = { start: t, count: 0 };
      this.windows.set(key, window);
    }
    window.count++;
    return window.count > this.perMinute ? Math.ceil((window.start + WINDOW_MS - t) / 1000) : null;
  }
}

async function tooMany(reply: FastifyReply, retryAfter: number): Promise<void> {
  await reply
    .status(429)
    .header('retry-after', String(retryAfter))
    .send(fail('RATE_LIMITED', RATE_LIMITED));
}

/**
 * Fixed-window limit for a whole tenant, on top of the per-user one: many users of one cooperative
 * cannot saturate the service for the others. In memory, like the per-user limit: with several
 * instances behind a load balancer both need a shared store (Redis).
 */
export function createTenantLimiter(perMinute: number) {
  const windows = new MinuteWindows(perMinute);
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (UNLIMITED_PATHS.has(routeOf(req))) return;
    const tenantId = getRequestContext(req)?.tenantId;
    if (!tenantId) return;
    const retryAfter = windows.hit(tenantId);
    if (retryAfter !== null) await tooMany(reply, retryAfter);
  };
}

/**
 * V2: the requests refused for a missing or bad token, which never reach the limits above, by
 * address. Only those: behind the same address (an office) who is logged in goes on working.
 * True when the answer was given here.
 */
export function createRefusalLimiter(perMinute: number) {
  const windows = new MinuteWindows(perMinute);
  return async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const retryAfter = windows.hit(networkOf(req.ip));
    if (retryAfter === null) return false;
    await tooMany(reply, retryAfter);
    return true;
  };
}

/**
 * Options of the per-user limit. It runs after authentication (preHandler), so it keys on the
 * authenticated user rather than on the IP shared by a whole office.
 */
export function buildRateLimitOptions(options: RateLimitOptions): RateLimitPluginOptions {
  return {
    global: true,
    hook: 'preHandler',
    timeWindow: WINDOW_MS,
    max: (req) =>
      AI_PATHS.has(routeOf(req))
        ? options.aiPerMinute
        : isPage(req)
          ? options.perTenantPerMinute
          : options.perUserPerMinute,
    // The AI endpoint has its own bucket, so heavy AI use does not consume the general quota; the
    // pages too, as wide as an organization: an office opening them together is not an attack.
    keyGenerator: (req) =>
      AI_PATHS.has(routeOf(req))
        ? `ai:${identityKey(req)}`
        : isPage(req)
          ? `page:${identityKey(req)}`
          : identityKey(req),
    allowList: (req) => UNLIMITED_PATHS.has(routeOf(req)),
    errorResponseBuilder: (_req, context) => ({
      statusCode: context.statusCode,
      ...fail('RATE_LIMITED', RATE_LIMITED),
    }),
  };
}
