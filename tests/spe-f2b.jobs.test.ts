/**
 * SPE F2b with PostgreSQL: a job with one PDF holding three fuel invoices (the anonymized AssoSoftware
 * print, dato di prova) becomes three drafts, numbered in reading order, each with its lines, their
 * evidence and the checks the excise module registered; the supplier is looked up in the excise
 * catalog. The database keeps the number of a document fixed and unique in its job.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DocumentWorker } from '../src/ai/ocr/document-worker.js';
import { PERCEPTION_JOB_QUEUED } from '../src/ai/perception/jobs/events.js';
import { processJob } from '../src/ai/perception/jobs/job-processor.js';
import {
  createJob,
  getDraft,
  getJob,
  type PerceptionActor,
} from '../src/ai/perception/jobs/jobs.service.js';
import {
  exciseSupplierCatalog,
  FUEL_INVOICE_SCHEMA_ID,
  registerExcisePerception,
} from '../src/core/excise/perception/register.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';

import {
  assoSoftwarePages,
  expectedOf,
  PRINT_CUSTOMER_VAT,
  PRINT_INVOICES,
  PRINT_SUPPLIER_VAT,
  printPdf,
} from './fixtures/perception/fuel-prints.js';
import { goodPhotos } from './helpers/photos.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe('the excise catalog of the suppliers (SPE F2b)', () => {
  it('gives the layout of a supplier with rules of its own, none for the others', async () => {
    const db = {
      exciseSupplier: {
        findMany: () =>
          Promise.resolve([
            { vatNumber: '11111111111', reader: 'SAVO' },
            { vatNumber: '22222222222', reader: 'GENERIC' },
          ]),
      },
    };
    expect(await exciseSupplierCatalog(db, ['11111111111', '22222222222'])).toEqual([
      { vatNumber: '11111111111', layoutId: 'savo.v1' },
      { vatNumber: '22222222222', layoutId: null },
    ]);
  });
});

describe.runIf(Boolean(DATABASE_URL))('three invoices in one PDF, three drafts (SPE F2b)', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let storage: LocalStorageService;
  let storageDir: string;
  let worker: DocumentWorker;
  let orgId = '';
  let userId = '';
  const actor = (): PerceptionActor => ({ orgId, userId, readAll: true });

  beforeAll(async () => {
    registerExcisePerception();
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    storageDir = mkdtempSync(path.join(tmpdir(), 'sinfonia-spe-f2b-'));
    storage = new LocalStorageService(storageDir);
    worker = new DocumentWorker();
    orgId = (
      await new TenantRepository(prisma).createTenant({
        name: `Lettura fatture SPE ${run} (dato di prova)`,
      })
    ).id;
    userId = (
      await new UserRepository(prisma).createUser(orgId, {
        email: `f2b-${run}@spe.local`,
        role: 'ADMIN',
      })
    ).id;
    // The supplier of the copies, in the catalog with no rules of its own (decision 3).
    await prisma.exciseSupplier.deleteMany({ where: { vatNumber: PRINT_SUPPLIER_VAT } });
    await prisma.exciseSupplier.create({
      data: {
        name: 'Consorzio di prova (dato di prova)',
        vatNumber: PRINT_SUPPLIER_VAT,
        plantType: 'ROAD',
        dateRule: 'REFUEL',
      },
    });
  });

  afterAll(async () => {
    await worker?.terminate();
    await prisma?.outboxMessage.deleteMany({ where: { tenantId: orgId } });
    await prisma?.perceptionJob.deleteMany({ where: { orgId } });
    await prisma?.exciseSupplier.deleteMany({ where: { vatNumber: PRINT_SUPPLIER_VAT } });
    await prisma?.$disconnect();
    rmSync(storageDir, { recursive: true, force: true });
  });

  it('reads each invoice into its own draft, in order, with lines, evidence and checks', async () => {
    const { job } = await createJob(
      prisma,
      actor(),
      {
        channel: 'API',
        schemaId: FUEL_INVOICE_SCHEMA_ID,
        files: [{ fileName: 'fatture.pdf', content: await printPdf(assoSoftwarePages()) }],
      },
      { maxFiles: 5, maxPages: 20, maxFileBytes: 5_000_000 },
      { storage, countPdfPages: () => Promise.resolve(6), photos: goodPhotos, mode: 'LOCAL_ONLY' },
    );
    const [message] = await prisma.outboxMessage.findMany({
      where: { eventType: PERCEPTION_JOB_QUEUED, payload: { path: ['jobId'], equals: job.id } },
    });
    const tesseract = { extract: () => Promise.reject(new Error('mai chiamato')) };
    const deps = { storage, maxAttempts: 3, readers: { pdf: worker, mistral: null, tesseract } };
    await processJob(prisma, { ...message, attempts: 1 }, deps);

    const view = await getJob(prisma, actor(), job.id);
    expect(view.status).toBe('read');
    expect(view.draftIds).toHaveLength(3);
    expect(view.draftId).toBe(view.draftIds[0]);

    for (const [index, draftId] of view.draftIds.entries()) {
      const expected = expectedOf(PRINT_INVOICES[index]);
      const draft = await getDraft(prisma, actor(), draftId);
      expect(draft).toMatchObject({
        documentIndex: index,
        schemaId: FUEL_INVOICE_SCHEMA_ID,
        status: 'ready_for_review',
        reviewPolicy: 'always',
      });
      const data = draft.data as {
        documentNumber: { value: string };
        supplierVat: { value: string };
        total: { value: string };
        lines: Array<Record<string, { value: string | null }>>;
      };
      expect(data.documentNumber.value).toBe(expected.header.documentNumber);
      expect(data.supplierVat.value).toBe(PRINT_SUPPLIER_VAT);
      expect(data.total.value).toBe(expected.header.total);
      expect(
        data.lines.map((l) => [l.product.value, l.plate.value, l.liters.value, l.amount.value]),
      ).toEqual(expected.rows.map((r) => [r.product, r.plate, r.liters, r.amount]));
      // The supplier is in the catalog and every invoice adds up: nothing for a person to fix.
      expect(draft.checks).toEqual([]);
    }

    const evidence = await prisma.perceptionEvidence.findMany({
      where: { draftId: view.draftIds[1], field: 'lines.1.liters' },
    });
    expect(evidence.length).toBeGreaterThan(0);
    expect(evidence.every((e) => e.page !== null && e.line !== null && e.orgId === orgId)).toBe(
      true,
    );
    expect(evidence.map((e) => e.text).join(' ')).toMatch(/GASOLIO del/);

    const created = await prisma.auditLog.findMany({
      where: { tenantId: orgId, eventType: 'perception.draft.created' },
      orderBy: { createdAt: 'asc' },
    });
    expect(created.map((e) => e.payload)).toEqual(
      [0, 1, 2].map((documentIndex): unknown =>
        expect.objectContaining({
          jobId: job.id,
          documentIndex,
          documents: 3,
          layoutId: 'assosoftware.v1',
          lines: expected(documentIndex),
          blocking: 0,
        }),
      ),
    );
    const all = JSON.stringify(created.map((e) => e.payload));
    for (const secret of [PRINT_SUPPLIER_VAT, PRINT_CUSTOMER_VAT, 'S00000101', 'AB123CD']) {
      expect(all).not.toContain(secret);
    }
  });

  it('keeps the number of a document unique in its job, and never changes it', async () => {
    const { job } = await createJob(
      prisma,
      actor(),
      {
        channel: 'API',
        files: [{ fileName: 'b.pdf', content: await printPdf(['dato di prova']) }],
      },
      { maxFiles: 5, maxPages: 20, maxFileBytes: 5_000_000 },
      { storage, countPdfPages: () => Promise.resolve(1), photos: goodPhotos, mode: 'LOCAL_ONLY' },
    );
    const draft = (documentIndex: number) =>
      prisma.perceptionDraft.create({
        data: {
          jobId: job.id,
          orgId,
          documentIndex,
          schemaId: 'prova.documento.v1',
          schemaVersion: '1',
        },
      });
    const first = await draft(0);
    await draft(1);
    await expect(draft(1)).rejects.toThrow();
    await expect(draft(-1)).rejects.toThrow();
    await expect(
      prisma.perceptionDraft.update({ where: { id: first.id }, data: { documentIndex: 5 } }),
    ).rejects.toThrow(/never change|permission denied/);
  });
});

/** Lines of each invoice of the copies. */
function expected(documentIndex: number): number {
  return expectedOf(PRINT_INVOICES[documentIndex]).rows.length;
}
