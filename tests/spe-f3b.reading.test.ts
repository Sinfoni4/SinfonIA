/**
 * SPE F3b with PostgreSQL: the fuel invoices of an organization read by SPE once the platform
 * administrator moves it (dato di prova).
 * - The reader of before stays as it is until then, and comes back at once.
 * - SAVO read by SPE gives the same lines and the same outcome as before.
 * - One PDF with three invoices gives three excise invoices, each with its lines and checks.
 * - ADR-009: Tesseract always goes to a person; Mistral OCR counts by itself only when turned on,
 *   and its pages are counted.
 * - The change is in the platform's audit.
 */
import { randomUUID } from 'node:crypto';

import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DocumentWorker } from '../src/ai/ocr/document-worker.js';
import { getInvoice, uploadInvoice } from '../src/core/excise/excise-invoices.service.js';
import {
  getReading,
  setReading,
  SHADOW_READY_AT,
} from '../src/core/excise/excise-reading.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';

import {
  SUPPLIER_VAT,
  savoMarkdown,
  savoPdf,
  savoPlainText,
} from './fixtures/excise/savo-invoice.js';
import {
  assoSoftwarePages,
  expectedOf,
  PRINT_CUSTOMER_VAT,
  PRINT_INVOICES,
  printPdf,
} from './fixtures/perception/fuel-prints.js';

