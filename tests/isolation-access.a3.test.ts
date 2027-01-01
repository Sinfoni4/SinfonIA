/**
 * A3-4 (docs/consolidamento/A3_PIANO.md): the platform reads a company only while one of its
 * administrators lets it. Without a valid consent nothing is read; with it only the parts
 * chosen, never to change anything, and every reading is in the log the company sees.
 *
 * It runs alone (vitest.config.ts): the owner of the platform is one for the whole database.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import { LoginService } from '../src/core/identity/login.service.js';
import { PlatformAccessHandler } from '../src/core/outbox/platform-access.handler.js';
import { revokeTechnician } from '../src/core/platform/platform-staff.service.js';
import { PLATFORM_ACCESS } from '../src/core/platform-access/platform-access.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';

import { authHeaders, TEST_AUTH_SECRET } from './helpers/auth.js';
import { platformApp, type PlatformApp } from './helpers/platform-app.js';
import { TEST_FACTOR_KEY } from './helpers/second-factor.js';

import type { PlatformAccessView } from '../src/core/platform-access/platform-access.service.js';
import type { ClaimedOutboxMessage } from '../src/data/repositories/outbox.repository.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
type Bearer = { authorization: string };
type Reply = { statusCode: number; body: string; json: <T>() => T };

describe('the routes that read a company (A3-4)', () => {
  const file = 'src/interface/http/routes/platform-access.routes.ts';
  const source = readFileSync(path.join(import.meta.dirname, '..', file), 'utf8');
  const all = [...source.matchAll(/app\.(\w+)\(\s*['`](\/platform\/[^'`]+)/g)].map(
    ([, method, url]) => `${method} ${url}`,
  );

  it('go all through the one that checks the consent and writes the line', () => {
    expect(all.sort()).toEqual([
      'get /platform/access',
      'get /platform/access/:id/${path}',
      'get /platform/organizations/:id/access',
      'post /platform/access/:id/end',
      'post /platform/organizations/:id/access',
    ]);
  });

  // The other parts have their own rules and tests (isolation-access-parts.a3.test.ts).
  it('are written one by one for practices and archive', () => {
    const read = [...source.matchAll(/\n {2}reading\(\s*'[^']+',\s*'([^']+)'/g)].map((m) => m[1]);
    expect([...new Set(read)].sort()).toEqual(['documents', 'practices']);
  });
});

describe.runIf(Boolean(DATABASE_URL))('the platform let in by a company (A3-4)', () => {
  const run = randomUUID().slice(0, 8);
  const address = (name: string) => `${name}-${run}@a34.local`;
  /** What must never come out: internal notes, comments, text read, people, where files are. */
  const SECRET = `segreto-${run}`;
  const HOUR = 3_600_000;
  const mail = new SimulatedEmailSender();
  let prisma: PrismaClient;
  let server: PlatformApp;
  let users: UserRepository;
  let owner: Bearer;
  let technician: Bearer;
  let other: Bearer;
  const ids: Record<string, string> = {};

  type Company = {
    orgId: string;
    practiceId: string;
    documentId: string;
    admin: Bearer;
    second: Bearer;
    adminId: string;
    secondId: string;
  };
  const data = <T>(res: Reply) => res.json<{ data: T }>().data;
  const codeOf = (res: Reply) => res.json<{ error?: { code: string } }>().error?.code;

  async function company(name: string): Promise<Company> {
    const { id: orgId } = await new TenantRepository(prisma).createTenant({
      name: `${name} ${run}`,
    });
    const person = (who: string, role: 'ADMIN' | 'MEMBER') =>
      users.createUser(orgId, { email: address(`${who}-${name.toLowerCase()}`), role });
    const admin = await person('uno', 'ADMIN');
    const second = await person('due', 'ADMIN');
    const practice = await new PracticeApplicationService(prisma).createPractice({
      tenantId: orgId,
      userId: admin.id,
      name: `Pratica di ${name} ${run}`,
      metadata: { nota: SECRET },
    });
    await prisma.practiceComment.createMany({
      data: [true, false].map((internal) => ({
        tenantId: orgId,
        practiceId: practice.id,
        authorId: admin.id,
        internal,
        body: SECRET,
      })),
    });
    const file = {
      fileName: 'visura.pdf',
      mimeType: 'application/pdf',
      fileSize: 10,
      storagePath: SECRET,
      ocrStatus: 'COMPLETED' as const,
      ocrResult: { text: SECRET },
      validatedData: { nome: SECRET },
      contentHash: randomUUID(),
    };
    await prisma.practiceAttachment.create({
      data: { tenantId: orgId, practiceId: practice.id, rejectionReason: SECRET, ...file },
    });
    const document = (title: string, visibility: 'ORGANIZATION' | 'ADMINS') =>
      prisma.companyDocument.create({
        data: {
          orgId,
          title,
          visibility,
          category: 'altro',
          source: 'dashboard',
          uploadedBy: admin.id,
          notes: SECRET,
          versions: { create: { orgId, version: 1, ...file } },
        },
      });
    const { id: documentId } = await document(`Visura di ${name}`, 'ORGANIZATION');
    await document(SECRET, 'ADMINS');
    return {
      orgId,
      practiceId: practice.id,
      documentId,
      admin: authHeaders(orgId, admin.id),
      second: authHeaders(orgId, second.id),
      adminId: admin.id,
      secondId: second.id,
    };
  }

  const ask = async (
    who: 'owner' | 'technician' | 'other',
    orgId: string,
    body: object = {},
  ): Promise<Reply> =>
    server.call(
      'POST',
      `/platform/organizations/${orgId}/access`,
      { owner, technician, other }[who],
      {
        parts: ['practices', 'documents'],
        hours: 4,
        reason: 'La scadenza non si vede',
        verification: await server.code(ids[who]),
        ...body,
      },
    );
  const answer = (id: string, who: Bearer, body: object = { parts: ['practices'], hours: 4 }) =>
    server.call('POST', `/sinfonia-access/${id}/accept`, who, body);
  const read = (id: string, who: Bearer, path = 'practices') =>
    server.call('GET', `/platform/access/${id}/${path}`, who);
  const close = (id: string, who: Bearer) =>
    server.call('POST', `/sinfonia-access/${id}/close`, who, {});
  /** An access of the technician open on a company. */
  async function opened(c: Company, body?: { parts: string[]; hours: number }): Promise<string> {
    const asked = await ask('technician', c.orgId);
    expect(asked.statusCode, asked.body).toBe(201);
    const { id } = data<PlatformAccessView>(asked);
    const res = await answer(id, c.admin, body ?? { parts: ['practices', 'documents'], hours: 4 });
    expect(res.statusCode, res.body).toBe(200);
    return id;
  }
  /** What the notice always on the screen of the technician says of a company. */
  const openHere = async (c: Company) =>
    data<PlatformAccessView[]>(await server.call('GET', '/platform/access', technician))
      .filter((a) => a.organization.id === c.orgId)
      .map((a) => a.id);
  const views = (accessId: string) =>
    prisma.platformAccessView.findMany({
      where: { accessId },
      orderBy: { createdAt: 'asc' },
      select: { part: true, action: true, objectId: true, userId: true, orgId: true },
    });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    users = new UserRepository(prisma);
    const login = new LoginService(prisma, mail, TEST_AUTH_SECRET, {
      exposeCodes: true,
      platformFactorKey: TEST_FACTOR_KEY,
    });
    server = await platformApp(prisma, login);
    await prisma.user.updateMany({
      where: { platformRole: 'PLATFORM_OWNER' },
      data: { platformRole: 'NONE' },
    });
    for (const [name, platformRole] of [
      ['owner', 'PLATFORM_OWNER'],
      ['technician', 'PLATFORM_ADMIN'],
      ['other', 'PLATFORM_ADMIN'],
    ] as const) {
      ids[name] = (await prisma.user.create({ data: { email: address(name), platformRole } })).id;
    }
    owner = await server.enter(ids.owner);
    technician = await server.enter(ids.technician);
    other = await server.enter(ids.other);
  });

  afterAll(async () => {
    await prisma?.user.updateMany({
      where: { id: { in: Object.values(ids) } },
      data: { platformRole: 'PLATFORM_ADMIN', status: 'SUSPENDED' },
    });
    await server?.close();
    await prisma?.$disconnect();
  });

  it('reads only after the consent, only the part granted, and writes every reading', async () => {
    const c = await company('Consenso');
    const asked = await ask('technician', c.orgId);
    expect(asked.statusCode, asked.body).toBe(201);
    const { id, status } = data<PlatformAccessView>(asked);
    expect(status).toBe('PENDING');
    expect((await read(id, technician)).statusCode).toBe(404);

    // The company sees who asks and why, and reduces.
    const seen = data<{ items: PlatformAccessView[]; mayAnswer: boolean }>(
      await server.call('GET', '/sinfonia-access', c.admin),
    );
    expect(seen).toMatchObject({
      mayAnswer: true,
      items: [
        {
          id,
          reason: 'La scadenza non si vede',
          requester: { email: address('technician'), staff: 'TECHNICIAN' },
          requestedHours: 4,
        },
      ],
    });
    const accepted = await answer(id, c.admin, { parts: ['practices'], hours: 1 });
    expect(accepted.statusCode, accepted.body).toBe(200);
    const view = data<PlatformAccessView>(accepted);
    expect(view.status).toBe('ACTIVE');
    expect(Date.parse(view.validUntil!) - Date.parse(view.decidedAt!)).toBe(HOUR);

    const list = await read(id, technician);
    expect(list.statusCode, list.body).toBe(200);
    expect(data<{ items: object[]; total: number }>(list)).toMatchObject({
      total: 1,
      items: [{ id: c.practiceId, name: `Pratica di Consenso ${run}` }],
    });
    expect((await read(id, technician, `practices/${c.practiceId}`)).statusCode).toBe(200);
    const refused = await read(id, technician, 'documents');
    expect([refused.statusCode, codeOf(refused)]).toEqual([403, 'PLATFORM_ACCESS_PART']);

    const line = { part: 'practices', userId: ids.technician, orgId: c.orgId };
    expect(await views(id)).toEqual([
      { ...line, action: 'list', objectId: null },
      { ...line, action: 'read', objectId: c.practiceId },
    ]);
    const shown = await server.call('GET', `/sinfonia-access/${id}/readings`, c.second);
    expect(data<object[]>(shown)).toMatchObject([
      { action: 'read', object: `Pratica di Consenso ${run}`, part: { label: 'Pratiche' } },
      { action: 'list', object: null },
    ]);
  });

  it('never shows files, text read, notes, comments, people or what is for administrators', async () => {
    const c = await company('Campi');
    const id = await opened(c);
    for (const path of ['practices', `practices/${c.practiceId}`, 'documents']) {
      const res = await read(id, technician, path);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.body, path).not.toContain(SECRET);
      expect(res.body, path).not.toContain(c.adminId);
      expect(res.body, path).not.toContain('@a34.local');
    }
    const one = data<{ attachments: object[] }>(
      await read(id, technician, `practices/${c.practiceId}`),
    );
    expect(one.attachments).toMatchObject([{ fileName: 'visura.pdf' }]);
    const archive = data<{ items: object[]; total: number }>(
      await read(id, technician, 'documents'),
    );
    expect(archive).toMatchObject({ total: 1, items: [{ title: 'Visura di Campi' }] });
  });

  it('is of who asked alone, and of that company alone', async () => {
    const c = await company('Propria');
    const elsewhere = await company('Altrove');
    const id = await opened(c);
    for (const who of [owner, other]) expect((await read(id, who)).statusCode).toBe(404);
    expect((await read(id, technician, `practices/${elsewhere.practiceId}`)).statusCode).toBe(404);
    // Another company neither sees, answers nor closes it.
    const pending = data<PlatformAccessView>(await ask('other', c.orgId)).id;
    expect((await answer(pending, elsewhere.admin)).statusCode).toBe(404);
    for (const action of ['refuse', 'close']) {
      const res = await server.call(
        'POST',
        `/sinfonia-access/${pending}/${action}`,
        elsewhere.admin,
        {},
      );
      expect(res.statusCode).toBe(404);
    }
    expect((await close(id, elsewhere.admin)).statusCode).toBe(404);
    expect(
      (await server.call('GET', `/sinfonia-access/${id}/readings`, elsewhere.admin)).statusCode,
    ).toBe(404);
    expect(
      data<{ items: object[] }>(await server.call('GET', '/sinfonia-access', elsewhere.admin))
        .items,
    ).toEqual([]);
    expect((await server.call('POST', `/platform/access/${id}/end`, other, {})).statusCode).toBe(
      404,
    );
    // Nobody lost what they had, and what was not found left no line.
    expect((await read(id, technician)).statusCode).toBe(200);
    expect(await views(id)).toHaveLength(1);
  });

  it('ends at once: closed by the company, by who asked, by the time, by a suspension', async () => {
    const c = await company('Fine');
    const ends: Array<[string, (id: string) => Promise<unknown>]> = [
      ['company', (id) => close(id, c.second)],
      ['who asked', (id) => server.call('POST', `/platform/access/${id}/end`, technician, {})],
      [
        'time',
        (id) =>
          prisma.platformAccess.update({
            where: { id },
            data: {
              decidedAt: new Date(Date.now() - 2 * HOUR),
              validUntil: new Date(Date.now() - 1000),
            },
          }),
      ],
    ];
    for (const [why, end] of ends) {
      const id = await opened(c);
      expect((await read(id, technician)).statusCode, why).toBe(200);
      expect(await openHere(c), why).toEqual([id]);
      await end(id);
      expect((await read(id, technician)).statusCode, why).toBe(404);
      expect(await openHere(c), why).toEqual([]);
      expect((await close(id, c.admin)).statusCode, why).toBe(409);
    }
    const id = await opened(c);
    const status = (s: 'SUSPENDED' | 'ACTIVE') =>
      prisma.tenant.update({ where: { id: c.orgId }, data: { status: s } });
    await status('SUSPENDED');
    expect((await read(id, technician)).statusCode).toBe(404);
    expect((await ask('owner', c.orgId)).statusCode).toBe(409);
    await status('ACTIVE');
    // A function turned off later is not read, and its part is no longer offered.
    await prisma.tenant.update({
      where: { id: c.orgId },
      data: { disabledFeatures: ['documents'] },
    });
    expect((await read(id, technician, 'documents')).statusCode).toBe(403);
    expect((await ask('owner', c.orgId)).statusCode).toBe(400);
    expect((await read(id, technician)).statusCode).toBe(200);
  });

  it('ends with the role of who asked, also if it comes back', async () => {
    const c = await company('Ruolo');
    const email = address('uscente');
    const { id: userId } = await prisma.user.create({
      data: { email, platformRole: 'PLATFORM_ADMIN' },
    });
    ids.uscente = userId;
    const leaving = await server.enter(userId);
    const res = await server.call('POST', `/platform/organizations/${c.orgId}/access`, leaving, {
      parts: ['practices'],
      reason: 'Prova di uscita',
      verification: await server.code(userId),
    });
    const { id } = data<PlatformAccessView>(res);
    expect((await answer(id, c.admin)).statusCode).toBe(200);
    expect((await read(id, leaving)).statusCode).toBe(200);
    await revokeTechnician(prisma, userId, { userId: ids.owner });
    expect((await read(id, leaving)).statusCode).toBe(401);
    await prisma.user.update({ where: { id: userId }, data: { platformRole: 'PLATFORM_ADMIN' } });
    expect((await read(id, await server.enter(userId))).statusCode).toBe(404);
  });

  it('gives no more than was asked, and no part the administrator does not see', async () => {
    const c = await company('Limiti');
    const asked = await ask('technician', c.orgId, { parts: ['practices'], hours: 2 });
    const { id } = data<PlatformAccessView>(asked);
    for (const body of [
      { parts: ['documents'], hours: 1 },
      { parts: ['practices', 'documents'], hours: 1 },
      { parts: ['practices'], hours: 3 },
      { parts: [], hours: 1 },
    ]) {
      expect((await answer(id, c.admin, body)).statusCode).toBe(400);
    }
    const limited = async (name: string, permissions: string[]) => {
      const { id: userId } = await users.createUser(c.orgId, {
        email: address(name),
        role: 'ADMIN',
      });
      const role = await prisma.orgRole.create({
        data: { orgId: c.orgId, name, baseRole: 'ADMIN', permissions },
      });
      await prisma.membership.updateMany({
        where: { orgId: c.orgId, userId },
        data: { customRoleId: role.id },
      });
      return authHeaders(c.orgId, userId);
    };
    const all = ['organization.manage:tenant', 'grant.issue:tenant', 'practice.read:tenant'];
    const noGrants = await limited('senza-deleghe', [all[0], all[2]]);
    const noPractices = await limited('senza-pratiche', [all[0], all[1]]);
    const own = await limited('solo-proprie', [all[0], all[1], 'practice.read:own']);
    for (const who of [noGrants, noPractices, own]) {
      const res = await answer(id, who, { parts: ['practices'], hours: 1 });
      expect([res.statusCode, codeOf(res)]).toEqual([403, 'PLATFORM_ACCESS_PART']);
    }
    const member = await users.createUser(c.orgId, { email: address('socio'), role: 'MEMBER' });
    const operator = await users.createUser(c.orgId, { email: address('op'), role: 'OPERATOR' });
    for (const who of [
      authHeaders(c.orgId, member.id, 'MEMBER'),
      authHeaders(c.orgId, operator.id, 'OPERATOR'),
    ]) {
      expect((await answer(id, who, { parts: ['practices'], hours: 1 })).statusCode).toBe(403);
      expect((await server.call('GET', '/sinfonia-access', who)).statusCode).toBe(403);
    }
    // Delegations turned off do not take away the say on who reads the company.
    await prisma.tenant.update({
      where: { id: c.orgId },
      data: { disabledFeatures: ['delegations'] },
    });
    const who = await limited('abbastanza', all);
    expect((await answer(id, who, { parts: ['practices'], hours: 1 })).statusCode).toBe(200);
    // Who may not answer may still close.
    expect((await close(id, noGrants)).statusCode).toBe(204);
  });

  it('is never accepted by who asked, nor twice, nor after a refusal or three days', async () => {
    const c = await company('Risposte');
    // The owner of the platform also manages this company (A3, scelta 4).
    await prisma.membership.create({
      data: { orgId: c.orgId, userId: ids.owner, role: 'ADMIN', status: 'ACTIVE' },
    });
    const mine = data<PlatformAccessView>(await ask('owner', c.orgId)).id;
    expect((await answer(mine, authHeaders(c.orgId, ids.owner))).statusCode).toBe(409);
    const both = await Promise.all([answer(mine, c.admin), answer(mine, c.second)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);

    const refused = data<PlatformAccessView>(await ask('technician', c.orgId)).id;
    const refuse = (id: string) =>
      server.call('POST', `/sinfonia-access/${id}/refuse`, c.admin, {});
    expect((await refuse(refused)).statusCode).toBe(200);
    expect((await answer(refused, c.second)).statusCode).toBe(409);
    expect((await read(refused, technician)).statusCode).toBe(404);

    const late = data<PlatformAccessView>(await ask('technician', c.orgId)).id;
    expect((await ask('technician', c.orgId)).statusCode).toBe(409);
    await prisma.platformAccess.update({
      where: { id: late },
      data: { answerBy: new Date(Date.now() - 1000) },
    });
    expect((await answer(late, c.admin)).statusCode).toBe(409);
    // The old one lapsed: there is room for another.
    expect((await ask('technician', c.orgId)).statusCode).toBe(201);
    await prisma.membership.deleteMany({ where: { orgId: c.orgId, userId: ids.owner } });
  });

  it('asks nothing of a company where nobody else can answer, nor without a good code', async () => {
    const { id: orgId } = await new TenantRepository(prisma).createTenant({ name: `Sola ${run}` });
    expect((await ask('technician', orgId)).statusCode).toBe(409);
    const c = await company('Codice');
    const wrong = await ask('technician', c.orgId, { verification: { code: '000000' } });
    expect([wrong.statusCode, codeOf(wrong)]).toEqual([403, 'PLATFORM_CODE_INVALID']);
    for (const body of [
      { parts: ['altro'] },
      { parts: [] },
      { hours: 25 },
      { reason: '' },
      { verification: undefined },
    ]) {
      expect((await ask('technician', c.orgId, body)).statusCode).toBe(400);
    }
    expect((await ask('technician', randomUUID())).statusCode).toBe(404);
    expect(await prisma.platformAccess.count({ where: { orgId: { in: [orgId, c.orgId] } } })).toBe(
      0,
    );
  });

  it('shows nothing when the line of the reading cannot be written, and no line changes', async () => {
    const c = await company('Registro');
    const id = await opened(c);
    const broken = vi
      .spyOn(prisma.platformAccessView, 'create')
      .mockRejectedValue(new Error('the log cannot be written'));
    const hidden = await read(id, technician);
    broken.mockRestore();
    expect(hidden.statusCode).toBe(500);
    expect(hidden.body).not.toContain(c.practiceId);
    await read(id, technician);
    await expect(
      prisma.platformAccessView.updateMany({ where: { accessId: id }, data: { part: 'x' } }),
    ).rejects.toThrow();
    await expect(
      prisma.platformAccessView.deleteMany({ where: { accessId: id } }),
    ).rejects.toThrow();
    expect(await views(id)).toHaveLength(1);
  });

  it('tells the administrators, who asked and the owner; both logs say what happened', async () => {
    const c = await company('Avvisi');
    for (const [userId, chat] of [
      [c.adminId, 'uno'],
      [c.secondId, 'due'],
    ] as const) {
      await prisma.channelIdentity.create({
        data: {
          userId,
          channel: 'TELEGRAM',
          externalId: `${chat}-${run}`,
          verifiedAt: new Date(),
        },
      });
    }
    const deliver = async () => {
      mail.sent.length = 0;
      const chats: string[] = [];
      const targets: string[] = [];
      const telegram = {
        sendMessage: (chatId: string) => {
          chats.push(chatId);
          return Promise.resolve();
        },
        sendDocument: () => Promise.reject(new Error('no document here')),
      };
      const handler = new PlatformAccessHandler(prisma, { telegram }, 'https://prova.test/x', mail);
      const queued = await prisma.outboxMessage.findMany({
        where: { tenantId: c.orgId, eventType: PLATFORM_ACCESS },
      });
      for (const m of queued) {
        for (const d of await handler.resolveDeliveries(m as unknown as ClaimedOutboxMessage)) {
          await d.send();
          targets.push(d.target);
        }
        await prisma.outboxMessage.delete({ where: { id: m.id } });
      }
      return { emails: mail.sent.map((m) => m.to).sort(), chats: chats.sort(), targets };
    };
    const { id } = data<PlatformAccessView>(await ask('technician', c.orgId));
    expect(await deliver()).toMatchObject({
      emails: [address('due-avvisi'), address('uno-avvisi')],
      chats: [`due-${run}`, `uno-${run}`],
    });
    expect(mail.sent).toHaveLength(2);
    await answer(id, c.admin);
    const accepted = await deliver();
    expect(accepted).toMatchObject({
      emails: [address('due-avvisi'), address('owner'), address('technician')],
      chats: [`due-${run}`],
    });
    // The company never reads in its log who the owner of the platform is.
    expect(accepted.targets.join()).not.toContain(ids.owner);
    await close(id, c.second);

    const refused = data<PlatformAccessView>(await ask('technician', c.orgId)).id;
    await deliver();
    await server.call('POST', `/sinfonia-access/${refused}/refuse`, c.admin, {});
    expect(await deliver()).toMatchObject({ emails: [address('technician')], chats: [] });

    const steps = ['REQUESTED', 'ACCEPTED', 'CLOSED', 'REQUESTED', 'REFUSED'].map(
      (s) => `PLATFORM_ACCESS_${s}`,
    );
    const log = await prisma.auditLog.findMany({
      where: { tenantId: c.orgId, eventType: { startsWith: 'PLATFORM_ACCESS_' } },
      orderBy: { createdAt: 'asc' },
      select: { eventType: true, userId: true },
    });
    expect(log.map((l) => l.eventType)).toEqual(steps);
    expect(log.map((l) => l.userId)).toEqual([null, c.adminId, c.secondId, null, c.adminId]);
    const platform = await prisma.platformAuditLog.findMany({
      where: { orgId: c.orgId },
      orderBy: { createdAt: 'asc' },
      select: { action: true, actorUserId: true },
    });
    expect(platform.map((l) => l.action)).toEqual(steps);
    expect(platform.map((l) => l.actorUserId)).toEqual([
      ids.technician,
      null,
      null,
      ids.technician,
      null,
    ]);
  });
});
