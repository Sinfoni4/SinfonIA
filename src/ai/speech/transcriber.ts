/**
 * Fase c: speech to text for the voice messages of the chat. The audio is sent to the provider and
 * kept only in memory: never written to disk, to the database or to the logs.
 */

export type Transcription = {
  /** What was said; empty when no words were heard. */
  text: string;
  /** Seconds of audio processed (for usage), from the provider or the channel. */
  seconds: number;
};

export interface Transcriber {
  transcribe(
    audio: Buffer,
    file: {
      fileName: string;
      mimeType: string;
      /** SPE F5b: terms expected in the recording, to spell them right (`context_bias`). */
      hints?: readonly string[];
    },
  ): Promise<Transcription>;
}

/** A refusal or a failure of the provider: only the HTTP status, never the audio or the text. */
export class TranscriptionError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'TranscriptionError';
  }
}

export const DEFAULT_TRANSCRIBE_MODEL = 'voxtral-mini-transcribe-3';
const MISTRAL_TRANSCRIPTIONS_URL = 'https://api.mistral.ai/v1/audio/transcriptions';
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_HINTS = 100;

type MistralTranscription = {
  text?: unknown;
  usage?: { prompt_audio_seconds?: unknown };
};

/**
 * Mistral (Voxtral) transcription, `POST /v1/audio/transcriptions` with the file as multipart and
 * the language pinned to Italian. Served from the EU, like the chat model.
 */
export function createMistralTranscriber(config: {
  apiKey: string;
  model?: string;
  language?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Transcriber {
  const doFetch = config.fetchImpl ?? fetch;
  return {
    async transcribe(audio, file) {
      const form = new FormData();
      form.append('model', config.model ?? DEFAULT_TRANSCRIBE_MODEL);
      form.append('language', config.language ?? 'it');
      // One entry per term, as in the documentation of the provider (24/12/2026).
      for (const hint of (file.hints ?? []).slice(0, MAX_HINTS)) form.append('context_bias', hint);
      form.append(
        'file',
        new Blob([new Uint8Array(audio)], { type: file.mimeType }),
        file.fileName,
      );
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      let res: Response;
      try {
        res = await doFetch(MISTRAL_TRANSCRIPTIONS_URL, {
          method: 'POST',
          headers: { authorization: `Bearer ${config.apiKey}` },
          body: form,
          signal: controller.signal,
        });
      } catch (err: unknown) {
        const aborted = err instanceof Error && err.name === 'AbortError';
        throw new TranscriptionError(
          aborted ? 'Transcription timeout' : 'Transcription unreachable',
        );
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) {
        // The body can quote the request: only the status goes on.
        await res.body?.cancel().catch(() => undefined);
        throw new TranscriptionError(`Transcription refused (HTTP ${res.status})`, res.status);
      }
      const body = (await res.json().catch(() => null)) as MistralTranscription | null;
      if (!body || typeof body.text !== 'string') {
        throw new TranscriptionError('Transcription without text', res.status);
      }
      const seconds = body.usage?.prompt_audio_seconds;
      return {
        text: body.text.trim(),
        seconds: typeof seconds === 'number' && seconds >= 0 ? seconds : 0,
      };
    },
  };
}
