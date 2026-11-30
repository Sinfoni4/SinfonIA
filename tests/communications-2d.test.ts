/**
 * Fase 2D (spec §2.7): a network writes to its member companies; a company reads (the network sees
 * it), answers (only that network reads it) and may refuse the informative ones. Chat notices
 * carry little for confidential communications; nothing goes out once withdrawn.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import {
  CommunicationRepliedHandler,
  CommunicationSentHandler,
  formatCommunicationNotice,
} from '../src/core/outbox/communication.handler.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import {
  executeCommunicationsCommand,
  parseCommunicationsCommand,
} from '../src/interface/telegram/communications.command.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { ClaimedOutboxMessage } from '../src/data/repositories/outbox.repository.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe('communications in chat (Fase 2D)', () => {
  it('understands «comunicazioni» and «letto <codice>»', () => {
    expect(parseCommunicationsCommand('Comunicazioni')).toEqual({ type: 'LIST' });
    expect(parseCommunicationsCommand('letto AB12cd34')).toEqual({
      type: 'READ',
      code: 'AB12cd34',
    });
    expect(parseCommunicationsCommand('letto')).toBeNull();
    expect(parseCommunicationsCommand('ho letto il giornale')).toBeNull();
  });

  it('keeps a confidential communication out of the chat, and long texts short', () => {
    const base = {
      network: 'TerreFVG',
      kind: 'SERVICE' as const,
      title: 'Nuove regole',
      body: 'Testo riservato',
      shortId: 'ab12cd34',
      link: 'https://example.test/app/comunicazioni/x',
    };
    const secret = formatCommunicationNotice({ ...base, confidential: true });
    expect(secret).toContain('Comunicazione riservata di TerreFVG');
    expect(secret).not.toContain('Testo riservato');
    expect(secret).not.toContain('letto ab12cd34');
    const open = formatCommunicationNotice({ ...base, confidential: false });
    expect(open).toContain('Comunicazione di servizio di TerreFVG');
    expect(open).toContain('Testo riservato');
    expect(open).toContain('letto ab12cd34');
    const long = formatCommunicationNotice({
      ...base,
      confidential: false,
      body: 'x'.repeat(3900),
    });
    expect(long.length).toBeLessThan(4096);
    expect(long).toContain("(continua nell'app)");
  });
});

type Json = {
  data: Record<string, unknown> & unknown[];
  error?: { code: string; message: string };
};

describe.runIf(Boolean(DATABASE_URL))('communications of Fase 2D with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { network: '', farm: '', vineyard: '', outsider: '' };
  const people = {
    netAdmin: '',
    netOperator: '',
    farmAdmin: '',
    farmMember: '',
    vineAdmin: '',
    outAdmin: '',
  };
  const relation = { farm: '', vineyard: '' };
  const farmChat = `5${Date.now() % 1_000_000_000}`;

  const as = (who: keyof typeof people) => {
    const of = {
      netAdmin: ['network', 'ADMIN'],
      netOperator: ['network', 'OPERATOR'],
      farmAdmin: ['farm', 'ADMIN'],
      farmMember: ['farm', 'MEMBER'],
      vineAdmin: ['vineyard', 'ADMIN'],
      outAdmin: ['outsider', 'ADMIN'],
    } as const;
    const [o, role] = of[who];
    return authHeaders(org[o], people[who], role);
  };
  const call = async (
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    headers: Record<string, string>,
    payload?: object,
  ) => {
    const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
    return { status: res.statusCode, body: res.json<Json>() };
  };
  const send = (payload: object, who: keyof typeof people = 'netOperator') =>
    call('POST', '/network/communications', as(who), {
      kind: 'SERVICE',
      title: `Avviso ${run}`,
      body: 'Riunione dei soci il 15 dicembre alle 18.',
      recipients: { all: true },
      ...payload,
    });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.network = (await tenants.createTenant({ name: `Rete 2D ${run}`, module: 'agri' })).id;
    await prisma.tenant.update({ where: { id: org.network }, data: { type: 'NETWORK' } });
    org.farm = (await tenants.createTenant({ name: `Azienda A 2D ${run}`, module: 'agri' })).id;
    await prisma.tenant.update({
      where: { id: org.farm },
      data: { municipality: 'Udine', sector: 'viticoltura' },
    });
    org.vineyard = (await tenants.createTenant({ name: `Azienda B 2D ${run}`, module: 'agri' })).id;
    org.outsider = (await tenants.createTenant({ name: `Esterna 2D ${run}`, module: 'agri' })).id;
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@pr2d.local`, role })).id;
    people.netAdmin = await user(org.network, 'netadmin', 'ADMIN');
    people.netOperator = await user(org.network, 'netop', 'OPERATOR');
    people.farmAdmin = await user(org.farm, 'farmadmin', 'ADMIN');
    people.farmMember = await user(org.farm, 'farmmember', 'MEMBER');
    people.vineAdmin = await user(org.vineyard, 'vineadmin', 'ADMIN');
    people.outAdmin = await user(org.outsider, 'outadmin', 'ADMIN');
    await prisma.channelIdentity.create({
      data: { userId: people.farmAdmin, channel: 'TELEGRAM', externalId: farmChat },
    });
    for (const child of ['farm', 'vineyard'] as const) {
      relation[child] = (
        await prisma.organizationRelation.create({
          data: {
            parentOrgId: org.network,
            childOrgId: org[child],
            status: 'ACTIVE',
            startedAt: new Date(),
          },
        })
      ).id;
    }
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3027',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-communications-2d',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      ...TEST_AUTH_ENV,
    });
    const service = new PracticeApplicationService(prisma);
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    app = buildServer(cfg, createLogger(cfg), {
      principals: testPrincipals(prisma),
      prisma,
      practiceService: service,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService: service }),
      contextService: new ContextService(service),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  // --- who may write, and to whom ----------------------------------------------------------------

  it('lets the staff of a network write to its active members only', async () => {
    const targets = await call('GET', '/network/communications/targets', as('netOperator'));
    expect(targets.status).toBe(200);
    expect(targets.body.data.map((t) => (t as { name: string }).name).sort()).toEqual([
      `Azienda A 2D ${run}`,
      `Azienda B 2D ${run}`,
    ]);
    // A company is not a network; a member of the network does not write.
    expect((await send({}, 'farmAdmin')).status).toBe(403);
    expect((await call('GET', '/network/communications', as('farmMember'))).status).toBe(403);
    // A company outside the network cannot be chosen.
    const outsider = await send({ recipients: { orgIds: [org.farm, org.outsider] } });
    expect(outsider.status).toBe(409);
    expect(outsider.body.error?.code).toBe('NOT_A_MEMBER');
    // Title and text are needed, within their length.
    expect((await send({ title: '  ' })).status).toBe(400);
    expect((await send({ body: 'x'.repeat(4001) })).status).toBe(400);
  });

  let first = '';

  it('sends one notice per company and records it in both logs, never the text', async () => {
    const sent = await send({});
    expect(sent.status).toBe(201);
    expect(sent.body.data).toMatchObject({ recipients: 2, skipped: 0 });
    first = sent.body.data.id as string;
    const notices = await prisma.outboxMessage.findMany({
      where: {
        eventType: 'COMMUNICATION_SENT',
        payload: { path: ['communicationId'], equals: first },
      },
      select: { tenantId: true },
    });
    expect(notices.map((n) => n.tenantId).sort()).toEqual([org.farm, org.vineyard].sort());
    const logs = await prisma.auditLog.findMany({
      where: { payload: { path: ['communicationId'], equals: first } },
      select: { tenantId: true, eventType: true, payload: true },
    });
    expect(logs.map((l) => l.eventType).sort()).toEqual([
      'COMMUNICATION_RECEIVED',
      'COMMUNICATION_RECEIVED',
      'COMMUNICATION_SENT',
    ]);
    expect(JSON.stringify(logs)).not.toContain('Riunione dei soci');
  });

  it('reaches the administrators in chat, with less for a confidential one', async () => {
    const sent: string[] = [];
    const telegram = {
      sendMessage: (chatId: string, text: string) => {
        sent.push(`${chatId}|${text}`);
        return Promise.resolve();
      },
      sendDocument: () => Promise.resolve(),
    };
    const handler = new CommunicationSentHandler(prisma, { telegram }, 'https://example.test/app');
    const message = (communicationId: string, orgId: string): ClaimedOutboxMessage => ({
      id: randomUUID(),
      tenantId: orgId,
      eventType: 'COMMUNICATION_SENT',
      payload: { communicationId, orgId },
      attempts: 1,
      claimToken: randomUUID(),
      deliveredTargets: [],
      createdAt: new Date(),
    });
    const deliveries = await handler.resolveDeliveries(message(first, org.farm));
    expect(deliveries.map((d) => d.target)).toEqual([`telegram:${farmChat}`]);
    await deliveries[0].send();
    expect(sent[0]).toContain('Riunione dei soci');
    expect(sent[0]).toContain(`letto ${first.slice(0, 8)}`);
    // A payload pointing at another company is ignored.
    expect(await handler.resolveDeliveries(message(first, org.vineyard))).toHaveLength(0);

    const secret = await send({ confidential: true, title: `Riservata ${run}` });
    const secretId = secret.body.data.id as string;
    const [d] = await handler.resolveDeliveries(message(secretId, org.farm));
    await d.send();
    expect(sent[1]).toContain(`Riservata ${run}`);
    expect(sent[1]).not.toContain('Riunione dei soci');
    expect(sent[1]).toContain(`https://example.test/app/comunicazioni/${secretId}`);
  });

  // --- reading and answering ---------------------------------------------------------------------

  it('shows a company its own communications and tells the network when it is read', async () => {
    const inbox = await call('GET', '/communications', as('farmMember'));
    expect(inbox.status).toBe(200);
    expect(inbox.body.data.some((c) => (c as { id: string }).id === first)).toBe(true);
    expect((await call('GET', '/communications', as('outAdmin'))).body.data).toHaveLength(0);
    expect((await call('GET', `/communications/${first}`, as('outAdmin'))).status).toBe(404);

    const unread = await call('GET', '/communications/unread', as('farmMember'));
    expect(unread.body.data).toMatchObject({ count: 2 });
    const opened = await call('GET', `/communications/${first}`, as('farmMember'));
    expect(opened.status).toBe(200);
    expect(opened.body.data).toMatchObject({ body: 'Riunione dei soci il 15 dicembre alle 18.' });
    await call('GET', `/communications/${first}`, as('farmAdmin'));
    const reads = await prisma.auditLog.count({
      where: {
        tenantId: org.farm,
        eventType: 'COMMUNICATION_READ',
        payload: { path: ['communicationId'], equals: first },
      },
    });
    expect(reads).toBe(1);

    const detail = await call('GET', `/network/communications/${first}`, as('netOperator'));
    const companies = detail.body.data.companies as Array<{ orgId: string; readAt: string | null }>;
    expect(companies.find((c) => c.orgId === org.farm)?.readAt).not.toBeNull();
    expect(companies.find((c) => c.orgId === org.vineyard)?.readAt).toBeNull();
    expect(detail.body.data).toMatchObject({ read: 1, recipients: 2 });
    // Another network never sees it.
    expect((await call('GET', `/network/communications/${first}`, as('outAdmin'))).status).toBe(
      404,
    );
  });

  it('lets the staff of a company answer, read by the writing network only', async () => {
    expect(
      (
        await call('POST', `/communications/${first}/replies`, as('farmMember'), {
          body: 'Ci saremo',
        })
      ).status,
    ).toBe(403);
    const answered = await call('POST', `/communications/${first}/replies`, as('farmAdmin'), {
      body: 'Ci saremo in due.',
    });
    expect(answered.status).toBe(201);
    const detail = await call('GET', `/network/communications/${first}`, as('netAdmin'));
    expect(detail.body.data.answers).toEqual([
      expect.objectContaining({ organization: `Azienda A 2D ${run}`, body: 'Ci saremo in due.' }),
    ]);
    // The other company does not see the answer of the first.
    const other = await call('GET', `/communications/${first}`, as('vineAdmin'));
    expect(other.body.data.answers).toEqual([]);

    const sent: string[] = [];
    await prisma.channelIdentity.create({
      data: { userId: people.netOperator, channel: 'TELEGRAM', externalId: `${farmChat}9` },
    });
    const notice = await prisma.outboxMessage.findFirstOrThrow({
      where: { eventType: 'COMMUNICATION_REPLIED', tenantId: org.network },
      orderBy: { createdAt: 'desc' },
    });
    const handler = new CommunicationRepliedHandler(prisma, {
      telegram: {
        sendMessage: (chatId: string, text: string) => {
          sent.push(`${chatId}|${text}`);
          return Promise.resolve();
        },
        sendDocument: () => Promise.resolve(),
      },
    });
    const deliveries = await handler.resolveDeliveries({
      ...notice,
      claimToken: randomUUID(),
      deliveredTargets: [],
    });
    // Who wrote it (an operator) is told; the chat does not carry the answer.
    expect(deliveries.map((d) => d.target)).toEqual([`telegram:${farmChat}9`]);
    await deliveries[0].send();
    expect(sent[0]).toContain(`Azienda A 2D ${run} ha risposto`);
    expect(sent[0]).not.toContain('Ci saremo');
  });

  it('withdraws: who has not opened it no longer sees it, nor can answer', async () => {
    const sent = await send({ title: `Da ritirare ${run}` });
    const id = sent.body.data.id as string;
    await call('GET', `/communications/${id}`, as('farmAdmin'));
    const withdrawn = await call('POST', `/network/communications/${id}/withdraw`, as('netAdmin'));
    expect(withdrawn.status).toBe(200);
    expect(
      (await call('POST', `/network/communications/${id}/withdraw`, as('netAdmin'))).status,
    ).toBe(409);
    expect((await call('GET', `/communications/${id}`, as('vineAdmin'))).status).toBe(404);
    const kept = await call('GET', `/communications/${id}`, as('farmAdmin'));
    expect(kept.body.data).toMatchObject({ withdrawn: true, canReply: false });
    const late = await call('POST', `/communications/${id}/replies`, as('farmAdmin'), {
      body: 'x',
    });
    expect(late.status).toBe(409);
    // No chat notice for a withdrawn one.
    const handler = new CommunicationSentHandler(prisma, {});
    expect(
      await handler.resolveDeliveries({
        id: randomUUID(),
        tenantId: org.vineyard,
        eventType: 'COMMUNICATION_SENT',
        payload: { communicationId: id, orgId: org.vineyard },
        attempts: 1,
        claimToken: randomUUID(),
        deliveredTargets: [],
        createdAt: new Date(),
      }),
    ).toHaveLength(0);
  });

  // --- refusing the informative ones ------------------------------------------------------------

  it('lets a company refuse the informative communications, never the service ones', async () => {
    expect(
      (
        await call('PATCH', `/memberships/${relation.vineyard}/communications`, as('netAdmin'), {
          enabled: false,
        })
      ).status,
    ).toBe(404);
    const refused = await call(
      'PATCH',
      `/memberships/${relation.vineyard}/communications`,
      as('vineAdmin'),
      { enabled: false },
    );
    expect(refused.status).toBe(200);
    const mine = await call('GET', '/memberships', as('vineAdmin'));
    expect(mine.body.data[0]).toMatchObject({ infoCommunications: false });

    const info = await send({ kind: 'INFO', title: `Fiera ${run}` });
    expect(info.body.data).toMatchObject({ recipients: 1, skipped: 1 });
    const onlyRefused = await send({ kind: 'INFO', recipients: { orgIds: [org.vineyard] } });
    expect(onlyRefused.status).toBe(400);
    const service = await send({ kind: 'SERVICE', recipients: { orgIds: [org.vineyard] } });
    expect(service.body.data).toMatchObject({ recipients: 1 });
    const targets = await call('GET', '/network/communications/targets', as('netAdmin'));
    expect(
      (targets.body.data as Array<{ orgId: string; infoCommunications: boolean }>).find(
        (t) => t.orgId === org.vineyard,
      )?.infoCommunications,
    ).toBe(false);
  });

  it('cannot answer once the company left the network', async () => {
    await prisma.organizationRelation.update({
      where: { id: relation.vineyard },
      data: { status: 'ENDED', endedAt: new Date() },
    });
    const answer = await call('POST', `/communications/${first}/replies`, as('vineAdmin'), {
      body: 'Troppo tardi',
    });
    expect(answer.status).toBe(403);
    // What it received stays.
    expect((await call('GET', `/communications/${first}`, as('vineAdmin'))).status).toBe(200);
    const targets = await call('GET', '/network/communications/targets', as('netAdmin'));
    expect(targets.body.data).toHaveLength(1);
  });

  // --- in chat ------------------------------------------------------------------------------------

  it('lists the unread ones and marks one as read in chat, except a confidential one', async () => {
    const ctx = {
      tenantId: org.farm,
      userId: people.farmMember,
      role: 'MEMBER' as const,
      customPermissions: null,
    };
    const list = await executeCommunicationsCommand(prisma, { type: 'LIST' }, ctx);
    expect(list).toContain('Comunicazioni da leggere');
    expect(list).toContain(`Riservata ${run} (riservata, leggila nell’app)`);
    const info = await prisma.communication.findFirstOrThrow({
      where: { title: `Fiera ${run}` },
      select: { id: true },
    });
    expect(
      await executeCommunicationsCommand(prisma, { type: 'READ', code: info.id.slice(0, 8) }, ctx),
    ).toContain('Segnata come letta');
    const secret = await prisma.communication.findFirstOrThrow({
      where: { title: `Riservata ${run}` },
      select: { id: true },
    });
    expect(
      await executeCommunicationsCommand(
        prisma,
        { type: 'READ', code: secret.id.slice(0, 8) },
        ctx,
      ),
    ).toContain('riservata');
    expect(
      await executeCommunicationsCommand(prisma, { type: 'READ', code: 'ffffffff' }, ctx),
    ).toContain('non trovata');
  });
});
