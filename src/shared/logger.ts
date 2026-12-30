import pino from 'pino';

import { describeError } from './errors.js';

import type { AppConfig } from '../config/config.js';
import type { DestinationStream, LoggerOptions } from 'pino';

/** The address without what comes after «?»: searches hold names, tax codes, plates (V5). */
export const pathOnly = (url: string): string => url.split(/[?#]/, 1)[0] ?? '';

/**
 * What a log keeps of an error: its kind, its code and where it happened. Never the message, which
 * may hold the values it was working on (the database writes the query, the parsers the text).
 */
export function errorForLog(err: unknown): { type: string; code?: string; stack?: string } {
  const { name, code } = describeError(err);
  const frames =
    err instanceof Error
      ? (err.stack ?? '').split('\n').filter((line) => /^\s+at .+:\d+:\d+\)?$/.test(line))
      : [];
  return {
    type: name ?? 'Error',
    ...(code ? { code } : {}),
    ...(frames.length ? { stack: frames.slice(0, 8).join('\n') } : {}),
  };
}

type LoggedRequest = { method?: string; url?: string; host?: string; ip?: string };

export type AppLogger = ReturnType<typeof createLogger>;

export function createLogger(
  config: Pick<AppConfig, 'NODE_ENV' | 'SERVICE_NAME'>,
  /** Where it writes; the standard output when not given. */
  destination?: DestinationStream,
) {
  const options: LoggerOptions = {
    level: config.NODE_ENV === 'production' ? 'info' : 'debug',
    base: {
      service: config.SERVICE_NAME,
      environment: config.NODE_ENV,
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    // Used by Fastify too, for every request and for the errors no route answers.
    serializers: {
      req: (req: LoggedRequest) => ({
        method: req.method,
        url: pathOnly(req.url ?? ''),
        host: req.host,
        remoteAddress: req.ip,
      }),
      err: errorForLog,
    },
    redact: {
      paths: [
        'req.headers.authorization',
        'headers.authorization',
        '*.authorization',
        '*.token',
        '*.apiKey',
        '*.secret',
        '*.password',
        '*.email',
        '*.telegramId',
        '*.artistName',
        '*.input',
        '*.text',
      ],
      censor: '[REDACTED]',
    },
  };
  return destination ? pino(options, destination) : pino(options);
}
