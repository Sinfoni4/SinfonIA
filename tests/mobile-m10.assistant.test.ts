/**
 * SinfonIA Mobile M10: the assistant of the app for the phone writes nothing before a «sì», and
 * understands a deadline said in plain words. The Mini App keeps running an exact command at once.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { ComplianceService } from '../src/core/compliance/compliance.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { createAppChat, type AppChatReply } from '../src/interface/conversation/app-chat.js';
import { parseSpokenDeadline } from '../src/interface/conversation/deadline.sentence.js';
import { buildServer } from '../src/interface/http/server.js';
import { TelegramAdapter } from '../src/interface/telegram/telegram.adapter.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type {
  ChatAnswer,
  ConversationIdentity,
} from '../src/interface/conversation/conversation.service.js';
import type { PrismaClient } from '@prisma/client';

describe('a deadline said in plain words', () => {
  const now = new Date('2026-12-26T10:00:00.000Z');
  const command = (text: string) => {
    const found = parseSpokenDeadline(text, now);
    return found && 'command' in found ? found.command : found;
  };

  it.each([
    ['Crea una scadenza per il DURC il 31 dicembre.', 'nuova scadenza durc 31/12/2026 DURC'],
    ['nuova scadenza durc 31/12/2026 DURC annuale', 'nuova scadenza durc 31/12/2026 DURC annuale'],
    [
      'Ricordami di rinnovare il patentino entro il 3 marzo 2027',
      'nuova scadenza patentino 03/03/2027 Rinnovare il patentino',
    ],
    [
      // Without a year: the next time that day comes.
      'aggiungi scadenza visita medica di prova il 15 gennaio',
      'nuova scadenza visita 15/01/2027 Visita medica di prova',
    ],
    [
      'Nuova scadenza: revisione trattore, 10/02',
      'nuova scadenza altro 10/02/2027 Revisione trattore',
    ],
    [
      'Nuova scadenza durc il 31 dicembre, DURC annuale',
      'nuova scadenza durc 31/12/2026 DURC annuale',
    ],
    ['ricordami domani di chiamare il CAA', 'nuova scadenza altro 27/12/2026 Chiamare il CAA'],
    [
      'Segnami una scadenza per il primo aprile del 2027',
      'nuova scadenza altro 01/04/2027 Scadenza',
    ],
  ])('«%s»', (text, expected) => {
    expect(command(text)).toBe(expected);
  });

  it('asks for the day when it is missing or does not exist', () => {
    expect(parseSpokenDeadline('crea una scadenza per il DURC', now)).toEqual({ missing: 'day' });
    expect(parseSpokenDeadline('nuova scadenza durc 31 febbraio 2027', now)).toEqual({
      missing: 'day',
    });
  });

  it('says when the day is already past', () => {
    expect(parseSpokenDeadline('nuova scadenza durc il 3 marzo 2020', now)).toMatchObject({
      past: true,
    });
  });

  it('leaves everything else alone', () => {
    for (const text of [
      'scadenze',
      'ricordami le mie pratiche',
      'chiudi scadenza ab12cd34',
      'crea pratica X',
    ]) {
      expect(parseSpokenDeadline(text, now)).toBeNull();
    }
  });
});

const DATABASE_URL = process.env.DATABASE_URL;

describe.runIf(Boolean(DATABASE_URL))('the assistant of the app for the phone', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let org = '';
  const people = { boss: '', member: '' };
  const ai = vi.fn<(input: string, identity: ConversationIdentity) => Promise<ChatAnswer>>(
    (input) => Promise.resolve({ text: `AI: ${input}` }),
  );

  const say = async (
    text: string,
    who: keyof typeof people = 'boss',
    client = 'mobile',
  ): Promise<AppChatReply> => {
    const res = await app.inject({
      method: 'POST',
      url: '/miniapp/chat',
      headers: {
        ...authHeaders(org, people[who], who === 'boss' ? 'ADMIN' : 'MEMBER'),
        'x-sinfonia-client': client,
      },
      payload: { text },
    });
    expect(res.statusCode).toBe(200);
    const { replies } = res.json<{ data: { replies: AppChatReply[] } }>().data;
    expect(replies).toHaveLength(1);
    return replies[0];
  };
  const practices = (name: string) =>
    prisma.practice.count({ where: { tenantId: org, payload: { path: ['name'], equals: name } } });
  const deadlines = () =>
    prisma.complianceDeadline.findMany({ where: { tenantId: org }, orderBy: { createdAt: 'asc' } });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    org = (
      await new TenantRepository(prisma).createTenant({
        name: `Azienda di prova ${run}`,
        module: 'agri',
      })
    ).id;
    const users = new UserRepository(prisma);
    people.boss = (
      await users.createUser(org, { email: `boss-${run}@app.local`, role: 'ADMIN' })
    ).id;
    people.member = (
      await users.createUser(org, { email: `member-${run}@app.local`, role: 'MEMBER' })
    ).id;
    const practiceService = new PracticeApplicationService(prisma);
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3019',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-mobile-chat',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      ...TEST_AUTH_ENV,
    });
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    app = buildServer(cfg, createLogger(cfg), {
      principals: testPrincipals(prisma),
      prisma,
      practiceService,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService }),
      contextService: new ContextService(practiceService),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
      appChat: createAppChat(prisma, {
        practiceService,
        complianceService: new ComplianceService(prisma),
        handleMessage: ai,
      }),
    });
    await app.ready();
  });
  beforeEach(() => ai.mockClear());
  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  it('creates a practice only after «sì», once', async () => {
    const name = `Domanda ${run}`;
    const asked = await say(`crea pratica ${name}`);
    expect(asked.text).toBe(`❓ Creo la pratica «${name}»?`);
    expect(asked.buttons.map((b) => b.answer)).toEqual(['sì', 'no']);
    expect(await practices(name)).toBe(0);
    await say('sì');
    expect(await practices(name)).toBe(1);
    // A second «sì» finds nothing to confirm.
    await say('sì');
    expect(await practices(name)).toBe(1);
  });

  it('writes nothing after «no», or when something else is asked', async () => {
    const name = `Rifiutata ${run}`;
    await say(`crea pratica ${name}`);
    expect((await say('no')).text).toBe('Ok, non ho registrato nulla.');
    await say(`crea pratica ${name}`);
    await say('lista pratiche');
    await say('sì');
    expect(await practices(name)).toBe(0);
  });

  it('writes a deadline said in plain words, after showing it', async () => {
    const before = (await deadlines()).length;
    const asked = await say('Crea una scadenza per il DURC il 31 dicembre 2035.');
    expect(asked.text).toContain('📌 DURC');
    expect(asked.text).toContain('31/12/2035');
    expect(await deadlines()).toHaveLength(before);
    expect((await say('sì')).text).toContain('✅ Scadenza registrata');
    const [created, ...others] = (await deadlines()).slice(before);
    expect(others).toEqual([]);
    expect(created).toMatchObject({ category: 'DURC', title: 'DURC', status: 'OPEN' });
    expect(created.dueDate.toISOString().slice(0, 10)).toBe('2035-12-31');

    const code = created.id.slice(0, 8);
    expect((await say(`chiudi scadenza ${code}`)).text).toMatch(/Vuoi chiudere la scadenza/);
    expect((await deadlines()).at(-1)?.status).toBe('OPEN');
    await say('sì');
    expect((await deadlines()).at(-1)?.status).toBe('CLOSED');
    expect(ai).not.toHaveBeenCalled();
  });

  it('asks for the day instead of guessing it', async () => {
    const answer = await say('nuova scadenza durc');
    expect(answer.text).toMatch(/Per quale giorno/);
    expect(answer.buttons).toEqual([]);
  });

  it('says at once to who may not write deadlines that they may not', async () => {
    const before = (await deadlines()).length;
    const answer = await say('nuova scadenza durc 31/12/2035 DURC', 'member');
    expect(answer.text).toMatch(/operatore o un amministratore/);
    expect(await deadlines()).toHaveLength(before);
  });

  it('asks before what the AI would create', async () => {
    const name = `Dall’AI ${run}`;
    ai.mockResolvedValueOnce({ text: 'Creo?', confirmCommand: `crea pratica ${name}` });
    expect((await say('mi serve una pratica nuova')).buttons).toHaveLength(2);
    expect(ai.mock.calls[0][1]).toMatchObject({ confirmWrites: true });
    expect(await practices(name)).toBe(0);
    await say('sì');
    expect(await practices(name)).toBe(1);
  });

  it('the AI adapter proposes the creation only where writing asks first', async () => {
    const execute = vi.fn(() => Promise.resolve({ success: true, result: { id: 'p' } }));
    const adapter = new TelegramAdapter({
      interpreter: {
        interpret: () =>
          Promise.resolve({ action: 'create_practice', artistName: 'Prova', filters: {} }),
      },
      normalizer: { normalize: (x: unknown) => x },
      contextService: { getPracticeContext: () => Promise.resolve({ practices: [] }) },
      executor: { execute },
      formatResponse: () => 'fatto',
    } as unknown as ConstructorParameters<typeof TelegramAdapter>[0]);
    const who = {
      tenantId: org,
      userId: people.boss,
      role: 'ADMIN',
      customPermissions: null,
    } as const;
    expect(await adapter.answer('x', { ...who, confirmWrites: true })).toEqual({
      text: '❓ Creo la pratica «Prova»?',
      confirmCommand: 'crea pratica Prova',
    });
    expect(execute).not.toHaveBeenCalled();
    expect((await adapter.answer('x', who)).text).toBe('fatto');
    expect(execute).toHaveBeenCalledOnce();
  });

  it('the Mini App still runs an exact command at once', async () => {
    const name = `Mini App ${run}`;
    await say(`crea pratica ${name}`, 'boss', 'web');
    expect(await practices(name)).toBe(1);
  });
});
