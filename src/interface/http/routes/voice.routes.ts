import { featureEnabled } from '../../../core/features/features.js';
import {
  dictate,
  VOICE_MAX_BYTES,
  VoiceInputError,
  type DictationDeps,
} from '../../../core/voice/voice-input.js';
import { requirePrincipal } from '../auth/guards.js';
import { mapErrorToHttp } from '../errors/error-mapper.js';
import { fail, ok } from '../errors/http.errors.js';

import type { FastifyPluginCallback, FastifyReply, FastifyRequest } from 'fastify';

export type VoiceRoutesDeps = DictationDeps;

function sendError(reply: FastifyReply, err: unknown) {
  const mapped = mapErrorToHttp(err, reply.log);
  return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
}

/** The one recording of the request (multipart field "file"), read in memory only. */
async function readRecording(
  req: FastifyRequest,
): Promise<{ audio: Buffer; fileName: string; mimeType: string }> {
  if (!req.isMultipart()) throw new VoiceInputError('VOICE_INPUT_NOT_AUDIO');
  let recording: { audio: Buffer; fileName: string; mimeType: string } | undefined;
  try {
    for await (const part of req.parts({ limits: { fileSize: VOICE_MAX_BYTES, files: 1 } })) {
      if (part.type !== 'file') continue;
      const audio = await part.toBuffer();
      if (part.fieldname === 'file') {
        recording = { audio, fileName: part.filename || 'dettatura', mimeType: part.mimetype };
      }
    }
  } catch (err: unknown) {
    if ((err as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') {
      throw new VoiceInputError('VOICE_INPUT_TOO_LONG');
    }
    throw err;
  }
  if (!recording) throw new VoiceInputError('VOICE_INPUT_EMPTY');
  return recording;
}

/**
 * Dictation in the Mini App and in the dashboard: a recording of the person (at most 2 minutes),
 * transcribed and sent back as text for the field it was dictated in. Nothing is stored; the
 * seconds are recorded as usage of the organization.
 */
export const voiceRoutes: FastifyPluginCallback<VoiceRoutesDeps> = (app, deps, done) => {
  app.post(
    '/voice/transcriptions',
    { config: { permission: 'authenticated' } },
    async (req, reply) => {
      try {
        const principal = requirePrincipal(req);
        const aiOn = featureEnabled(principal.disabledFeatures, 'ai_chat');
        if (!aiOn) throw new VoiceInputError('VOICE_INPUT_OFF');
        const recording = await readRecording(req);
        const result = await dictate(deps, {
          tenantId: principal.tenantId,
          userId: principal.userId,
          aiOn,
          ...recording,
          requestId: req.id,
        });
        return reply.send(ok(result));
      } catch (err: unknown) {
        return sendError(reply, err);
      }
    },
  );
  done();
};
