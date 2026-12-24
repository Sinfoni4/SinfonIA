import { featureEnabled } from '../../../core/features/features.js';
import { PerceptionError } from '../errors.js';
import { canCopy, copyFields, type CopiedValue, type CopyDeps } from '../extract/copied-fields.js';

import type { PrismaLike } from '../../../data/types/prisma.js';
import type { VoiceCopy } from '../schemas/index.js';
import type { PerceptionMode } from '@prisma/client';

/**
 * SPE F5b: a voice message of a job. It is transcribed at once, while the request is open, with
 * the transcriber of the chat and its limits; the pieces of the sentence that say the fields are
 * copied, and neither the audio nor the whole text is kept anywhere.
 * Where voice may not be read (`local_only`, or off for the organization) nothing leaves the
 * server and the reason is kept (ADR-007). When the service does not answer the request is
 * refused: without the audio there is nothing to try again, so the person repeats the message.
 */

/** The transcriber of the server with its limits, given by the application (core/voice). */
export type VoiceDeps = {
  transcribe(input: {
    tenantId: string;
    userId: string;
    audio: Buffer;
    fileName: string;
    mimeType: string;
    hints?: string[];
  }): Promise<{ text: string; seconds: number }>;
  /** Counts one more transcription of the person; false when the hour is full. */
  take(userId: string): boolean;
  maxBytes: number;
  maxSeconds: number;
  model: string;
};

export type VoiceContext = {
  mode: PerceptionMode;
  settings: { asr: boolean; llm: boolean } | null;
};

export type VoiceRead = {
  readBy: 'voxtral' | 'none';
  reason: string;
  durationMs: number;
  model: string | null;
  seconds: number | null;
  /** The pieces copied; null when the voice was not read. */
  said: CopiedValue[] | null;
};

/** Whether the organization has the AI assistant on. */
export async function assistantOn(db: PrismaLike, orgId: string): Promise<boolean> {
  const tenant = await db.tenant.findUnique({
    where: { id: orgId },
    select: { disabledFeatures: true },
  });
  return Boolean(tenant) && featureEnabled(tenant!.disabledFeatures, 'ai_chat');
}

const MODE_BLOCKS: Partial<Record<PerceptionMode, string>> = {
  LOCAL_ONLY: 'mode=local_only',
  SELF_HOSTED: 'mode=self_hosted;sidecar_not_available',
};

/** Why a text may not go to the model, or null when it may. */
export async function copyBlocked(
  db: PrismaLike,
  orgId: string,
  ctx: { mode: PerceptionMode; llm: boolean },
  copy: CopyDeps | undefined,
): Promise<string | null> {
  const mode = MODE_BLOCKS[ctx.mode];
  if (mode) return mode;
  if (!copy || !canCopy(copy)) return 'llm_unavailable_server';
  if (!ctx.llm) return 'llm_disabled_org';
  return (await assistantOn(db, orgId)) ? null : 'assistant_disabled_org';
}

export async function readVoice(
  db: PrismaLike,
  input: {
    orgId: string;
    userId: string;
    file: { content: Buffer; mimeType: string };
    copy: VoiceCopy | undefined;
  },
  ctx: VoiceContext,
  deps: { voice?: VoiceDeps; copy?: CopyDeps; clock?: () => number },
): Promise<VoiceRead> {
  const blocked =
    MODE_BLOCKS[ctx.mode] ??
    (!input.copy ? 'schema_without_voice' : null) ??
    (!deps.voice ? 'asr_unavailable_server' : null) ??
    (!ctx.settings?.asr ? 'asr_disabled_org' : null) ??
    (await copyBlocked(
      db,
      input.orgId,
      { mode: ctx.mode, llm: ctx.settings?.llm ?? false },
      deps.copy,
    ));
  if (blocked) {
    return {
      readBy: 'none',
      reason: blocked,
      durationMs: 0,
      model: null,
      seconds: null,
      said: null,
    };
  }
  const voice = deps.voice!;
  const spec = input.copy!;
  const tooLong = () =>
    new PerceptionError(
      `Il messaggio vocale è troppo lungo: al massimo ${voice.maxSeconds} secondi`,
      'PERCEPTION_VOICE_TOO_LONG',
      413,
    );
  if (input.file.content.length > voice.maxBytes) throw tooLong();
  const hints = await spec.hints?.(db);
  if (!voice.take(input.userId)) {
    throw new PerceptionError(
      'Hai mandato molti messaggi vocali nell’ultima ora: per ora scrivi i dati',
      'PERCEPTION_VOICE_TOO_MANY',
      429,
    );
  }

  const clock = deps.clock ?? Date.now;
  const started = clock();
  let heard: { text: string; seconds: number };
  try {
    heard = await voice.transcribe({
      tenantId: input.orgId,
      userId: input.userId,
      audio: input.file.content,
      // Never the name given by the person: it may say who or where.
      fileName: `vocale.${input.file.mimeType.split('/')[1] ?? 'bin'}`,
      mimeType: input.file.mimeType,
      ...(hints?.length ? { hints } : {}),
    });
  } catch {
    throw new PerceptionError(
      'Non sono riuscito a trascrivere il messaggio vocale: ripetilo tra poco o scrivi i dati',
      'PERCEPTION_VOICE_FAILED',
      502,
    );
  }
  if (heard.seconds > voice.maxSeconds) throw tooLong();
  const sentence = heard.text.replace(/\s+/g, ' ').trim();
  if (!sentence) {
    throw new PerceptionError(
      'Nel messaggio vocale non ho sentito parole: ripetilo',
      'PERCEPTION_VOICE_EMPTY',
      422,
    );
  }
  const copied = await copyFields(deps.copy!, {
    tenantId: input.orgId,
    userId: input.userId,
    fields: spec.fields,
    text: sentence,
    what: spec.what,
    action: 'perception_voice',
  });
  if (!copied) {
    throw new PerceptionError(
      'Non sono riuscito a ricavare i dati dal messaggio vocale: ripetilo o scrivi i dati',
      'PERCEPTION_VOICE_NOT_UNDERSTOOD',
      502,
    );
  }
  return {
    readBy: 'voxtral',
    reason: 'mode=cloud_eu;audio_not_stored',
    durationMs: Math.max(0, Math.round(clock() - started)),
    model: voice.model,
    seconds: heard.seconds,
    said: spec.complete ? spec.complete(copied.values, sentence) : copied.values,
  };
}
