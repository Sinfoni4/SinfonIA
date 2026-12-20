/**
 * Fase ART-A2b (ART-32): the refund of the quarter for a company, with PostgreSQL. The invoice of
 * the fixture uploaded as the PDF of Argo, its vehicles confirmed, the km of the quarter and the
 * published table of the 3rd quarter give 899,95 €, the same on the page, in the PDF and in Excel;
 * only validated invoices count; lines left out keep their reason; a delegation needs EXPORT to
 * download. Dati di prova, in a far year of its own for each run.
 */
import { randomUUID } from 'node:crypto';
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
import type { RefundView } from '../src/core/excise/excise-refund.service.js';
import type { ExciseOverview } from '../src/core/excise/excise-vehicles.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;

type Expected = {
  atteso: {
    per_targa_quadro: Array<{ targa: string; quadro: string; litri: string; rimborso: string }>;
  };
};

describe.runIf(Boolean(DATABASE_URL))('the refund of the quarter (ART-A2b)', () => {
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
  const people = { haulier: '', assoc: '', other: '' };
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
  ): Promise<Res> =>
    app
      .inject({
        method,
        url,
        headers: authHeaders(orgId, userId, 'ADMIN'),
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
    storageDir = mkdtempSync(path.join(tmpdir(), 'sinfonia-a2b-'));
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
      (await users.createUser(orgId, { email: `${name}-${run}@accise2b.local`, role: 'ADMIN' })).id;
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
      PORT: '3048',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-excise-a2b',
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

  it('says when no table of the quarter is published, and computes nothing', async () => {
    const view = await refund(`${year}-Q4`);
    expect(view).toMatchObject({ rateTable: null, rows: [], totals: { refund: '0.00' } });
    const file = await haulier('GET', `/excise/refund/export?quarter=${year}-Q4&format=pdf`);
    expect(file.status).toBe(409);
    expect(file.body.error?.code).toBe('EXCISE_NO_RATE_TABLE');
  });

  it('gives 899,95 € from the PDF of Argo once vehicles and km are there (test 1)', async () => {
    const first = await upload(await savoPdf({ customerVat, fixture: shifted() }));
    expect(first.state).toBe('VALIDATED');
    invoices.first = first.id;

    // The vehicles came from the invoice: to confirm, so they are anomalies.
    let view = await refund();
    expect(view.totals.refund).toBe('899.95');
    expect(codes(view)).toEqual(
      expect.arrayContaining([
        'VEHICLE_NOT_CONFIRMED',
        'VEHICLE_TO_CONFIRM',
        'KM_MISSING',
        'RATES_NOT_VERIFIED',
      ]),
    );

    const overview = data<ExciseOverview>(await haulier('GET', `/excise?quarter=${QUARTER}`));
    for (const v of overview.vehicles) {
      await haulier('PUT', `/excise/vehicles/${v.id}`, {
        plate: v.plate,
        kind: 'TRACTOR',
        euroClass: 6,
        maxMassKg: 44000,
      });
      expect((await haulier('POST', `/excise/vehicles/${v.id}/confirm`)).status).toBe(200);
      const km = await haulier('POST', '/excise/km', {
        vehicleId: v.id,
        quarter: QUARTER,
        start: 100000,
        end: 108000,
        source: 'cronotachigrafo (dato di prova)',
      });
      expect(km.status).toBeLessThan(300);
    }

    view = await refund();
    expect(view.rateTable).toEqual({ quarter: QUARTER, version: 1, verified: false });
    expect(
      view.rows.map((r) => ({
        targa: r.plate,
        quadro: r.quadro,
        litri: r.liters,
        rimborso: r.refund,
      })),
    ).toEqual(expected);
    expect(view.totals).toEqual({ liters: '3662.34', refund: '899.95' });
    // Only the km split by litres is left to confirm (with the declaration), and the table.
    expect([...new Set(codes(view))].sort()).toEqual(['KM_TO_CONFIRM', 'RATES_NOT_VERIFIED']);
    expect(view.rows.every((r) => r.kmSource === 'PROPOSED')).toBe(true);
    // Every number opens on its lines, with the invoice.
    for (const r of view.rows) {
      const sum = r.lines.reduce((s, l) => s + Number(l.liters), 0);
      expect(sum.toFixed(2)).toBe(r.liters);
      expect(r.refuels).toBe(r.lines.length);
      expect(
        r.lines.every((l) => l.invoiceId === first.id && l.invoiceNumber === first.number),
      ).toBe(true);
    }
    // AdBlue and contributions are out, each with its reason.
    expect(view.excluded.length).toBeGreaterThan(0);
    expect(view.excluded.every((e) => e.product !== 'DIESEL' && e.reason.length > 3)).toBe(true);
  });

  it('writes the same numbers in the PDF and in Excel, and logs the export', async () => {
    const xlsx = await haulier('GET', `/excise/refund/export?quarter=${QUARTER}&format=xlsx`);
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers['content-disposition']).toMatch(/attachment; filename=".+\.xlsx"/);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(xlsx.raw as unknown as ArrayBuffer);
    const names = book.worksheets.map((w) => w.name);
    expect(names).toEqual(
      expect.arrayContaining(['Riepilogo', 'Quadro A-1', 'Riepilogo per targa e quadro']),
    );
    const summary = book.getWorksheet('Riepilogo per targa e quadro')!;
    const last = summary.getRow(summary.rowCount);
    expect(last.getCell(1).value).toBe('Totale');
    expect(last.getCell(5).value).toBe(3662.34);
    expect(last.getCell(6).value).toBe(899.95);

    const file = await haulier('GET', `/excise/refund/export?quarter=${QUARTER}&format=pdf`);
    expect(file.status).toBe(200);
    expect(file.raw.subarray(0, 4).toString()).toBe('%PDF');
    const text = (await pdf.extract(file.raw, { maxPages: 0, minTextChars: 0 })).text;
    expect(text).toContain('899,95');
    expect(text).toContain('3.662,34');
    expect(text).toContain('non è la dichiarazione');
    expect(text).toContain('NON ancora verificata');

    const logged = await prisma.auditLog.findMany({
      where: { tenantId: org.haulier, eventType: 'excise.refund.exported' },
    });
    expect(logged.map((l) => (l.payload as { format: string }).format).sort()).toEqual([
      'pdf',
      'xlsx',
    ]);
  });

  it('leaves out an invoice still to review, and says so', async () => {
    const tampered = await upload(
      await savoPdf({
        customerVat,
        fixture: shifted((f) => {
          f.fattura.numero = `R9${run}`;
          f.blocchi[0].gasolio[0].importo = '520.00';
        }),
      }),
    );
    expect(tampered.state).toBe('TO_REVIEW');
    const view = await refund();
    expect(view.totals.refund).toBe('899.95');
    expect(view.toReview).toBe(1);
    const pending = view.anomalies.find((a) => a.code === 'INVOICE_TO_REVIEW');
    expect(pending).toMatchObject({ blocking: true, invoices: [{ id: tampered.id }] });
    expect(pending?.message).toContain(`n. R9${run}`);
    await haulier('POST', `/excise/invoices/${tampered.id}/discard`, { reason: 'Copia di prova' });
    expect((await refund()).toReview).toBe(0);
  });

  it('a line excluded by a person leaves the calculation with its reason', async () => {
    const id = invoices.first;
    await haulier('POST', `/excise/invoices/${id}/reopen`);
    expect((await refund()).totals.liters).toBe('0.00');
    const detail = data<InvoiceDetail>(await haulier('GET', `/excise/invoices/${id}`));
    const line = detail.lines.find((l) => l.position === 1)!;
    await haulier('POST', `/excise/invoices/${id}/lines/${line.id}/exclude`, {
      reason: 'Rifornimento di un mezzo a noleggio',
    });
    expect((await haulier('POST', `/excise/invoices/${id}/validate`)).status).toBe(200);
    let view = await refund();
    expect(view.totals.liters).toBe('3306.27');
    expect(view.excluded.find((e) => e.lineId === line.id)?.reason).toContain('noleggio');

    await haulier('POST', `/excise/invoices/${id}/reopen`);
    await haulier('POST', `/excise/invoices/${id}/lines/${line.id}/exclude`, { reason: null });
    await haulier('POST', `/excise/invoices/${id}/validate`);
    view = await refund();
    expect(view.totals.refund).toBe('899.95');
  });

  it('a vehicle excluded by the office drops out with a warning', async () => {
    const overview = data<ExciseOverview>(await haulier('GET', `/excise?quarter=${QUARTER}`));
    const bb = overview.vehicles.find((v) => v.plate === 'BB000BB')!;
    await haulier('POST', `/excise/vehicles/${bb.id}/eligibility`, {
      eligibility: 'EXCLUDED',
      reason: 'Mezzo usato fuori dall’attività (dato di prova)',
    });
    const view = await refund();
    expect(view.rows.every((r) => r.plate === 'AA000AA')).toBe(true);
    expect(codes(view)).toContain('VEHICLE_EXCLUDED');
    expect(view.excluded.some((e) => e.plate === 'BB000BB')).toBe(true);
    await haulier('POST', `/excise/vehicles/${bb.id}/eligibility`, { eligibility: null });
    expect((await refund()).totals.refund).toBe('899.95');
  });

  it('an association sees it with a delegation, and downloads it only with EXPORT', async () => {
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
    const readOnly = await grant(['READ']);
    const seen = await call(
      'GET',
      `/grants/${readOnly}/excise/refund?quarter=${QUARTER}`,
      org.assoc,
      people.assoc,
    );
    expect(data<RefundView>(seen).totals.refund).toBe('899.95');
    const refused = await call(
      'GET',
      `/grants/${readOnly}/excise/refund/export?quarter=${QUARTER}&format=pdf`,
      org.assoc,
      people.assoc,
    );
    expect(refused.status).toBe(403);
    const exporting = await grant(['READ', 'EXPORT']);
    const file = await call(
      'GET',
      `/grants/${exporting}/excise/refund/export?quarter=${QUARTER}&format=xlsx`,
      org.assoc,
      people.assoc,
    );
    expect(file.status).toBe(200);
    const logged = await prisma.auditLog.findFirst({
      where: {
        tenantId: org.haulier,
        eventType: 'excise.refund.exported',
        payload: { path: ['actorOrgId'], equals: org.assoc },
      },
    });
    expect(logged).not.toBeNull();
  });

  it('another company sees only its own quarter', async () => {
    const other = await call('GET', `/excise/refund?quarter=${QUARTER}`, org.other, people.other);
    expect(data<RefundView>(other)).toMatchObject({
      rows: [],
      totals: { refund: '0.00' },
      toReview: 0,
    });
    const foreign = await call(
      'GET',
      `/grants/${randomUUID()}/excise/refund?quarter=${QUARTER}`,
      org.other,
      people.other,
    );
    expect(foreign.status).toBeGreaterThanOrEqual(400);
  });
});
