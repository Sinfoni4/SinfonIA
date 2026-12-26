/**
 * SPE F1b: the API v1 of the perception engine. Off unless PERCEPTION_API is set: then the routes
 * do not exist. On: files arrive as multipart, their kind comes from the content, the limits hold,
 * the same Idempotency-Key gives the same job, and a job or a draft is seen only by its
 * organization (and, with an own scope, only by the person who sent it). Dato di prova.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';
import { testPng } from './helpers/photos.js';

import type { JobView } from '../src/ai/perception/jobs/jobs.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

async function pdfOf(pages: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([595, 842]).drawText(`Pagina di prova ${i + 1}`);
  doc.setTitle(randomUUID());
  return Buffer.from(await doc.save());
}
const photo = () => testPng();
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

type Part = { name?: string; fileName?: string; content: Buffer | string };

describe.runIf(Boolean(DATABASE_URL))('API v1 of the perception engine (SPE F1b)', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let on: ReturnType<typeof buildServer>;
  let off: ReturnType<typeof buildServer>;
  let storageDir: string;
  const org = { a: '', b: '' };
  const people = { admin: '', member: '', other: '', bAdmin: '' };

  const build = (perception: boolean) => {
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3047',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-spe-f1b',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      PERCEPTION_API: perception ? 'true' : 'false',
      PERCEPTION_MAX_FILES: '3',
      PERCEPTION_MAX_PAGES: '4',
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
    });
  };

  const send = (
    as: { orgId: string; userId: string; role?: 'ADMIN' | 'MEMBER' },
    parts: Part[],
    extra: { key?: string; app?: typeof on; url?: string } = {},
  ) => {
    const boundary = `----spe${run}`;
    const body = Buffer.concat([
      ...parts.flatMap((p) => [
        Buffer.from(
          p.fileName
            ? `--${boundary}\r\nContent-Disposition: form-data; name="${p.name ?? 'file'}"; filename="${p.fileName}"\r\nContent-Type: application/octet-stream\r\n\r\n`
            : `--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"\r\n\r\n`,
        ),
        Buffer.isBuffer(p.content) ? p.content : Buffer.from(p.content),
        Buffer.from('\r\n'),
      ]),
      Buffer.from(`--${boundary}--\r\n`),
    ]);
    return (extra.app ?? on).inject({
      method: 'POST',
      url: extra.url ?? '/v1/perception/jobs',
      headers: {
        ...authHeaders(as.orgId, as.userId, as.role ?? 'ADMIN'),
        'content-type': `multipart/form-data; boundary=${boundary}`,
        ...(extra.key ? { 'idempotency-key': extra.key } : {}),
      },
      payload: body,
    });
  };
  const get = (url: string, as: { orgId: string; userId: string; role?: 'ADMIN' | 'MEMBER' }) =>
    on.inject({
      method: 'GET',
      url,
      headers: authHeaders(as.orgId, as.userId, as.role ?? 'ADMIN'),
    });
  const admin = () => ({ orgId: org.a, userId: people.admin });
  const errorOf = (res: { json: () => unknown }) =>
    (res.json() as { error: { code: string } }).error.code;

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    storageDir = mkdtempSync(path.join(tmpdir(), 'sinfonia-spe-'));
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.a = (await tenants.createTenant({ name: `Percezione API A ${run} (dato di prova)` })).id;
    org.b = (await tenants.createTenant({ name: `Percezione API B ${run} (dato di prova)` })).id;
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@spe.local`, role })).id;
    people.admin = await user(org.a, 'admin', 'ADMIN');
    people.member = await user(org.a, 'member', 'MEMBER');
    people.other = await user(org.a, 'other', 'MEMBER');
    people.bAdmin = await user(org.b, 'badmin', 'ADMIN');
    // SPE F8a: the organizations use the engine only once the platform turned it on.
    await prisma.perceptionSettings.createMany({
      data: [org.a, org.b].map((orgId) => ({ orgId, enabled: true })),
    });
    on = build(true);
    off = build(false);
    await on.ready();
    await off.ready();
  });

  afterAll(async () => {
    await on?.close();
    await off?.close();
    await prisma?.perceptionJob.deleteMany({ where: { orgId: { in: [org.a, org.b] } } });
    // F2a: each job queued a read; nobody reads them here.
    await prisma?.outboxMessage.deleteMany({ where: { tenantId: { in: [org.a, org.b] } } });
    await prisma?.$disconnect();
    rmSync(storageDir, { recursive: true, force: true });
  });

  it('has no routes when it is off', async () => {
    const res = await send(admin(), [{ fileName: 'a.pdf', content: await pdfOf(1) }], { app: off });
    expect(res.statusCode).toBe(404);
    const read = await off.inject({
      method: 'GET',
      url: `/v1/perception/jobs/${randomUUID()}`,
      headers: authHeaders(org.a, people.admin, 'ADMIN'),
    });
    expect(read.statusCode).toBe(404);
    expect(errorOf(read)).not.toBe('PERCEPTION_NOT_FOUND');
  });

  it('records a job from the files, queued, with their kind, pages and hash', async () => {
    const pdf = await pdfOf(2);
    const png = photo();
    const res = await send(admin(), [
      { name: 'schemaId', content: 'common.invoice_header.v1' },
      { name: 'channel', content: 'web' },
      { name: 'role', content: 'invoice' },
      { name: 'screenHints', content: JSON.stringify({ plate: 'AB123CD' }) },
      // The name says JPEG, the content is a PNG: the content counts.
      { fileName: 'fattura.pdf', content: pdf },
      { fileName: 'foto.jpg', content: png },
    ]);
    expect(res.statusCode, res.body).toBe(201);
    const job = res.json<{ data: JobView }>().data;
    expect(job).toMatchObject({
      status: 'queued',
      channel: 'web',
      mode: 'local_only',
      schemaId: 'common.invoice_header.v1',
      draftId: null,
    });
    expect(job.media).toEqual([
      expect.objectContaining({
        kind: 'pdf',
        mimeType: 'application/pdf',
        pages: 2,
        role: 'invoice',
        contentHash: sha256(pdf),
      }),
      expect.objectContaining({
        kind: 'image',
        mimeType: 'image/png',
        pages: null,
        contentHash: sha256(png),
      }),
    ]);
    const stored = await prisma.perceptionMedia.findMany({ where: { jobId: job.id } });
    expect(stored.every((m) => existsSync(path.join(storageDir, m.storageKey!)))).toBe(true);
    expect(stored.every((m) => m.expiresAt && m.expiresAt > new Date())).toBe(true);
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: org.a, eventType: 'perception.job.created' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.payload).toMatchObject({ jobId: job.id, files: 2, kinds: ['PDF', 'IMAGE'] });
    // Only ids and counts in the log, never names or contents.
    expect(JSON.stringify(audit?.payload)).not.toContain('fattura.pdf');
  });

  it('keeps the files in the order they were sent, whatever their hash', async () => {
    const files = [photo(), photo(), photo()].sort((a, b) => (sha256(a) < sha256(b) ? 1 : -1));
    const res = await send(
      admin(),
      files.map((content, i) => ({ fileName: `foto-${i}.png`, content })),
    );
    const job = res.json<{ data: JobView }>().data;
    expect(job.media.map((m) => m.contentHash)).toEqual(files.map(sha256));
    const stored = await prisma.perceptionMedia.findMany({ where: { jobId: job.id } });
    expect(new Set(stored.map((m) => m.createdAt.getTime())).size).toBe(3);
  });

  it('says at once whether a photo can be read, and keeps nothing (F6a)', async () => {
    const url = '/v1/perception/media/quality-check';
    const jobs = () => prisma.perceptionJob.count({ where: { orgId: org.a } });
    const before = await jobs();
    const check = (content: Buffer, app = on) =>
      send(admin(), [{ fileName: 'foto.jpg', content }], { url, app });
    const good = await check(photo());
    expect(good.statusCode, good.body).toBe(200);
    expect(good.json<{ data: unknown }>().data).toEqual({
      width: 1600,
      height: 1200,
      ok: true,
      issues: [],
    });
    const dark = await check(testPng({ dark: 0.8 }));
    expect(dark.json<{ data: unknown }>().data).toMatchObject({
      ok: false,
      issues: [{ code: 'DARK' }],
    });
    expect(errorOf(await check(testPng({ width: 200, height: 150 })))).toBe(
      'PERCEPTION_PHOTO_TOO_SMALL',
    );
    expect(errorOf(await check(await pdfOf(1)))).toBe('PERCEPTION_NOT_A_PHOTO');
    expect((await check(photo(), off)).statusCode).toBe(404);
    expect(await jobs()).toBe(before);
  });

  it('gives the same job for the same Idempotency-Key, and refuses it with other files', async () => {
    const pdf = await pdfOf(1);
    const key = `chiave-${run}`;
    const first = await send(admin(), [{ fileName: 'a.pdf', content: pdf }], { key });
    const again = await send(admin(), [{ fileName: 'a.pdf', content: pdf }], { key });
    expect(first.statusCode).toBe(201);
    expect(again.statusCode).toBe(200);
    const id = first.json<{ data: JobView }>().data.id;
    expect(again.json<{ data: JobView }>().data.id).toBe(id);
    const other = await send(admin(), [{ fileName: 'b.pdf', content: await pdfOf(1) }], { key });
    expect(other.statusCode).toBe(409);
    expect(errorOf(other)).toBe('PERCEPTION_IDEMPOTENCY_CONFLICT');
    // The key belongs to the organization: another one gets its own job.
    const elsewhere = await send(
      { orgId: org.b, userId: people.bAdmin },
      [{ fileName: 'a.pdf', content: pdf }],
      { key },
    );
    expect(elsewhere.statusCode).toBe(201);
    expect(elsewhere.json<{ data: JobView }>().data.id).not.toBe(id);
    expect(await prisma.perceptionJob.count({ where: { orgId: org.a, idempotencyKey: key } })).toBe(
      1,
    );
  });

  it('refuses what it cannot take, and keeps nothing of it', async () => {
    const before = await prisma.perceptionJob.count({ where: { orgId: org.a } });
    const pdf = await pdfOf(1);
    const cases: Array<[Part[], number, string]> = [
      [
        [{ fileName: 'nota.txt', content: 'testo semplice, non un documento' }],
        415,
        'PERCEPTION_UNSUPPORTED_FILE',
      ],
      [
        [
          { fileName: 'a.pdf', content: pdf },
          { fileName: 'b.pdf', content: pdf },
        ],
        400,
        'PERCEPTION_DUPLICATE_FILE',
      ],
      [
        [1, 2, 3, 4].map((i) => ({ fileName: `f${i}.png`, content: photo() })),
        413,
        'PERCEPTION_TOO_MANY_FILES',
      ],
      [[{ fileName: 'lungo.pdf', content: await pdfOf(5) }], 413, 'PERCEPTION_TOO_MANY_PAGES'],
      [
        [
          { fileName: 'tre.pdf', content: await pdfOf(3) },
          { fileName: 'f.png', content: photo() },
          { fileName: 'g.png', content: photo() },
        ],
        413,
        'PERCEPTION_TOO_MANY_PAGES',
      ],
      [
        [
          { name: 'schemaId', content: 'fattura carburante' },
          { fileName: 'a.pdf', content: pdf },
        ],
        400,
        'VALIDATION_ERROR',
      ],
      [
        [
          { name: 'channel', content: 'fax' },
          { fileName: 'a.pdf', content: pdf },
        ],
        400,
        'VALIDATION_ERROR',
      ],
      [[], 400, 'PERCEPTION_NO_FILES'],
    ];
    for (const [parts, status, code] of cases) {
      const res = await send(admin(), parts);
      expect({ status: res.statusCode, code: errorOf(res) }).toEqual({ status, code });
    }
    const json = await on.inject({
      method: 'POST',
      url: '/v1/perception/jobs',
      headers: authHeaders(org.a, people.admin, 'ADMIN'),
      payload: { files: [] },
    });
    expect(json.statusCode).toBe(415);
    expect(await prisma.perceptionJob.count({ where: { orgId: org.a } })).toBe(before);
    const unauthenticated = await on.inject({
      method: 'GET',
      url: `/v1/perception/jobs/${randomUUID()}`,
    });
    expect(unauthenticated.statusCode).toBe(401);
  });

  it('shows a job and its draft only to whom may see them', async () => {
    const member = { orgId: org.a, userId: people.member, role: 'MEMBER' as const };
    const res = await send(member, [{ fileName: 'a.pdf', content: await pdfOf(1) }]);
    expect(res.statusCode, res.body).toBe(201);
    const job = res.json<{ data: JobView }>().data;
    const draft = await prisma.perceptionDraft.create({
      data: { jobId: job.id, orgId: org.a, schemaId: 'prova.documento.v1', schemaVersion: '1' },
    });
    const url = `/v1/perception/jobs/${job.id}`;
    expect((await get(url, member)).statusCode).toBe(200);
    // The administrator sees every job of the organization; another member only the own ones.
    expect((await get(url, admin())).statusCode).toBe(200);
    expect(
      (await get(url, { orgId: org.a, userId: people.other, role: 'MEMBER' })).statusCode,
    ).toBe(404);
    expect((await get(url, { orgId: org.b, userId: people.bAdmin })).statusCode).toBe(404);
    const draftUrl = `/v1/perception/drafts/${draft.id}`;
    const seen = await get(draftUrl, member);
    expect(seen.statusCode).toBe(200);
    expect(seen.json<{ data: unknown }>().data).toMatchObject({
      id: draft.id,
      jobId: job.id,
      status: 'extracted',
      reviewPolicy: 'always',
      reads: [],
      checks: [],
    });
    expect(
      (await get(draftUrl, { orgId: org.a, userId: people.other, role: 'MEMBER' })).statusCode,
    ).toBe(404);
    expect((await get(draftUrl, { orgId: org.b, userId: people.bAdmin })).statusCode).toBe(404);
    expect((await get(`/v1/perception/jobs/${job.id}`, admin())).json()).toMatchObject({
      data: { draftId: draft.id },
    });
  });
});
