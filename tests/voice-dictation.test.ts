/**
 * Dictation in the Mini App and in the dashboard: a recording of the person turned into text for a
 * field. Only where the AI assistant is on; at most 8 MB; one hourly count with the voice messages
 * of the chat; plain answers; nothing of the audio or of the text in the logs. The transcription is
 * simulated: the Mistral client has its own tests (chat.voice).
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { TranscriptionError } from '../src/ai/speech/transcriber.js';
import { loadConfig } from '../src/config/config.js';
import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import { LoginService } from '../src/core/identity/login.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import {
  dictate,
  VOICE_MAX_BYTES,
  type VoiceInputError,
  VoiceRateLimiter,
} from '../src/core/voice/voice-input.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import {
  ConversationService,
  VOICE_TOO_MANY,
} from '../src/interface/conversation/conversation.service.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, TEST_AUTH_SECRET, testPrincipals } from './helpers/auth.js';

import type { Tenant } from '../src/core/tenant/tenant.store.js';
import type { PrismaClient } from '@prisma/client';

const AUDIO = Buffer.from('OggS (registrazione di prova)');

describe('the rules of dictation', () => {
  const input = {
    tenantId: 't-1',
    userId: 'u-1',
    aiOn: true,
    audio: AUDIO,
    fileName: 'dettatura.webm',
    mimeType: 'audio/webm;codecs=opus',
  };

  it('gives back the text in one line, sending the audio without its codec', async () => {
    const transcribe = vi
      .fn()
      .mockResolvedValue({ text: '  irrigato   il  campo nord ', seconds: 3 });
    const result = await dictate({ transcribe, limiter: new VoiceRateLimiter() }, input);
    expect(result).toEqual({ text: 'irrigato il campo nord' });
    expect(transcribe).toHaveBeenCalledWith({
      tenantId: 't-1',
      userId: 'u-1',
      audio: AUDIO,
      fileName: 'dettatura.webm',
      mimeType: 'audio/webm',
    });
  });

  it('refuses without the AI assistant, what is not audio, the empty and the too long', async () => {
    const transcribe = vi.fn();
    const deps = { transcribe, limiter: new VoiceRateLimiter() };
    const code = (p: Promise<unknown>) =>
      p.then(
        () => 'ok',
        (e: unknown) => (e as VoiceInputError).code,
      );
    expect(await code(dictate(deps, { ...input, aiOn: false }))).toBe('VOICE_INPUT_OFF');
    expect(await code(dictate(deps, { ...input, mimeType: 'application/pdf' }))).toBe(
      'VOICE_INPUT_NOT_AUDIO',
    );
    expect(await code(dictate(deps, { ...input, audio: Buffer.alloc(0) }))).toBe(
      'VOICE_INPUT_EMPTY',
    );
    expect(await code(dictate(deps, { ...input, audio: Buffer.alloc(VOICE_MAX_BYTES + 1) }))).toBe(
      'VOICE_INPUT_TOO_LONG',
    );
    expect(transcribe).not.toHaveBeenCalled();
  });

  it('logs only the kind of failure and the status, never the audio or the text', async () => {
    const log = { error: vi.fn() };
    const failing = vi
      .fn()
      .mockRejectedValue(new TranscriptionError('Transcription refused (HTTP 422)', 422));
    await expect(
      dictate({ transcribe: failing, limiter: new VoiceRateLimiter(), log }, input),
    ).rejects.toMatchObject({ code: 'VOICE_INPUT_FAILED', statusCode: 502 });
    expect(log.error.mock.calls[0]?.[0]).toEqual({
      error: 'TranscriptionError',
      status: 422,
      mimeType: 'audio/webm',
      channel: 'dictation',
    });
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('OggS');

    const silent = vi.fn().mockResolvedValue({ text: ' ', seconds: 2 });
    await expect(
      dictate({ transcribe: silent, limiter: new VoiceRateLimiter() }, input),
    ).rejects.toMatchObject({ code: 'VOICE_INPUT_EMPTY' });
  });

  it('counts the dictation and the voice messages of the chat together, per person', async () => {
    const limiter = new VoiceRateLimiter(2);
    const transcribe = vi.fn().mockResolvedValue({ text: 'ciao', seconds: 1 });
    await dictate({ transcribe, limiter }, input);
    await dictate({ transcribe, limiter }, input);

    // The chat of the same person shares the count: its voice message is over the limit.
    const tenant = { id: 't-1', name: 'Cooperativa', disabledFeatures: [] } as unknown as Tenant;
    const chat = new ConversationService(
      {
        practiceService: { executeCommand: vi.fn() },
        handleMessage: vi.fn().mockResolvedValue('risposta AI'),
        transcribeVoice: transcribe,
        voiceLimiter: limiter,
      },
      {
        name: 'telegram',
        identity: {
          resolve: () =>
            Promise.resolve({ tenant, userId: 'u-1', role: 'MEMBER', customPermissions: null }),
        },
      },
    );
    const replies: string[] = [];
    await chat.handle(
      {
        senderId: '1',
        text: '',
        voice: {
          duration: 2,
          fileName: 'voice.ogg',
          mimeType: 'audio/ogg',
          download: () => Promise.resolve(AUDIO),
        },
      },
      (t) => {
        replies.push(t);
        return Promise.resolve();
      },
    );
    expect(replies).toEqual([VOICE_TOO_MANY]);
    await expect(dictate({ transcribe, limiter }, input)).rejects.toMatchObject({
      code: 'VOICE_INPUT_TOO_MANY',
      statusCode: 429,
    });
    // Another person has a count of their own.
    await expect(dictate({ transcribe, limiter }, { ...input, userId: 'u-2' })).resolves.toEqual({
      text: 'ciao',
    });
  });
});

const DATABASE_URL = process.env.DATABASE_URL;

describe.runIf(Boolean(DATABASE_URL))('dictation over HTTP', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let off: ReturnType<typeof buildServer>;
  const org = { on: '', aiOff: '' };
  const people = { on: '', aiOff: '' };
  const transcribe = vi.fn().mockResolvedValue({ text: 'potatura del vigneto finita', seconds: 4 });
  const log = { error: vi.fn() };

  const multipart = (file: { name: string; type: string; content: Buffer } | null) => {
    const boundary = `----dettatura${run}`;
    const parts = file
      ? [
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\n` +
              `Content-Type: ${file.type}\r\n\r\n`,
          ),
          file.content,
          Buffer.from(`\r\n--${boundary}--\r\n`),
        ]
      : [
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="note"\r\n\r\nniente\r\n--${boundary}--\r\n`,
          ),
        ];
    return {
      payload: Buffer.concat(parts),
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    };
  };

  const send = (
    server: ReturnType<typeof buildServer>,
    who: keyof typeof org,
    file: { name: string; type: string; content: Buffer } | null = {
      name: 'dettatura.webm',
      type: 'audio/webm',
      content: AUDIO,
    },
  ) => {
    const body = multipart(file);
    return server.inject({
      method: 'POST',
      url: '/voice/transcriptions',
      headers: { ...authHeaders(org[who], people[who], 'MEMBER'), ...body.headers },
      payload: body.payload,
    });
  };

  const server = (dictation: boolean) => {
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3021',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-dictation',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      ...TEST_AUTH_ENV,
    });
    const practices = new PracticeApplicationService(prisma);
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    return buildServer(cfg, createLogger(cfg), {
      principals: testPrincipals(prisma),
      prisma,
      login: new LoginService(prisma, new SimulatedEmailSender(), TEST_AUTH_SECRET, {
        exposeCodes: true,
        webUrl: 'https://app.sinfonia.test/',
      }),
      practiceService: practices,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService: practices }),
      contextService: new ContextService(practices),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
      ...(dictation ? { dictation: { transcribe, limiter: new VoiceRateLimiter(), log } } : {}),
    });
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.on = (
      await tenants.createTenant({ name: `Dettatura ${run} (dato di prova)`, module: 'agri' })
    ).id;
    org.aiOff = (
      await tenants.createTenant({ name: `Senza IA ${run} (dato di prova)`, module: 'agri' })
    ).id;
    await prisma.tenant.update({
      where: { id: org.aiOff },
      data: { disabledFeatures: ['ai_chat'] },
    });
    people.on = (
      await users.createUser(org.on, { email: `detta-${run}@voice.local`, role: 'MEMBER' })
    ).id;
    people.aiOff = (
      await users.createUser(org.aiOff, { email: `noia-${run}@voice.local`, role: 'MEMBER' })
    ).id;
    app = server(true);
    off = server(false);
    await Promise.all([app.ready(), off.ready()]);
  });

  afterAll(async () => {
    await app?.close();
    await off?.close();
    await prisma?.$disconnect();
  });

  it('turns the recording into text for the person of the session', async () => {
    const res = await send(app, 'on');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true, data: { text: 'potatura del vigneto finita' } });
    expect(transcribe).toHaveBeenLastCalledWith({
      tenantId: org.on,
      userId: people.on,
      audio: AUDIO,
      fileName: 'dettatura.webm',
      mimeType: 'audio/webm',
    });
  });

  it('tells the dashboard and the Mini App whether to show the button', async () => {
    const me = async (server: ReturnType<typeof buildServer>, who: keyof typeof org) =>
      (
        await server.inject({
          method: 'GET',
          url: '/auth/me',
          headers: authHeaders(org[who], people[who], 'MEMBER'),
        })
      ).json<{ data: { current: { voiceInput: boolean } } }>().data.current.voiceInput;
    expect(await me(app, 'on')).toBe(true);
    expect(await me(app, 'aiOff')).toBe(false);
    expect(await me(off, 'on')).toBe(false);
  });

  it('refuses without the AI assistant, without a session, or when not on the server', async () => {
    const calls = transcribe.mock.calls.length;
    const aiOff = await send(app, 'aiOff');
    expect(aiOff.statusCode).toBe(403);
    expect(aiOff.json<{ error: { code: string; message: string } }>().error.code).toBe(
      'VOICE_INPUT_OFF',
    );

    const body = multipart({ name: 'a.webm', type: 'audio/webm', content: AUDIO });
    const anonymous = await app.inject({
      method: 'POST',
      url: '/voice/transcriptions',
      headers: body.headers,
      payload: body.payload,
    });
    expect(anonymous.statusCode).toBe(401);

    expect((await send(off, 'on')).statusCode).toBe(404);
    expect(transcribe.mock.calls.length).toBe(calls);
  });

  it('answers plainly to what is not a recording, to nothing and to too much', async () => {
    const pdf = await send(app, 'on', {
      name: 'a.pdf',
      type: 'application/pdf',
      content: Buffer.from('%PDF'),
    });
    expect(pdf.statusCode).toBe(415);
    expect(pdf.json<{ error: { code: string; message: string } }>().error.message).toContain(
      'non è una registrazione audio',
    );

    const none = await send(app, 'on', null);
    expect(none.statusCode).toBe(422);

    const big = await send(app, 'on', {
      name: 'a.webm',
      type: 'audio/webm',
      content: Buffer.alloc(VOICE_MAX_BYTES + 10),
    });
    expect(big.statusCode).toBe(413);
    expect(big.json<{ error: { code: string; message: string } }>().error.message).toContain(
      'al massimo 2 minuti',
    );
  });

  it('says when the transcription failed, without the text in the logs', async () => {
    transcribe.mockRejectedValueOnce(new TranscriptionError('Transcription timeout'));
    const res = await send(app, 'on');
    expect(res.statusCode).toBe(502);
    expect(res.json<{ error: { code: string; message: string } }>().error.message).toContain(
      'Non sono riuscito a trascrivere',
    );
    expect(log.error).toHaveBeenLastCalledWith(
      expect.objectContaining({ error: 'TranscriptionError', channel: 'dictation' }),
      'Voice transcription failed',
    );
  });
});
