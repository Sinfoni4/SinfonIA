/**
 * Fase 7A-2b (AGR-11): the expenses of an application and their checks (period, category,
 * payment, budget, documents, the same invoice elsewhere), exact to the cent, frozen once the
 * application is reported, and the reporting dossier: a ZIP with the PDF, the documents and a
 * manifest, recorded with its SHA-256 and verifiable; who may do what (company, member, delegate).
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { createCall, publishVersion, setSource } from '../src/core/calls/call.service.js';
import { italianEuro } from '../src/core/calls/grant-application.service.js';
import { createReportDossier, verifyReportFile } from '../src/core/calls/grant-report.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { ExpensesView } from '../src/core/calls/grant-expense.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;
const isoDay = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

/** The files of a ZIP written by src/shared/zip.ts (stored or deflated). */
function unzip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let at = 0;
  while (buf.readUInt32LE(at) === 0x04034b50) {
    const method = buf.readUInt16LE(at + 8);
    const size = buf.readUInt32LE(at + 18);
    const nameLength = buf.readUInt16LE(at + 26);
    const extra = buf.readUInt16LE(at + 28);
    const name = buf.subarray(at + 30, at + 30 + nameLength).toString('utf8');
    const start = at + 30 + nameLength + extra;
    const data = buf.subarray(start, start + size);
    out.set(name, method === 8 ? inflateRawSync(data) : Buffer.from(data));
    at = start + size;
  }
  return out;
}

describe('the amounts as people read them', () => {
  it('writes euros with the Italian separators', () => {
    expect(italianEuro(1234567n)).toBe('12.345,67 €');
    expect(italianEuro(5n)).toBe('0,05 €');
    expect(italianEuro(-100000n)).toBe('-1.000,00 €');
  });
});