import type { InvoiceReaders } from '../src/core/excise/excise-invoice-reader.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe.runIf(Boolean(DATABASE_URL))('excise invoices read by SPE (SPE F3b)', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let worker: DocumentWorker;
  const org = { legacy: '', spe: '', ocr: '' };
  const people = { legacy: '', spe: '', ocr: '', platform: '' };
  const actor = (o: keyof typeof org) => ({ orgId: org[o], userId: people[o] });
  let seed = 0;
  /** Another file each time (the same file is refused), with another invoice number if asked. */
  const fileOf = async (content: Buffer) => {
    const doc = await PDFDocument.load(content);
    doc.setTitle(`${run}-${seed++}`);
    return { fileName: 'fattura.pdf', content: Buffer.from(await doc.save()) };
  };
  const numbered = (n: string) => ({
    customerVat: PRINT_CUSTOMER_VAT,
    edit: (f: { fattura: { numero: string } }) => void (f.fattura.numero = n),
  });
  const textReaders = (): InvoiceReaders => ({
    pdf: worker,
    mistral: null,
    tesseract: { extract: () => Promise.reject(new Error('mai chiamato')) },
  });
  /** A scan: no text layer; Tesseract or Mistral reads it. */
  const scanReaders = (pages: { tesseract?: string[]; mistral?: string[] }): InvoiceReaders => ({
    pdf: {
      extract: () => Promise.resolve({ text: null, totalPages: 1, images: [] }),
      terminate: () => Promise.resolve(),
    },
    mistral: pages.mistral
      ? {
          read: () =>
            Promise.resolve({ pages: pages.mistral!, pagesProcessed: pages.mistral!.length }),
        }
      : null,
    tesseract: {
      extract: () =>
        Promise.resolve({
          text: (pages.tesseract ?? ['']).join('\n'),
          pages: 1,
          pageTexts: pages.tesseract,
        }),
    },
  });
  const plain = (
    lines: Array<{
      product: string;
      plate: string | null;
      liters: string;
      amount: string | null;
      refuelDate: string | null;
      block: string | null;
    }>,
  ) =>
    lines.map((l) => [
      l.product,
      l.plate,
      Number(l.liters),
      l.amount === null ? null : Number(l.amount),
      l.refuelDate,
      l.block,
    ]);

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    worker = new DocumentWorker();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    for (const key of ['legacy', 'spe', 'ocr'] as const) {
      org[key] = (
        await tenants.createTenant({
          name: `Lettura SPE ${key} ${run} (dato di prova)`,
          module: 'artisan',
        })
      ).id;
      await prisma.tenant.update({
        where: { id: org[key] },
        data: { enabledFeatures: ['excise_refund'], vatNumber: PRINT_CUSTOMER_VAT },
      });
      people[key] = (
        await users.createUser(org[key], { email: `f3b-${key}-${run}@spe.local`, role: 'ADMIN' })
      ).id;
    }
    people.platform = people.legacy;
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
  });

  afterAll(async () => {
    await worker?.terminate();
    for (const id of Object.values(org)) {
      if (id) await prisma?.tenant.delete({ where: { id } }).catch(() => undefined);
    }
    await prisma?.$disconnect();
  });

  it('reads with the reader of before until the platform moves the organization', async () => {
    expect(await getReading(prisma, org.legacy)).toMatchObject({
      reader: 'LEGACY',
      autoValidateOcr: false,
      shadow: { total: 0, ready: false },
    });
    const inv = await uploadInvoice(
      prisma,
      actor('legacy'),
      await fileOf(await savoPdf({ customerVat: PRINT_CUSTOMER_VAT })),
      {
        readers: textReaders(),
        archive: null,
      },
    );
    expect(inv).toMatchObject({
      layoutId: null,
      documentIndex: 0,
      sameFile: [],
      state: 'VALIDATED',
    });
  });

  it('moves an organization to SPE, in the platform audit', async () => {
    const view = await setReading(prisma, { userId: people.platform }, org.spe, {
      reader: 'SPE',
      autoValidateOcr: false,
    });
    expect(view).toMatchObject({ reader: 'SPE', autoValidateOcr: false });
    expect(SHADOW_READY_AT).toBe(20);
    const log = await prisma.platformAuditLog.findFirst({
      where: { orgId: org.spe, action: 'EXCISE_READING_CHANGED' },
    });
    expect(log?.payload).toMatchObject({
      reader: 'SPE',
      before: { reader: 'LEGACY' },
      shadow: { total: 0, worse: 0 },
    });
  });

  it('SAVO read by SPE: the same lines and outcome as the reader of before', async () => {
    const before = await uploadInvoice(
      prisma,
      actor('legacy'),
      await fileOf(await savoPdf(numbered('A1/2026'))),
      {
        readers: textReaders(),
        archive: null,
      },
    );
    const spe = await uploadInvoice(
      prisma,
      actor('spe'),
      await fileOf(await savoPdf(numbered('A1/2026'))),
      {
        readers: textReaders(),
        archive: null,
      },
    );
    expect(spe).toMatchObject({
      layoutId: 'savo.v1',
      state: before.state,
      number: before.number,
      total: before.total,
    });
    expect(plain(spe.lines)).toEqual(plain(before.lines));
    expect(spe.lines.every((l) => l.page !== null && l.sourceText.length > 0)).toBe(true);
    expect(spe.issues.map((i) => i.code)).toEqual(before.issues.map((i) => i.code));
  });

  it('one PDF of three invoices: three excise invoices, each with its lines', async () => {
    const file = { fileName: 'tre-fatture.pdf', content: await printPdf(assoSoftwarePages()) };
    const first = await uploadInvoice(prisma, actor('spe'), file, {
      readers: textReaders(),
      archive: null,
    });
    expect(first.sameFile.map((o) => o.documentIndex)).toEqual([1, 2]);
    const all = [
      first,
      ...(await Promise.all(first.sameFile.map((o) => getInvoice(prisma, actor('spe'), o.id)))),
    ];
    all.forEach((inv, i) => {
      const expected = expectedOf(PRINT_INVOICES[i]);
      expect(inv).toMatchObject({
        documentIndex: i,
        layoutId: 'assosoftware.v1',
        number: expected.header.documentNumber,
      });
      expect(Number(inv.total)).toBe(Number(expected.header.total));
      expect(inv.lines).toHaveLength(expected.rows.length);
      // A known print read from the text, adding up: it counts at once (the supplier is only a warning).
      expect(inv.issues.filter((x) => x.severity === 'BLOCKING')).toEqual([]);
      expect(inv.state).toBe('VALIDATED');
    });
    await expect(
      uploadInvoice(prisma, actor('spe'), file, { readers: textReaders(), archive: null }),
    ).rejects.toMatchObject({ code: 'EXCISE_DUPLICATE' });
    const audits = await prisma.auditLog.findMany({
      where: {
        tenantId: org.spe,
        eventType: 'excise.invoice.uploaded',
        payload: { path: ['documents'], equals: 3 },
      },
    });
    expect(audits).toHaveLength(3);
  });

  it('Tesseract always goes to a person; Mistral counts by itself only when turned on', async () => {
    await setReading(prisma, { userId: people.platform }, org.ocr, {
      reader: 'SPE',
      autoValidateOcr: false,
    });
    const tesseract = await uploadInvoice(
      prisma,
      actor('ocr'),
      await fileOf(await savoPdf(numbered('T1/2026'))),
      {
        readers: scanReaders({ tesseract: savoPlainText(numbered('T1/2026')) }),
        archive: null,
      },
    );
    expect(tesseract).toMatchObject({
      readBy: 'TESSERACT',
      layoutId: 'savo.v1',
      state: 'TO_REVIEW',
      blocking: 0,
    });

    const mistralOff = await uploadInvoice(
      prisma,
      actor('ocr'),
      await fileOf(await savoPdf(numbered('M1/2026'))),
      {
        readers: scanReaders({ mistral: savoMarkdown(numbered('M1/2026')) }),
        archive: null,
      },
    );
    expect(mistralOff).toMatchObject({ readBy: 'MISTRAL', state: 'TO_REVIEW', blocking: 0 });

    await setReading(prisma, { userId: people.platform }, org.ocr, {
      reader: 'SPE',
      autoValidateOcr: true,
    });
    const mistralOn = await uploadInvoice(
      prisma,
      actor('ocr'),
      await fileOf(await savoPdf(numbered('M2/2026'))),
      {
        readers: scanReaders({ mistral: savoMarkdown(numbered('M2/2026')) }),
        archive: null,
      },
    );
    expect(mistralOn).toMatchObject({ readBy: 'MISTRAL', state: 'VALIDATED' });
    expect(
      await prisma.auditLog.count({
        where: { tenantId: org.ocr, eventType: 'excise.invoice.auto_validated' },
      }),
    ).toBe(1);
    const pages = await prisma.usageEvent.aggregate({
      where: { tenantId: org.ocr, kind: 'OCR_PAGES' },
      _sum: { quantity: true },
    });
    expect(pages._sum.quantity).toBe(2);
  });

  it('back to the reader of before at once; the invoices already read stay', async () => {
    const already = await prisma.exciseInvoice.count({
      where: { orgId: org.spe, layoutId: { not: null } },
    });
    await setReading(prisma, { userId: people.platform }, org.spe, {
      reader: 'LEGACY',
      autoValidateOcr: false,
    });
    const inv = await uploadInvoice(
      prisma,
      actor('spe'),
      await fileOf(await savoPdf(numbered('B1/2026'))),
      {
        readers: textReaders(),
        archive: null,
      },
    );
    expect(inv.layoutId).toBeNull();
    expect(
      await prisma.exciseInvoice.count({ where: { orgId: org.spe, layoutId: { not: null } } }),
    ).toBe(already);
  });
});
