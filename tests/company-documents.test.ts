/**
 * Fase 2A: the archive of the company's documents. A file is read on upload and only proposed;
 * a person checks it. Staff see the whole archive, members only what they sent, the documents
 * for administrators only those who may see them; another company never reaches any of it, not
 * even with its ids. A new file is a new version; a document is archived, never deleted. A
 * delegate works on it only through a delegation that covers it, never seeing the people.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { coversDocuments } from '../src/core/delegation/delegation.service.js';
import {
  CompanyDocumentService,
  DOCUMENT_OCR,
} from '../src/core/documents/company-document.service.js';
import { DocumentOcrHandler } from '../src/core/outbox/document-ocr.handler.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { documentCategoriesOf, suggestDocumentCategory } from '../src/modules/registry.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { DocumentOcrResult } from '../src/ai/ocr/ocr.types.js';
import type { ClaimedOutboxMessage } from '../src/data/repositories/outbox.repository.js';
import type { StorageService } from '../src/data/storage/storage.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe('categories of the archive', () => {
  it('offers the agricultural ones only to agriculture', () => {
    expect(documentCategoriesOf('agri').map((c) => c.id)).toContain('cap');
    expect(documentCategoriesOf('music').map((c) => c.id)).not.toContain('cap');
    expect(documentCategoriesOf('music').map((c) => c.id)).toContain('other');
  });

  it('proposes a category from what the reader recognised, never more', () => {
    expect(suggestDocumentCategory({ documentType: 'invoice' }, 'agri')).toBe('invoices');
    expect(suggestDocumentCategory({ documentType: 'certificate', category: 'BIO' }, 'agri')).toBe(
      'certifications',
    );
    expect(
      suggestDocumentCategory({ documentType: 'certificate', category: 'PATENTINO' }, 'agri'),
    ).toBe('safety');
    expect(suggestDocumentCategory({ documentType: 'generic' }, 'agri')).toBe('other');
    expect(suggestDocumentCategory(null, 'agri')).toBe('other');
  });

  it('reads the archive in the scope of a delegation', () => {
    expect(coversDocuments({ types: ['practices', 'documents'] })).toBe(true);
    expect(coversDocuments({ types: ['practices', 'profile'] })).toBe(false);
    expect(coversDocuments(null)).toBe(false);
  });
});

/** Files kept in memory, by organization. */
class MemoryStorage implements StorageService {
  readonly files = new Map<string, Buffer>();
  save(tenantId: string, fileName: string, content: Buffer | Uint8Array) {
    const storagePath = `${tenantId}/${randomUUID()}-${fileName}`;
    this.files.set(storagePath, Buffer.from(content));
    return Promise.resolve({ storagePath, fileSize: content.length, fileName });
  }
  read(_tenantId: string, storagePath: string) {
    const file = this.files.get(storagePath);
    return file ? Promise.resolve(file) : Promise.reject(new Error('missing'));
  }
  delete(_tenantId: string, storagePath: string) {
    this.files.delete(storagePath);
    return Promise.resolve();
  }
}

/** A reader that never calls a provider: «BIO» is a certificate, «ILLEGGIBILE» fails. */
const fakeOcr = {
  failNext: false,
  processDocument(content: Buffer): Promise<DocumentOcrResult> {
    const text = content.toString('utf8');
    if (text.includes('ILLEGGIBILE') || this.failNext) {
      return Promise.reject(new Error('OCR failed'));
    }
    if (text.includes('BIO')) {
      return Promise.resolve({
        documentType: 'certificate',
        category: 'BIO',
        title: 'Certificato BIO',
        issuer: 'Organismo di controllo',
        holderName: null,
        certificateNumber: 'IT-BIO-1',
        issueDate: '2026-01-10',
        expiryDate: '2027-01-10',
        missingFields: ['holderName'],
        warnings: [],
        reviewRequired: true,
        extraction: { source: 'plain_text', pages: 1, confidence: null },
      });
    }
    return Promise.resolve({
      documentType: 'generic',
      title: 'Documento',
      extractedText: text,
      detectedKeywords: [],
      missingFields: [],
      warnings: [],
      reviewRequired: false,
      extraction: { source: 'plain_text', pages: 1, confidence: null },
    });
  },
};

type Json = { data: Record<string, unknown>; error?: { code: string; message: string } };

