import { z } from 'zod';

import { DocumentWorker } from '../../../ai/ocr/document-worker.js';
import { PerceptionError } from '../../../ai/perception/errors.js';
import { detectMedia } from '../../../ai/perception/intake/detect.js';
import { checkPhoto } from '../../../ai/perception/intake/photo-check.js';
import {
  createJob,
  getDraft,
  getJob,
  type IntakeDeps,
  type IntakeFile,
  type PerceptionActor,
} from '../../../ai/perception/jobs/jobs.service.js';
import { PhotoWorker } from '../../../ai/perception/vision/photo-reader.js';
import { qualityView } from '../../../ai/perception/vision/quality.js';
import { defaultStorageService } from '../../../data/storage/storage.service.js';
import { requirePermission } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import type { Permission } from '../../../core/authz/permissions.js';
import type { StorageService } from '../../../data/storage/storage.service.js';
import type { PerceptionChannel, PerceptionMode, PrismaClient } from '@prisma/client';
import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

/**
 * SPE F1b (ADR-006): the API v1 of the perception engine. Registered only with
 * PERCEPTION_API=true. A job is recorded and queued; F2a reads it in the background (outbox).
 *
 * Permissions: sending files is `document.create` of the organization, reading jobs and drafts
 * `document.read` (own scope: only the own jobs). The schemas of the domain modules bring their
 * own permissions and the delegations in F2.
 */
export type PerceptionRoutesDeps = {
  prisma: PrismaClient;
  storage?: StorageService;
  maxFileBytes: number;
  maxFiles: number;
  maxPages: number;
  mode?: PerceptionMode;
  /** Tests: the page count of a PDF without the worker thread. */
  countPdfPages?: (content: Buffer) => Promise<number>;
  /** SPE F5b: the transcriber and the model that copies the fields; without them, no voice. */
  voice?: IntakeDeps['voice'];
  copy?: IntakeDeps['copy'];
};

const IdParams = z.object({ id: z.string().uuid() });
const CHANNELS = ['web', 'tma', 'telegram_bot', 'whatsapp', 'email', 'api'] as const;
const ROLES = [
  'invoice',
  'document',
  'product_label',
  'machine_plate',
  'receipt',
  'environment',
  'site',
  'dictation',
] as const;
const Fields = z
  .object({
    channel: z.enum(CHANNELS).default('api'),
    schemaId: z
      .string()
      .regex(/^[a-z]+(\.[a-z_]+)+\.v\d+$/, 'Schema come «dominio.nome.v1»')
      .optional(),
    capturedAt: z.iso.datetime({ offset: true }).optional(),
    role: z.enum(ROLES).optional(),
    screenHints: z
      .string()
      .max(4000)
      .transform((v, ctx) => {
        try {
          return z.record(z.string().max(60), z.string().max(200)).parse(JSON.parse(v));
        } catch {
          ctx.addIssue({ code: 'custom', message: 'screenHints: un oggetto JSON di testi brevi' });
          return z.NEVER;
        }
      })
      .optional(),
  })
  .strict();
const IdempotencyKey = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[\x21-\x7e]+$/, 'Idempotency-Key: solo caratteri ASCII visibili');

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

