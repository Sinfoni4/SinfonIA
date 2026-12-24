/**
 * SPE F2a: a job is queued in the outbox with its files, and read in the background into a draft
 * waiting for a person: reads with their reason, pages billed by the cloud OCR, fields with their
 * evidence, checks, audit; retries and failure with a code; one organization never reads another's
 * job. The readers of the scans are stand-ins (nothing leaves the PC); the PDF with text is read by
 * the real worker. Dato di prova.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { PDFDocument, StandardFonts } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DocumentWorker } from '../src/ai/ocr/document-worker.js';
import { PERCEPTION_JOB_QUEUED } from '../src/ai/perception/jobs/events.js';
import { processJob, type ProcessorDeps } from '../src/ai/perception/jobs/job-processor.js';
import {
  createJob,
  getDraft,
  type PerceptionActor,
} from '../src/ai/perception/jobs/jobs.service.js';
import { elevenDigitCheck } from '../src/ai/perception/shared/normalize/index.js';
import {
  FUEL_INVOICE_SCHEMA_ID,
  registerExcisePerception,
} from '../src/core/excise/perception/register.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';

import { invoicesOfPrint, invoiceXml, p7m } from './fixtures/perception/e-invoice-xml.js';
import { sdiPages } from './fixtures/perception/fuel-prints.js';
import { goodPhotos } from './helpers/photos.js';

import type { RouterReaders } from '../src/ai/perception/documents/router.js';
import type { PerceptionMode, PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const SUPPLIER = '0123456789' + String(elevenDigitCheck('0123456789'));
const HEADER_LINES = [
  'Carburanti di prova S.r.l. (dato di prova)',
  'Cedente/prestatore',
  `Partita IVA IT${SUPPLIER}`,
  'Fattura n. 42/2026 del 05/03/2026',
  'Totale imponibile 1.000,00',
  'Totale IVA 220,00',
  'Totale documento 1.220,00',
];

async function textPdf(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  [
    ...lines,
    ...Array<string>(8).fill('Riga descrittiva di prova per il testo del documento.'),
  ].forEach((line, i) => page.drawText(line, { x: 40, y: 800 - i * 18, size: 10, font }));
  doc.setTitle(randomUUID());
  return Buffer.from(await doc.save());
}

async function blankPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  doc.setTitle(randomUUID());
  return Buffer.from(await doc.save());
}

describe.runIf(Boolean(DATABASE_URL))('perception jobs read in the background (SPE F2a)', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let storage: LocalStorageService;
  let storageDir: string;
  let worker: DocumentWorker;
  const org = { a: '', b: '' };
  const people = { a: '', b: '' };
  const limits = { maxFiles: 5, maxPages: 10, maxFileBytes: 5_000_000 };

  const actor = (o: 'a' | 'b'): PerceptionActor => ({
    orgId: org[o],
    userId: people[o],
    readAll: true,
  });
  const newJob = async (
    o: 'a' | 'b',
    files: Array<{ fileName: string; content: Buffer }>,
    mode: PerceptionMode = 'LOCAL_ONLY',
  ) =>
    (
      await createJob(prisma, actor(o), { channel: 'API', files }, limits, {
        storage,
        countPdfPages: () => Promise.resolve(1),
        photos: goodPhotos,
        mode,
      })
    ).job;
  const messageOf = async (jobId: string) => {
    const rows = await prisma.outboxMessage.findMany({
      where: { eventType: PERCEPTION_JOB_QUEUED, payload: { path: ['jobId'], equals: jobId } },
    });
    expect(rows).toHaveLength(1);
    return rows[0];
  };
  const deps = (readers: Partial<RouterReaders> = {}, more: Partial<ProcessorDeps> = {}) => {
    const tesseract = {
      extract: vi.fn(() =>
        Promise.resolve({
          text: HEADER_LINES.join('\n'),
          source: 'ocr_pdf' as const,
          pages: 1,
          ocrPages: 1,
          pageTexts: [HEADER_LINES.join('\n')],
        }),
      ),
    };
    const d: ProcessorDeps = {
      storage,
      maxAttempts: 3,
      readers: { pdf: worker, mistral: null, tesseract, ...readers },
      ...more,
    };
    return { d, tesseract };
  };
  const scanned = {
    extract: () => Promise.resolve({ totalPages: 1, text: null, images: [] }),
    terminate: () => Promise.resolve(),
  };
  const audit = (tenantId: string) =>
    prisma.auditLog.findMany({
      where: { tenantId, eventType: { startsWith: 'perception.' } },
      orderBy: { createdAt: 'asc' },
    });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    storageDir = mkdtempSync(path.join(tmpdir(), 'sinfonia-spe-f2a-'));
    storage = new LocalStorageService(storageDir);
    worker = new DocumentWorker();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.a = (await tenants.createTenant({ name: `Lettura SPE A ${run} (dato di prova)` })).id;
    org.b = (await tenants.createTenant({ name: `Lettura SPE B ${run} (dato di prova)` })).id;
    people.a = (await users.createUser(org.a, { email: `a-${run}@spe.local`, role: 'ADMIN' })).id;
    people.b = (await users.createUser(org.b, { email: `b-${run}@spe.local`, role: 'ADMIN' })).id;
    // Organization B turned cloud OCR off.
    await prisma.perceptionSettings.create({ data: { orgId: org.b, ocr: false } });
  });

  afterAll(async () => {
    await worker?.terminate();
    await prisma?.outboxMessage.deleteMany({ where: { tenantId: { in: [org.a, org.b] } } });
    await prisma?.perceptionJob.deleteMany({ where: { orgId: { in: [org.a, org.b] } } });
    await prisma?.perceptionSettings.deleteMany({ where: { orgId: { in: [org.a, org.b] } } });
    await prisma?.$disconnect();
    rmSync(storageDir, { recursive: true, force: true });
  });

  it('queues the read with the job, in the same transaction', async () => {
    const job = await newJob('a', [
      { fileName: 'fattura.pdf', content: await textPdf(HEADER_LINES) },
    ]);
    expect(job.status).toBe('queued');
    const message = await messageOf(job.id);
    expect(message).toMatchObject({ tenantId: org.a, status: 'PENDING' });
    expect(message.payload).toEqual({ jobId: job.id });
  });

  it('refuses a schema it does not know, and queues nothing', async () => {
    const before = await prisma.perceptionJob.count({ where: { orgId: org.a } });
    await expect(
      createJob(
        prisma,
        actor('a'),
        {
          channel: 'API',
          schemaId: 'prova.sconosciuto.v1',
          files: [{ fileName: 'a.pdf', content: await textPdf(['x']) }],
        },
        limits,
        {
          storage,
          countPdfPages: () => Promise.resolve(1),
          photos: goodPhotos,
          mode: 'LOCAL_ONLY',
        },
      ),
    ).rejects.toMatchObject({ code: 'PERCEPTION_UNKNOWN_SCHEMA' });
    expect(await prisma.perceptionJob.count({ where: { orgId: org.a } })).toBe(before);
  });

  it('reads a PDF with text into a draft waiting for a person, with evidence and audit', async () => {
    const job = await newJob('a', [
      { fileName: 'fattura.pdf', content: await textPdf(HEADER_LINES) },
    ]);
    const message = await messageOf(job.id);
    const { d, tesseract } = deps();
    await processJob(prisma, { ...message, attempts: 1 }, d);
    expect(tesseract.extract).not.toHaveBeenCalled();

    const stored = await prisma.perceptionJob.findUniqueOrThrow({
      where: { id: job.id },
      include: { drafts: { include: { evidence: true, checks: true } }, reads: true },
    });
    expect(stored.status).toBe('READ');
    expect(stored.errorCode).toBeNull();
    expect(stored.reads).toHaveLength(1);
    expect(stored.reads[0]).toMatchObject({
      path: 'pdf_text',
      readBy: 'text',
      reason: 'text_layer>=200',
      pages: 1,
      orgId: org.a,
      model: null,
    });
    expect(stored.drafts).toHaveLength(1);
    const draft = stored.drafts[0];
    expect(draft).toMatchObject({
      status: 'READY_FOR_REVIEW',
      schemaId: 'common.invoice_header.v1',
      schemaVersion: '1.0.0',
      reviewPolicy: 'ALWAYS',
    });
    const view = await getDraft(prisma, actor('a'), draft.id);
    expect(view.data).toMatchObject({
      supplierVat: { value: SUPPLIER },
      documentNumber: { value: '42/2026', source: 'layout_rule' },
      documentDate: { value: '2026-03-05' },
      taxable: { value: '1000.00' },
      vat: { value: '220.00' },
      total: { value: '1220.00' },
    });
    expect(view.checks).toEqual([]);
    expect(view.reads).toEqual([
      {
        mediaId: job.media[0].id,
        path: 'pdf_text',
        readBy: 'text',
        reason: 'text_layer>=200',
        pages: 1,
        durationMs: expect.any(Number) as number,
      },
    ]);
    const number = draft.evidence.find((e) => e.field === 'documentNumber');
    expect(number).toMatchObject({
      mediaId: job.media[0].id,
      page: 1,
      orgId: org.a,
      text: 'Fattura n. 42/2026 del 05/03/2026',
    });
    expect(new Set(draft.evidence.map((e) => e.field))).toEqual(
      new Set([
        'documentKind',
        'supplierVat',
        'documentNumber',
        'documentDate',
        'taxable',
        'vat',
        'total',
      ]),
    );

    const events = (await audit(org.a)).filter(
      (e) =>
        JSON.stringify(e.payload).includes(job.id) || JSON.stringify(e.payload).includes(draft.id),
    );
    expect(events.map((e) => e.eventType)).toEqual([
      'perception.job.created',
      'perception.job.status',
      'perception.draft.created',
      'perception.draft.status',
      'perception.draft.status',
      'perception.job.status',
    ]);
    // Ids, codes and counts: never the text of the document.
    const all = JSON.stringify(events.map((e) => e.payload));
    expect(all).not.toContain('Carburanti');
    expect(all).not.toContain('42/2026');
    expect(all).not.toContain(SUPPLIER);

    // Delivered again: nothing is read or written twice.
    await processJob(prisma, { ...message, attempts: 2 }, d);
    expect(await prisma.perceptionDraft.count({ where: { jobId: job.id } })).toBe(1);
    expect(await prisma.perceptionRead.count({ where: { jobId: job.id } })).toBe(1);
  });

  it('reads a scan with Mistral when allowed, and counts the pages it billed', async () => {
    const job = await newJob(
      'a',
      [{ fileName: 'scansione.pdf', content: await blankPdf() }],
      'CLOUD_EU',
    );
    const mistral = {
      read: vi.fn(() => Promise.resolve({ pages: [HEADER_LINES.join('\n')], pagesProcessed: 3 })),
    };
    const { d, tesseract } = deps({ pdf: scanned, mistral, model: 'mistral-ocr-latest' });
    await processJob(prisma, { ...(await messageOf(job.id)), attempts: 1 }, d);
    expect(tesseract.extract).not.toHaveBeenCalled();
    const read = await prisma.perceptionRead.findFirstOrThrow({ where: { jobId: job.id } });
    expect(read).toMatchObject({
      path: 'pdf_image',
      readBy: 'mistral_ocr',
      reason: 'text_layer<200;mode=cloud_eu',
      model: 'mistral-ocr-latest',
    });
    const usage = await prisma.usageEvent.findUniqueOrThrow({
      where: { idempotencyKey: `perception.ocr.pages:${job.media[0].id}` },
    });
    expect(usage).toMatchObject({
      tenantId: org.a,
      kind: 'OCR_PAGES',
      quantity: 3,
      userId: people.a,
    });
    const draft = await prisma.perceptionDraft.findFirstOrThrow({
      where: { jobId: job.id },
      include: { checks: true },
    });
    expect(draft.checks.map((c) => c.code)).toEqual(['READ_BY_OCR']);
    expect((draft.data as { total: { source: string } }).total.source).toBe('ocr_rule');
  });

  it('reads on the server when the organization turned cloud OCR off', async () => {
    const job = await newJob(
      'b',
      [{ fileName: 'scansione.pdf', content: await blankPdf() }],
      'CLOUD_EU',
    );
    const mistral = { read: vi.fn() };
    const { d, tesseract } = deps({ pdf: scanned, mistral });
    await processJob(prisma, { ...(await messageOf(job.id)), attempts: 1 }, d);
    expect(mistral.read).not.toHaveBeenCalled();
    expect(tesseract.extract).toHaveBeenCalledOnce();
    const read = await prisma.perceptionRead.findFirstOrThrow({ where: { jobId: job.id } });
    expect(read).toMatchObject({
      readBy: 'tesseract',
      reason: 'text_layer<200;cloud_ocr_disabled_org',
    });
    expect(
      await prisma.usageEvent.count({
        where: { idempotencyKey: `perception.ocr.pages:${job.media[0].id}` },
      }),
    ).toBe(0);
  });

  it('says that an XML with no invoice in it was not read, in a draft for a person', async () => {
    const xml = Buffer.from(
      '<?xml version="1.0" encoding="UTF-8"?><p:FatturaElettronica versione="FPR12"/>',
    );
    const job = await newJob('a', [{ fileName: 'fattura.xml', content: xml }]);
    await processJob(prisma, { ...(await messageOf(job.id)), attempts: 1 }, deps().d);
    const stored = await prisma.perceptionJob.findUniqueOrThrow({
      where: { id: job.id },
      include: { reads: true, drafts: { include: { checks: true } } },
    });
    expect(stored.status).toBe('READ');
    expect(stored.reads[0]).toMatchObject({
      path: 'xml',
      readBy: 'none',
      reason: 'xml_not_invoice',
      pages: 0,
    });
    const blocking = stored.drafts[0].checks.filter((c) => c.severity === 'BLOCKING');
    expect(blocking[0]).toMatchObject({
      code: 'READ_NOT_AVAILABLE',
      ref: `media:${job.media[0].id}`,
      acceptable: false,
    });
    expect(stored.drafts[0].status).toBe('READY_FOR_REVIEW');
  });

  it('reads the fuel invoices of a signed XML into a draft each, for a person (SPE F4)', async () => {
    registerExcisePerception();
    const content = p7m(Buffer.from(invoiceXml(invoicesOfPrint(sdiPages()))));
    const { job } = await createJob(
      prisma,
      actor('a'),
      {
        channel: 'API',
        schemaId: FUEL_INVOICE_SCHEMA_ID,
        files: [{ fileName: 'fattura.xml.p7m', content }],
      },
      limits,
      { storage, countPdfPages: () => Promise.resolve(1), photos: goodPhotos, mode: 'LOCAL_ONLY' },
    );
    await processJob(prisma, { ...(await messageOf(job.id)), attempts: 1 }, deps().d);
    const stored = await prisma.perceptionJob.findUniqueOrThrow({
      where: { id: job.id },
      include: { reads: true, drafts: true },
    });
    expect(stored.status).toBe('READ');
    expect(stored.reads).toHaveLength(1);
    expect(stored.reads[0]).toMatchObject({
      path: 'xml',
      readBy: 'xml',
      reason: 'e_invoice;p7m_signature_not_verified',
      pages: 3,
    });
    expect(stored.drafts.map((d) => d.status)).toEqual(Array(3).fill('READY_FOR_REVIEW'));
    const view = await getDraft(prisma, actor('a'), stored.drafts[0].id);
    expect(view.data).toMatchObject({ documentNumber: { source: 'xml' } });
  });

  it('goes back to the queue on a failure, and fails with a code after the last attempt', async () => {
    const job = await newJob('a', [
      { fileName: 'fattura.pdf', content: await textPdf(HEADER_LINES) },
    ]);
    const message = await messageOf(job.id);
    const lost = { read: () => Promise.reject(new Error('ENOENT: percorso di prova')) };
    const { d } = deps({}, { storage: lost });

    await expect(processJob(prisma, { ...message, attempts: 1 }, d)).rejects.toThrow();
    let stored = await prisma.perceptionJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(stored).toMatchObject({ status: 'QUEUED', errorCode: null });

    await processJob(prisma, { ...message, attempts: 3 }, d);
    stored = await prisma.perceptionJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(stored).toMatchObject({ status: 'FAILED', errorCode: 'media_missing' });
    expect(await prisma.perceptionDraft.count({ where: { jobId: job.id } })).toBe(0);
    expect(await prisma.perceptionRead.count({ where: { jobId: job.id } })).toBe(0);
  });

  it('never reads the job of another organization', async () => {
    const job = await newJob('a', [
      { fileName: 'fattura.pdf', content: await textPdf(HEADER_LINES) },
    ]);
    const message = await messageOf(job.id);
    await processJob(prisma, { ...message, tenantId: org.b, attempts: 1 }, deps().d);
    const stored = await prisma.perceptionJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(stored.status).toBe('QUEUED');
    expect(await prisma.perceptionDraft.count({ where: { jobId: job.id } })).toBe(0);
  });
});