describe.runIf(Boolean(DATABASE_URL))('archive of documents with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const storage = new MemoryStorage();
  let service: CompanyDocumentService;
  const org = { farm: '', studio: '', other: '' };
  const people = { admin: '', operator: '', member: '', consultant: '', stranger: '' };
  const ids = { bio: '', mine: '', secret: '' };

  const as = (who: keyof typeof people) => {
    const orgOf = {
      admin: 'farm',
      operator: 'farm',
      member: 'farm',
      consultant: 'studio',
      stranger: 'other',
    } as const;
    const roleOf = {
      admin: 'ADMIN',
      operator: 'OPERATOR',
      member: 'MEMBER',
      consultant: 'ADMIN',
      stranger: 'ADMIN',
    } as const;
    return authHeaders(org[orgOf[who]], people[who], roleOf[who]);
  };
  const call = async (
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    headers: Record<string, string>,
    payload?: object,
  ) => {
    const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
    return {
      status: res.statusCode,
      body: res.headers['content-type']?.includes('json') ? res.json<Json>() : null,
      raw: res.body,
    };
  };
  const file = (name: string, text: string, hint?: string) => ({
    fileName: name,
    mimeType: 'text/plain',
    contentBase64: Buffer.from(text).toString('base64'),
    ...(hint ? { hint } : {}),
  });
  const isoDay = (days: number) =>
    new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: `Azienda ${run}`, module: 'agri' })).id;
    org.studio = (await tenants.createTenant({ name: `Studio ${run}`, module: 'generic' })).id;
    org.other = (await tenants.createTenant({ name: `Altra ${run}`, module: 'agri' })).id;
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@docs.local`, role })).id;
    people.admin = await user(org.farm, 'admin', 'ADMIN');
    people.operator = await user(org.farm, 'operator', 'OPERATOR');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.consultant = await user(org.studio, 'studio', 'ADMIN');
    people.stranger = await user(org.other, 'stranger', 'ADMIN');
    service = new CompanyDocumentService(prisma, { storage, ocrService: fakeOcr });
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3023',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-company-documents',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      ...TEST_AUTH_ENV,
    });
    const practices = new PracticeApplicationService(prisma, { storageService: storage });
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    app = buildServer(cfg, createLogger(cfg), {
      principals: testPrincipals(prisma),
      prisma,
      practiceService: practices,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService: practices }),
      contextService: new ContextService(practices),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
      storage,
      documentService: service,
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  it('reads a file on upload and only proposes: category, dates, to be checked', async () => {
    const res = await call('POST', '/documents', as('operator'), file('bio.txt', `BIO ${run}`));
    expect(res.status).toBe(201);
    const doc = res.body!.data;
    ids.bio = doc.id as string;
    expect(doc).toMatchObject({
      title: 'Certificato BIO',
      category: 'certifications',
      documentDate: '2026-01-10',
      expiresOn: '2027-01-10',
      verification: 'TO_REVIEW',
      source: 'dashboard',
      visibility: 'ORGANIZATION',
      file: { version: 1, ocrStatus: 'COMPLETED', mimeType: 'text/plain' },
      read: { documentType: 'certificate', reviewRequired: true },
      validated: null,
    });
    // Usage counted once, under the archive's own keys.
    const usage = await prisma.usageEvent.findMany({ where: { tenantId: org.farm } });
    expect(usage.map((u) => u.kind)).toContain('DOCUMENT_RECEIVED');
    expect(usage.every((u) => u.idempotencyKey.startsWith('archive.'))).toBe(true);
    // The audit names what happened, never the content.
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: org.farm, eventType: 'DOCUMENT_ADDED' },
    });
    expect(JSON.stringify(audit?.payload)).not.toContain('IT-BIO-1');
  });

  it('refuses the same file again unless the person confirms', async () => {
    const again = await call('POST', '/documents', as('admin'), file('copia.txt', `BIO ${run}`));
    expect(again.status).toBe(409);
    expect(again.body!.error?.code).toBe('DUPLICATE_DOCUMENT');
    const kept = await call(
      'POST',
      '/documents?allowDuplicate=true',
      as('admin'),
      file('copia.txt', `BIO ${run}`),
    );
    expect(kept.status).toBe(201);
  });

  it('refuses empty and unsupported files', async () => {
    const empty = await call('POST', '/documents', as('admin'), file('vuoto.txt', ''));
    expect(empty.status).toBe(400);
    const binary = await call('POST', '/documents', as('admin'), {
      fileName: 'x.bin',
      mimeType: 'application/pdf',
      contentBase64: Buffer.from([0, 1, 2, 3, 0, 0, 255, 254]).toString('base64'),
    });
    expect(binary.status).toBe(415);
  });

  it('shows members only what they sent, and lets only staff check and manage', async () => {
    const mine = await call(
      'POST',
      '/documents',
      as('member'),
      file('mio.txt', `socio ${run}`, 'Visura'),
    );
    expect(mine.status).toBe(201);
    ids.mine = mine.body!.data.id as string;
    expect(mine.body!.data.title).toBe('Visura');

    const memberList = await call('GET', '/documents', as('member'));
    const memberIds = (memberList.body!.data.items as Array<{ id: string }>).map((d) => d.id);
    expect(memberIds).toEqual([ids.mine]);
    expect(memberList.body!.data.can).toMatchObject({
      upload: true,
      manage: false,
      validate: false,
    });
    expect((await call('GET', `/documents/${ids.bio}`, as('member'))).status).toBe(404);

    const staffList = await call('GET', '/documents', as('operator'));
    const staffIds = (staffList.body!.data.items as Array<{ id: string }>).map((d) => d.id);
    expect(staffIds).toEqual(expect.arrayContaining([ids.bio, ids.mine]));

    expect(
      (await call('PATCH', `/documents/${ids.mine}`, as('member'), { title: 'Altro' })).status,
    ).toBe(403);
    expect(
      (
        await call('POST', `/documents/${ids.mine}/verification`, as('member'), {
          outcome: 'VERIFIED',
        })
      ).status,
    ).toBe(403);
  });

  it('keeps the documents for administrators away from operators and members', async () => {
    const up = await call(
      'POST',
      '/documents',
      as('admin'),
      file('riservato.txt', `segreto ${run}`),
    );
    ids.secret = up.body!.data.id as string;
    // Only who sees them can make a document confidential.
    expect(
      (await call('PATCH', `/documents/${ids.secret}`, as('operator'), { visibility: 'ADMINS' }))
        .status,
    ).toBe(403);
    const set = await call('PATCH', `/documents/${ids.secret}`, as('admin'), {
      visibility: 'ADMINS',
    });
    expect(set.body!.data.visibility).toBe('ADMINS');
    expect((await call('GET', `/documents/${ids.secret}`, as('operator'))).status).toBe(404);
    const list = await call('GET', '/documents', as('operator'));
    expect((list.body!.data.items as Array<{ id: string }>).map((d) => d.id)).not.toContain(
      ids.secret,
    );
    expect((await call('GET', `/documents/${ids.secret}`, as('admin'))).status).toBe(200);
  });

  it('never opens a document of another company, whatever the id', async () => {
    const stranger = as('stranger');
    expect((await call('GET', `/documents/${ids.bio}`, stranger)).status).toBe(404);
    expect((await call('GET', `/documents/${ids.bio}/versions/1/download`, stranger)).status).toBe(
      404,
    );
    expect((await call('PATCH', `/documents/${ids.bio}`, stranger, { title: 'X' })).status).toBe(
      404,
    );
    expect(
      (await call('POST', `/documents/${ids.bio}/verification`, stranger, { outcome: 'VERIFIED' }))
        .status,
    ).toBe(404);
    expect(
      (await call('POST', `/documents/${ids.bio}/archive`, stranger, { reason: 'Non mio' })).status,
    ).toBe(404);
    const list = await call('GET', '/documents', stranger);
    expect(list.body!.data.total).toBe(0);
  });

  it('checks a document with corrected data, auditing only the names of the fields', async () => {
    const rejected = await call('POST', `/documents/${ids.bio}/verification`, as('operator'), {
      outcome: 'REJECTED',
    });
    expect(rejected.status).toBe(400);
    const verified = await call('POST', `/documents/${ids.bio}/verification`, as('operator'), {
      outcome: 'VERIFIED',
      data: {
        documentType: 'certificate',
        fields: {
          category: 'BIO',
          title: 'Certificato BIO',
          issuer: 'Organismo di controllo',
          holderName: `Azienda ${run}`,
          certificateNumber: 'IT-BIO-1',
          issueDate: '2026-01-10',
          expiryDate: '2027-01-10',
        },
      },
    });
    expect(verified.status).toBe(200);
    expect(verified.body!.data).toMatchObject({
      verification: 'VERIFIED',
      validated: { documentType: 'certificate', fields: { holderName: `Azienda ${run}` } },
    });
    // The confirmed fields come back in the order of the form, whatever the database keeps.
    const again = await call('GET', `/documents/${ids.bio}`, as('admin'));
    const validated = again.body!.data.validated as { fields: Record<string, unknown> };
    expect(Object.keys(validated.fields)).toEqual([
      'category',
      'title',
      'issuer',
      'holderName',
      'certificateNumber',
      'issueDate',
      'expiryDate',
    ]);
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: org.farm, eventType: 'DOCUMENT_VERIFIED' },
    });
    expect(audit?.payload).toMatchObject({ correctedFields: ['holderName'] });
    expect(JSON.stringify(audit?.payload)).not.toContain(`Azienda ${run}`);
    // Found by the data a person confirmed.
    const found = await call(
      'GET',
      `/documents?search=${encodeURIComponent(`Azienda ${run}`)}`,
      as('admin'),
    );
    expect((found.body!.data.items as Array<{ id: string }>).map((d) => d.id)).toEqual([ids.bio]);
  });

  it('keeps every file as a version and sends the document back to be checked', async () => {
    const next = await call(
      'POST',
      `/documents/${ids.bio}/versions`,
      as('admin'),
      file('bio-2027.txt', `BIO rinnovo ${run}`),
    );
    expect(next.status).toBe(201);
    expect(next.body!.data).toMatchObject({
      verification: 'TO_REVIEW',
      file: { version: 2, fileName: 'bio-2027.txt' },
    });
    expect((next.body!.data.versions as unknown[]).length).toBe(2);
    const first = await call('GET', `/documents/${ids.bio}/versions/1/download`, as('admin'));
    expect(first.status).toBe(200);
    expect(first.raw).toBe(`BIO ${run}`);
  });

  it('archives with a reason, never deletes, and refuses changes afterwards', async () => {
    expect(
      (await call('POST', `/documents/${ids.mine}/archive`, as('admin'), { reason: 'x' })).status,
    ).toBe(400);
    const archived = await call('POST', `/documents/${ids.mine}/archive`, as('admin'), {
      reason: 'Sostituito da una visura nuova',
    });
    expect(archived.status).toBe(200);
    const active = await call('GET', '/documents', as('admin'));
    expect((active.body!.data.items as Array<{ id: string }>).map((d) => d.id)).not.toContain(
      ids.mine,
    );
    const all = await call('GET', '/documents?state=archived', as('admin'));
    expect((all.body!.data.items as Array<{ id: string }>).map((d) => d.id)).toContain(ids.mine);
    const edit = await call('PATCH', `/documents/${ids.mine}`, as('admin'), { title: 'Nuovo' });
    expect(edit.status).toBe(409);
    expect(await prisma.companyDocument.count({ where: { id: ids.mine } })).toBe(1);
  });

  it('validates the changes of the data of a document', async () => {
    expect(
      (await call('PATCH', `/documents/${ids.bio}`, as('admin'), { category: 'unknown' })).status,
    ).toBe(400);
    expect(
      (await call('PATCH', `/documents/${ids.bio}`, as('admin'), { expiresOn: '2027-02-30' }))
        .status,
    ).toBe(400);
    const practice = await prisma.practice.create({
      data: { tenantId: org.other, userId: people.stranger, payload: { name: 'Altrui' } },
    });
    expect(
      (await call('PATCH', `/documents/${ids.bio}`, as('admin'), { practiceId: practice.id }))
        .status,
    ).toBe(404);
    const ok = await call('PATCH', `/documents/${ids.bio}`, as('admin'), {
      category: 'cap',
      retainUntil: '2036-12-31',
      notes: 'Copia per il CAA',
    });
    expect(ok.body!.data).toMatchObject({ category: 'cap', retainUntil: '2036-12-31' });
  });

  it('exports the list as CSV, without formulas', async () => {
    await call('PATCH', `/documents/${ids.bio}`, as('admin'), { title: '=SOMMA(A1)' });
    const csv = await call('GET', '/documents/export', as('admin'));
    expect(csv.status).toBe(200);
    expect(csv.raw).toContain("'=SOMMA(A1)");
    expect((await call('GET', '/documents/export', as('stranger'))).raw).not.toContain('SOMMA');
  });

  it('reads a failed file again in the background', async () => {
    const res = await call(
      'POST',
      '/documents',
      as('admin'),
      file('scan.txt', `ILLEGGIBILE ${run}`),
    );
    expect(res.body!.data).toMatchObject({ file: { ocrStatus: 'PENDING' } });
    const version = await prisma.companyDocumentVersion.findFirstOrThrow({
      where: { documentId: res.body!.data.id as string },
    });
    const job = await prisma.outboxMessage.findFirstOrThrow({
      where: { tenantId: org.farm, eventType: DOCUMENT_OCR },
      orderBy: { createdAt: 'desc' },
    });
    expect(job.payload).toMatchObject({ versionId: version.id });
    const message = { ...job, attempts: 3 } as unknown as ClaimedOutboxMessage;
    const handler = new DocumentOcrHandler(prisma, {
      ocrService: fakeOcr,
      storageService: storage,
      maxAttempts: 3,
    });
    // Still unreadable on the last attempt: left to a person.
    const [delivery] = await handler.resolveDeliveries(message);
    await delivery.send();
    const after = await prisma.companyDocumentVersion.findUniqueOrThrow({
      where: { id: version.id },
    });
    expect(after.ocrStatus).toBe('FAILED');
    // A repeated delivery changes nothing.
    await delivery.send();
  });

  it('shows every file the person may see, wherever it is kept', async () => {
    const overview = await call('GET', '/documents/overview', as('admin'));
    expect(overview.status).toBe(200);
    const sources = new Set(
      (overview.body!.data.items as Array<{ source: string }>).map((i) => i.source),
    );
    expect(sources.has('archive')).toBe(true);
    const member = await call('GET', '/documents/overview', as('member'));
    // The member's own document was archived: nothing of others appears.
    expect((member.body!.data.items as Array<{ id: string }>).map((i) => i.id)).not.toContain(
      ids.bio,
    );
  });

  it('lets a delegate work on the archive only through a delegation that covers it', async () => {
    const plain = await call('POST', '/grants', as('admin'), {
      grantee: { email: `studio-${run}@docs.local` },
      operations: ['READ'],
      validUntil: isoDay(30),
    });
    const refused = await call(
      'GET',
      `/grants/${plain.body!.data.id as string}/documents`,
      as('consultant'),
    );
    expect(refused.status).toBe(403);
    expect(refused.body!.error?.code).toBe('DOCUMENTS_NOT_DELEGATED');

    const issued = await call('POST', '/grants', as('admin'), {
      grantee: { email: `studio-${run}@docs.local` },
      operations: ['READ', 'CREATE'],
      validUntil: isoDay(30),
      documents: true,
    });
    expect(issued.status).toBe(201);
    const grantId = issued.body!.data.id as string;
    const list = await call('GET', `/grants/${grantId}/documents`, as('consultant'));
    expect(list.status).toBe(200);
    const items = list.body!.data.items as Array<{ id: string; uploadedBy: unknown }>;
    expect(items.map((d) => d.id)).toContain(ids.bio);
    // Never the documents for administrators, never the people of the company.
    expect(items.map((d) => d.id)).not.toContain(ids.secret);
    expect(items.every((d) => d.uploadedBy === null)).toBe(true);

    const sent = await call(
      'POST',
      `/grants/${grantId}/documents`,
      as('consultant'),
      file('caa.txt', `CAA ${run}`),
    );
    expect(sent.status).toBe(201);
    expect(sent.body!.data).toMatchObject({ source: 'delegate', verification: 'TO_REVIEW' });
    // Checking needs APPROVE.
    const check = await call(
      'POST',
      `/grants/${grantId}/documents/${ids.bio}/verification`,
      as('consultant'),
      { outcome: 'VERIFIED' },
    );
    expect(check.status).toBe(403);
    expect(check.body!.error?.code).toBe('OPERATION_NOT_DELEGATED');
    expect(
      await prisma.auditLog.count({
        where: { tenantId: org.farm, eventType: 'DELEGATED_ACCESS', userId: people.consultant },
      }),
    ).toBeGreaterThanOrEqual(2);

    await call('POST', `/grants/${grantId}/revoke`, as('admin'), { reason: 'Fine incarico' });
    expect((await call('GET', `/grants/${grantId}/documents`, as('consultant'))).status).toBe(404);
  });
});
