/**
 * A4-2: taking data out of SinfonIA is a permission apart from reading it. Whoever reads a module
 * exports it only with «esporta»; collaborators take out what is theirs, never the files of the
 * whole company; a role saved before keeps exporting where it reads.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import {
  customRoleProblems,
  EXPORT_PERMISSIONS,
  parseCustomPermissions,
  ROLE_PERMISSIONS,
  WHOLE_EXPORTS,
} from '../src/core/authz/permissions.js';
import { ROLE_TEMPLATES } from '../src/core/authz/role-templates.js';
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
import type { PrismaClient, UserRole } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
type Route = { method: string; url: string; permission: string };

/** Files with the rules of another permission, or made of what the page already shows. */
const OTHER_RULES: Record<string, string> = {
  'POST /practices/export': 'practice.export',
  'POST /exports/file': 'authenticated',
  'GET /notifications/log/export': 'compliance.manage',
  'GET /usage/export': 'audit.read',
  // The registers: the permission depends on the one in the address, checked below.
  'GET /sector/:feature/records/export': 'authenticated',
  'GET /miniapp/sector/:feature/records/export': 'authenticated',
  'GET /mobile/sector/:feature/records/export': 'authenticated',
  // The CAP campaigns keep the rules of their own.
  'GET /pac/campaigns/:id/dossier': 'pac_campaign.read',
};
const isExport = (url: string) =>
  !url.startsWith('/platform/') && /(\/export|\/exports\/file|-?dossier)$/.test(url);

describe('the permission to export (A4-2)', () => {
  it('is in no role without the reading it needs', () => {
    expect(customRoleProblems('OPERATOR', { 'winery.export': 'tenant' })).toEqual([
      '«winery.export» richiede anche «winery.read»',
    ]);
    expect(
      customRoleProblems('OPERATOR', { 'winery.read': 'tenant', 'winery.export': 'tenant' }),
    ).toEqual([]);
    for (const template of ROLE_TEMPLATES)
      expect(customRoleProblems(template.baseRole, template.permissions), template.id).toEqual([]);
  });

  it('is not given to who only looks: the templates «Auditor» and «Sola lettura»', () => {
    for (const id of ['auditor', 'read_only']) {
      const { permissions } = ROLE_TEMPLATES.find((t) => t.id === id)!;
      expect(
        Object.keys(permissions).filter((p) => p.endsWith('.export')),
        id,
      ).toEqual([]);
    }
  });

  it('has a name in the form of the role for every function', async () => {
    const form = await readFile(new URL('../web/src/api/members.ts', import.meta.url), 'utf8');
    for (const f of SECTOR_FEATURES) expect(form, f.id).toContain(`${f.id}: '${f.label}'`);
  });
});

