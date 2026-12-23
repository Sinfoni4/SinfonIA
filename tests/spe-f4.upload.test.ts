/**
 * SPE F4 with PostgreSQL: the electronic invoice (.xml, .xml.p7m) uploaded to the excise module
 * (dato di prova).
 * - Only with EXCISE_XML on; then for every organization, whoever reads its PDFs.
 * - An invoice for each in the file; every one waits for a person, also with no check open.
 * - The original goes to the archive; the browser gets it only as a file to save, and a person
 *   reads the text written from its fields.
 * - The same invoice from its PDF is a duplicate; a file that is not an invoice says why.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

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
  articleCode,
  invoicesOfPrint,
  invoiceXml,
  p7m,
  plateData,
  type XmlInvoice,
} from './fixtures/perception/e-invoice-xml.js';
import {
  assoSoftwarePages,
  PRINT_CUSTOMER_VAT,
  PRINT_INVOICES,
  printPdf,
  sdiPages,
} from './fixtures/perception/fuel-prints.js';
import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { InvoiceDetail, InvoiceList } from '../src/core/excise/excise-invoices.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe.runIf(Boolean(DATABASE_URL))('electronic invoices of the excise refund (SPE F4)', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let on: ReturnType<typeof buildServer>;
  let off: ReturnType<typeof buildServer>;
  let storageDir: string;
  const pdf = new DocumentWorker();
  const org = { a: '', b: '', other: '' };
  const people = { a: '', b: '', other: '' };

  const call = async (
    app: ReturnType<typeof buildServer>,
    o: keyof typeof org,
    method: 'GET' | 'POST',
    url: string,
    payload?: object,
  ) => {
    const res = await app.inject({
      method,
      url,
      headers: authHeaders(org[o], people[o], 'ADMIN'),
      ...(payload ? { payload } : {}),
    });
    const body = res.headers['content-type']?.includes('json')
      ? res.json<{ data?: unknown; error?: { code: string; message: string } }>()
      : {};
    return { status: res.statusCode, headers: res.headers, raw: res.rawPayload, ...body };
  };
  const upload = (
    app: ReturnType<typeof buildServer>,
    o: keyof typeof org,
    content: Buffer,
    fileName = 'fattura.xml',
  ) =>
    call(app, o, 'POST', '/excise/invoices', {
      fileName,
      mimeType: 'application/xml',
      contentBase64: content.toString('base64'),
    });
  const xmlOf = (invoices: XmlInvoice[]) => Buffer.from(invoiceXml(invoices));
  const detailOf = async (o: keyof typeof org, id: string) =>
    (await call(on, o, 'GET', `/excise/invoices/${id}`)).data as InvoiceDetail;
  /** One invoice that adds up, with its plate in the row. */
  const small = (number: string, other = plateData('AB123CD'), codes = ''): XmlInvoice => ({
    number,
    date: '2026-10-31',
    total: '184.22',
    summary: [['151.00', '33.22']],
    rows: [
      {
        description: 'GASOLIO del 03.10.2026 - Ore 07:45',
        quantity: '100.00',
        price: '1.50',
        total: '150.00',
        other,
        codes,
      },
      { description: 'CONTRIBUTO CARBURANTE', quantity: '100.00', price: '0.01', total: '1.00' },
    ],
  });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    storageDir = mkdtempSync(path.join(tmpdir(), 'sinfonia-spe-f4-'));
    const users = new UserRepository(prisma);
    for (const o of ['a', 'b', 'other'] as const) {
      org[o] = (
        await new TenantRepository(prisma).createTenant({
          name: `Autotrasporti ${o} ${run} (dato di prova)`,
          module: 'artisan',
        })
      ).id;
      await prisma.tenant.update({
        where: { id: org[o] },
        data: { enabledFeatures: ['excise_refund'], vatNumber: PRINT_CUSTOMER_VAT },
      });
      const email = `${o}-${run}@spe-f4.local`;
      people[o] = (await users.createUser(org[o], { email, role: 'ADMIN' })).id;
    }
    const server = (xml: boolean) => {
      const cfg = loadConfig({
        NODE_ENV: 'test',
        PORT: '3047',
        DATABASE_URL: DATABASE_URL!,
        SERVICE_NAME: 'sinfonia-spe-f4',
        RATE_LIMIT_PER_MINUTE: '100000',
        RATE_LIMIT_AI_PER_MINUTE: '100000',
        RATE_LIMIT_TENANT_PER_MINUTE: '100000',
        ...(xml ? { EXCISE_XML: 'true' } : {}),
        ...TEST_AUTH_ENV,
      });
      const service = new PracticeApplicationService(prisma);
      const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
      return buildServer(cfg, createLogger(cfg), {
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
          ocr: null,
          speShadow: true,
          readers: {
            pdf,
            mistral: null,
            tesseract: { extract: () => Promise.reject(new Error('mai chiamato')) },
          },
        },
      });
    };
    on = server(true);
    off = server(false);
    await Promise.all([on.ready(), off.ready()]);
  });

  afterAll(async () => {
    await on?.close();
    await off?.close();
    await pdf.terminate();
    await prisma?.$disconnect();
    rmSync(storageDir, { recursive: true, force: true });
  });

  it('off unless set: refused as before, and the pages are not told of it', async () => {
    const res = await upload(off, 'b', xmlOf([small('OFF1')]));
    expect(res.status).toBe(400);
    expect(res.error).toMatchObject({
      code: 'EXCISE_INVALID_FILE',
      message: 'Carica il PDF della fattura, come esportato da Argo',
    });
    expect((await call(off, 'b', 'GET', '/excise/invoices')).data).toMatchObject({ xml: false });
    expect((await call(on, 'b', 'GET', '/excise/invoices')).data).toMatchObject({ xml: true });
  });

  it('a signed file of three invoices: three, each for a person, and the original kept', async () => {
    const content = p7m(xmlOf(invoicesOfPrint(sdiPages())), 'ber');
    const res = await upload(on, 'a', content, 'IT01_prova.xml.p7m');
    expect(res.status).toBe(201);
    const first = res.data as InvoiceDetail;
    expect(first).toMatchObject({
      number: PRINT_INVOICES[0].number,
      format: 'XML',
      readBy: 'XML',
      readByLabel: 'XML',
      state: 'TO_REVIEW',
      layoutId: 'fatturapa_xml.v1',
    });
    expect(first.sameFile).toHaveLength(2);
    expect(first.issues.filter((i) => i.code === 'CUSTOMER_VAT')).toEqual([]);
    const list = (await call(on, 'a', 'GET', '/excise/invoices')).data as InvoiceList;
    expect(list.counts).toEqual({ TO_REVIEW: 3, VALIDATED: 0, DISCARDED: 0 });

    // Kept as it came, and never rendered by the browser.
    const file = await call(on, 'a', 'GET', `/excise/invoices/${first.id}/file`);
    expect(file.raw.equals(content)).toBe(true);
    expect(file.headers).toMatchObject({
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment; filename="IT01_prova.xml.p7m"',
      'x-content-type-options': 'nosniff',
    });
    const version = await prisma.companyDocumentVersion.findFirstOrThrow({
      where: { documentId: first.documentId! },
    });
    expect(version).toMatchObject({
      mimeType: 'application/pkcs7-mime',
      ocrStatus: 'COMPLETED',
    });
    // Each invoice shows its own text.
    for (const [i, id] of [first.id, ...first.sameFile.map((s) => s.id)].entries()) {
      const text = await call(on, 'a', 'GET', `/excise/invoices/${id}/text`);
      const view = text.data as { lines: string[]; signed: boolean };
      expect(view.signed).toBe(true);
      expect(view.lines).toContain(`Numero documento: ${PRINT_INVOICES[i].number}`);
    }
    // Read by SPE only: nothing to compare.
    expect(await prisma.exciseInvoiceShadow.count({ where: { orgId: org.a } })).toBe(0);
  });

  it('nobody else sees the file or its text', async () => {
    const list = (await call(on, 'a', 'GET', '/excise/invoices')).data as InvoiceList;
    for (const what of ['', '/file', '/text']) {
      const res = await call(on, 'other', 'GET', `/excise/invoices/${list.invoices[0].id}${what}`);
      expect(res.status).toBe(404);
    }
  });

  it('with every check passed it still waits, and a person validates it', async () => {
    const res = await upload(on, 'b', xmlOf([small('OK1')]));
    const invoice = res.data as InvoiceDetail;
    expect(invoice).toMatchObject({ state: 'TO_REVIEW', blocking: 0, dieselLiters: '100.00' });
    const done = await call(on, 'b', 'POST', `/excise/invoices/${invoice.id}/validate`);
    expect(done.data).toMatchObject({ state: 'VALIDATED' });
  });

  it('the same invoice from its PDF is a duplicate, and so is the same file', async () => {
    const again = await upload(on, 'a', p7m(xmlOf(invoicesOfPrint(sdiPages())), 'ber'));
    expect(again).toMatchObject({ status: 409, error: { code: 'EXCISE_DUPLICATE' } });
    const print = await printPdf(assoSoftwarePages([PRINT_INVOICES[0]]));
    await prisma.exciseSettings.upsert({
      where: { orgId: org.a },
      create: { orgId: org.a, reader: 'SPE' },
      update: { reader: 'SPE' },
    });
    const res = await upload(on, 'a', print, 'fattura.pdf');
    expect(res.status).toBe(201);
    expect((res.data as InvoiceDetail).issues.map((i) => i.code)).toContain('DUPLICATE');
    // The text is only of an XML: a PDF is shown as it is.
    const text = await call(
      on,
      'a',
      'GET',
      `/excise/invoices/${(res.data as InvoiceDetail).id}/text`,
    );
    expect(text.status).toBe(404);
  });

  it('plates and fuel codes that disagree are said on the row, and stop the validation', async () => {
    const plates = small('T1', plateData('EF456GH'));
    plates.rows[0].description += ' Targa AB123CD';
    plates.rows.unshift({
      description: 'Erogazioni Scheda 1101-Targa AB123CD',
      quantity: '0.00',
      total: '0.00',
    });
    const one = (await upload(on, 'b', xmlOf([plates]))).data as InvoiceDetail;
    expect(one.lines[0].plate).toBeNull();
    expect(one.lines[0].sourceText).toContain('TARGA EF456GH');
    expect(one.issues.find((i) => i.code === 'PLATE_MISSING')?.message).toContain('non concordano');

    const petrol = small('T2', undefined, articleCode('CARB', '27101245'));
    const two = (await upload(on, 'b', xmlOf([petrol]))).data as InvoiceDetail;
    const conflict = two.issues.find((i) => i.code === 'PRODUCT_CONFLICT');
    expect(conflict).toMatchObject({ severity: 'BLOCKING', acceptable: true });
    expect(two.dieselLiters).toBe('0.00');
  });

  it('an invoice to someone else is stopped, also when the company is the supplier', async () => {
    const mine = invoiceXml([small('S1')]);
    const swapped = Buffer.from(mine.replaceAll(PRINT_CUSTOMER_VAT, '11111111111'));
    const res = (await upload(on, 'b', swapped)).data as InvoiceDetail;
    expect(res.issues.map((i) => i.code)).toContain('CUSTOMER_VAT');
  });

  it.each([
    ['not an invoice', () => Buffer.from('<?xml version="1.0"?><nota>prova</nota>'), /non è una/],
    ['cut', () => xmlOf([small('K1')]).subarray(0, 900), /incompleto o rovinato/],
    ['a broken envelope', () => p7m(xmlOf([small('K2')])).subarray(0, 900), /p7m è incompleto/],
    ['only the signature', () => p7m(Buffer.from('x'), 'detached'), /solo la firma/],
    [
      'too many invoices',
      () => xmlOf(Array.from({ length: 31 }, (_, i) => small(`M${i}`))),
      /contiene 31 fatture/,
    ],
  ])('%s: refused, with the reason and nothing kept', async (_name, content, message) => {
    const before = await prisma.companyDocument.count({ where: { orgId: org.b } });
    const res = await upload(on, 'b', content());
    expect(res.status).toBe(400);
    expect(res.error?.code).toBe('EXCISE_INVALID_FILE');
    expect(res.error?.message).toMatch(message);
    expect(await prisma.companyDocument.count({ where: { orgId: org.b } })).toBe(before);
  });

  it('thirty invoices in a file are saved together', async () => {
    const many = Array.from({ length: 30 }, (_, i) => small(`N${i}`));
    const res = await upload(on, 'other', xmlOf(many));
    expect(res.status).toBe(201);
    expect(await prisma.exciseInvoice.count({ where: { orgId: org.other } })).toBe(30);
    expect((await detailOf('other', (res.data as InvoiceDetail).id)).sameFile).toHaveLength(29);
  });
});
