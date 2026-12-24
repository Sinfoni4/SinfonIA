import { randomUUID } from 'node:crypto';

import { recordUsage } from '../usage/usage.service.js';

import type { Transcriber } from '../../ai/speech/transcriber.js';
import type { PrismaClient } from '@prisma/client';

export type VoiceInput = {
  tenantId: string;
  userId: string;
  audio: Buffer;
  fileName: string;
  mimeType: string;
  /** The duration given by the channel, used when the provider gives none. */
  duration?: number;
  /** SPE F5b: public terms that help the transcription. */
  hints?: readonly string[];
};

/**
 * Fase c: a voice message of the chat turned into text, with its seconds recorded as usage of the
 * organization (AUDIO_SECONDS). Nothing of the audio or of the text is stored.
 */
export function createVoiceTranscription(
  prisma: PrismaClient,
  transcriber: Transcriber,
): (input: VoiceInput) => Promise<{ text: string; seconds: number }> {
  return async (input) => {
    const result = await transcriber.transcribe(input.audio, {
      fileName: input.fileName,
      mimeType: input.mimeType,
      ...(input.hints?.length ? { hints: input.hints } : {}),
    });
    const seconds = Math.ceil(result.seconds || input.duration || 0);
    await recordUsage(prisma, [
      {
        key: `audio.seconds:${randomUUID()}`,
        tenantId: input.tenantId,
        userId: input.userId,
        kind: 'AUDIO_SECONDS',
        quantity: seconds,
      },
    ]);
    return { text: result.text, seconds };
  };
}