export const perceptionRoutes: FastifyPluginCallback<PerceptionRoutesDeps> = (app, deps, done) => {
  const db = deps.prisma;
  let worker: DocumentWorker | undefined;
  // Its thread starts with the first photo.
  const photos = new PhotoWorker();
  const intake: IntakeDeps = {
    storage: deps.storage ?? defaultStorageService,
    mode: deps.mode ?? 'LOCAL_ONLY',
    photos,
    ...(deps.voice ? { voice: deps.voice } : {}),
    ...(deps.copy ? { copy: deps.copy } : {}),
    countPdfPages:
      deps.countPdfPages ??
      (async (content) => {
        worker ??= new DocumentWorker();
        const read = await worker.extract(content, {
          maxPages: 0,
          minTextChars: Number.MAX_SAFE_INTEGER,
        });
        return read.totalPages;
      }),
  };
  app.addHook('onClose', async () => {
    await Promise.all([worker?.terminate(), photos.terminate()]);
  });
  const limits = {
    maxFiles: deps.maxFiles,
    maxPages: deps.maxPages,
    maxFileBytes: deps.maxFileBytes,
  };
  const create = { config: { permission: 'document.create' as Permission } };
  const read = { config: { permission: 'document.read' as Permission } };

  const actorOf = (req: FastifyRequest, permission: Permission): PerceptionActor => {
    const grant = requirePermission(req, permission);
    return {
      orgId: grant.principal.tenantId,
      userId: grant.principal.userId,
      readAll: grant.scope === 'tenant',
      principal: grant.principal,
    };
  };

  /** The files (parts named «file») and the text fields of a multipart request. */
  const readUpload = async (req: FastifyRequest) => {
    if (!req.isMultipart()) {
      throw new PerceptionError(
        'Invia i file come multipart/form-data, campo «file»',
        'PERCEPTION_MULTIPART_REQUIRED',
        415,
      );
    }
    const files: IntakeFile[] = [];
    const fields: Record<string, string> = {};
    try {
      for await (const part of req.parts({
        limits: { files: deps.maxFiles, fileSize: deps.maxFileBytes, fields: 8, fieldSize: 4096 },
      })) {
        if (part.type === 'file') {
          if (part.fieldname !== 'file') {
            await part.toBuffer();
            continue;
          }
          files.push({ fileName: part.filename || 'file', content: await part.toBuffer() });
        } else if (typeof part.value === 'string') {
          fields[part.fieldname] = part.value;
        }
      }
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code === 'FST_FILES_LIMIT') {
        throw new PerceptionError(
          `Al massimo ${deps.maxFiles} file per volta`,
          'PERCEPTION_TOO_MANY_FILES',
          413,
        );
      }
      if (code === 'FST_REQ_FILE_TOO_LARGE') {
        throw new PerceptionError('Un file è vuoto o troppo grande', 'PERCEPTION_FILE_SIZE', 413);
      }
      throw err;
    }
    return { files, fields: Fields.parse(fields) };
  };

  app.post(
    '/v1/perception/jobs',
    { ...create, bodyLimit: deps.maxFiles * deps.maxFileBytes + 64 * 1024 },
    async (req, reply) => {
      try {
        const actor = actorOf(req, 'document.create');
        const header = req.headers['idempotency-key'];
        const idempotencyKey =
          header === undefined
            ? undefined
            : IdempotencyKey.parse(Array.isArray(header) ? header[0] : header);
        const { files, fields } = await readUpload(req);
        const result = await createJob(
          db,
          actor,
          {
            channel: fields.channel.toUpperCase() as PerceptionChannel,
            ...(fields.schemaId ? { schemaId: fields.schemaId } : {}),
            ...(fields.capturedAt ? { capturedAt: new Date(fields.capturedAt) } : {}),
            ...(fields.role ? { role: fields.role } : {}),
            ...(fields.screenHints ? { screenHints: fields.screenHints } : {}),
            ...(idempotencyKey ? { idempotencyKey } : {}),
            files,
          },
          limits,
          intake,
        );
        return reply.status(result.replayed ? 200 : 201).send(ok(result.job));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  // SPE F6a: whether a photo can be read, before sending it with the others. Nothing is stored.
  app.post(
    '/v1/perception/media/quality-check',
    { ...create, bodyLimit: deps.maxFileBytes + 64 * 1024 },
    async (req, reply) => {
      try {
        actorOf(req, 'document.create');
        const { files } = await readUpload(req);
        if (files.length !== 1) {
          throw new PerceptionError('Invia una foto per volta', 'PERCEPTION_ONE_PHOTO');
        }
        const [{ content }] = files;
        const media = content.length > 0 ? detectMedia(content) : null;
        if (media?.kind !== 'IMAGE') {
          throw new PerceptionError(
            'Serve una foto: JPEG, PNG o WebP',
            'PERCEPTION_NOT_A_PHOTO',
            415,
          );
        }
        const { quality } = await checkPhoto(content, media.mimeType, photos);
        return reply.send(ok(qualityView(quality)));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );

  app.get('/v1/perception/jobs/:id', read, async (req, reply) => {
    try {
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await getJob(db, actorOf(req, 'document.read'), id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  app.get('/v1/perception/drafts/:id', read, async (req, reply) => {
    try {
      const { id } = IdParams.parse(req.params);
      return reply.send(ok(await getDraft(db, actorOf(req, 'document.read'), id)));
    } catch (err: unknown) {
      return sendError(reply, err);
    }
  });

  done();
};
