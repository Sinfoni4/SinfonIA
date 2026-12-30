/**
 * A1: the permission a route declares is the one it really checks. The declaration is only a
 * label (the server refuses to start without it), while the check is inside each handler, so the
 * two could drift apart. Here an administrator loses one permission at a time, through a custom
 * role: every route that declares it must refuse. The routes are read from the server itself, so
 * a new one is checked without adding it to any list.
 */
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { ROLE_PERMISSIONS } from '../src/core/authz/permissions.js';
import { ComplianceService } from '../src/core/compliance/compliance.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';
import { buildServer } from '../src/interface/http/server.js';
import { SECTOR_FEATURES, sectorFeatureApplies } from '../src/modules/sector-features.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { CustomPermissions, Permission } from '../src/core/authz/permissions.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
type Route = { method: Method; url: string; permission: string };

/** What the routes that look at the request before the permission need, to get to the permission. */
const ANY_ID = '00000000-0000-4000-8000-000000000000';
const QUERIES: Record<string, string> = {
  'GET /waste/summary': '?year=2026',
  'GET /grants/:grantId/waste/summary': '?year=2026',
  'GET /excise/refund/export': '?format=pdf',
  'GET /grants/:grantId/excise/refund/export': '?format=pdf',
  'GET /grants/:grantId/sector/:feature/records/export': '?format=csv',
  'GET /upload-links': `?practiceId=${ANY_ID}`,
};
/**
 * They look for the object first, so an id that does not exist is «not found» for everybody; the
 * permission is checked by the archive when it stores or changes the document.
 */
const OBJECT_FIRST = new Set(['POST /email-intake/:id/claim', 'POST /documents/:id/sort']);
const FILE = { fileName: 'prova.pdf', contentBase64: 'JVBERi0xLjQK' };
const CHECK = { outcome: 'VERIFIED' };
const BODIES: Record<string, object> = {
  'POST /grants/:id/practices': { name: 'Prova' },
  'POST /grants/:id/practices/:practiceId/transition': { nextState: 'VALIDATED' },
  'POST /grants/:id/practices/:practiceId/attachments/:attachmentId/validation': {
    documentType: 'altro',
    fields: {},
  },
  'POST /grants/:id/practices/:practiceId/attachments/:attachmentId/expected': {
    expectedKey: 'altro',
  },
  'POST /grants/:id/practices/:practiceId/document-requests': { message: 'Prova' },
  'POST /grants/:id/practices/:practiceId/document-requests/:requestId/fulfil': {
    attachmentId: ANY_ID,
  },
  'POST /grants/:id/practices/:practiceId/sub-state': { subState: 'prova' },
  'POST /grants/:id/documents/:documentId/verification': CHECK,
  'POST /documents': FILE,
  'POST /documents/:id/versions': FILE,
  'POST /documents/:id/verification': CHECK,
  'POST /documents/:id/archive': { reason: 'Prova' },
  'POST /upload-links': {
    target: { kind: 'practice', practiceId: ANY_ID },
    label: 'Prova',
  },
};

