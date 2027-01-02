/**
 * Fase 6B (spec «PAC Ready + Quaderno Digitale», §2): ready-made starting points for a custom
 * role (agronomo, revisore, auditor, sola lettura), never more than their base role; an auditor
 * built on ADMIN does not receive the notices for the administrators; the sensitive
 * consultations (reserved documents opened, the archive list exported, the activity log read
 * with a narrowed role, usage exported) are recorded without the data.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { customRoleProblems, sectorPermissionOf } from '../src/core/authz/permissions.js';
import { ROLE_TEMPLATES, roleTemplatesFor } from '../src/core/authz/role-templates.js';
import { CompanyDocumentService } from '../src/core/documents/company-document.service.js';
import { chatRecipientsOf } from '../src/core/identity/membership.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { DocumentOcrResult } from '../src/ai/ocr/ocr.types.js';
import type { Principal } from '../src/core/authz/authorization.service.js';
import type { StorageService } from '../src/data/storage/storage.service.js';
import type { PrismaClient } from '@prisma/client';

const WRITES = /\.(create|manage|delete|transition|validate|export|send|reply|issue|execute)$/;

describe('role templates (Fase 6B)', () => {
  it('are valid custom roles of their base role', () => {
    for (const t of ROLE_TEMPLATES) {
      expect(customRoleProblems(t.baseRole, t.permissions), t.id).toEqual([]);
    }
  });

  it('give the auditor and the read-only role nothing that writes', () => {
    for (const id of ['auditor', 'read_only', 'reviewer'] as const) {
      const t = ROLE_TEMPLATES.find((r) => r.id === id)!;
      const writes = Object.keys(t.permissions).filter((p) => WRITES.test(p));
      expect(writes, id).toEqual([]);
    }
    const auditor = ROLE_TEMPLATES.find((t) => t.id === 'auditor')!;
    expect(auditor.baseRole).toBe('ADMIN');
    expect(auditor.permissions).toMatchObject({
      'audit.read': 'tenant',
      'document.confidential': 'tenant',
    });
    expect(auditor.permissions['organization.manage']).toBeUndefined();
    expect(auditor.permissions['members.manage']).toBeUndefined();
    expect(auditor.permissions['practice.export']).toBeUndefined();
    const agronomist = ROLE_TEMPLATES.find((t) => t.id === 'agronomist')!;
    expect(agronomist.permissions).toMatchObject({
      'field_book.read': 'tenant',
      'field_book.manage': 'tenant',
      'pac_campaign.read': 'tenant',
    });
    expect(agronomist.permissions['practice.read']).toBeUndefined();
  });

  it('keep only the permissions shown to the organization', () => {
    const noSector = roleTemplatesFor('COMPANY', (p) => sectorPermissionOf(p) === undefined);
    // A4-3: without the field book an agronomist has nothing to do.
    expect(noSector.map((t) => t.id)).not.toContain('agronomist');
    const office = noSector.find((t) => t.id === 'admin_office')!;
    expect(office.permissions['waste_records.read']).toBeUndefined();
    expect(office.permissions['document.read']).toBe('tenant');
    expect(roleTemplatesFor('COMPANY', () => false)).toEqual([]);
  });
});

const DATABASE_URL = process.env.DATABASE_URL;

class MemoryStorage implements StorageService {
  readonly files = new Map<string, Buffer>();
  save(tenantId: string, fileName: string, content: Buffer | Uint8Array) {
    const storagePath = `${tenantId}/${randomUUID()}-${fileName}`;
    this.files.set(storagePath, Buffer.from(content));
    return Promise.resolve({ storagePath, fileSize: content.length, fileName });
  }
  read(_tenantId: string, storagePath: string) {
    const file = this.files.get(storagePath);
    return file ? Promise.resolve(file) : Promise.reject(new Error('missing'));
  }
  delete(_tenantId: string, storagePath: string) {
    this.files.delete(storagePath);
    return Promise.resolve();
  }
}

const fakeOcr = {
  processDocument(): Promise<DocumentOcrResult> {
    return Promise.resolve({
      documentType: 'generic',
      title: 'Documento',
      extractedText: '',
      detectedKeywords: [],
      missingFields: [],
      warnings: [],
      reviewRequired: false,
      extraction: { source: 'plain_text', pages: 1, confidence: null },
    });
  },
};

describe.runIf(Boolean(DATABASE_URL))('role templates and consultations with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const storage = new MemoryStorage();
  let farm = '';
  let admin = '';
  let auditor = '';
  let operator = '';
  let auditorRoleId = '';

  const call = (method: 'GET' | 'POST' | 'PATCH', url: string, headers: object, body?: object) =>
    app.inject({
      method,
      url,
      headers: headers as Record<string, string>,
      ...(body ? { payload: body } : {}),
    });
  const asAdmin = () => authHeaders(farm, admin, 'ADMIN');
  const asAuditor = () => authHeaders(farm, auditor, 'ADMIN');
  const events = (eventType: string, userId?: string) =>
    prisma.auditLog.findMany({
      where: { tenantId: farm, eventType, ...(userId ? { userId } : {}) },
      orderBy: { createdAt: 'asc' },
    });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    farm = (
      await new TenantRepository(prisma).createTenant({ name: `Ruoli ${run}`, module: 'agri' })
    ).id;
    const users = new UserRepository(prisma);
    admin = (
      await users.createUser(farm, {
        email: `admin-${run}@6b.local`,
        role: 'ADMIN',
        telegramId: `6b-admin-${run}`,
      })
    ).id;
    auditor = (
      await users.createUser(farm, {
        email: `auditor-${run}@6b.local`,
        role: 'ADMIN',
        telegramId: `6b-auditor-${run}`,
      })
    ).id;
    operator = (await users.createUser(farm, { email: `op-${run}@6b.local`, role: 'OPERATOR' })).id;
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3026',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-6b',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      ...TEST_AUTH_ENV,
    });
    const practices = new PracticeApplicationService(prisma, { storageService: storage });
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    app = buildServer(cfg, createLogger(cfg), {
      principals: testPrincipals(prisma),
      prisma,
      practiceService: practices,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService: practices }),
      contextService: new ContextService(practices),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
      storage,
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  it('lists the templates for administrators and creates a role from one', async () => {
    expect(
      (await call('GET', '/roles/templates', authHeaders(farm, operator, 'OPERATOR'))).statusCode,
    ).toBe(403);
    const res = await call('GET', '/roles/templates', asAdmin());
    expect(res.statusCode).toBe(200);
    const templates = res.json<{
      data: Array<{ id: string; name: string; baseRole: string; permissions: object }>;
    }>().data;
    expect(templates.map((t) => t.id)).toEqual([
      'admin_office',
      'department_operator',
      'reader',
      'agronomist',
      'reviewer',
      'auditor',
      'read_only',
    ]);
    const template = templates.find((t) => t.id === 'auditor')!;
    const created = await call('POST', '/roles', asAdmin(), {
      name: template.name,
      baseRole: template.baseRole,
      permissions: template.permissions,
    });
    expect(created.statusCode).toBe(201);
    auditorRoleId = created.json<{ data: { id: string } }>().data.id;
    const given = await call('POST', `/members/${auditor}/custom-role`, asAdmin(), {
      roleId: auditorRoleId,
    });
    expect(given.statusCode).toBe(200);
  });

  it('keeps the auditor out of the notices for the administrators', async () => {
    const recipients = await chatRecipientsOf(prisma, farm, 'TELEGRAM', { roles: ['ADMIN'] });
    expect(recipients).toEqual([`6b-admin-${run}`]);
    // Named on purpose (e.g. an assignee), the auditor still receives their own notices.
    const named = await chatRecipientsOf(prisma, farm, 'TELEGRAM', { userIds: [auditor] });
    expect(named).toEqual([`6b-auditor-${run}`]);
    // Without the custom role the person is an administrator like the others again.
    await prisma.membership.update({
      where: { userId_orgId: { userId: auditor, orgId: farm } },
      data: { customRoleId: null },
    });
    const all = await chatRecipientsOf(prisma, farm, 'TELEGRAM', { roles: ['ADMIN'] });
    expect([...all].sort()).toEqual([`6b-admin-${run}`, `6b-auditor-${run}`].sort());
    await prisma.membership.update({
      where: { userId_orgId: { userId: auditor, orgId: farm } },
      data: { customRoleId: auditorRoleId },
    });
  });

  it('lets the auditor read but not change, and records the log read once a day', async () => {
    expect((await call('GET', '/audit', asAuditor())).statusCode).toBe(200);
    expect((await call('GET', '/audit?page=2', asAuditor())).statusCode).toBe(200);
    expect((await call('PATCH', '/organization', asAuditor(), { name: 'X' })).statusCode).toBe(403);
    expect((await call('GET', '/members', asAuditor())).statusCode).toBe(200);
    const viewed = await events('AUDIT_LOG_VIEWED');
    expect(viewed).toHaveLength(1);
    expect(viewed[0]).toMatchObject({ userId: auditor, payload: { channel: 'dashboard' } });
    // A plain administrator reading the log is not a consultation to record.
    await call('GET', '/audit', asAdmin());
    expect(await events('AUDIT_LOG_VIEWED', admin)).toHaveLength(0);
    const usage = await call('GET', '/usage/export?period=month', asAuditor());
    expect(usage.statusCode).toBe(200);
    expect(await events('USAGE_EXPORTED', auditor)).toHaveLength(1);
  });

  it('records the opening of reserved documents and the export of the list', async () => {
    const service = new CompanyDocumentService(prisma, { storage, ocrService: fakeOcr });
    const principal = (userId: string, custom: boolean): Principal => ({
      tenantId: farm,
      userId,
      role: 'ADMIN',
      customPermissions: custom
        ? ROLE_TEMPLATES.find((t) => t.id === 'auditor')!.permissions
        : null,
    });
    const me = { kind: 'member' as const, principal: principal(admin, false) };
    const open = await service.upload(me, {
      fileName: `aperto-${run}.txt`,
      content: Buffer.from(`aperto ${run}`),
    });
    const secret = await service.upload(me, {
      fileName: `riservato-${run}.txt`,
      content: Buffer.from(`riservato ${run}`),
    });
    await service.update(me, secret.id, { visibility: 'ADMINS' });

    await service.download(me, open.id);
    expect(await events('DOCUMENT_RESERVED_OPENED')).toHaveLength(0);
    const viaAuditor = { kind: 'member' as const, principal: principal(auditor, true) };
    const file = await service.download(viaAuditor, secret.id);
    expect(file.content.toString()).toBe(`riservato ${run}`);
    const opened = await events('DOCUMENT_RESERVED_OPENED');
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      userId: auditor,
      payload: { documentId: secret.id, version: 1, channel: 'dashboard' },
    });
    expect(JSON.stringify(opened[0].payload)).not.toContain('riservato');

    await service.exportCsv(me);
    const exported = await events('DOCUMENT_LIST_EXPORTED');
    expect(exported).toHaveLength(1);
    expect(exported[0]).toMatchObject({ userId: admin, payload: { rows: 2 } });
  });
});
