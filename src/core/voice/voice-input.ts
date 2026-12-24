/**
 * The rules shared by the voice messages of the chat (Fase c) and the dictation of the Mini App and
 * of the dashboard: the limits, the hourly count per person (one for both) and the cleaning of the
 * transcribed text. Nothing of the audio or of the text is stored or logged here.
 */
export const VOICE_MAX_SECONDS = 120;
export const VOICE_MAX_BYTES = 8 * 1024 * 1024;
export const VOICE_PER_HOUR = 30;
export const VOICE_TEXT_MAX = 2000;

const HOUR_MS = 3_600_000;

/** At most VOICE_PER_HOUR transcriptions per person in the last hour, chat and dictation together. */
export class VoiceRateLimiter {
  private readonly times = new Map<string, number[]>();

  constructor(private readonly perHour = VOICE_PER_HOUR) {}

  /** Counts one more for the person; false (and nothing counted) when the hour is full. */
  take(userId: string, now = Date.now()): boolean {
    const recent = (this.times.get(userId) ?? []).filter((t) => now - t < HOUR_MS);
    if (recent.length >= this.perHour) {
      this.times.set(userId, recent);
      return false;
    }
    this.times.set(userId, [...recent, now]);
    return true;
  }
}

/** One line of text, without repeated spaces, cut to VOICE_TEXT_MAX characters. */
export function cleanTranscript(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, VOICE_TEXT_MAX);
}

export type VoiceInputCode =
  | 'VOICE_INPUT_OFF'
  | 'VOICE_INPUT_NOT_AUDIO'
  | 'VOICE_INPUT_TOO_LONG'
  | 'VOICE_INPUT_TOO_MANY'
  | 'VOICE_INPUT_FAILED'
  | 'VOICE_INPUT_EMPTY';

const ANSWERS: Record<VoiceInputCode, { statusCode: number; message: string }> = {
  VOICE_INPUT_OFF: {
    statusCode: 403,
    message:
      'La dettatura funziona con l’assistente IA, che non è attivo per la tua organizzazione: scrivi il testo.',
  },
  VOICE_INPUT_NOT_AUDIO: {
    statusCode: 415,
    message: 'Il file ricevuto non è una registrazione audio.',
  },
  VOICE_INPUT_TOO_LONG: {
    statusCode: 413,
    message: 'La registrazione è troppo lunga: al massimo 2 minuti.',
  },
  VOICE_INPUT_TOO_MANY: {
    statusCode: 429,
    message: 'Hai dettato molte volte nell’ultima ora: per ora scrivi il testo.',
  },
  VOICE_INPUT_FAILED: {
    statusCode: 502,
    message:
      'Non sono riuscito a trascrivere la registrazione: riprova tra poco o scrivi il testo.',
  },
  VOICE_INPUT_EMPTY: {
    statusCode: 422,
    message: 'Nella registrazione non ho sentito parole: riprova.',
  },
};

/** A dictation refused or failed, with the plain answer for the person. */
export class VoiceInputError extends Error {
  readonly statusCode: number;

  constructor(readonly code: VoiceInputCode) {
    super(ANSWERS[code].message);
    this.name = 'VoiceInputError';
    this.statusCode = ANSWERS[code].statusCode;
  }
}

export type TranscribeVoice = (input: {
  tenantId: string;
  userId: string;
  audio: Buffer;
  fileName: string;
  mimeType: string;
  duration?: number;
  hints?: readonly string[];
}) => Promise<{ text: string; seconds: number }>;

/**
 * SPE F5b: the same transcription, limits and hourly count for the voice messages of the
 * perception engine, which does not import this module (ADR-002).
 */
export function perceptionVoice(input: {
  transcribe: TranscribeVoice;
  limiter: VoiceRateLimiter;
  model: string;
}) {
  return {
    transcribe: async (voice: Parameters<TranscribeVoice>[0]) => {
      const { text, seconds } = await input.transcribe(voice);
      return { text: cleanTranscript(text), seconds };
    },
    take: (userId: string) => input.limiter.take(userId),
    maxBytes: VOICE_MAX_BYTES,
    maxSeconds: VOICE_MAX_SECONDS,
    model: input.model,
  };
}

export type DictationDeps = {
  transcribe: TranscribeVoice;
  limiter: VoiceRateLimiter;
  log?: { error: (obj: object, msg: string) => void };
};

/**
 * The dictation of a text field: the recording of the person turned into text, which goes back
 * into the field to be read before saving. Only where the AI assistant is on.
 */
export async function dictate(
  deps: DictationDeps,
  input: {
    tenantId: string;
    userId: string;
    aiOn: boolean;
    audio: Buffer;
    fileName: string;
    mimeType: string;
    requestId?: string;
  },
): Promise<{ text: string }> {
  if (!input.aiOn) throw new VoiceInputError('VOICE_INPUT_OFF');
  if (!/^audio\/[\w.+-]+$/i.test(input.mimeType.split(';')[0]?.trim() ?? '')) {
    throw new VoiceInputError('VOICE_INPUT_NOT_AUDIO');
  }
  if (input.audio.length === 0) throw new VoiceInputError('VOICE_INPUT_EMPTY');
  if (input.audio.length > VOICE_MAX_BYTES) throw new VoiceInputError('VOICE_INPUT_TOO_LONG');
  if (!deps.limiter.take(input.userId)) throw new VoiceInputError('VOICE_INPUT_TOO_MANY');
  let text: string;
  try {
    const result = await deps.transcribe({
      tenantId: input.tenantId,
      userId: input.userId,
      audio: input.audio,
      fileName: input.fileName,
      mimeType: input.mimeType.split(';')[0].trim(),
    });
    text = cleanTranscript(result.text);
  } catch (err: unknown) {
    // The HTTP status of a refusal (e.g. a format not accepted), never the audio or the text.
    const status = (err as { status?: unknown } | null)?.status;
    deps.log?.error(
      {
        error: err instanceof Error ? err.name : 'unknown',
        ...(typeof status === 'number' ? { status } : {}),
        mimeType: input.mimeType.split(';')[0],
        ...(input.requestId ? { requestId: input.requestId } : {}),
        channel: 'dictation',
      },
      'Voice transcription failed',
    );
    throw new VoiceInputError('VOICE_INPUT_FAILED');
  }
  if (!text) throw new VoiceInputError('VOICE_INPUT_EMPTY');
  return { text };
}