describe.runIf(Boolean(DATABASE_URL))('the declared permission is the one checked (A1)', () => {
  const run = randomUUID().slice(0, 8);
  const routes: Route[] = [];
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  /** What the administrator is left with, or null for the whole role. */
  let left: CustomPermissions | null = null;
  const bosses: Array<{ authorization: string }> = [];

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    for (const module of ['agri', 'artisan', 'network'] as const) {
      const org = await tenants.createTenant({
        name: `Permessi ${module} ${run}`,
        module: module === 'network' ? 'generic' : module,
      });
      const boss = await users.createUser(org.id, {
        email: `permessi-${module}-${run}@a1.local`,
        role: 'ADMIN',
      });
      await prisma.tenant.update({
        where: { id: org.id },
        data:
          module === 'network'
            ? { type: 'NETWORK' }
            : {
                enabledFeatures: SECTOR_FEATURES.map((f): string => f.id).filter((id) =>
                  sectorFeatureApplies(id, module),
                ),
              },
      });
      bosses.push(authHeaders(org.id, boss.id));
    }

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3042',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-a1',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      ...TEST_AUTH_ENV,
    });
    const practiceService = new PracticeApplicationService(prisma);
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    const real = testPrincipals(prisma);
    app = buildServer(cfg, createLogger(cfg), {
      principals: async (identity) => {
        const principal = await real(identity);
        return principal ? { ...principal, customPermissions: left } : null;
      },
      prisma,
      storage: new LocalStorageService(path.join(os.tmpdir(), `sinfonia-a1-${run}`)),
      practiceService,
      complianceService: new ComplianceService(prisma),
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService }),
      contextService: new ContextService(practiceService),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
    });
    app.addHook('onRoute', (route) => {
      for (const method of [route.method].flat()) {
        if (method === 'HEAD' || method === 'OPTIONS') continue;
        routes.push({
          method: method as Method,
          url: route.url,
          permission: route.config?.permission ?? '-',
        });
      }
    });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  /** The answer of a route to the three administrators, with what is left of their role. */
  const answers = async (r: Route) => {
    const url =
      r.url
        .replace(':feature', 'field_book')
        .replace(':campaign', '2027')
        .replace(':version', '1')
        .replace(/:[a-zA-Z]+/g, () => randomUUID()) + (QUERIES[`${r.method} ${r.url}`] ?? '');
    const out: Array<{ status: number; code: string | undefined; body: string }> = [];
    for (const headers of bosses) {
      const res = await app.inject({
        method: r.method,
        url,
        headers,
        ...(['POST', 'PATCH', 'PUT'].includes(r.method)
          ? { payload: BODIES[`${r.method} ${r.url}`] ?? {} }
          : {}),
      });
      let code: string | undefined;
      if (res.statusCode >= 400) code = res.json<{ error?: { code?: string } }>().error?.code;
      out.push({ status: res.statusCode, code, body: res.body.slice(0, 160) });
    }
    return out;
  };
  /** Routes of an organization with a permission of their own (not «any person who logged in»). */
  const withPermission = () => routes.filter((r) => r.permission in ROLE_PERMISSIONS.ADMIN);

  it('refuses every route to who lacks only the permission it declares', async () => {
    expect(withPermission().length).toBeGreaterThan(600);
    const open: string[] = [];
    for (const r of withPermission()) {
      left = { ...ROLE_PERMISSIONS.ADMIN };
      delete left[r.permission as Permission];
      const got = await answers(r);
      if (got.every((a) => a.status === 403)) continue;
      const objectFirst = OBJECT_FIRST.has(`${r.method} ${r.url}`);
      if (objectFirst && got.every((a) => a.status === 404)) continue;
      open.push(`${r.method} ${r.url} (${r.permission}): ${got.map((a) => a.body).join(' | ')}`);
    }
    expect(open).toEqual([]);
  }, 300_000);

  it('lets a whole administrator through the same routes', async () => {
    // Without this, a route that refuses everybody would pass the test above.
    left = null;
    const closed: string[] = [];
    for (const r of withPermission()) {
      const got = await answers(r);
      if (got.every((a) => a.code === 'FORBIDDEN')) closed.push(`${r.method} ${r.url}`);
    }
    expect(closed).toEqual([]);
  }, 300_000);

  it('has no register open to who may not read or change it', async () => {
    // «authenticated»: the permission depends on the register in the address.
    const registers = routes.filter(
      (r) => r.url.includes('/sector/:feature/') && r.permission === 'authenticated',
    );
    expect(registers.length).toBeGreaterThan(20);
    left = { ...ROLE_PERMISSIONS.ADMIN };
    delete left['field_book.read'];
    delete left['field_book.manage'];
    const open: string[] = [];
    for (const r of registers) {
      const got = await answers(r);
      if (got.some((a) => a.status < 400)) open.push(`${r.method} ${r.url}`);
    }
    expect(open).toEqual([]);
  }, 60_000);
});