describe.runIf(Boolean(DATABASE_URL))('the reporting of an application (Fase 7A-2b)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const storage = new LocalStorageService(mkdtempSync(path.join(tmpdir(), 'reporting-7a2b-')));
  const org = { farm: '', caa: '' };
  const people = { farm: '', member: '', caa: '', author: '', checker: '' };
  const calls = { one: '', two: '' };
  const docs = { receipt: '', outcome: '', invoice: '', payment: '', archived: '', reserved: '' };
  const contents = { invoice: Buffer.alloc(0) };
  const apps = { one: '', two: '' };

  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    orgId: string,
    userId: string,
    body?: unknown,
    role: 'ADMIN' | 'MEMBER' = 'ADMIN',
  ) =>
    app
      .inject({
        method,
        url,
        headers: authHeaders(orgId, userId, role),
        ...(body === undefined ? {} : { payload: body as object }),
      })
      .then((res) => ({
        status: res.statusCode,
        headers: res.headers,
        raw: res.rawPayload,
        body: (res.headers['content-type'] ?? '').includes('json')
          ? res.json<{ data?: unknown; error?: { code: string; message: string } }>()
          : { data: undefined, error: undefined },
      }));
  const expenses = (r: { body: { data?: unknown } }) => r.body.data as ExpensesView;
  /** The expenses come in date order: find them by supplier. */
  const by = (x: ExpensesView, supplier: string) =>
    x.expenses.find((e) => e.supplier === supplier)!;
  const checkOf = (x: ExpensesView, supplier: string, code: string) =>
    by(x, supplier).checks.find((c) => c.code === code);

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    const tenant = async (name: string, module: string, features: string[] = ['grants']) => {
      const id = (await tenants.createTenant({ name: `${name} ${run}`, module })).id;
      await prisma.tenant.update({ where: { id }, data: { enabledFeatures: features } });
      return id;
    };
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER' = 'ADMIN') =>
      (await users.createUser(orgId, { email: `${name}-${run}@report7a2b.local`, role })).id;
    org.farm = await tenant('Azienda rendiconto', 'agri');
    org.caa = await tenant('CAA rendiconto', 'generic', []);
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    people.farm = await user(org.farm, 'farm');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.caa = await user(org.caa, 'caa');
    people.author = await user(org.caa, 'platform-author');
    people.checker = await user(org.caa, 'platform-checker');

    const document = async (
      title: string,
      file?: Buffer,
      extra: { visibility?: 'ADMINS'; archivedAt?: Date } = {},
    ) => {
      const d = await prisma.companyDocument.create({
        data: { orgId: org.farm, title, category: 'other', source: 'dashboard', ...extra },
      });
      if (file) {
        const saved = await storage.save(org.farm, `${title}.pdf`, file);
        await prisma.companyDocumentVersion.create({
          data: {
            orgId: org.farm,
            documentId: d.id,
            version: 1,
            fileName: `${title}.pdf`,
            mimeType: 'application/pdf',
            fileSize: file.length,
            storagePath: saved.storagePath,
            contentHash: createHash('sha256').update(file).digest('hex'),
          },
        });
      }
      return d.id;
    };
    contents.invoice = Buffer.from(`%PDF-1.4\n% fattura ${run} (dato di prova)\n%%EOF\n`);
    docs.receipt = await document('Ricevuta (dato di prova)');
    docs.outcome = await document('Decreto (dato di prova)');
    docs.invoice = await document('Fattura 12 (dato di prova)', contents.invoice);
    docs.payment = await document(
      'Bonifico (dato di prova)',
      Buffer.from(`%PDF-1.4\n% bonifico ${run}\n%%EOF\n`),
    );
    docs.archived = await document('Fattura archiviata poi (dato di prova)');
    docs.reserved = await document('Fattura riservata (dato di prova)', undefined, {
      visibility: 'ADMINS',
    });

    const author = { orgId: null, userId: people.author };
    for (const k of ['one', 'two'] as const) {
      const created = await createCall(prisma, author, {
        title: `Bando rendiconto ${k} ${run} (dato di prova)`,
        sectors: ['agri'],
        closesOn: isoDay(60),
        ratePercent: '40',
        expenseCategories: [{ label: 'Macchinari' }, { label: 'Spese tecniche' }],
        requirements: [{ text: 'Impresa attiva' }],
        sourceUrl: 'https://www.example.org/bando-rendiconto.pdf',
      });
      await setSource(prisma, storage, author, created.versionId, {
        fileName: 'bando.pdf',
        content: Buffer.from(
          `%PDF-1.4
% bando ${k} (dato di prova)
%%EOF
`,
          'latin1',
        ),
      });
      await publishVersion(prisma, { orgId: null, userId: people.checker }, created.versionId);
      calls[k] = created.callId;
    }

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3035',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-reporting-7a2b',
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
      storage,
      practiceService: service,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService: service }),
      contextService: new ContextService(service),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
    });
    await app.ready();

    // Two applications of the company, admitted: only «Macchinari» in the budget of the first.
    for (const k of ['one', 'two'] as const) {
      expect((await call('POST', `/calls/${calls[k]}/follow`, org.farm, people.farm)).status).toBe(
        201,
      );
      const created = await call('POST', '/grant-applications', org.farm, people.farm, {
        callId: calls[k],
      });
      apps[k] = (created.body.data as { id: string }).id;
    }
  });

  afterAll(async () => {
    await app?.close();
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  const admit = async (id: string) => {
    const base = `/grant-applications/${id}`;
    await call('PUT', `${base}/budget`, org.farm, people.farm, {
      lines: [{ categoryKey: 'macchinari', description: 'Trattore', amount: '1.000,00' }],
    });
    await call('POST', `${base}/state`, org.farm, people.farm, { to: 'PREPARING' });
    const submitted = await call('POST', `${base}/state`, org.farm, people.farm, {
      to: 'SUBMITTED',
      date: isoDay(-30),
      protocolNumber: '7',
      documentId: docs.receipt,
    });
    expect(submitted.status).toBe(200);
    const admitted = await call('POST', `${base}/state`, org.farm, people.farm, {
      to: 'ADMITTED',
      date: isoDay(-20),
      documentId: docs.outcome,
      admittedAmount: '420,00',
    });
    expect(admitted.status).toBe(200);
  };

  it('checks every expense, to the cent, and never blocks', async () => {
    const base = `/grant-applications/${apps.one}`;
    // Before the submission there are no expenses.
    const early = await call('POST', `${base}/expenses`, org.farm, people.farm, {
      expenseDate: isoDay(-10),
      supplier: 'Rossi',
      description: 'Trattore',
      categoryKey: 'macchinari',
      amount: '10',
    });
    expect(early.body.error?.code).toBe('APPLICATION_EXPENSES_CLOSED');
    await admit(apps.one);
    await admit(apps.two);

    // A category of the call is required.
    const noCategory = await call('POST', `${base}/expenses`, org.farm, people.farm, {
      expenseDate: isoDay(-10),
      supplier: 'Rossi',
      description: 'Trattore',
      amount: '10',
    });
    expect(noCategory.status).toBe(400);

    // A: in order, paid by transfer, with its invoice and its proof of payment.
    const a = await call('POST', `${base}/expenses`, org.farm, people.farm, {
      expenseDate: isoDay(-10),
      supplier: 'Rossi Macchine S.r.l.',
      supplierVat: 'IT01234567890',
      invoiceNumber: 'FT 12/2026',
      description: 'Trattore (dato di prova)',
      categoryKey: 'macchinari',
      amount: '800,10',
      vatAmount: '176,02',
      paidOn: isoDay(-5),
      paymentMethod: 'BANK_TRANSFER',
      invoiceDocumentId: docs.invoice,
      paymentDocumentId: docs.payment,
      odooRef: 'BILL/2026/0012',
    });
    expect(a.status).toBe(201);
    let x = expenses(a);
    const first = x.expenses[0];
    // No eligible period written yet: «da verificare».
    expect(first.checks.find((c) => c.code === 'PERIOD')?.result).toBe('TO_VERIFY');
    expect(first.outcome).toBe('TO_VERIFY');

    // The period, from the admission document; never ending before it starts.
    const backwards = await call('PATCH', base, org.farm, people.farm, {
      eligibleFrom: isoDay(-15),
      eligibleTo: isoDay(-40),
    });
    expect(backwards.status).toBe(400);
    expect(
      (
        await call('PATCH', base, org.farm, people.farm, {
          eligibleFrom: isoDay(-15),
          eligibleTo: isoDay(0),
        })
      ).status,
    ).toBe(200);
    x = expenses(await call('GET', `${base}/expenses`, org.farm, people.farm));
    expect(x.expenses[0].checks.every((c) => c.result === 'OK')).toBe(true);
    expect(x.expenses[0].outcome).toBe('OK');

    // B: cash, outside the period, without documents; earlier than A, so A goes over the budget.
    const b = await call('POST', `${base}/expenses`, org.farm, people.farm, {
      expenseDate: isoDay(-20),
      supplier: 'Bianchi',
      invoiceNumber: '3',
      description: 'Attrezzi (dato di prova)',
      categoryKey: 'macchinari',
      amount: '199,91',
      paidOn: isoDay(-19),
      paymentMethod: 'CASH',
    });
    x = expenses(b);
    expect(checkOf(x, 'Bianchi', 'PERIOD')?.result).toBe('WARNING');
    expect(checkOf(x, 'Bianchi', 'PAYMENT')?.result).toBe('WARNING');
    expect(checkOf(x, 'Bianchi', 'DOCUMENTS')?.result).toBe('TO_VERIFY');
    expect(checkOf(x, 'Bianchi', 'BUDGET')?.result).toBe('OK');
    expect(by(x, 'Bianchi').outcome).toBe('WARNING');
    // 199,91 + 800,10 = 1.000,01: one cent over the budget is over.
    expect(checkOf(x, 'Rossi Macchine S.r.l.', 'BUDGET')?.result).toBe('WARNING');
    expect(checkOf(x, 'Rossi Macchine S.r.l.', 'BUDGET')?.reason).toContain(
      '1.000,01 € su 1.000,00 €',
    );

    // C: a category not in the budget, paid before the invoice in a way to check, archived.
    const c = await call('POST', `${base}/expenses`, org.farm, people.farm, {
      expenseDate: isoDay(-3),
      supplier: 'Studio Verdi',
      description: 'Progetto (dato di prova)',
      categoryKey: 'spese_tecniche',
      amount: '0,10',
      paidOn: isoDay(-4),
      paymentMethod: 'OTHER',
      invoiceDocumentId: docs.archived,
      paymentDocumentId: docs.reserved,
    });
    expect(c.status).toBe(201);
    // The invoice is archived afterwards: «attenzione».
    await prisma.companyDocument.update({
      where: { id: docs.archived },
      data: { archivedAt: new Date() },
    });
    x = expenses(await call('GET', `${base}/expenses`, org.farm, people.farm));
    expect(checkOf(x, 'Studio Verdi', 'CATEGORY')?.result).toBe('WARNING');
    expect(checkOf(x, 'Studio Verdi', 'BUDGET')?.result).toBe('WARNING');
    expect(checkOf(x, 'Studio Verdi', 'PAYMENT')?.result).toBe('TO_VERIFY');
    expect(checkOf(x, 'Studio Verdi', 'PAYMENT_ORDER')?.result).toBe('TO_VERIFY');
    expect(checkOf(x, 'Studio Verdi', 'DOCUMENTS')?.result).toBe('WARNING');

    // The summary, exact to the cent; VAT not eligible; the estimate capped at the admitted amount.
    expect(x.summary.amount).toBe('1000.11');
    expect(x.summary.vat).toBe('176.02');
    expect(x.summary.eligible).toBe('1000.11');
    expect(x.summary.categories.find((k) => k.key === 'macchinari')).toMatchObject({
      budget: '1000.00',
      eligible: '1000.01',
      difference: '-0.01',
      percent: 100,
    });
    // 1.000,11 × 40% = 400,04 (below the 420,00 admitted).
    expect(x.summary.estimatedGrant).toBe('400.04');
    expect(x.summary.counts).toEqual({ OK: 0, WARNING: 3, TO_VERIFY: 0 });

    // The same invoice in another application: «attenzione» on both sides, never a block.
    const dup = await call(
      'POST',
      `/grant-applications/${apps.two}/expenses`,
      org.farm,
      people.farm,
      {
        expenseDate: isoDay(-10),
        supplier: 'ROSSI MACCHINE srl',
        invoiceNumber: 'ft 12-2026',
        description: 'Lo stesso trattore (dato di prova)',
        categoryKey: 'macchinari',
        amount: '100',
      },
    );
    expect(dup.status).toBe(201);
    expect(expenses(dup).expenses[0].checks.find((k) => k.code === 'DUPLICATE')?.result).toBe(
      'WARNING',
    );
    x = expenses(await call('GET', `${base}/expenses`, org.farm, people.farm));
    const dupA = checkOf(x, 'Rossi Macchine S.r.l.', 'DUPLICATE');
    expect(dupA?.result).toBe('WARNING');
    expect(dupA?.reason).toContain('Bando rendiconto two');

    // «Verificata» with a note; a change makes a person look again.
    const idA = by(x, 'Rossi Macchine S.r.l.').id;
    const verified = await call('POST', `${base}/expenses/${idA}/verify`, org.farm, people.farm, {
      verified: true,
      note: 'Fattura e bonifico controllati',
    });
    expect(by(expenses(verified), 'Rossi Macchine S.r.l.').verified?.note).toBe(
      'Fattura e bonifico controllati',
    );
    const changed = await call('PUT', `${base}/expenses/${idA}`, org.farm, people.farm, {
      expenseDate: isoDay(-10),
      supplier: 'Rossi Macchine S.r.l.',
      invoiceNumber: 'FT 12/2026',
      description: 'Trattore usato (dato di prova)',
      categoryKey: 'macchinari',
      amount: '800,10',
      vatAmount: '176,02',
      paidOn: isoDay(-5),
      paymentMethod: 'BANK_TRANSFER',
      invoiceDocumentId: docs.invoice,
      paymentDocumentId: docs.payment,
    });
    expect(by(expenses(changed), 'Rossi Macchine S.r.l.').verified).toBeNull();

    // A wrong expense is cancelled with its reason and stays, out of the totals.
    const idB = by(x, 'Bianchi').id;
    const short = await call('POST', `${base}/expenses/${idB}/cancel`, org.farm, people.farm, {
      reason: 'no',
    });
    expect(short.status).toBe(400);
    const cancelled = await call('POST', `${base}/expenses/${idB}/cancel`, org.farm, people.farm, {
      reason: 'Fattura registrata per errore',
    });
    x = expenses(cancelled);
    expect(x.expenses).toHaveLength(3);
    expect(by(x, 'Bianchi').cancelled?.reason).toBe('Fattura registrata per errore');
    expect(by(x, 'Bianchi').outcome).toBeNull();
    expect(by(x, 'Bianchi').checks).toEqual([]);
    expect(x.summary.amount).toBe('800.20');
    // Without B, A is within the budget again.
    expect(checkOf(x, 'Rossi Macchine S.r.l.', 'BUDGET')?.result).toBe('OK');
    const again = await call('PUT', `${base}/expenses/${idB}`, org.farm, people.farm, {
      expenseDate: isoDay(-10),
      supplier: 'Bianchi',
      description: 'x',
      categoryKey: 'macchinari',
      amount: '1',
    });
    expect(again.body.error?.code).toBe('EXPENSE_CANCELLED');

    // A member reads them but does not write.
    expect(
      (await call('GET', `${base}/expenses`, org.farm, people.member, undefined, 'MEMBER')).status,
    ).toBe(200);
    expect(
      (
        await call(
          'POST',
          `${base}/expenses/${idA}/verify`,
          org.farm,
          people.member,
          { verified: true },
          'MEMBER',
        )
      ).status,
    ).toBe(403);
  });

  it('prepares the reporting dossier: a ZIP with the PDF, the documents and their SHA-256', async () => {
    const base = `/grant-applications/${apps.one}`;
    // A member may prepare it too, without the files of the archive it does not see.
    const byMember = await call(
      'GET',
      `${base}/report-dossier`,
      org.farm,
      people.member,
      undefined,
      'MEMBER',
    );
    expect(byMember.status).toBe(200);
    const memberFiles = unzip(byMember.raw);
    expect([...memberFiles.keys()].some((n) => n.startsWith('documenti/'))).toBe(false);
    const memberManifest = JSON.parse(memberFiles.get('manifest.json')!.toString('utf8')) as {
      reservedDocuments: number;
    };
    expect(memberManifest.reservedDocuments).toBeGreaterThan(0);

    const made = await call('GET', `${base}/report-dossier`, org.farm, people.farm);
    expect(made.status).toBe(200);
    expect(made.headers['content-type']).toContain('application/zip');
    const zipped = made.raw;
    const sha = createHash('sha256').update(zipped).digest('hex');
    expect(made.headers['x-sha256']).toBe(sha);
    const files = unzip(zipped);
    const names = [...files.keys()];
    const pdfName = names.find((n) => n.endsWith('.pdf') && !n.startsWith('documenti/'))!;
    expect(pdfName).toMatch(/^bozza-/);
    expect(files.get(pdfName)!.subarray(0, 5).toString()).toBe('%PDF-');
    const manifest = JSON.parse(files.get('manifest.json')!.toString('utf8')) as {
      draft: boolean;
      budgetSha256: string | null;
      pdf: { sha256: string };
      documents: Array<{ title: string; sha256: string | null; path: string | null }>;
      reservedDocuments: number;
    };
    expect(manifest.draft).toBe(true);
    expect(manifest.budgetSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.pdf.sha256).toBe(
      createHash('sha256').update(files.get(pdfName)!).digest('hex'),
    );
    // The invoice is in the ZIP, the same file; an administrator sees the reserved one too.
    const invoice = manifest.documents.find((d) => d.title.startsWith('Fattura 12'))!;
    expect(files.get(invoice.path!)!.equals(contents.invoice)).toBe(true);
    expect(invoice.sha256).toBe(createHash('sha256').update(contents.invoice).digest('hex'));
    expect(manifest.reservedDocuments).toBe(0);
    expect(files.has('INDICE.txt')).toBe(true);

    // Both files are recorded, and checked again later.
    const list = await call('GET', `${base}/report-dossiers`, org.farm, people.farm);
    const rows = list.body.data as Array<{ sha256: string; format: string; draft: boolean }>;
    expect(rows.map((r) => r.format).sort()).toEqual(['pdf', 'pdf', 'zip', 'zip']);
    expect(rows.some((r) => r.sha256 === sha)).toBe(true);
    expect(rows.every((r) => r.draft)).toBe(true);
    expect((await verifyReportFile(prisma, org.farm, apps.one, zipped)).match).not.toBeNull();
    expect(
      (await verifyReportFile(prisma, org.farm, apps.one, files.get(pdfName)!)).match,
    ).not.toBeNull();
    const tampered = Buffer.from(zipped);
    tampered[tampered.length - 30] ^= 0xff;
    expect((await verifyReportFile(prisma, org.farm, apps.one, tampered)).match).toBeNull();
    // Another application does not recognize it.
    expect((await verifyReportFile(prisma, org.farm, apps.two, zipped)).match).toBeNull();

    // A changed file of the archive never leaves.
    const version = await prisma.companyDocumentVersion.findFirstOrThrow({
      where: { documentId: docs.invoice },
    });
    const other = await storage.save(org.farm, 'altro.pdf', Buffer.from('%PDF-1.4 altro'));
    await prisma.companyDocumentVersion.update({
      where: { id: version.id },
      data: { storagePath: other.storagePath },
    });
    const actor = {
      orgId: org.farm,
      userId: people.farm,
      documents: 'all' as const,
      practices: true,
    };
    await expect(createReportDossier(prisma, storage, actor, apps.one)).rejects.toMatchObject({
      code: 'REPORT_FILE_CHANGED',
    });
    await prisma.companyDocumentVersion.update({
      where: { id: version.id },
      data: { storagePath: version.storagePath },
    });
  });

  it('freezes the expenses once reported, and the dossier is no longer a draft', async () => {
    const base = `/grant-applications/${apps.one}`;
    for (const to of ['REPORTING', 'REPORTED']) {
      const r = await call('POST', `${base}/state`, org.farm, people.farm, {
        to,
        ...(to === 'REPORTED' ? { date: isoDay(0) } : {}),
      });
      expect(r.status).toBe(200);
    }
    const late = await call('POST', `${base}/expenses`, org.farm, people.farm, {
      expenseDate: isoDay(-2),
      supplier: 'Tardi',
      description: 'Tardiva',
      categoryKey: 'macchinari',
      amount: '1',
    });
    expect(late.body.error?.code).toBe('APPLICATION_EXPENSES_CLOSED');
    const x = expenses(await call('GET', `${base}/expenses`, org.farm, people.farm));
    expect(x.editable).toBe(false);
    // Who sees only the documents of the organization: the reserved one is not in it.
    const actor = {
      orgId: org.farm,
      userId: people.farm,
      documents: 'organization' as const,
      practices: true,
    };
    const final = await createReportDossier(prisma, storage, actor, apps.one);
    expect(final.draft).toBe(false);
    expect(final.fileName).not.toMatch(/^bozza/);
    const manifest = JSON.parse(unzip(final.content).get('manifest.json')!.toString()) as {
      reservedDocuments: number;
    };
    expect(manifest.reservedDocuments).toBe(1);
  });

  it('lets a delegate record expenses with UPDATE and prepare the dossier only with EXPORT', async () => {
    const grant = async (types: string[], operations: string[]) => {
      const g = await prisma.accessGrant.create({
        data: {
          grantorOrgId: org.farm,
          granteeType: 'ORGANIZATION',
          granteeOrgId: org.caa,
          scope: { types },
          operations: operations as never,
          validUntil: new Date(Date.now() + 30 * DAY),
        },
      });
      await prisma.accessGrantBeneficiary.create({
        data: { grantId: g.id, userId: people.caa, status: 'ACTIVE' },
      });
      return g.id;
    };
    const update = await grant(['calls'], ['READ', 'UPDATE']);
    const base = `/grants/${update}/grant-applications/${apps.two}`;
    const added = await call('POST', `${base}/expenses`, org.caa, people.caa, {
      expenseDate: isoDay(-1),
      supplier: 'Neri',
      description: 'Ricambi (dato di prova)',
      categoryKey: 'macchinari',
      amount: '12,34',
    });
    expect(added.status).toBe(201);
    // Without the archive in the delegation, no document of the company can be chosen.
    const blind = await call('POST', `${base}/expenses`, org.caa, people.caa, {
      expenseDate: isoDay(-1),
      supplier: 'Neri',
      description: 'Ricambi',
      categoryKey: 'macchinari',
      amount: '1',
      invoiceDocumentId: docs.invoice,
    });
    expect(blind.status).toBeGreaterThanOrEqual(400);
    expect((await call('GET', `${base}/report-dossier`, org.caa, people.caa)).status).toBe(403);

    const exporting = await grant(['calls', 'documents'], ['READ', 'EXPORT']);
    const made = await call(
      'GET',
      `/grants/${exporting}/grant-applications/${apps.two}/report-dossier`,
      org.caa,
      people.caa,
    );
    expect(made.status).toBe(200);
    const list = await call(
      'GET',
      `/grants/${exporting}/grant-applications/${apps.two}/report-dossiers`,
      org.caa,
      people.caa,
    );
    // A delegate sees the files, not the people of the company.
    expect((list.body.data as Array<{ by: string | null }>).every((r) => r.by === null)).toBe(true);
    const audit = await prisma.auditLog.count({
      where: { tenantId: org.farm, eventType: 'GRANT_REPORT_EXPORTED' },
    });
    expect(audit).toBeGreaterThanOrEqual(3);
  });
});
