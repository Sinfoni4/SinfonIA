/**
 * Fase c: voice messages in the chat. Transcribed only where the AI assistant is on, within the
 * limits (2 minutes, 30 an hour); the text is shown back and then handled as if written; the
 * failures get a plain answer and never put audio or text in the logs. The Mistral transcriber is
 * checked against a simulated API; the usage of the seconds against the database.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createMistralTranscriber, TranscriptionError } from '../src/ai/speech/transcriber.js';
import { TenantNotLinkedError } from '../src/core/tenant/tenant.errors.js';
import { createVoiceTranscription } from '../src/core/voice/voice-transcription.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { NOT_LINKED_TEXT } from '../src/interface/conversation/chat-link.flow.js';
import {
  ConversationService,
  VIDEO_NOTE_NOT_SUPPORTED,
  VOICE_AI_OFF,
  VOICE_EMPTY,
  VOICE_FAILED,
  VOICE_NOT_SUPPORTED,
  VOICE_PER_HOUR,
  VOICE_TOO_LONG,
  VOICE_TOO_MANY,
} from '../src/interface/conversation/conversation.service.js';
import { parseWebhookPayload } from '../src/interface/whatsapp/whatsapp.channel.js';

import type { Tenant } from '../src/core/tenant/tenant.store.js';
import type {
  ConversationDeps,
  InboundVoice,
} from '../src/interface/conversation/conversation.service.js';
import type { PrismaClient } from '@prisma/client';

const AUDIO = Buffer.from('OggS (audio di prova)');

function setup(
  opts: {
    disabled?: string[];
    transcribe?: ConversationDeps['transcribeVoice'] | null;
    linked?: boolean;
  } = {},
) {
  const tenant = {
    id: 't-1',
    name: 'Cooperativa',
    disabledFeatures: opts.disabled ?? [],
  } as unknown as Tenant;
  const handleMessage = vi.fn().mockResolvedValue('risposta AI');
  const transcribeVoice =
    opts.transcribe === null
      ? undefined
      : (opts.transcribe ??
        vi.fn().mockResolvedValue({ text: 'crea pratica per Mario Rossi', seconds: 4 }));
  const log = { info: vi.fn(), error: vi.fn() };
  const service = new ConversationService(
    {
      practiceService: { executeCommand: vi.fn() },
      handleMessage,
      requestAssistance: vi.fn().mockResolvedValue({ created: true, createdAt: new Date() }),
      log,
      ...(transcribeVoice ? { transcribeVoice } : {}),
    },
    {
      name: 'telegram',
      identity: {
        resolve: () =>
          opts.linked === false
            ? Promise.reject(new TenantNotLinkedError())
            : Promise.resolve({ tenant, userId: 'u-1', role: 'MEMBER', customPermissions: null }),
      },
    },
  );
  const replies: string[] = [];
  const reply = (t: string) => {
    replies.push(t);
    return Promise.resolve();
  };
  const download = vi.fn().mockResolvedValue(AUDIO);
  const voice = (extra: Partial<InboundVoice> = {}) =>
    service.handle(
      {
        senderId: '1',
        text: '',
        voice: { duration: 4, fileName: 'voice.ogg', mimeType: 'audio/ogg', download, ...extra },
      },
      reply,
    );
  return { service, voice, replies, handleMessage, transcribeVoice, download, log };
}

describe('voice messages in the chat', () => {
  it('transcribes, shows the text back and handles it as if written', async () => {
    const c = setup();
    await c.voice();
    expect(c.transcribeVoice).toHaveBeenCalledWith({
      tenantId: 't-1',
      userId: 'u-1',
      audio: AUDIO,
      fileName: 'voice.ogg',
      mimeType: 'audio/ogg',
      duration: 4,
    });
    expect(c.replies[0]).toBe('🎙️ Ho capito: «crea pratica per Mario Rossi»');
    expect(c.handleMessage).toHaveBeenCalledWith(
      'crea pratica per Mario Rossi',
      expect.objectContaining({ tenantId: 't-1', userId: 'u-1' }),
    );
    expect(c.replies.at(-1)).toBe('risposta AI');
  });

  it('follows the commands of the chat too, as a written message would', async () => {
    const c = setup({
      transcribe: vi.fn().mockResolvedValue({ text: '  Parla   con un operatore ', seconds: 2 }),
    });
    await c.voice();
    expect(c.replies[0]).toBe('🎙️ Ho capito: «Parla con un operatore»');
    expect(c.replies[1]).toContain('Su cosa ti serve aiuto?');
    expect(c.handleMessage).not.toHaveBeenCalled();
  });

  it('is off where the AI assistant is off, or where the server has no transcription', async () => {
    const off = setup({ disabled: ['ai_chat'] });
    await off.voice();
    expect(off.replies).toEqual([VOICE_AI_OFF]);
    expect(off.download).not.toHaveBeenCalled();

    const none = setup({ transcribe: null });
    await none.voice();
    expect(none.replies).toEqual([VOICE_NOT_SUPPORTED]);
    expect(none.download).not.toHaveBeenCalled();
  });

  it('asks who is not linked to link first, without downloading', async () => {
    const c = setup({ linked: false });
    await c.voice();
    expect(c.download).not.toHaveBeenCalled();
    expect(c.transcribeVoice).not.toHaveBeenCalled();
    expect(c.replies).toEqual([NOT_LINKED_TEXT]);
  });

  it('refuses a voice message longer than 2 minutes, before or after the download', async () => {
    const long = setup();
    await long.voice({ duration: 121 });
    expect(long.replies).toEqual([VOICE_TOO_LONG]);
    expect(long.download).not.toHaveBeenCalled();

    const big = setup();
    big.download.mockResolvedValue(Buffer.alloc(8 * 1024 * 1024 + 1));
    await big.voice({ duration: undefined });
    expect(big.replies).toEqual([VOICE_TOO_LONG]);
    expect(big.transcribeVoice).not.toHaveBeenCalled();
  });

  it('answers plainly when the transcription fails or hears nothing, with no text in the logs', async () => {
    const failing = setup({
      transcribe: vi
        .fn()
        .mockRejectedValue(new TranscriptionError('Transcription refused (HTTP 422)', 422)),
    });
    await failing.voice();
    expect(failing.replies).toEqual([VOICE_FAILED]);
    expect(failing.handleMessage).not.toHaveBeenCalled();
    expect(failing.log.error.mock.calls[0]?.[0]).toMatchObject({
      error: 'TranscriptionError',
      status: 422,
    });
    expect(JSON.stringify(failing.log.error.mock.calls)).not.toContain('OggS');

    const empty = setup({ transcribe: vi.fn().mockResolvedValue({ text: ' ', seconds: 3 }) });
    await empty.voice();
    expect(empty.replies).toEqual([VOICE_EMPTY]);
  });

  it(`takes at most ${VOICE_PER_HOUR} voice messages an hour from a person`, async () => {
    const c = setup();
    for (let i = 0; i < VOICE_PER_HOUR; i++) await c.voice();
    expect(c.transcribeVoice).toHaveBeenCalledTimes(VOICE_PER_HOUR);
    c.replies.length = 0;
    await c.voice();
    expect(c.replies).toEqual([VOICE_TOO_MANY]);
    expect(c.transcribeVoice).toHaveBeenCalledTimes(VOICE_PER_HOUR);
  });

  it('has its own answer for round video notes', () => {
    expect(VIDEO_NOTE_NOT_SUPPORTED).toContain('videomessaggi non sono supportati');
  });

  it('reads the audio of a WhatsApp message', () => {
    const [message] = parseWebhookPayload({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    id: 'm-1',
                    from: '393331234567',
                    type: 'audio',
                    audio: { id: 'media-1', mime_type: 'audio/ogg; codecs=opus', voice: true },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(message).toMatchObject({
      type: 'audio',
      audio: { id: 'media-1', mimeType: 'audio/ogg; codecs=opus' },
    });
  });
});

describe('the Mistral transcriber', () => {
  const answer = (status: number, body: unknown) =>
    vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));

  it('sends the file in Italian with the model, and reads the text and the seconds', async () => {
    const fetchImpl = answer(200, {
      text: ' Buongiorno, carica la fattura ',
      language: 'it',
      usage: { prompt_audio_seconds: 7 },
    });
    const transcriber = createMistralTranscriber({ apiKey: 'chiave-di-prova', fetchImpl });
    const result = await transcriber.transcribe(AUDIO, {
      fileName: 'voice.ogg',
      mimeType: 'audio/ogg',
    });
    expect(result).toEqual({ text: 'Buongiorno, carica la fattura', seconds: 7 });
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.mistral.ai/v1/audio/transcriptions');
    expect(init.headers).toEqual({ authorization: 'Bearer chiave-di-prova' });
    const form = init.body as FormData;
    expect(form.get('model')).toBe('voxtral-mini-transcribe-3');
    expect(form.get('language')).toBe('it');
    const file = form.get('file') as File;
    expect(file.name).toBe('voice.ogg');
    expect(file.type).toBe('audio/ogg');
    expect(Buffer.from(await file.arrayBuffer())).toEqual(AUDIO);
  });

  it('keeps only the status of a refusal, and says when the answer has no text', async () => {
    const refused = createMistralTranscriber({
      apiKey: 'k',
      fetchImpl: answer(422, { detail: 'formato non valido' }),
    });
    const err = await refused
      .transcribe(AUDIO, { fileName: 'voice.ogg', mimeType: 'audio/ogg' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TranscriptionError);
    expect((err as TranscriptionError).status).toBe(422);
    expect((err as Error).message).not.toContain('formato');

    const blank = createMistralTranscriber({ apiKey: 'k', fetchImpl: answer(200, {}) });
    await expect(
      blank.transcribe(AUDIO, { fileName: 'voice.ogg', mimeType: 'audio/ogg' }),
    ).rejects.toThrow('Transcription without text');
  });

  it('gives up after the timeout', async () => {
    const fetchImpl = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          );
        }),
    );
    const transcriber = createMistralTranscriber({ apiKey: 'k', timeoutMs: 20, fetchImpl });
    await expect(
      transcriber.transcribe(AUDIO, { fileName: 'voice.ogg', mimeType: 'audio/ogg' }),
    ).rejects.toThrow('Transcription timeout');
  });
});

const DATABASE_URL = process.env.DATABASE_URL;

describe.runIf(Boolean(DATABASE_URL))('the seconds of voice messages as usage', () => {
  let prisma: PrismaClient;
  let tenantId = '';
  const run = path.basename(mkdtempSync(path.join(tmpdir(), 'voice-'))).slice(-8);

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    tenantId = (
      await new TenantRepository(prisma).createTenant({
        name: `Azienda vocali ${run} (dato di prova)`,
        module: 'generic',
      })
    ).id;
  });

  afterAll(async () => {
    // The organization stays: its usage events are append-only.
    await prisma?.$disconnect();
  });

  it('records the seconds from the provider, or from the channel when it gives none', async () => {
    const seconds = [6.2, 0];
    const transcribe = createVoiceTranscription(prisma, {
      transcribe: () => Promise.resolve({ text: 'ciao', seconds: seconds.shift()! }),
    });
    const input = {
      tenantId,
      userId: null as unknown as string,
      audio: AUDIO,
      fileName: 'voice.ogg',
      mimeType: 'audio/ogg',
    };
    expect(await transcribe({ ...input, duration: 9 })).toEqual({ text: 'ciao', seconds: 7 });
    expect(await transcribe({ ...input, duration: 9 })).toEqual({ text: 'ciao', seconds: 9 });
    const events = await prisma.usageEvent.findMany({
      where: { tenantId, kind: 'AUDIO_SECONDS' },
      orderBy: { occurredAt: 'asc' },
    });
    expect(events.map((e) => [e.quantity, e.unit])).toEqual([
      [7, 'second'],
      [9, 'second'],
    ]);
  });
});
