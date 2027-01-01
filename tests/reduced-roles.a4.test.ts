/**
 * A4-1 (docs/consolidamento/A4_PIANO.md): who has a role reduced by the company is told what they
 * may use and how far, and hears nothing about the modules closed to them: not on the home, not in
 * the summary, not in the notices.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { ROLE_PERMISSIONS, serializeCustomPermissions } from '../src/core/authz/permissions.js';
import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import { LoginService } from '../src/core/identity/login.service.js';
import { chatRecipientsOf } from '../src/core/identity/membership.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, TEST_AUTH_SECRET, testPrincipals } from './helpers/auth.js';

import type { CustomPermissions } from '../src/core/authz/permissions.js';
import type { PrismaClient, UserRole } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe.runIf(Boolean(DATABASE_URL))('roles reduced by the company (A4-1)', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let orgId = '';
  let practice = '';
  const people: Record<string, { id: string; role: UserRole; chat: string }> = {};

  const ROLES: Record<string, { role: UserRole; permissions?: CustomPermissions }> = {
    admin: { role: 'ADMIN' },
    operator: { role: 'OPERATOR' },
    member: { role: 'MEMBER' },
    haccp: { role: 'OPERATOR', permissions: { 'food_safety.read': 'tenant' } },
    practices: {
      role: 'OPERATOR',
      permissions: { 'practice.read': 'tenant', 'food_safety.read': 'tenant' },
    },
    ownOnly: {
      role: 'OPERATOR',
      permissions: { 'practice.read': 'own', 'compliance.read': 'own', 'food_safety.read': 'own' },
    },
    manager: {
      role: 'ADMIN',
      permissions: { 'organization.manage': 'tenant', 'members.manage': 'tenant' },
    },
  };

  const get = async <T>(who: string, url: string) => {
    const person = people[who];
    const res = await app.inject({
      method: 'GET',
      url,
      headers: authHeaders(orgId, person.id, person.role),
    });
    expect(res.statusCode, `${who} ${url}`).toBe(200);
    return res.json<{ data: T }>().data;
  };
  const told = async (roles: UserRole[], reads?: 'food_safety.read' | 'compliance.read') => {
    const chats = await chatRecipientsOf(prisma, orgId, 'TELEGRAM', { roles, reads });
    return Object.keys(people)
      .filter((who) => chats.includes(people[who].chat))
      .sort();
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    const users = new UserRepository(prisma);
    orgId = (await new TenantRepository(prisma).createTenant({ name: `a4-${run}`, module: 'agri' }))
      .id;
    await prisma.tenant.update({
      where: { id: orgId },
      data: {
        availableFeatures: ['field_book', 'food_safety'],
        enabledFeatures: ['field_book', 'food_safety'],
      },
    });
    for (const [who, { role, permissions }] of Object.entries(ROLES)) {
      const chat = `a4-${who}-${run}`;
      const { id } = await users.createUser(orgId, {
        email: `${who}-${run}@a4.local`,
        role,
        telegramId: chat,
      });
      people[who] = { id, role, chat };
      if (!permissions) continue;
      const made = await prisma.orgRole.create({
        data: {
          orgId,
          name: who,
          baseRole: role,
          permissions: serializeCustomPermissions(permissions),
        },
      });
      await prisma.membership.update({
        where: { userId_orgId: { userId: id, orgId } },
        data: { customRoleId: made.id },
      });
    }
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3029',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-a4',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      ...TEST_AUTH_ENV,
    });
    const practices = new PracticeApplicationService(prisma);
    practice = (
      await practices.createPractice({
        tenantId: orgId,
        userId: people.admin.id,
        name: `Pratica ${run}`,
      })
    ).id;
    await prisma.practiceAttachment.create({
      data: {
        tenantId: orgId,
        practiceId: practice,
        fileName: `riservato-${run}.pdf`,
        storagePath: `prova/${run}.pdf`,
        mimeType: 'application/pdf',
        fileSize: 10,
        ocrStatus: 'COMPLETED',
        ocrResult: { documentType: 'invoice', reviewRequired: true },
      },
    });
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    app = buildServer(cfg, createLogger(cfg), {
      principals: testPrincipals(prisma),
      prisma,
      login: new LoginService(prisma, new SimulatedEmailSender(), TEST_AUTH_SECRET),
      practiceService: practices,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService: practices }),
      contextService: new ContextService(practices),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  type Me = { current: { permissions: string[]; scopes: Record<string, string> } };

  it('tells each person what they may use and how far', async () => {
    const admin = (await get<Me>('admin', '/auth/me')).current;
    expect(admin.scopes).toMatchObject({
      'practice.read': 'tenant',
      'organization.manage': 'tenant',
      'food_safety.read': 'tenant',
    });
    expect((await get<Me>('haccp', '/auth/me')).current).toMatchObject({
      permissions: ['food_safety.read'],
      scopes: { 'food_safety.read': 'tenant' },
    });
    expect((await get<Me>('ownOnly', '/auth/me')).current.scopes).toEqual({
      'practice.read': 'own',
      'compliance.read': 'own',
      'food_safety.read': 'own',
    });
    const member = (await get<Me>('member', '/auth/me')).current.scopes;
    for (const [permission, scope] of Object.entries(member))
      expect(scope, permission).toBe(ROLE_PERMISSIONS.MEMBER[permission as 'practice.read']);
  });

  it('does not name on the home the modules the person cannot read', async () => {
    const modules = async (who: string) =>
      (await get<{ modules: Array<{ id: string }> }>(who, '/dashboard/overview')).modules
        .map((m) => m.id)
        .sort();
    expect(await modules('admin')).toEqual(['field_book', 'food_safety']);
    expect(await modules('practices')).toEqual(['food_safety']);
  });

  it('gives no name of the documents to who cannot read them', async () => {
    const summary = async (who: string) => JSON.stringify(await get(who, '/dashboard/summary'));
    expect(await summary('operator')).toContain(`riservato-${run}`);
    expect(await summary('practices')).not.toContain(`riservato-${run}`);
  });

  it('offers the next states of a practice only to who may set them', async () => {
    const next = async (who: string) =>
      (await get<{ allowedTransitions: string[] }>(who, `/practices/${practice}`))
        .allowedTransitions;
    expect((await next('operator')).length).toBeGreaterThan(0);
    expect(await next('practices')).toEqual([]);
  });

  it('sends the notices of a module only to who can open it', async () => {
    expect(await told(['ADMIN', 'OPERATOR'])).toEqual([
      'admin',
      'haccp',
      'manager',
      'operator',
      'ownOnly',
      'practices',
    ]);
    // «manager» administers the company without reading HACCP, «ownOnly» only their own entries.
    expect(await told(['ADMIN', 'OPERATOR'], 'food_safety.read')).toEqual([
      'admin',
      'haccp',
      'operator',
      'practices',
    ]);
    expect(await told(['ADMIN'], 'compliance.read')).toEqual(['admin']);
  });
});