describe.runIf(Boolean(DATABASE_URL))('exporting apart from reading (A4-2)', () => {
  const run = randomUUID().slice(0, 8);
  const routes: Route[] = [];
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let left: CustomPermissions | null = null;
  const orgs: Array<{ id: string; people: Record<UserRole, string> }> = [];

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    for (const module of ['agri', 'artisan'] as const) {
      const org = await new TenantRepository(prisma).createTenant({
        name: `Esporta ${module} ${run}`,
        module,
      });
      await prisma.tenant.update({
        where: { id: org.id },
        data: {
          enabledFeatures: SECTOR_FEATURES.map((f): string => f.id).filter((id) =>
            sectorFeatureApplies(id, module),
          ),
        },
      });
      const people = {} as Record<UserRole, string>;
      for (const role of ['ADMIN', 'OPERATOR', 'MEMBER'] as const) {
        people[role] = (
          await new UserRepository(prisma).createUser(org.id, {
            email: `esporta-${module}-${role.toLowerCase()}-${run}@a4.local`,
            role,
          })
        ).id;
      }
      orgs.push({ id: org.id, people });
    }
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3043',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-a42',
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
      storage: new LocalStorageService(path.join(os.tmpdir(), `sinfonia-a42-${run}`)),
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
          method: method,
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

  const exports = () =>
    routes.filter(
      (r) =>
        isExport(r.url) &&
        !r.url.startsWith('/grants/') &&
        !(`${r.method} ${r.url}` in OTHER_RULES),
    );
  const get = (url: string, role: UserRole, org = orgs[0]) =>
    app.inject({
      method: 'GET',
      url: url.replace(':feature', 'field_book').replace(/:[a-zA-Z]+/g, () => randomUUID()),
      headers: authHeaders(org.id, org.people[role], role),
    });
  /** Whether both companies refuse it for the permission (one may not have the function at all). */
  const refused = async (url: string, role: UserRole) => {
    const got = await Promise.all(orgs.map((org) => get(url, role, org)));
    return got.every(
      (res) => res.json<{ error?: { code?: string } }>().error?.code === 'FORBIDDEN',
    );
  };
  const query = (url: string) =>
    url === '/documents/export'
      ? url
      : `${url}?format=${/declarations|refund|stock|register|harvest/.test(url) ? 'pdf' : 'csv'}`;

  it('is what every route that makes a file declares', () => {
    for (const [route, permission] of Object.entries(OTHER_RULES)) {
      const found = routes.find((r) => `${r.method} ${r.url}` === route);
      expect(found?.permission, route).toBe(permission);
    }
    const mine = exports();
    expect(mine.length).toBeGreaterThanOrEqual(14);
    expect(mine.filter((r) => !r.permission.endsWith('.export'))).toEqual([]);
  });

  it('refuses the file to who reads everything but may not export', async () => {
    left = Object.fromEntries(
      Object.entries(ROLE_PERMISSIONS.OPERATOR).filter(([p]) => !p.endsWith('.export')),
    );
    for (const r of exports()) expect(await refused(query(r.url), 'OPERATOR'), r.url).toBe(true);
    expect((await get('/sector/:feature/records/export?format=csv', 'OPERATOR')).statusCode).toBe(
      403,
    );
    // Reading stays.
    for (const url of ['/waste', '/winery', '/documents', '/sector/:feature/records'])
      expect((await get(url, 'OPERATOR')).statusCode, url).toBe(200);
  });

  it('refuses it as well to who may export but not read', async () => {
    for (const r of exports()) {
      left = { ...ROLE_PERMISSIONS.OPERATOR };
      delete left[r.permission.replace(/export$/, 'read') as Permission];
      expect(await refused(query(r.url), 'OPERATOR'), r.url).toBe(true);
    }
  });

  it('keeps the whole files from the collaborators, who export what is theirs', async () => {
    left = null;
    const whole = exports().filter((r) => (WHOLE_EXPORTS as string[]).includes(r.permission));
    expect(new Set(whole.map((r) => r.permission)).size).toBe(WHOLE_EXPORTS.length);
    for (const r of whole) {
      expect(await refused(query(r.url), 'MEMBER'), r.url).toBe(true);
      expect(await refused(query(r.url), 'OPERATOR'), r.url).toBe(false);
    }
    const org = orgs[0];
    const mine = `Mio ${run}`;
    const theirs = `Altrui ${run}`;
    for (const [title, by] of [
      [mine, org.people.MEMBER],
      [theirs, org.people.OPERATOR],
    ]) {
      await prisma.companyDocument.create({
        data: { orgId: org.id, title, category: 'altro', source: 'dashboard', uploadedBy: by },
      });
    }
    const csv = async (role: UserRole) => (await get('/documents/export', role)).body;
    expect(await csv('MEMBER')).toContain(mine);
    expect(await csv('MEMBER')).not.toContain(theirs);
    expect(await csv('OPERATOR')).toContain(theirs);
    // Who reads only their own documents needs the permission as well.
    left = { 'document.read': 'own' };
    expect((await get('/documents/export', 'MEMBER')).statusCode).toBe(403);
    // A role that reads everything and exports only its own.
    left = { 'document.read': 'tenant', 'document.export': 'own' };
    expect(await csv('OPERATOR')).not.toContain(mine);
    expect((await get('/sector/:feature/records/export?format=csv', 'MEMBER')).statusCode).toBe(
      403,
    );
    left = null;
    expect((await get('/sector/:feature/records/export?format=csv', 'MEMBER')).statusCode).toBe(
      200,
    );
  });

  it('tells the pages whether the files may be downloaded', async () => {
    const register = async () =>
      (await get('/sector/:feature/records', 'OPERATOR')).json<{ data: { canExport: boolean } }>()
        .data.canExport;
    const archive = async () =>
      (await get('/documents', 'OPERATOR')).json<{ data: { can: { export: boolean } } }>().data.can
        .export;
    left = null;
    expect([await register(), await archive()]).toEqual([true, true]);
    left = { 'field_book.read': 'tenant', 'document.read': 'tenant' };
    expect([await register(), await archive()]).toEqual([false, false]);
  });

  it('is added to the roles already saved where they read, once', async () => {
    const orgId = orgs[0].id;
    const sql = (
      await readFile(
        new URL(
          '../prisma/migrations/20270404100000_export_permissions/migration.sql',
          import.meta.url,
        ),
        'utf8',
      )
    ).replace('WHERE r.id = added.id;', `WHERE r.id = added.id AND r.org_id = '${orgId}'::uuid;`);
    expect(sql).toContain(orgId);
    const save = async (name: string, baseRole: UserRole, permissions: string[]) =>
      (await prisma.orgRole.create({ data: { orgId, name, baseRole, permissions } })).id;
    const ids = {
      staff: await save('Ufficio', 'OPERATOR', [
        'practice.read:tenant',
        'field_book.read:own',
        'winery.read:own',
        'food_safety.read:own',
        'document.read:tenant',
        'land.read:tenant',
      ]),
      haccp: await save('HACCP', 'OPERATOR', ['food_safety.read:tenant']),
      member: await save('Campo', 'MEMBER', ['field_book.read:own', 'waste_records.read:own']),
      done: await save('Nuovo', 'OPERATOR', ['document.read:tenant', 'document.export:own']),
      none: await save('Altro', 'OPERATOR', ['practice.read:tenant']),
    };
    const added = async (id: string) => {
      const { permissions, baseRole } = await prisma.orgRole.findUniqueOrThrow({ where: { id } });
      expect(customRoleProblems(baseRole, parseCustomPermissions(permissions))).toEqual([]);
      return permissions.filter((p) => p.includes('.export')).sort();
    };
    for (let time = 0; time < 2; time++) {
      await prisma.$executeRawUnsafe(sql);
      expect(await added(ids.staff)).toEqual([
        'document.export:tenant',
        'field_book.export:own',
        'winery.export:tenant',
      ]);
      expect(await added(ids.haccp)).toEqual(['food_safety.export:tenant']);
      expect(await added(ids.member)).toEqual(['field_book.export:own']);
      expect(await added(ids.done)).toEqual(['document.export:own']);
      expect(await added(ids.none)).toEqual([]);
    }
    // Every function with an export is covered by the update.
    for (const p of EXPORT_PERMISSIONS) expect(sql).toContain(`'${p.split('.')[0]}'`);
  });
});
