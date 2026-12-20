/**
 * Fase ART-A4a (ART-32): from the calculation of the quarter to the declaration, with PostgreSQL.
 * The km of each quadro are confirmed and add up to the km of the quarter; the declaration is
 * approved only by an administrator (or a delegation with APPROVE), with no blocking anomaly, on the
 * calculation the person saw. What is approved never changes, not even from the database: 899,95 €
 * stay 899,95 € after an invoice changes, and the change is a version 2 with its reason. Sending and
 * outcome are noted once. Dati di prova, in a far year of its own for each run.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { DocumentWorker } from '../src/ai/ocr/document-worker.js';
import { loadConfig } from '../src/config/config.js';
import { exciseDelegates } from '../src/core/delegation/delegation.service.js';
import { syncExciseDeadlines } from '../src/core/excise/excise-deadlines.js';
import {
  checkExciseNotices,
  EXCISE_INVOICES_TO_REVIEW,
  EXCISE_KM_REQUEST,
  missingForQuarter,
} from '../src/core/excise/excise-notices.js';
import {
  ExciseInvoicesToReviewHandler,
  ExciseKmRequestHandler,
} from '../src/core/outbox/excise.handler.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import {
  SAVO_FIXTURE,
  SUPPLIER_VAT,
  savoPdf,
  type SavoFixture,
} from './fixtures/excise/savo-invoice.js';
import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { InvoiceDetail } from '../src/core/excise/excise-invoices.service.js';
import type {
  DeclarationSummary,
  RefundCalc,
  RefundView,
} from '../src/core/excise/excise-refund.service.js';
import type { ExciseOverview } from '../src/core/excise/excise-vehicles.service.js';
import type { OutboxEventHandler, TelegramNotifier } from '../src/core/outbox/outbox.delivery.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;

type Expected = {
  atteso: {
    per_targa_quadro: Array<{ targa: string; quadro: string; litri: string; rimborso: string }>;
  };
};

describe.runIf(Boolean(DATABASE_URL))('the declaration of the quarter (ART-A4a)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  // A year of its own: the published table of its 3rd quarter is only this run's.
  const year = 3000 + Math.floor(Math.random() * 6000);
  const QUARTER = `${year}-Q3`;
  const customerVat = String(Date.now()).slice(-11).padStart(11, '8');
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let storageDir: string;
  const pdf = new DocumentWorker();
  const org = { haulier: '', other: '', assoc: '' };
  const people = { haulier: '', assoc: '', other: '', operator: '' };
  const invoices = { first: '' };

  /** The invoice of the fixture, moved to the year of this run. */
  const shifted = (edit?: (f: SavoFixture) => void): SavoFixture => {
    const f = JSON.parse(
      JSON.stringify(SAVO_FIXTURE).replaceAll('2026', String(year)),
    ) as SavoFixture;
    edit?.(f);
    return f;
  };
  const expected = (
    JSON.parse(
      readFileSync(
        new URL('./fixtures/excise/invoice-savo-0001419.anon.json', import.meta.url),
        'utf8',
      ),
    ) as Expected
  ).atteso.per_targa_quadro;

  type Res = {
    status: number;
    body: { data?: unknown; error?: { code: string; message: string } };
    raw: Buffer;
    headers: Record<string, unknown>;
  };
  const call = (
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    orgId: string,
    userId: string,
    body?: unknown,
    role: 'ADMIN' | 'OPERATOR' = 'ADMIN',
  ): Promise<Res> =>
    app
      .inject({
        method,
        url,
        headers: authHeaders(orgId, userId, role),
        ...(body === undefined ? {} : { payload: body as object }),
      })
      .then((res) => ({
        status: res.statusCode,
        body: res.headers['content-type']?.includes('json') ? res.json() : {},
        raw: res.rawPayload,
        headers: res.headers,
      }));
  const data = <T>(r: Res) => r.body.data as T;
  const haulier = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) =>
    call(method, url, org.haulier, people.haulier, body);
  const upload = async (content: Buffer) =>
    data<InvoiceDetail>(
      await haulier('POST', '/excise/invoices', {
        fileName: 'fattura.pdf',
        mimeType: 'application/pdf',
        contentBase64: content.toString('base64'),
      }),
    );
  const refund = async (quarter = QUARTER) =>
    data<RefundView>(await haulier('GET', `/excise/refund?quarter=${quarter}`));
  const codes = (v: RefundView) => v.anomalies.map((a) => a.code);

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    storageDir = mkdtempSync(path.join(tmpdir(), 'sinfonia-a4a-'));
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    const tenant = async (name: string, module: string, features: string[], vat?: string) => {
      const id = (await tenants.createTenant({ name: `${name} ${run}`, module })).id;
      await prisma.tenant.update({
        where: { id },
        data: { enabledFeatures: features, ...(vat ? { vatNumber: vat } : {}) },
      });
      return id;
    };
    const user = async (orgId: string, name: string) =>
      (await users.createUser(orgId, { email: `${name}-${run}@accise4a.local`, role: 'ADMIN' })).id;
    org.haulier = await tenant(
      'Autotrasporti (dato di prova)',
      'artisan',
      ['excise_refund'],
      customerVat,
    );
    org.other = await tenant('Altra impresa (dato di prova)', 'artisan', ['excise_refund']);
    org.assoc = await tenant('Associazione di categoria', 'generic', []);
    people.haulier = await user(org.haulier, 'haulier');
    // SPE F3b: the same tests with the invoices read by SPE (EXCISE_TEST_READER=SPE).
    if (process.env.EXCISE_TEST_READER === 'SPE') {
      await prisma.exciseSettings.upsert({
        where: { orgId: org.haulier },
        create: { orgId: org.haulier, reader: 'SPE' },
        update: { reader: 'SPE' },
      });
    }
    people.assoc = await user(org.assoc, 'assoc');
    people.other = await user(org.other, 'other');
    people.operator = (
      await users.createUser(org.haulier, {
        email: `operator-${run}@accise4a.local`,
        role: 'OPERATOR',
      })
    ).id;
    await prisma.exciseSupplier.upsert({
      where: { vatNumber: SUPPLIER_VAT },
      create: {
        name: 'Consorzio S.A.V.O. (dato di prova)',
        vatNumber: SUPPLIER_VAT,
        plantType: 'ROAD',
        dateRule: 'REFUEL',
        reader: 'SAVO',
      },
      update: { reader: 'SAVO', archivedAt: null },
    });
    // The table of the 3rd quarter of 2026 (not verified), published for the year of this run.
    const q3 = JSON.parse(
      readFileSync(new URL('./fixtures/excise/rates-2026-q3.json', import.meta.url), 'utf8'),
    ) as { reducedRatePer1000L: string; source: string; rows: Array<Record<string, string>> };
    await prisma.exciseRateTable.create({
      data: {
        quarter: QUARTER,
        version: 1,
        state: 'PUBLISHED',
        reducedRatePer1000L: q3.reducedRatePer1000L,
        verified: false,
        source: q3.source,
        rows: q3.rows.map((r) => ({
          ...r,
          from: r.from.replace('2026', String(year)),
          to: r.to.replace('2026', String(year)),
        })),
        // Four eyes: one person loaded it, another published it.
        createdBy: people.other,
        publishedBy: people.assoc,
        publishedAt: new Date(),
      },
    });

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3049',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-excise-a4a',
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
      storage: new LocalStorageService(storageDir),
      exciseInvoices: {
        readers: {
          pdf,
          mistral: null,
          tesseract: { extract: () => Promise.reject(new Error('no OCR in this test')) },
        },
      },
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await pdf.terminate();
    // The organizations and the table stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
    rmSync(storageDir, { recursive: true, force: true });
  });

  const declarations: Record<string, DeclarationSummary> = {};
  const approve = (view: RefundView, extra: Record<string, unknown> = {}) =>
    haulier('POST', '/excise/declarations', {
      quarter: QUARTER,
      fingerprint: view.fingerprint,
      mode: 'COMPENSATION',
      statement: true,
      ratesChecked: true,
      ...extra,
    });
  const confirmKm = async () => {
    for (const k of (await refund()).kmPlan) {
      const saved = await haulier('PUT', '/excise/refund/km', {
        quarter: QUARTER,
        plate: k.plate,
        km: k.quadri.map((q) => ({ quadro: q.quadro, km: q.km })),
      });
      expect(saved.status).toBe(200);
    }
  };
  /** Reopens the invoice, changes one line and validates it again. */
  const excludeFirstLine = async (reason: string | null) => {
    const id = invoices.first;
    await haulier('POST', `/excise/invoices/${id}/reopen`);
    const detail = data<InvoiceDetail>(await haulier('GET', `/excise/invoices/${id}`));
    const line = detail.lines.find((l) => l.position === 1)!;
    await haulier('POST', `/excise/invoices/${id}/lines/${line.id}/exclude`, { reason });
    expect((await haulier('POST', `/excise/invoices/${id}/validate`)).status).toBe(200);
  };

  it('cannot approve while the km per quadro are only proposed', async () => {
    const first = await upload(await savoPdf({ customerVat, fixture: shifted() }));
    expect(first.state).toBe('VALIDATED');
    invoices.first = first.id;
    const overview = data<ExciseOverview>(await haulier('GET', `/excise?quarter=${QUARTER}`));
    for (const v of overview.vehicles) {
      await haulier('PUT', `/excise/vehicles/${v.id}`, {
        plate: v.plate,
        kind: 'TRACTOR',
        euroClass: 6,
        maxMassKg: 44000,
      });
      await haulier('POST', `/excise/vehicles/${v.id}/confirm`);
      await haulier('POST', '/excise/km', {
        vehicleId: v.id,
        quarter: QUARTER,
        start: 100000,
        end: 108000,
      });
    }
    const view = await refund();
    expect(view.totals.refund).toBe('899.95');
    expect(codes(view)).toContain('KM_TO_CONFIRM');
    expect(view.kmPlan.map((k) => [k.plate, k.total, k.source])).toEqual([
      ['AA000AA', 8000, 'PROPOSED'],
      ['BB000BB', 8000, 'PROPOSED'],
    ]);
    expect(view).toMatchObject({ canApprove: true, canManage: true, current: null });
    const refused = await approve(view);
    expect(refused.status).toBe(409);
    expect(refused.body.error?.code).toBe('EXCISE_BLOCKED');
  });

  it('confirms the km of each quadro only when they add up to the km of the quarter', async () => {
    const plan = (await refund()).kmPlan[0];
    const km = plan.quadri.map((q) => ({ quadro: q.quadro, km: q.km! }));
    const wrong = await haulier('PUT', '/excise/refund/km', {
      quarter: QUARTER,
      plate: plan.plate,
      km: km.map((k, i) => (i === 0 ? { ...k, km: k.km + 1 } : k)),
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error?.code).toBe('EXCISE_KM_SUM');
    expect(wrong.body.error?.message).toContain('8001');
    const partial = await haulier('PUT', '/excise/refund/km', {
      quarter: QUARTER,
      plate: plan.plate,
      km: [{ quadro: km[0].quadro, km: 8000 }],
    });
    expect(partial.status).toBe(400);

    await confirmKm();
    const view = await refund();
    expect(view.rows.every((r) => r.kmSource === 'DECLARED')).toBe(true);
    expect(view.kmPlan.every((k) => k.source === 'DECLARED')).toBe(true);
    expect(codes(view)).toEqual(['RATES_NOT_VERIFIED']);
    expect(view.blocking).toBe(0);
    const logged = await prisma.auditLog.count({
      where: { tenantId: org.haulier, eventType: 'excise.km_quadro.saved' },
    });
    expect(logged).toBe(2);
  });

  it('approves only an administrator, on the calculation seen, with the rates checked', async () => {
    const view = await refund();
    const operator = await call(
      'POST',
      '/excise/declarations',
      org.haulier,
      people.operator,
      { quarter: QUARTER, fingerprint: view.fingerprint, mode: 'CASH', statement: true },
      'OPERATOR',
    );
    expect(operator.status).toBe(403);
    const seen = await call(
      'GET',
      `/excise/refund?quarter=${QUARTER}`,
      org.haulier,
      people.operator,
      undefined,
      'OPERATOR',
    );
    expect(data<RefundView>(seen).canApprove).toBe(false);

    const stale = await approve(view, { fingerprint: 'a'.repeat(64) });
    expect(stale.body.error?.code).toBe('EXCISE_CHANGED');
    const unchecked = await approve(view, { ratesChecked: false });
    expect(unchecked.status).toBe(400);
    expect(unchecked.body.error?.code).toBe('EXCISE_RATES_NOT_CHECKED');
    expect((await approve(view, { statement: false })).status).toBe(400);
  });

  it('approves 899,95 €: a PDF that never changes, also in the archive', async () => {
    const view = await refund();
    const approved = await approve(view);
    expect(approved.status).toBe(201);
    const v1 = data<DeclarationSummary>(approved);
    declarations.v1 = v1;
    expect(v1).toMatchObject({
      version: 1,
      totalLiters: '3662.34',
      totalRefund: '899.95',
      mode: 'COMPENSATION',
      superseded: false,
      sent: null,
      ratesChecked: true,
      rateTable: { version: 1, verified: false },
      reason: null,
    });
    expect(v1.approvedBy.toLowerCase()).toBe(`haulier-${run}@accise4a.local`.toLowerCase());

    const after = await refund();
    expect(after.current?.id).toBe(v1.id);
    expect(after.changed).toBe(false);
    const again = await approve(after);
    expect(again.body.error?.code).toBe('EXCISE_UNCHANGED');

    const file = await haulier('GET', `/excise/declarations/${v1.id}/export?format=pdf`);
    expect(file.status).toBe(200);
    expect(createHash('sha256').update(file.raw).digest('hex')).toBe(v1.pdfSha256);
    const text = (await pdf.extract(file.raw, { maxPages: 0, minTextChars: 0 })).text;
    expect(text).toContain('Dichiarazione approvata');
    expect(text).toContain('versione 1');
    expect(text).toContain('899,95');
    expect(text).toContain('compensazione in F24');
    expect(text).toContain('DPR 445/2000');
    expect(text).not.toContain('non è la dichiarazione');
    const twice = await haulier('GET', `/excise/declarations/${v1.id}/export?format=pdf`);
    expect(Buffer.compare(twice.raw, file.raw)).toBe(0);

    const xlsx = await haulier('GET', `/excise/declarations/${v1.id}/export?format=xlsx`);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(xlsx.raw as unknown as ArrayBuffer);
    const summary = book.getWorksheet('Riepilogo per targa e quadro')!;
    expect(summary.getRow(summary.rowCount).getCell(6).value).toBe(899.95);

    const stored = await prisma.exciseDeclaration.findUniqueOrThrow({ where: { id: v1.id } });
    expect(stored.documentId).not.toBeNull();
    const rows = await prisma.exciseDeclarationRow.findMany({ where: { declarationId: v1.id } });
    expect(rows).toHaveLength(expected.length);
    expect(rows.every((r) => r.lineIds.length > 0 && r.km > 0)).toBe(true);
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: org.haulier, eventType: 'excise.declaration.approved' },
    });
    expect(audit?.payload).toMatchObject({ version: 1, refund: '899.95', pdfSha256: v1.pdfSha256 });
  });

  it('the database refuses any change to what was approved', async () => {
    const id = declarations.v1.id;
    await expect(
      prisma.exciseDeclaration.update({ where: { id }, data: { totalRefund: '999.99' } }),
    ).rejects.toThrow(/cannot be changed/);
    await expect(
      prisma.exciseDeclaration.update({ where: { id }, data: { mode: 'CASH' } }),
    ).rejects.toThrow(/cannot be changed/);
    const row = await prisma.exciseDeclarationRow.findFirstOrThrow({
      where: { declarationId: id },
    });
    await expect(
      prisma.exciseDeclarationRow.update({ where: { id: row.id }, data: { km: 1 } }),
      // The trigger refuses it; the role of the application has no UPDATE on it at all (CI).
    ).rejects.toThrow(/not allowed|permission denied/);
  });

  it('a changed invoice makes a version 2, with its reason; version 1 stays as it was', async () => {
    const used = data<InvoiceDetail>(await haulier('GET', `/excise/invoices/${invoices.first}`));
    expect(used.inDeclarations).toEqual([{ id: declarations.v1.id, quarter: QUARTER, version: 1 }]);
    await excludeFirstLine('Rifornimento di un mezzo a noleggio');
    const view = await refund();
    expect(view.totals.liters).toBe('3306.27');
    expect(view.changed).toBe(true);
    expect(view.current?.version).toBe(1);

    const noReason = await approve(view);
    expect(noReason.body.error?.code).toBe('EXCISE_REASON_REQUIRED');
    const approved = await approve(view, {
      reason: 'Escluso un rifornimento a noleggio',
      mode: 'CASH',
    });
    expect(approved.status).toBe(201);
    const v2 = data<DeclarationSummary>(approved);
    declarations.v2 = v2;
    expect(v2).toMatchObject({ version: 2, reason: 'Escluso un rifornimento a noleggio' });
    expect(Number(v2.totalRefund)).toBeLessThan(899.95);

    const now = await refund();
    expect(now.current?.id).toBe(v2.id);
    expect(now.changed).toBe(false);
    expect(now.declarations.map((d) => [d.version, d.superseded])).toEqual([
      [2, false],
      [1, true],
    ]);
    // Version 1 as approved: same numbers, same PDF.
    const v1 = data<{ declaration: DeclarationSummary; calc: RefundCalc }>(
      await haulier('GET', `/excise/declarations/${declarations.v1.id}`),
    );
    expect(v1.declaration.superseded).toBe(true);
    expect(v1.calc.totals.refund).toBe('899.95');
    const file = await haulier(
      'GET',
      `/excise/declarations/${declarations.v1.id}/export?format=pdf`,
    );
    expect(createHash('sha256').update(file.raw).digest('hex')).toBe(declarations.v1.pdfSha256);
  });

  it('notes the sending of the declaration in force once, then the outcome', async () => {
    const v2 = declarations.v2.id;
    const tooEarly = await haulier('POST', `/excise/declarations/${v2}/outcome`, {
      outcome: 'Accolta',
    });
    expect(tooEarly.body.error?.code).toBe('EXCISE_NOT_SENT');
    const future = await haulier('POST', `/excise/declarations/${v2}/sent`, {
      date: '2999-01-01',
      channel: 'EDI',
    });
    expect(future.status).toBe(400);
    const superseded = await haulier('POST', `/excise/declarations/${declarations.v1.id}/sent`, {
      date: new Date().toISOString().slice(0, 10),
      channel: 'EDI',
    });
    expect(superseded.body.error?.code).toBe('EXCISE_SUPERSEDED');

    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
    const sent = await haulier('POST', `/excise/declarations/${v2}/sent`, {
      date: today,
      channel: 'EDI',
      protocol: 'PROT-123 (dato di prova)',
    });
    expect(sent.status).toBe(200);
    expect(data<DeclarationSummary>(sent).sent).toMatchObject({
      date: today,
      channel: 'EDI',
      protocol: 'PROT-123 (dato di prova)',
    });
    const twice = await haulier('POST', `/excise/declarations/${v2}/sent`, {
      date: today,
      channel: 'PEC',
    });
    expect(twice.body.error?.code).toBe('EXCISE_ALREADY_SENT');
    await expect(
      prisma.exciseDeclaration.update({ where: { id: v2 }, data: { sentProtocol: 'ALTRO' } }),
    ).rejects.toThrow(/cannot be changed/);

    const outcome = await haulier('POST', `/excise/declarations/${v2}/outcome`, {
      outcome: 'Credito riconosciuto (dato di prova)',
    });
    expect(data<DeclarationSummary>(outcome).outcome?.text).toBe(
      'Credito riconosciuto (dato di prova)',
    );
  });

  it('an association approves only with a delegation that includes APPROVE', async () => {
    const grant = async (operations: string[]) => {
      const g = await prisma.accessGrant.create({
        data: {
          grantorOrgId: org.haulier,
          granteeType: 'ORGANIZATION',
          granteeOrgId: org.assoc,
          scope: { types: ['excise_refund'] },
          operations: operations as never,
          validUntil: new Date(Date.now() + 30 * DAY),
        },
      });
      await prisma.accessGrantBeneficiary.create({
        data: { grantId: g.id, userId: people.assoc, status: 'ACTIVE' },
      });
      return g.id;
    };
    await excludeFirstLine(null);
    const updating = await grant(['READ', 'UPDATE']);
    const viewed = data<RefundView>(
      await call(
        'GET',
        `/grants/${updating}/excise/refund?quarter=${QUARTER}`,
        org.assoc,
        people.assoc,
      ),
    );
    expect(viewed).toMatchObject({ canApprove: false, canManage: true, changed: true });
    const body = {
      quarter: QUARTER,
      fingerprint: viewed.fingerprint,
      mode: 'COMPENSATION',
      statement: true,
      ratesChecked: true,
      reason: 'Riammesso il rifornimento',
    };
    const refused = await call(
      'POST',
      `/grants/${updating}/excise/declarations`,
      org.assoc,
      people.assoc,
      body,
    );
    expect(refused.status).toBe(403);

    const approving = await grant(['READ', 'APPROVE']);
    const approved = await call(
      'POST',
      `/grants/${approving}/excise/declarations`,
      org.assoc,
      people.assoc,
      body,
    );
    expect(approved.status).toBe(201);
    const v3 = data<DeclarationSummary>(approved);
    declarations.v3 = v3;
    expect(v3).toMatchObject({ version: 3, totalRefund: '899.95', viaDelegation: true });
    expect(v3.approvedBy).toContain('(con delega)');
    const stored = await prisma.exciseDeclaration.findUniqueOrThrow({ where: { id: v3.id } });
    expect(stored).toMatchObject({ actorOrgId: org.assoc, grantId: approving });
  });

  it('another company does not see the declarations', async () => {
    const foreign = await call(
      'GET',
      `/excise/declarations/${declarations.v1.id}`,
      org.other,
      people.other,
    );
    expect(foreign.status).toBe(404);
    const file = await call(
      'GET',
      `/excise/declarations/${declarations.v1.id}/export?format=pdf`,
      org.other,
      people.other,
    );
    expect(file.status).toBe(404);
  });

  describe('deadlines and notices of the refund (ART-A5)', () => {
    const today = () =>
      new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
    const deadline = (key: string) =>
      prisma.complianceDeadline.findUnique({
        where: { tenantId_exciseKey: { tenantId: org.haulier, exciseKey: key } },
      });
    const messages = (eventType: string) =>
      prisma.outboxMessage.findMany({
        where: { tenantId: org.haulier, eventType },
        orderBy: { createdAt: 'asc' },
      });

    it('the sending goes with the choice: compensation in F24 only through E.D.I.', async () => {
      const v3 = declarations.v3.id;
      await prisma.complianceDeadline.create({
        data: {
          tenantId: org.haulier,
          category: 'ACCISE',
          exciseKey: `WINDOW:${QUARTER}`,
          title: 'Finestra di prova',
          dueDate: new Date(`${year + 1}-01-01T00:00:00Z`),
          certainty: 'TO_VERIFY',
        },
      });
      const pec = await haulier('POST', `/excise/declarations/${v3}/sent`, {
        date: today(),
        channel: 'PEC',
      });
      expect(pec.status).toBe(400);
      expect(pec.body.error?.message).toMatch(/non si invia via PEC/);
      const paper = await haulier('POST', `/excise/declarations/${v3}/sent`, {
        date: today(),
        channel: 'PAPER',
      });
      expect(paper.body.error?.message).toMatch(/solo con il servizio telematico E\.D\.I\./);

      const sent = await haulier('POST', `/excise/declarations/${v3}/sent`, {
        date: today(),
        channel: 'EDI',
      });
      expect(sent.status).toBe(200);
      expect(await deadline(`WINDOW:${QUARTER}`)).toMatchObject({ status: 'CLOSED' });
      const from = await deadline(`CREDIT_FROM:${v3}`);
      const until = await deadline(`CREDIT_UNTIL:${v3}`);
      const plus31 = new Date(`${today()}T00:00:00Z`);
      plus31.setUTCDate(plus31.getUTCDate() + 31);
      expect(from).toMatchObject({ category: 'ACCISE', status: 'OPEN', certainty: 'TO_VERIFY' });
      expect(from?.dueDate.toISOString().slice(0, 10)).toBe(plus31.toISOString().slice(0, 10));
      expect(until?.dueDate.toISOString().slice(0, 10)).toBe(
        `${Number(today().slice(0, 4)) + 1}-12-31`,
      );
      // Version 2 was a refund in money: no credit to use in F24.
      expect(await deadline(`CREDIT_FROM:${declarations.v2.id}`)).toBeNull();

      const rejected = await haulier('POST', `/excise/declarations/${v3}/outcome`, {
        outcome: 'Respinta (dato di prova)',
        rejected: true,
      });
      expect(rejected.status).toBe(200);
      expect(await deadline(`CREDIT_FROM:${v3}`)).toMatchObject({ status: 'CLOSED' });
      expect(await deadline(`CREDIT_UNTIL:${v3}`)).toMatchObject({ status: 'CLOSED' });
    });

    it('puts the ADM window of the quarter in «Scadenze» once, «da verificare»', async () => {
      expect(
        await syncExciseDeadlines(prisma, org.haulier, new Date(`${year}-11-30T12:00:00Z`)),
      ).toBe(0);
      expect(
        await syncExciseDeadlines(prisma, org.haulier, new Date(`${year}-12-01T12:00:00Z`)),
      ).toBe(1);
      expect(
        await syncExciseDeadlines(prisma, org.haulier, new Date(`${year}-12-20T12:00:00Z`)),
      ).toBe(0);
      const window = await deadline(`WINDOW:${year}-Q4`);
      expect(window).toMatchObject({ category: 'ACCISE', certainty: 'TO_VERIFY', status: 'OPEN' });
      // The last day of January, or the first working day after it.
      const due = window!.dueDate.toISOString().slice(0, 10);
      expect(due >= `${year + 1}-01-31` && due <= `${year + 1}-02-03`).toBe(true);
      // An organization without the excise refund gets nothing.
      expect(
        await syncExciseDeadlines(prisma, org.assoc, new Date(`${year}-12-01T12:00:00Z`)),
      ).toBe(0);
    });

    it('tells the invoices to review once, and asks the company for its km in the window', async () => {
      const toReview = await prisma.exciseInvoice.count({
        where: { orgId: org.haulier, state: 'TO_REVIEW' },
      });
      const first = await checkExciseNotices(
        prisma,
        org.haulier,
        new Date(`${year + 1}-01-05T09:00:00Z`),
      );
      expect(first.invoices).toBe(toReview);
      expect(await messages(EXCISE_INVOICES_TO_REVIEW)).toHaveLength(toReview > 0 ? 1 : 0);

      const missing = await missingForQuarter(prisma, org.haulier, `${year}-Q4`);
      const anything = missing.missingKm.length + missing.toConfirm.length > 0;
      // The vehicles of the run have no km of the 4th quarter yet.
      expect(missing.missingKm.length).toBeGreaterThan(0);
      expect(first.kmRequest).toBe(anything ? 'OPEN' : null);
      const again = await checkExciseNotices(
        prisma,
        org.haulier,
        new Date(`${year + 1}-01-06T09:00:00Z`),
      );
      expect(again).toEqual({ invoices: 0, kmRequest: null });
      const last = await checkExciseNotices(
        prisma,
        org.haulier,
        new Date(`${year + 1}-01-28T09:00:00Z`),
      );
      expect(last.kmRequest).toBe(anything ? 'LAST' : null);
      const km = await messages(EXCISE_KM_REQUEST);
      expect(km).toHaveLength(anything ? 2 : 0);
      if (anything) {
        expect(km[0].payload).toMatchObject({ quarter: `${year}-Q4`, ...missing });
      }
    });

    it('the association asks for the km by hand once a day; the company itself does not', async () => {
      const g = await prisma.accessGrant.create({
        data: {
          grantorOrgId: org.haulier,
          granteeType: 'ORGANIZATION',
          granteeOrgId: org.assoc,
          scope: { types: ['excise_refund'] },
          operations: ['READ', 'UPDATE'],
          validUntil: new Date(Date.now() + 10 * DAY),
        },
      });
      await prisma.accessGrantBeneficiary.create({
        data: { grantId: g.id, userId: people.assoc, status: 'ACTIVE' },
      });
      const { delegates } = await exciseDelegates(prisma, org.haulier);
      expect(delegates.map((d) => d.userId)).toContain(people.assoc);

      const missing = await missingForQuarter(prisma, org.haulier, `${year}-Q4`);
      const asked = await call(
        'POST',
        `/grants/${g.id}/excise/km/request`,
        org.assoc,
        people.assoc,
        { quarter: `${year}-Q4` },
      );
      if (missing.missingKm.length + missing.toConfirm.length === 0) {
        expect(asked.status).toBe(400);
      } else {
        expect(asked.status).toBe(200);
        const twice = await call(
          'POST',
          `/grants/${g.id}/excise/km/request`,
          org.assoc,
          people.assoc,
          { quarter: `${year}-Q4` },
        );
        expect(twice.status).toBe(409);
      }
      const own = await haulier('POST', '/excise/km/request', { quarter: `${year}-Q4` });
      expect(own.status).toBe(400);

      // The refund says when the delegation ends, and the window of the quarter.
      const view = data<RefundView & { window: { closes: string }; delegationUntil: string }>(
        await call(
          'GET',
          `/grants/${g.id}/excise/refund?quarter=${QUARTER}`,
          org.assoc,
          people.assoc,
        ),
      );
      expect(view.window.closes >= `${year}-10-31`).toBe(true);
      expect(view.delegationUntil.slice(0, 10)).toBe(g.validUntil.toISOString().slice(0, 10));
    });

    it('the notices reach the administrators, and the delegates for the invoices', async () => {
      const users = new UserRepository(prisma);
      await users.createUser(org.haulier, {
        email: `tg-admin-${run}@accise5.local`,
        role: 'ADMIN',
        telegramId: `a5-admin-${run}`,
      });
      const delegate = await users.createUser(org.assoc, {
        email: `tg-assoc-${run}@accise5.local`,
        role: 'MEMBER',
        telegramId: `a5-assoc-${run}`,
      });
      const g = await prisma.accessGrant.create({
        data: {
          grantorOrgId: org.haulier,
          granteeType: 'ORGANIZATION',
          granteeOrgId: org.assoc,
          scope: { types: ['excise_refund'] },
          operations: ['READ'],
          validUntil: new Date(Date.now() + 10 * DAY),
        },
      });
      await prisma.accessGrantBeneficiary.create({
        data: { grantId: g.id, userId: delegate.id, status: 'ACTIVE' },
      });
      // An invoice back to review.
      expect((await haulier('POST', `/excise/invoices/${invoices.first}/reopen`)).status).toBe(200);
      const checked = await checkExciseNotices(
        prisma,
        org.haulier,
        new Date(`${year + 1}-02-10T09:00:00Z`),
      );
      expect(checked.invoices).toBe(1);

      const sent: Array<{ chatId: string; text: string; options?: unknown }> = [];
      const telegram: TelegramNotifier = {
        sendDocument: () => Promise.resolve(),
        sendMessage: (chatId, text, options) => {
          sent.push({ chatId, text, options });
          return Promise.resolve();
        },
      };
      const urls = { appUrl: 'https://x.test/app', miniAppUrl: 'https://x.test/app/tg' };
      const deliver = async (handler: OutboxEventHandler, eventType: string) => {
        const [message] = (await messages(eventType)).slice(-1);
        sent.length = 0;
        const deliveries = await handler.resolveDeliveries({
          ...message,
          attempts: 1,
          claimToken: randomUUID(),
        });
        for (const d of deliveries) await d.send();
        return sent.filter((s) => s.chatId.startsWith('a5-'));
      };

      const toReview = await deliver(
        new ExciseInvoicesToReviewHandler(prisma, { telegram }, urls),
        EXCISE_INVOICES_TO_REVIEW,
      );
      expect(toReview.map((s) => s.chatId).sort()).toEqual(
        [`a5-admin-${run}`, `a5-assoc-${run}`].sort(),
      );
      expect(toReview[0].text).toContain('1 fattura del gasolio da rivedere per Autotrasporti');
      // The Mini App button only where the platform turned it on for the company.
      expect(toReview.every((s) => s.options === undefined)).toBe(true);
      await prisma.tenant.update({
        where: { id: org.haulier },
        data: { miniAppFeatures: ['excise_refund'] },
      });

      const km = await deliver(
        new ExciseKmRequestHandler(prisma, { telegram }, urls),
        EXCISE_KM_REQUEST,
      );
      expect(km.map((s) => s.chatId)).toEqual([`a5-admin-${run}`]);
      expect(km[0].text).toContain(`Rimborso accise del 4° trimestre ${year}`);
      expect(km[0].options).toEqual({
        miniApp: {
          label: 'Apri il rimborso accise',
          url: 'https://x.test/app/tg/settore/excise_refund',
        },
      });
    });
  });
});
