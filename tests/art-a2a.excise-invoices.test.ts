/**
 * Fase ART-A2a (ART-32): the fuel invoices of a haulier from the PDF exported by Argo. A PDF with
 * text is read on the server and passes with no one looking when the checks are green; a scanned
 * one goes to Mistral OCR (simulated here), or to the OCR of the server when the company turned
 * Mistral off. A failed check keeps it in review: fixed lines (with the values before in the log),
 * validation, reopening, discarding with a reason; credit notes; the file in the archive; the
 * delegation «Rimborso accise»; other companies never see it. Dati di prova.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { PDFDocument, rgb } from 'pdf-lib';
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
  SUPPLIER_VAT,
  savoMarkdown,
  savoPdf,
  savoPlainText,
} from './fixtures/excise/savo-invoice.js';
import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { InvoiceDetail, InvoiceList } from '../src/core/excise/excise-invoices.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;

/** A scanned page: no text layer, only a drawing (the size makes each file different). */
async function scannedPdf(seed: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  page.drawRectangle({ x: 40, y: 40, width: 100 + seed, height: 50, color: rgb(0.2, 0.2, 0.2) });
  return Buffer.from(await doc.save());
}

describe.runIf(Boolean(DATABASE_URL))('fuel invoices of the excise refund (ART-A2a)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  // Invoice numbers are «9» + run: a real number has at most three letters before its first digit.
  // The VAT number of the company of this run: 11 digits.
  const customerVat = String(Date.now()).slice(-11).padStart(11, '7');
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let storageDir: string;
  const pdf = new DocumentWorker();
  const org = { haulier: '', other: '', assoc: '' };
  const people = { haulier: '', member: '', assoc: '', other: '' };
  // What the simulated Mistral OCR and server OCR return next, and how many times they ran.
  const ocr = { markdown: [] as string[], mistral: 0, local: 0 };
  let seed = 0;

  type Method = 'GET' | 'POST' | 'PUT';
  type Res = {
    status: number;
    body: { data?: unknown; error?: { code: string; message: string } };
    raw: Buffer;
  };
  const call = (
    method: Method,
    url: string,
    orgId: string,
    userId: string,
    body?: unknown,
    role: 'ADMIN' | 'MEMBER' = 'ADMIN',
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
      }));
  const data = <T>(r: Res) => r.body.data as T;
  const haulier = (method: Method, url: string, body?: unknown) =>
    call(method, url, org.haulier, people.haulier, body);
  const fileBody = (content: Buffer, fileName = 'fattura.pdf') => ({
    fileName,
    mimeType: 'application/pdf',
    contentBase64: content.toString('base64'),
  });
  /** A scanned invoice: Mistral will return this Markdown. */
  const scanned = async (markdown: string[]) => {
    ocr.markdown = markdown;
    return scannedPdf(seed++);
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    storageDir = mkdtempSync(path.join(tmpdir(), 'sinfonia-a2a-'));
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
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER' = 'ADMIN') =>
      (await users.createUser(orgId, { email: `${name}-${run}@accise2a.local`, role })).id;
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
    people.member = await user(org.haulier, 'member', 'MEMBER');
    people.assoc = await user(org.assoc, 'assoc');
    people.other = await user(org.other, 'other');
    // The supplier of the catalog, read with the SAVO rules (shared by every run).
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

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3046',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-excise-a2a',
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
        ocr: {
          read: () => {
            ocr.mistral += 1;
            return Promise.resolve({ pages: ocr.markdown, pagesProcessed: ocr.markdown.length });
          },
        },
        readers: {
          pdf,
          mistral: null,
          // The OCR of the server loses the litres column, as on the real scanned invoice.
          tesseract: {
            extract: () => {
              ocr.local += 1;
              const text = savoPlainText({ customerVat })[0].replace(
                /(GASOLIO del [^\n]*?Km 9\s+LT\s+)[\d.,]+/g,
                '$1',
              );
              return Promise.resolve({ text, pages: 1 });
            },
          },
        },
      },
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await pdf.terminate();
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
    rmSync(storageDir, { recursive: true, force: true });
  });

  let first = '';

  it('reads the PDF of Argo with its text on the server, and it counts with no one looking', async () => {
    const argo = await savoPdf({ customerVat });
    const res = await haulier('POST', '/excise/invoices', fileBody(argo));
    expect(res.status).toBe(201);
    const invoice = data<InvoiceDetail>(res);
    first = invoice.id;
    expect(invoice).toMatchObject({
      number: '0001419/2026',
      issueDate: '2026-07-31',
      supplier: 'Consorzio S.A.V.O. (dato di prova)',
      format: 'PDF_TEXT',
      readBy: 'TEXT',
      state: 'VALIDATED',
      dieselLiters: '3662.34',
      total: '7346.91',
      blocking: 0,
    });
    expect(ocr.mistral).toBe(0);
    // The two plates were new: vehicles to confirm, and a warning each.
    expect(invoice.issues.map((i) => [i.code, i.ref])).toEqual([
      ['NEW_PLATE', 'AA000AA'],
      ['NEW_PLATE', 'BB000BB'],
    ]);
    const vehicles = await prisma.exciseVehicle.findMany({
      where: { orgId: org.haulier },
      select: { plate: true, status: true },
      orderBy: { plate: 'asc' },
    });
    expect(vehicles).toEqual([
      { plate: 'AA000AA', status: 'TO_CONFIRM' },
      { plate: 'BB000BB', status: 'TO_CONFIRM' },
    ]);
    // Confirmed in the tab Mezzi: the warnings go.
    await prisma.exciseVehicle.updateMany({
      where: { orgId: org.haulier },
      data: {
        kind: 'TRACTOR',
        euroClass: 6,
        maxMassKg: 44000,
        status: 'CONFIRMED',
        confirmedBy: people.haulier,
        confirmedAt: new Date(),
      },
    });
    const after = data<InvoiceDetail>(await haulier('GET', `/excise/invoices/${first}`));
    expect(after.issues).toEqual([]);
    // The file is in the archive of the company, and opens from the invoice.
    expect(invoice.documentId).toBeTruthy();
    const doc = await prisma.companyDocument.findUnique({ where: { id: invoice.documentId! } });
    expect(doc?.orgId).toBe(org.haulier);
    const file = await haulier('GET', `/excise/invoices/${first}/file`);
    expect(file.status).toBe(200);
    expect(file.raw.subarray(0, 5).toString()).toBe('%PDF-');

    const again = await haulier('POST', '/excise/invoices', fileBody(argo));
    expect(again.status).toBe(409);
    expect(again.body.error?.code).toBe('EXCISE_DUPLICATE');
  });

  it('a scan goes to Mistral OCR; a failed check waits for a person, who fixes it', async () => {
    const pdfFile = await scanned(
      savoMarkdown({ customerVat, edit: (f) => void (f.fattura.numero = `A9${run}`) }).map((p) =>
        p.replace('| 356,07 | 1,4360 | 511,32 |', '| 356,07 | 1,4360 | 520,00 |'),
      ),
    );
    const res = await haulier('POST', '/excise/invoices', fileBody(pdfFile, 'scansione.pdf'));
    expect(res.status).toBe(201);
    const invoice = data<InvoiceDetail>(res);
    expect(ocr.mistral).toBe(1);
    expect(invoice).toMatchObject({ format: 'PDF_IMAGE', readBy: 'MISTRAL', state: 'TO_REVIEW' });
    expect(invoice.issues.filter((i) => i.severity === 'BLOCKING').map((i) => i.code)).toEqual([
      'LINE_MATH',
      'TOTALS',
    ]);
    const refused = await haulier('POST', `/excise/invoices/${invoice.id}/validate`);
    expect(refused.status).toBe(409);
    expect(refused.body.error?.message).toMatch(/^Restano 2 controlli da risolvere: Riga 1:/);

    const line = invoice.lines.find((l) => l.position === 1)!;
    const fixed = await haulier('PUT', `/excise/invoices/${invoice.id}/lines/${line.id}`, {
      amount: '511,32',
    });
    expect(fixed.status).toBe(200);
    expect(data<InvoiceDetail>(fixed).blocking).toBe(0);
    const logged = await prisma.auditLog.findFirst({
      where: { tenantId: org.haulier, eventType: 'excise.invoice.line.edited' },
      orderBy: { createdAt: 'desc' },
      select: { payload: true },
    });
    expect(logged?.payload).toMatchObject({
      before: { amount: '520' },
      after: { amount: '511.32' },
    });

    const validated = await haulier('POST', `/excise/invoices/${invoice.id}/validate`);
    expect(data<InvoiceDetail>(validated).state).toBe('VALIDATED');
    const locked = await haulier('PUT', `/excise/invoices/${invoice.id}`, { number: 'X' });
    expect(locked.body.error?.code).toBe('EXCISE_INVOICE_STATE');
    await haulier('POST', `/excise/invoices/${invoice.id}/reopen`);
    const noReason = await haulier('POST', `/excise/invoices/${invoice.id}/discard`, {
      reason: '',
    });
    expect(noReason.status).toBe(400);
    const discarded = await haulier('POST', `/excise/invoices/${invoice.id}/discard`, {
      reason: 'Caricata per prova',
    });
    expect(data<InvoiceDetail>(discarded)).toMatchObject({
      state: 'DISCARDED',
      discardReason: 'Caricata per prova',
    });
  });

  it('lets a check pass only with a reason, and only the checks that may pass', async () => {
    const res = await haulier(
      'POST',
      '/excise/invoices',
      fileBody(
        await scanned(
          savoMarkdown({
            customerVat: '11111111111',
            edit: (f) => void (f.fattura.numero = `B9${run}`),
          }),
        ),
      ),
    );
    const invoice = data<InvoiceDetail>(res);
    expect(invoice.issues.map((i) => [i.code, i.acceptable])).toEqual([['CUSTOMER_VAT', true]]);
    const noReason = await haulier('POST', `/excise/invoices/${invoice.id}/checks`, {
      code: 'CUSTOMER_VAT',
      ref: null,
      reason: 'x',
    });
    expect(noReason.status).toBe(400);
    const wrong = await haulier('POST', `/excise/invoices/${invoice.id}/checks`, {
      code: 'DUPLICATE',
      ref: null,
      reason: 'Va bene così',
    });
    expect(wrong.status).toBe(400);
    const accepted = await haulier('POST', `/excise/invoices/${invoice.id}/checks`, {
      code: 'CUSTOMER_VAT',
      ref: null,
      reason: 'Fattura intestata al titolare, stessa impresa',
    });
    expect(data<InvoiceDetail>(accepted).issues[0]?.accepted).toEqual({
      reason: 'Fattura intestata al titolare, stessa impresa',
    });
    expect(data<InvoiceDetail>(accepted).blocking).toBe(0);
  });

  it('a credit note is linked to the invoice it corrects, with negative litres', async () => {
    const res = await haulier(
      'POST',
      '/excise/invoices',
      fileBody(
        await scanned(
          savoMarkdown({
            customerVat,
            creditNote: true,
            edit: (f) => void (f.fattura.numero = `NC9${run}`),
          }),
        ),
      ),
    );
    const note = data<InvoiceDetail>(res);
    expect(note).toMatchObject({
      kind: 'CREDIT_NOTE',
      state: 'TO_REVIEW',
      dieselLiters: '-3662.34',
    });
    expect(note.issues.map((i) => i.code)).toEqual(['CREDIT_NOTE_LINK']);
    expect(note.creditCandidates.map((c) => c.id)).toContain(first);
    const linked = await haulier('PUT', `/excise/invoices/${note.id}`, { creditOfId: first });
    expect(data<InvoiceDetail>(linked).creditOf?.id).toBe(first);
    const validated = await haulier('POST', `/excise/invoices/${note.id}/validate`);
    expect(data<InvoiceDetail>(validated).state).toBe('VALIDATED');
  });

  it('with Mistral turned off for the company, a scan is read on the server', async () => {
    const off = await haulier('PUT', '/excise/settings', { cloudOcr: false });
    expect(off.status).toBe(200);
    const before = ocr.mistral;
    const res = await haulier('POST', '/excise/invoices', fileBody(await scanned([])));
    const invoice = data<InvoiceDetail>(res);
    expect(ocr.mistral).toBe(before);
    expect(ocr.local).toBe(1);
    expect(invoice.readBy).toBe('TESSERACT');
    // The litres were not read: worked out from amount and price, and flagged.
    expect(invoice.issues.filter((i) => i.code === 'LITERS_DERIVED')).toHaveLength(12);
    const list = data<InvoiceList>(await haulier('GET', '/excise/invoices'));
    expect(list.cloudOcr).toEqual({ available: true, on: false });
    await haulier('PUT', '/excise/settings', { cloudOcr: true });
  });

  it('refuses a file that is not a PDF', async () => {
    const res = await haulier('POST', '/excise/invoices', {
      fileName: 'fattura.txt',
      mimeType: 'text/plain',
      contentBase64: Buffer.from('GASOLIO del 03.07.2026').toString('base64'),
    });
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe('EXCISE_INVALID_FILE');
  });

  it('a member reads, the other companies never see the invoices', async () => {
    const asMember = await call(
      'GET',
      '/excise/invoices',
      org.haulier,
      people.member,
      undefined,
      'MEMBER',
    );
    expect(data<InvoiceList>(asMember)).toMatchObject({ canManage: false });
    const upload = await call(
      'POST',
      '/excise/invoices',
      org.haulier,
      people.member,
      fileBody(await scannedPdf(999)),
      'MEMBER',
    );
    expect(upload.status).toBe(403);
    const other = await call('GET', `/excise/invoices/${first}`, org.other, people.other);
    expect(other.status).toBe(404);
    const otherList = data<InvoiceList>(
      await call('GET', '/excise/invoices', org.other, people.other),
    );
    expect(otherList.invoices).toEqual([]);
  });

  it('with the function off no invoice is read, as the vehicles', async () => {
    const id = data<InvoiceList>(await haulier('GET', '/excise/invoices')).invoices[0].id;
    await prisma.tenant.update({ where: { id: org.haulier }, data: { enabledFeatures: [] } });
    try {
      for (const url of ['', `/${id}`, `/${id}/file`, `/${id}/text`]) {
        const res = await haulier('GET', `/excise/invoices${url}`);
        expect([url, res.status, res.body.error?.code]).toEqual([url, 403, 'EXCISE_FEATURE_OFF']);
      }
    } finally {
      await prisma.tenant.update({
        where: { id: org.haulier },
        data: { enabledFeatures: ['excise_refund'] },
      });
    }
    expect((await haulier('GET', `/excise/invoices/${id}`)).status).toBe(200);
  });

  it('an association works on them through a delegation that covers «Rimborso accise»', async () => {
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
    const list = await call('GET', `/grants/${readOnly}/excise/invoices`, org.assoc, people.assoc);
    expect(data<InvoiceList>(list).invoices.length).toBeGreaterThan(0);
    const refused = await call(
      'POST',
      `/grants/${readOnly}/excise/invoices`,
      org.assoc,
      people.assoc,
      fileBody(await scannedPdf(1000)),
    );
    expect(refused.status).toBe(403);

    const update = await grant(['READ', 'UPDATE']);
    const pdfFile = await scanned(
      savoMarkdown({ customerVat, edit: (f) => void (f.fattura.numero = `D9${run}`) }),
    );
    const res = await call(
      'POST',
      `/grants/${update}/excise/invoices`,
      org.assoc,
      people.assoc,
      fileBody(pdfFile),
    );
    expect(res.status).toBe(201);
    const invoice = data<InvoiceDetail>(res);
    // With SPE (ADR-009) a scan read by Mistral counts by itself only when the platform turned it on.
    expect(invoice).toMatchObject({
      state: process.env.EXCISE_TEST_READER === 'SPE' ? 'TO_REVIEW' : 'VALIDATED',
      viaDelegation: true,
    });
    const row = await prisma.exciseInvoice.findUnique({ where: { id: invoice.id } });
    expect(row).toMatchObject({ orgId: org.haulier, actorOrgId: org.assoc });
    const file = await call(
      'GET',
      `/grants/${update}/excise/invoices/${invoice.id}/file`,
      org.assoc,
      people.assoc,
    );
    expect(file.status).toBe(200);
  });

  it('never deletes an invoice: the application role cannot', async () => {
    const grants = await prisma.$queryRaw<Array<{ grantee: string }>>`
      SELECT grantee FROM information_schema.role_table_grants
       WHERE table_name = 'excise_invoice' AND privilege_type = 'DELETE'
         AND grantee IN ('sinfonia_app', 'sinfonia_staging_app')`;
    expect(grants).toEqual([]);
  });

  describe('photos of an invoice from the Mini App (ART-A4b)', () => {
    // A 1x1 PNG: the content of the page is what the simulated OCR returns.
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );

    it('become one PDF, a page each, read as a scan and archived', async () => {
      ocr.markdown = savoMarkdown({
        customerVat,
        edit: (f) => void (f.fattura.numero = `F9${run}`),
      });
      const before = ocr.mistral;
      const res = await haulier('POST', '/excise/invoices/photos', {
        photos: [
          { contentBase64: png.toString('base64') },
          { contentBase64: png.toString('base64') },
        ],
      });
      expect(res.status).toBe(201);
      const invoice = data<InvoiceDetail>(res);
      expect(ocr.mistral).toBe(before + 1);
      expect(invoice).toMatchObject({
        format: 'PDF_IMAGE',
        readBy: 'MISTRAL',
        pages: 2,
        number: `F9${run}`,
      });
      expect(invoice.documentId).not.toBeNull();
      const file = await haulier('GET', `/excise/invoices/${invoice.id}/file`);
      expect(file.raw.subarray(0, 5).toString()).toBe('%PDF-');
      await haulier('POST', `/excise/invoices/${invoice.id}/discard`, { reason: 'Foto di prova' });
    });

    // The Mini App sends the photos as multipart: more than the one file of the other uploads.
    const multipart = (count: number) => {
      const boundary = '----sinfoniaExcisePhotos';
      const parts = Array.from({ length: count }, (_, i) => [
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="foto-${i + 1}.png"\r\nContent-Type: image/png\r\n\r\n`,
        ),
        png,
        Buffer.from('\r\n'),
      ]).flat();
      return app.inject({
        method: 'POST',
        url: '/excise/invoices/photos',
        headers: {
          ...authHeaders(org.haulier, people.haulier, 'ADMIN'),
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        payload: Buffer.concat([...parts, Buffer.from(`--${boundary}--\r\n`)]),
      });
    };

    it('accepts the photos as multipart, as the Mini App sends them', async () => {
      ocr.markdown = savoMarkdown({
        customerVat,
        edit: (f) => void (f.fattura.numero = `G9${run}`),
      });
      const res = await multipart(3);
      expect(res.statusCode).toBe(201);
      const invoice = res.json<{ data: InvoiceDetail }>().data;
      expect(invoice).toMatchObject({ pages: 3, number: `G9${run}` });
      await haulier('POST', `/excise/invoices/${invoice.id}/discard`, { reason: 'Foto di prova' });
      const many = await multipart(7);
      expect(many.statusCode).toBe(400);
      expect(many.json<{ error: { code: string } }>().error.code).toBe('EXCISE_INVALID_FILE');
    });

    it('refuses what is not a photo, and too many photos', async () => {
      const text = await haulier('POST', '/excise/invoices/photos', {
        photos: [{ contentBase64: Buffer.from('non è una foto').toString('base64') }],
      });
      expect(text.status).toBe(400);
      expect(text.body.error?.code).toBe('EXCISE_INVALID_FILE');
      const many = await haulier('POST', '/excise/invoices/photos', {
        photos: Array.from({ length: 7 }, () => ({ contentBase64: png.toString('base64') })),
      });
      expect(many.status).toBe(400);
    });
  });
});
