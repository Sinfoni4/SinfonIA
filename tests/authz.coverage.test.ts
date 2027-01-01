/**
 * Guarantees that authorization cannot be bypassed by adding code: every HTTP route declares a
 * permission, no role check lives outside the authorization service, and no route with an id
 * opens an object of another tenant.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
import { PUBLIC_PATHS } from '../src/interface/http/auth/auth.hook.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';
import type { RouteOptions } from 'fastify';

const DATABASE_URL = process.env.DATABASE_URL;
const SRC = path.resolve(__dirname, '../src');
const AUTHZ_DIR = path.join(SRC, 'core', 'authz');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return full.endsWith('.ts') ? [full] : [];
  });
}

function config() {
  return loadConfig({
    NODE_ENV: 'test',
    PORT: '3004',
    DATABASE_URL: DATABASE_URL ?? 'postgresql://unused:unused@localhost:5432/unused',
    SERVICE_NAME: 'sinfonia-authz-coverage',
    RATE_LIMIT_PER_MINUTE: '100000',
    RATE_LIMIT_AI_PER_MINUTE: '100000',
    RATE_LIMIT_TENANT_PER_MINUTE: '100000',
    ...TEST_AUTH_ENV,
  });
}

function build(prisma: PrismaClient, routes: RouteOptions[]): ReturnType<typeof buildServer> {
  const cfg = config();
  const practiceService = new PracticeApplicationService(prisma);
  const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
  const app = buildServer(cfg, createLogger(cfg), {
    principals: testPrincipals(prisma),
    prisma,
    practiceService,
    complianceService: new ComplianceService(prisma),
    interpreterService: new InterpreterService(llm),
    executorService: new ExecutorService({ practiceService }),
    contextService: new ContextService(practiceService),
    decisionEngine: new DecisionEngine(),
    normalizerService: new NormalizerService(),
  });
  // Route plugins are loaded at ready(), after this hook: every API route is collected.
  app.addHook('onRoute', (route) => {
    routes.push(route);
  });
  return app;
}

describe('authorization coverage', () => {
  it('keeps role checks inside the authorization service only', () => {
    const offenders = sourceFiles(SRC)
      .filter((file) => !file.startsWith(AUTHZ_DIR))
      .flatMap((file) =>
        readFileSync(file, 'utf8')
          .split('\n')
          .map((line, i) => ({ file, line: i + 1, text: line }))
          .filter(({ text }) =>
            /\brole\s*[!=]==|[!=]==\s*'(ADMIN|OPERATOR|MEMBER)'|AUTH_ROLES|requireRole\(/.test(
              text,
            ),
          ),
      )
      .map(({ file, line }) => `${path.relative(SRC, file)}:${line}`);
    expect(offenders).toEqual([]);
  });

  it('refuses to start a server with a route that declares no permission', async () => {
    const cfg = config();
    const practiceService = new PracticeApplicationService({} as PrismaClient);
    const app = buildServer(cfg, createLogger(cfg), {
      principals: testPrincipals(),
      practiceService,
      interpreterService: new InterpreterService({ complete: () => Promise.resolve('') }),
      executorService: new ExecutorService({ practiceService }),
      contextService: new ContextService(practiceService),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
    });
    // Async plugin: the registration error surfaces when the server starts.
    void app.register(async (child) => {
      child.get('/unprotected', () => ({ ok: true }));
      await Promise.resolve();
    });
    await expect(app.ready()).rejects.toThrow('declares no permission');
    await app.close().catch(() => undefined);
  });
});

describe.runIf(Boolean(DATABASE_URL))('authorization coverage with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  const routes: RouteOptions[] = [];
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let ids: { practice: string; deadline: string; assistance: string; document: string };
  let other: { tenantId: string; adminId: string };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    const tenantA = await tenants.createTenant({ name: `authz-cov-a-${run}`, module: 'music' });
    const tenantB = await tenants.createTenant({ name: `authz-cov-b-${run}`, module: 'music' });
    const adminA = await users.createUser(tenantA.id, {
      email: `cov-a-${run}@authz.local`,
      role: 'ADMIN',
    });
    const adminB = await users.createUser(tenantB.id, {
      email: `cov-b-${run}@authz.local`,
      role: 'ADMIN',
    });
    const practice = await new PracticeApplicationService(prisma).createPractice({
      tenantId: tenantA.id,
      userId: adminA.id,
      name: `Pratica coverage ${run}`,
      kind: 'music',
    });
    const deadline = await new ComplianceService(prisma).createDeadline({
      tenantId: tenantA.id,
      createdBy: adminA.id,
      category: 'DURC',
      title: `DURC coverage ${run}`,
      dueDate: '2027-12-31',
    });
    const assistance = await prisma.assistanceRequest.create({
      data: { tenantId: tenantA.id, userId: adminA.id, topic: 'OTHER', channel: 'TELEGRAM' },
    });
    // Fase 2A: a document of the archive of A, which B must never reach.
    const document = await prisma.companyDocument.create({
      data: {
        orgId: tenantA.id,
        title: `Visura coverage ${run}`,
        category: 'identity',
        source: 'dashboard',
        uploadedBy: adminA.id,
        versions: {
          create: {
            orgId: tenantA.id,
            version: 1,
            fileName: 'visura.pdf',
            mimeType: 'application/pdf',
            fileSize: 8,
            storagePath: `coverage/${run}.pdf`,
            contentHash: `coverage-${run}`,
            ocrStatus: 'FAILED',
          },
        },
      },
    });
    ids = {
      practice: practice.id,
      deadline: deadline.id,
      assistance: assistance.id,
      document: document.id,
    };
    other = { tenantId: tenantB.id, adminId: adminB.id };
    app = build(prisma, routes);
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  it('declares a permission on every non-public route', () => {
    const api = routes.filter((r) => !PUBLIC_PATHS.has(r.url));
    expect(api.length).toBeGreaterThanOrEqual(10);
    const missing = api
      .filter((r) => !r.config?.permission)
      .map((r) => `${String(r.method)} ${r.url}`);
    expect(missing).toEqual([]);
  });

  it('never opens an object of another tenant through a route with an id', async () => {
    const withId = routes.filter((r) => r.url.includes(':id') && r.method !== 'HEAD');
    expect(withId.map((r) => `${String(r.method)} ${r.url}`).sort()).toEqual([
      'DELETE /excise/km/:id',
      'DELETE /excise/vehicles/:id/possession/:periodId',
      'DELETE /food-safety/plans/:id',
      'DELETE /grants/:grantId/excise/km/:id',
      'DELETE /grants/:grantId/excise/vehicles/:id/possession/:periodId',
      'DELETE /grants/:grantId/food-safety/plans/:id',
      'DELETE /grants/:grantId/pac/anomaly-evidence/:id',
      'DELETE /grants/:grantId/pac/campaign-interventions/:id',
      'DELETE /grants/:grantId/pac/checklist-evidence/:id',
      'DELETE /grants/:grantId/pac/record-documents/:id',
      'DELETE /grants/:grantId/pac/surfaces/:id',
      'DELETE /miniapp/sector/:feature/records/:id/attachments/:attachmentId',
      'DELETE /mobile/sector/:feature/records/:id/attachments/:attachmentId',
      'DELETE /pac/anomaly-evidence/:id',
      'DELETE /pac/campaign-interventions/:id',
      'DELETE /pac/checklist-evidence/:id',
      'DELETE /pac/record-documents/:id',
      'DELETE /pac/surfaces/:id',
      'DELETE /sector/:feature/records/:id/attachments/:attachmentId',
      'GET /communications/:id',
      'GET /documents/:id',
      'GET /documents/:id/versions/:version/download',
      'GET /excise/declarations/:id',
      'GET /excise/declarations/:id/export',
      'GET /excise/invoices/:id',
      'GET /excise/invoices/:id/file',
      'GET /excise/invoices/:id/text',
      'GET /food-safety/lots/:id',
      'GET /food-safety/lots/:id/trace',
      'GET /food-safety/points/:id/history',
      'GET /food-safety/recalls/:id',
      'GET /grants/:grantId/excise/declarations/:id',
      'GET /grants/:grantId/excise/declarations/:id/export',
      'GET /grants/:grantId/excise/invoices/:id',
      'GET /grants/:grantId/excise/invoices/:id/file',
      'GET /grants/:grantId/excise/invoices/:id/text',
      'GET /grants/:grantId/food-safety/lots/:id',
      'GET /grants/:grantId/food-safety/lots/:id/trace',
      'GET /grants/:grantId/food-safety/points/:id/history',
      'GET /grants/:grantId/food-safety/recalls/:id',
      'GET /grants/:grantId/land/crop-plan-versions/:id',
      'GET /grants/:grantId/land/parcels/:id/tenures',
      'GET /grants/:grantId/pac/anomaly-cases/:id/pdf',
      'GET /grants/:grantId/pac/campaigns/:id',
      'GET /grants/:grantId/pac/campaigns/:id/anomalies',
      'GET /grants/:grantId/pac/campaigns/:id/checklist',
      'GET /grants/:grantId/pac/campaigns/:id/controls',
      'GET /grants/:grantId/pac/campaigns/:id/crop-plan',
      'GET /grants/:grantId/pac/campaigns/:id/dossier',
      'GET /grants/:grantId/pac/campaigns/:id/dossiers',
      'GET /grants/:grantId/pac/campaigns/:id/packages',
      'GET /grants/:grantId/pac/campaigns/:id/packages/:packageId/download',
      'GET /grants/:grantId/pac/campaigns/:id/requests',
      'GET /grants/:grantId/products/:id',
      'GET /grants/:grantId/sector/:feature/records/:id/attachments/:attachmentId/download',
      'GET /grants/:grantId/sector/:feature/records/:id/versions',
      'GET /grants/:grantId/waste/sites/:id/screenings',
      'GET /grants/:grantId/winery/wineries/:id/dossier',
      'GET /grants/:grantId/winery/wineries/:id/harvest',
      'GET /grants/:grantId/winery/wineries/:id/harvest/export',
      'GET /grants/:grantId/winery/wineries/:id/ledger',
      'GET /grants/:grantId/winery/wineries/:id/register/export',
      'GET /grants/:grantId/winery/wineries/:id/stock',
      'GET /grants/:grantId/winery/wineries/:id/stock/export',
      'GET /grants/:id/documents',
      'GET /grants/:id/documents/:documentId',
      'GET /grants/:id/documents/:documentId/versions/:version/download',
      'GET /grants/:id/documents/export',
      'GET /grants/:id/modules',
      'GET /grants/:id/practices',
      'GET /grants/:id/practices/:practiceId',
      'GET /grants/:id/practices/:practiceId/attachments/:attachmentId/download',
      'GET /grants/:id/practices/:practiceId/comments',
      'GET /grants/:id/profile',
      'GET /grants/:id/profile/versions',
      'GET /land/crop-plan-versions/:id',
      'GET /land/parcels/:id/tenures',
      'GET /miniapp/sector/:feature/records/:id',
      'GET /miniapp/sector/:feature/records/:id/attachments/:attachmentId/download',
      'GET /miniapp/sector/:feature/records/:id/versions',
      'GET /mobile/sector/:feature/records/:id',
      'GET /mobile/sector/:feature/records/:id/attachments/:attachmentId/download',
      'GET /mobile/sector/:feature/records/:id/versions',
      'GET /network/communications/:id',
      'GET /pac/anomaly-cases/:id/pdf',
      'GET /pac/campaigns/:id',
      'GET /pac/campaigns/:id/anomalies',
      'GET /pac/campaigns/:id/checklist',
      'GET /pac/campaigns/:id/controls',
      'GET /pac/campaigns/:id/crop-plan',
      'GET /pac/campaigns/:id/dossier',
      'GET /pac/campaigns/:id/dossiers',
      'GET /pac/campaigns/:id/package-recipients',
      'GET /pac/campaigns/:id/packages',
      'GET /pac/campaigns/:id/packages/:packageId/download',
      'GET /pac/campaigns/:id/requests',
      'GET /practices/:id',
      'GET /practices/:id/attachments',
      'GET /practices/:id/attachments/:attachmentId/download',
      'GET /practices/:id/checklist',
      'GET /practices/:id/comments',
      'GET /practices/:id/document-requests',
      'GET /products/:id',
      'GET /sector/:feature/records/:id',
      'GET /sector/:feature/records/:id/attachments/:attachmentId/download',
      'GET /sector/:feature/records/:id/versions',
      'GET /sinfonia-access/:id/readings',
      'GET /waste/sites/:id/screenings',
      'GET /winery/wineries/:id/dossier',
      'GET /winery/wineries/:id/harvest',
      'GET /winery/wineries/:id/harvest/export',
      'GET /winery/wineries/:id/ledger',
      'GET /winery/wineries/:id/register/export',
      'GET /winery/wineries/:id/stock',
      'GET /winery/wineries/:id/stock/export',
      'PATCH /documents/:id',
      'PATCH /equipment/:id',
      'PATCH /grants/:grantId/land/crop-plan-lines/:id',
      'PATCH /grants/:grantId/land/parcels/:id',
      'PATCH /grants/:grantId/land/plots/:id',
      'PATCH /grants/:grantId/land/tenures/:id',
      'PATCH /grants/:grantId/pac/anomaly-cases/:id',
      'PATCH /grants/:grantId/pac/campaign-interventions/:id',
      'PATCH /grants/:grantId/pac/campaigns/:id',
      'PATCH /grants/:grantId/pac/corrective-actions/:id',
      'PATCH /grants/:grantId/pac/inspections/:id',
      'PATCH /grants/:grantId/sector/:feature/records/:id',
      'PATCH /grants/:id/documents/:documentId',
      'PATCH /land/crop-plan-lines/:id',
      'PATCH /land/parcels/:id',
      'PATCH /land/plots/:id',
      'PATCH /land/tenures/:id',
      'PATCH /memberships/:id/communications',
      'PATCH /miniapp/sector/:feature/records/:id',
      'PATCH /mobile/sector/:feature/records/:id',
      'PATCH /operators/:id',
      'PATCH /pac/anomaly-cases/:id',
      'PATCH /pac/campaign-interventions/:id',
      'PATCH /pac/campaigns/:id',
      'PATCH /pac/corrective-actions/:id',
      'PATCH /pac/inspections/:id',
      'PATCH /products/:id',
      'PATCH /sector/:feature/records/:id',
      'POST /assistance/:id/close',
      'POST /assistance/:id/take',
      'POST /communications/:id/replies',
      'POST /compliance/deadlines/:id/certainty',
      'POST /compliance/deadlines/:id/close',
      'POST /documents/:id/archive',
      'POST /documents/:id/sort',
      'POST /documents/:id/verification',
      'POST /documents/:id/versions',
      'POST /email-intake/:id/claim',
      'POST /email-intake/:id/discard',
      'POST /equipment/:id/archive',
      'POST /excise/declarations/:id/outcome',
      'POST /excise/declarations/:id/sent',
      'POST /excise/invoices/:id/checks',
      'POST /excise/invoices/:id/discard',
      'POST /excise/invoices/:id/lines',
      'POST /excise/invoices/:id/lines/:lineId/exclude',
      'POST /excise/invoices/:id/reopen',
      'POST /excise/invoices/:id/validate',
      'POST /excise/vehicles/:id/archive',
      'POST /excise/vehicles/:id/confirm',
      'POST /excise/vehicles/:id/eligibility',
      'POST /excise/vehicles/:id/possession',
      'POST /excise/vehicles/:id/restore',
      'POST /food-safety/establishments/:id/archive',
      'POST /food-safety/establishments/:id/plans',
      'POST /food-safety/lot-inputs/:id/void',
      'POST /food-safety/lot-outputs/:id/void',
      'POST /food-safety/lots/:id/block',
      'POST /food-safety/lots/:id/close',
      'POST /food-safety/lots/:id/inputs',
      'POST /food-safety/lots/:id/outputs',
      'POST /food-safety/lots/:id/release',
      'POST /food-safety/non-conformities/:id/close',
      'POST /food-safety/non-conformities/:id/progress',
      'POST /food-safety/plans/:id/approve',
      'POST /food-safety/points/:id/archive',
      'POST /food-safety/readings/:id/photos',
      'POST /food-safety/readings/:id/void',
      'POST /food-safety/recall-authorities/:id/void',
      'POST /food-safety/recall-lots/:id/void',
      'POST /food-safety/recall-notices/:id/void',
      'POST /food-safety/recalls/:id/authorities',
      'POST /food-safety/recalls/:id/block',
      'POST /food-safety/recalls/:id/close',
      'POST /food-safety/recalls/:id/escalate',
      'POST /food-safety/recalls/:id/lots',
      'POST /food-safety/recalls/:id/notices',
      'POST /grants/:grantId/excise/declarations/:id/outcome',
      'POST /grants/:grantId/excise/declarations/:id/sent',
      'POST /grants/:grantId/excise/invoices/:id/checks',
      'POST /grants/:grantId/excise/invoices/:id/discard',
      'POST /grants/:grantId/excise/invoices/:id/lines',
      'POST /grants/:grantId/excise/invoices/:id/lines/:lineId/exclude',
      'POST /grants/:grantId/excise/invoices/:id/reopen',
      'POST /grants/:grantId/excise/invoices/:id/validate',
      'POST /grants/:grantId/excise/vehicles/:id/archive',
      'POST /grants/:grantId/excise/vehicles/:id/confirm',
      'POST /grants/:grantId/excise/vehicles/:id/eligibility',
      'POST /grants/:grantId/excise/vehicles/:id/possession',
      'POST /grants/:grantId/excise/vehicles/:id/restore',
      'POST /grants/:grantId/food-safety/establishments/:id/archive',
      'POST /grants/:grantId/food-safety/establishments/:id/plans',
      'POST /grants/:grantId/food-safety/lot-inputs/:id/void',
      'POST /grants/:grantId/food-safety/lot-outputs/:id/void',
      'POST /grants/:grantId/food-safety/lots/:id/block',
      'POST /grants/:grantId/food-safety/lots/:id/close',
      'POST /grants/:grantId/food-safety/lots/:id/inputs',
      'POST /grants/:grantId/food-safety/lots/:id/outputs',
      'POST /grants/:grantId/food-safety/lots/:id/release',
      'POST /grants/:grantId/food-safety/non-conformities/:id/close',
      'POST /grants/:grantId/food-safety/non-conformities/:id/progress',
      'POST /grants/:grantId/food-safety/plans/:id/approve',
      'POST /grants/:grantId/food-safety/points/:id/archive',
      'POST /grants/:grantId/food-safety/readings/:id/photos',
      'POST /grants/:grantId/food-safety/readings/:id/void',
      'POST /grants/:grantId/food-safety/recall-authorities/:id/void',
      'POST /grants/:grantId/food-safety/recall-lots/:id/void',
      'POST /grants/:grantId/food-safety/recall-notices/:id/void',
      'POST /grants/:grantId/food-safety/recalls/:id/authorities',
      'POST /grants/:grantId/food-safety/recalls/:id/block',
      'POST /grants/:grantId/food-safety/recalls/:id/close',
      'POST /grants/:grantId/food-safety/recalls/:id/escalate',
      'POST /grants/:grantId/food-safety/recalls/:id/lots',
      'POST /grants/:grantId/food-safety/recalls/:id/notices',
      'POST /grants/:grantId/land/crop-plan-lines/:id/remove',
      'POST /grants/:grantId/land/links/:id/close',
      'POST /grants/:grantId/land/parcels/:id/archive',
      'POST /grants/:grantId/land/parcels/:id/tenures',
      'POST /grants/:grantId/land/plots/:id/archive',
      'POST /grants/:grantId/land/plots/:id/links',
      'POST /grants/:grantId/land/tenures/:id/archive',
      'POST /grants/:grantId/pac/anomaly-cases/:id/evidence',
      'POST /grants/:grantId/pac/anomaly-cases/:id/evidence-requests',
      'POST /grants/:grantId/pac/anomaly-cases/:id/state',
      'POST /grants/:grantId/pac/anomaly-evidence/:id/assess',
      'POST /grants/:grantId/pac/anomaly-evidence/:id/position',
      'POST /grants/:grantId/pac/campaign-interventions/:id/surfaces',
      'POST /grants/:grantId/pac/campaign-requests/:id/close',
      'POST /grants/:grantId/pac/campaigns/:id/anomalies',
      'POST /grants/:grantId/pac/campaigns/:id/dossiers/verify',
      'POST /grants/:grantId/pac/campaigns/:id/inspections',
      'POST /grants/:grantId/pac/campaigns/:id/interventions',
      'POST /grants/:grantId/pac/campaigns/:id/nonconformities',
      'POST /grants/:grantId/pac/campaigns/:id/packages',
      'POST /grants/:grantId/pac/campaigns/:id/requests',
      'POST /grants/:grantId/pac/campaigns/:id/state',
      'POST /grants/:grantId/pac/checklist-items/:id/answers',
      'POST /grants/:grantId/pac/checklist-items/:id/checks',
      'POST /grants/:grantId/pac/checklist-items/:id/decision',
      'POST /grants/:grantId/pac/checklist-items/:id/evidence',
      'POST /grants/:grantId/pac/checklist-items/:id/seen',
      'POST /grants/:grantId/pac/checklist-items/:id/status',
      'POST /grants/:grantId/pac/checks/:id/cancel',
      'POST /grants/:grantId/pac/corrective-actions/:id/documents',
      'POST /grants/:grantId/pac/corrective-actions/:id/done',
      'POST /grants/:grantId/pac/inspections/:id/documents',
      'POST /grants/:grantId/pac/nonconformities/:id/actions',
      'POST /grants/:grantId/pac/nonconformities/:id/close',
      'POST /grants/:grantId/pac/nonconformities/:id/reopen',
      'POST /grants/:grantId/pac/nonconformities/:id/resolve',
      'POST /grants/:grantId/sector/:feature/records/:id/approve',
      'POST /grants/:grantId/sector/:feature/records/:id/attachments',
      'POST /grants/:grantId/sector/:feature/records/:id/send-back',
      'POST /grants/:grantId/sector/:feature/records/:id/submit',
      'POST /grants/:grantId/sector/:feature/records/:id/void',
      'POST /grants/:grantId/waste/deliveries/:id/cancel',
      'POST /grants/:grantId/waste/forms/:id/cancel',
      'POST /grants/:grantId/waste/forms/:id/return',
      'POST /grants/:grantId/waste/partners/:id/archive',
      'POST /grants/:grantId/waste/register/:id/void',
      'POST /grants/:grantId/waste/screenings/:id/confirm',
      'POST /grants/:grantId/waste/sites/:id/archive',
      'POST /grants/:grantId/waste/sites/:id/screenings',
      'POST /grants/:grantId/waste/types/:id/archive',
      'POST /grants/:grantId/waste/types/:id/confirm',
      'POST /grants/:grantId/winery/opening-stocks/:id/void',
      'POST /grants/:grantId/winery/operations/:id/void',
      'POST /grants/:grantId/winery/products/:id/archive',
      'POST /grants/:grantId/winery/vessels/:id/retire',
      'POST /grants/:grantId/winery/wineries/:id/archive',
      'POST /grants/:grantId/winery/wineries/:id/opening-stocks',
      'POST /grants/:grantId/winery/wineries/:id/operations',
      'POST /grants/:grantId/winery/wineries/:id/vessels',
      'POST /grants/:id/beneficiaries',
      'POST /grants/:id/beneficiaries/approve',
      'POST /grants/:id/beneficiaries/remove',
      'POST /grants/:id/documents',
      'POST /grants/:id/documents/:documentId/verification',
      'POST /grants/:id/documents/:documentId/versions',
      'POST /grants/:id/export',
      'POST /grants/:id/info-communications',
      'POST /grants/:id/overdue-reminders',
      'POST /grants/:id/practices',
      'POST /grants/:id/practices/:practiceId/attachments',
      'POST /grants/:id/practices/:practiceId/attachments/:attachmentId/expected',
      'POST /grants/:id/practices/:practiceId/attachments/:attachmentId/validation',
      'POST /grants/:id/practices/:practiceId/comments',
      'POST /grants/:id/practices/:practiceId/comments/:commentId/withdraw',
      'POST /grants/:id/practices/:practiceId/document-requests',
      'POST /grants/:id/practices/:practiceId/document-requests/:requestId/cancel',
      'POST /grants/:id/practices/:practiceId/document-requests/:requestId/fulfil',
      'POST /grants/:id/practices/:practiceId/sub-state',
      'POST /grants/:id/practices/:practiceId/transition',
      'POST /grants/:id/profile/review',
      'POST /grants/:id/renew',
      'POST /grants/:id/revoke',
      'POST /land/crop-plan-lines/:id/remove',
      'POST /land/field-book/matches/:id/confirm',
      'POST /land/links/:id/close',
      'POST /land/parcels/:id/archive',
      'POST /land/parcels/:id/tenures',
      'POST /land/plots/:id/archive',
      'POST /land/plots/:id/links',
      'POST /land/tenures/:id/archive',
      'POST /me/channels/:id/revoke',
      'POST /members/chat-invites/:id/revoke',
      'POST /memberships/:id/confirm',
      'POST /memberships/:id/leave',
      'POST /memberships/:id/refuse',
      'POST /miniapp/sector/:feature/records/:id/attachments',
      'POST /miniapp/sector/:feature/records/:id/void',
      'POST /mobile/sector/:feature/records/:id/attachments',
      'POST /mobile/sector/:feature/records/:id/void',
      'POST /network/communications/:id/withdraw',
      'POST /network/members/:id/end',
      'POST /operators/:id/archive',
      'POST /pac/anomaly-cases/:id/close',
      'POST /pac/anomaly-cases/:id/evidence',
      'POST /pac/anomaly-cases/:id/evidence-requests',
      'POST /pac/anomaly-cases/:id/reopen',
      'POST /pac/anomaly-cases/:id/state',
      'POST /pac/anomaly-evidence/:id/assess',
      'POST /pac/anomaly-evidence/:id/position',
      'POST /pac/campaign-interventions/:id/surfaces',
      'POST /pac/campaign-requests/:id/answers',
      'POST /pac/campaign-requests/:id/close',
      'POST /pac/campaigns/:id/anomalies',
      'POST /pac/campaigns/:id/dossiers/verify',
      'POST /pac/campaigns/:id/inspections',
      'POST /pac/campaigns/:id/interventions',
      'POST /pac/campaigns/:id/nonconformities',
      'POST /pac/campaigns/:id/packages',
      'POST /pac/campaigns/:id/packages/:packageId/approve',
      'POST /pac/campaigns/:id/packages/:packageId/withdraw',
      'POST /pac/campaigns/:id/requests',
      'POST /pac/campaigns/:id/state',
      'POST /pac/checklist-items/:id/answers',
      'POST /pac/checklist-items/:id/checks',
      'POST /pac/checklist-items/:id/decision',
      'POST /pac/checklist-items/:id/evidence',
      'POST /pac/checklist-items/:id/seen',
      'POST /pac/checklist-items/:id/status',
      'POST /pac/checks/:id/cancel',
      'POST /pac/corrective-actions/:id/documents',
      'POST /pac/corrective-actions/:id/done',
      'POST /pac/inspections/:id/documents',
      'POST /pac/nonconformities/:id/actions',
      'POST /pac/nonconformities/:id/close',
      'POST /pac/nonconformities/:id/reopen',
      'POST /pac/nonconformities/:id/resolve',
      'POST /practices/:id/assign',
      'POST /practices/:id/attachments',
      'POST /practices/:id/attachments/:attachmentId/expected',
      'POST /practices/:id/attachments/:attachmentId/rejection',
      'POST /practices/:id/attachments/:attachmentId/validation',
      'POST /practices/:id/cancel',
      'POST /practices/:id/comments',
      'POST /practices/:id/comments/:commentId/withdraw',
      'POST /practices/:id/document-requests',
      'POST /practices/:id/document-requests/:requestId/cancel',
      'POST /practices/:id/document-requests/:requestId/fulfil',
      'POST /practices/:id/holder',
      'POST /practices/:id/priority',
      'POST /practices/:id/sub-state',
      'POST /practices/:id/transition',
      'POST /products/:id/archive',
      'POST /products/:id/labels',
      'POST /sector/:feature/records/:id/approve',
      'POST /sector/:feature/records/:id/attachments',
      'POST /sector/:feature/records/:id/send-back',
      'POST /sector/:feature/records/:id/submit',
      'POST /sector/:feature/records/:id/void',
      'POST /sinfonia-access/:id/accept',
      'POST /sinfonia-access/:id/close',
      'POST /sinfonia-access/:id/refuse',
      'POST /upload-links/:id/revoke',
      'POST /waste/deliveries/:id/cancel',
      'POST /waste/forms/:id/cancel',
      'POST /waste/forms/:id/return',
      'POST /waste/partners/:id/archive',
      'POST /waste/register/:id/void',
      'POST /waste/screenings/:id/confirm',
      'POST /waste/sites/:id/archive',
      'POST /waste/sites/:id/screenings',
      'POST /waste/types/:id/archive',
      'POST /waste/types/:id/confirm',
      'POST /winery/opening-stocks/:id/void',
      'POST /winery/operations/:id/void',
      'POST /winery/products/:id/archive',
      'POST /winery/vessels/:id/retire',
      'POST /winery/wineries/:id/archive',
      'POST /winery/wineries/:id/opening-stocks',
      'POST /winery/wineries/:id/operations',
      'POST /winery/wineries/:id/vessels',
      'PUT /excise/invoices/:id',
      'PUT /excise/invoices/:id/lines/:lineId',
      'PUT /excise/vehicles/:id',
      'PUT /food-safety/establishments/:id',
      'PUT /food-safety/lots/:id',
      'PUT /food-safety/plans/:id',
      'PUT /food-safety/points/:id',
      'PUT /food-safety/recalls/:id/deadline',
      'PUT /grants/:grantId/excise/invoices/:id',
      'PUT /grants/:grantId/excise/invoices/:id/lines/:lineId',
      'PUT /grants/:grantId/excise/vehicles/:id',
      'PUT /grants/:grantId/food-safety/establishments/:id',
      'PUT /grants/:grantId/food-safety/lots/:id',
      'PUT /grants/:grantId/food-safety/plans/:id',
      'PUT /grants/:grantId/food-safety/points/:id',
      'PUT /grants/:grantId/food-safety/recalls/:id/deadline',
      'PUT /grants/:grantId/waste/partners/:id',
      'PUT /grants/:grantId/waste/sites/:id',
      'PUT /grants/:grantId/waste/types/:id',
      'PUT /grants/:grantId/winery/products/:id',
      'PUT /grants/:grantId/winery/vessels/:id',
      'PUT /grants/:grantId/winery/wineries/:id',
      'PUT /grants/:id/profile',
      'PUT /waste/partners/:id',
      'PUT /waste/sites/:id',
      'PUT /waste/types/:id',
      'PUT /winery/products/:id',
      'PUT /winery/vessels/:id',
      'PUT /winery/wineries/:id',
    ]);
    const textFile = {
      fileName: 'nota.txt',
      mimeType: 'text/plain',
      contentBase64: Buffer.from('fattura').toString('base64'),
    };
    const payloads: Record<string, unknown> = {
      // Fase 2D: an answer and the choice about informative communications.
      '/communications/:id/replies': { body: 'Ci saremo' },
      '/memberships/:id/communications': { enabled: false },
      '/documents/:id': { title: 'Altro titolo' },
      '/documents/:id/archive': { reason: 'Non serve più' },
      '/documents/:id/verification': { outcome: 'VERIFIED' },
      '/documents/:id/versions': textFile,
      '/grants/:id/documents': textFile,
      '/grants/:id/documents/:documentId': { title: 'Altro titolo' },
      '/grants/:id/documents/:documentId/verification': { outcome: 'VERIFIED' },
      '/grants/:id/documents/:documentId/versions': textFile,
      '/sector/:feature/records/:id': { data: {}, reason: 'Errore di battitura' },
      '/sector/:feature/records/:id/void': { reason: 'Inserita per errore' },
      '/mobile/sector/:feature/records/:id/void': { reason: 'Inserita per errore' },
      '/mobile/sector/:feature/records/:id/attachments': {
        fileName: 'nota.pdf',
        mimeType: 'application/pdf',
        contentBase64: Buffer.from('%PDF-1.4').toString('base64'),
      },
      '/mobile/sector/:feature/records/:id': { data: {}, reason: 'Errore di battitura' },
      '/miniapp/sector/:feature/records/:id/void': { reason: 'Inserita per errore' },
      '/sector/:feature/records/:id/send-back': { reason: 'Coltura sbagliata' },
      '/sector/:feature/records/:id/attachments': {
        fileName: 'nota.pdf',
        mimeType: 'application/pdf',
        contentBase64: Buffer.from('%PDF-1.4').toString('base64'),
      },
      '/miniapp/sector/:feature/records/:id/attachments': {
        fileName: 'nota.pdf',
        mimeType: 'application/pdf',
        contentBase64: Buffer.from('%PDF-1.4').toString('base64'),
      },
      '/miniapp/sector/:feature/records/:id': { data: {}, reason: 'Errore di battitura' },
      '/compliance/deadlines/:id/certainty': { certainty: 'CONFIRMED' },
      '/practices/:id/transition': { nextState: 'VALIDATED' },
      '/practices/:id/assign': { userId: null },
      '/practices/:id/holder': { userId: null },
      '/practices/:id/document-requests': { message: 'Serve la visura' },
      '/practices/:id/document-requests/:requestId/fulfil': { attachmentId: randomUUID() },
      '/grants/:id/practices/:practiceId/document-requests': { message: 'Serve la visura' },
      '/grants/:id/practices/:practiceId/document-requests/:requestId/fulfil': {
        attachmentId: randomUUID(),
      },
      '/practices/:id/attachments/:attachmentId/expected': { expectedKey: null },
      '/practices/:id/attachments/:attachmentId/rejection': { reason: 'Illeggibile' },
      '/grants/:id/practices/:practiceId/attachments/:attachmentId/expected': { expectedKey: null },
      '/practices/:id/sub-state': { subState: null },
      '/grants/:id/renew': { validUntil: '2030-01-01' },
      '/grants/:id/profile': { activities: [], data: {} },
      '/grants/:id/profile/review': { outcome: 'VERIFIED' },
      '/grants/:id/beneficiaries': { userId: randomUUID() },
      '/grants/:id/beneficiaries/approve': { userId: randomUUID() },
      '/grants/:id/beneficiaries/remove': { userId: randomUUID() },
      '/grants/:id/practices/:practiceId/transition': { nextState: 'VALIDATED' },
      '/grants/:id/practices': { name: 'Altra' },
      '/grants/:id/practices/:practiceId/sub-state': { subState: null },
      '/grants/:id/practices/:practiceId/attachments/:attachmentId/validation': {
        documentType: 'receipt',
        fields: {},
      },
      '/grants/:id/practices/:practiceId/attachments': {
        fileName: 'nota.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('fattura').toString('base64'),
      },
      '/sinfonia-access/:id/accept': { parts: ['practices'], hours: 1 },
      '/grants/:id/overdue-reminders': { enabled: true },
      '/grants/:id/info-communications': { enabled: false },
      '/practices/:id/attachments/:attachmentId/validation': {
        documentType: 'generic',
        fields: {},
      },
      '/practices/:id/attachments': {
        fileName: 'nota.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('fattura').toString('base64'),
      },
    };
    for (const route of withId) {
      const id = route.url.startsWith('/compliance')
        ? ids.deadline
        : route.url.startsWith('/assistance')
          ? ids.assistance
          : route.url.startsWith('/documents')
            ? ids.document
            : ids.practice;
      const res = await app.inject({
        method: String(route.method) as 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
        url: route.url
          .replace(':feature', 'field_book')
          .replace(':version', '1')
          .replace(':id', id)
          .replace(/:[a-zA-Z]+/g, () => randomUUID()),
        headers: authHeaders(other.tenantId, other.adminId, 'ADMIN'),
        ...(route.method === 'POST' || route.method === 'PATCH' || route.method === 'PUT'
          ? { payload: payloads[route.url] ?? {} }
          : {}),
      });
      expect([403, 404], `${String(route.method)} ${route.url}`).toContain(res.statusCode);
    }
  });
});
