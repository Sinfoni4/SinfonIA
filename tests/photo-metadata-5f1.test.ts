/**
 * Fase 5F-1 (PAC-08): a photo entering the archive is read for its metadata — date taken,
 * position, device, software — and never changed. The archive tells a photo without metadata,
 * without position, changed with a program, taken after it was sent, or far from every plot with
 * a reference point; it never shows the coordinates. Photos already in the archive are read by a
 * command, which leaves the files and the versions already read as they are.
 */
import { randomUUID } from 'node:crypto';

import { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { CompanyDocumentService } from '../src/core/documents/company-document.service.js';
import { backfillPhotoMetadata } from '../src/core/documents/photo-backfill.js';
import { photoView, takenInstant } from '../src/core/documents/photo-check.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';
import { buildTiff, jpegWith, phoneTiff, pngWith } from './helpers/exif-images.js';

import type { DocumentOcrResult } from '../src/ai/ocr/ocr.types.js';
import type { StorageService } from '../src/data/storage/storage.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe('what the archive tells of a photo (Fase 5F-1)', () => {
  const meta = {
    hasExif: true,
    takenAt: '2026-07-10T09:00:00',
    takenOffset: null,
    gps: { lat: 45.95, lon: 13.47, altitude: null, accuracy: 8 },
    make: 'Apple',
    model: 'iPhone 14',
    software: '17.5',
  };
  const uploaded = new Date('2026-07-10T08:00:00Z');

  it('reads a date without offset as the time of Italy', () => {
    expect(takenInstant(meta)?.toISOString()).toBe('2026-07-10T07:00:00.000Z');
    expect(takenInstant({ takenAt: '2026-01-10T09:00:00', takenOffset: null })?.toISOString()).toBe(
      '2026-01-10T08:00:00.000Z',
    );
    expect(
      takenInstant({ takenAt: '2026-07-10T09:00:00', takenOffset: '+00:00' })?.toISOString(),
    ).toBe('2026-07-10T09:00:00.000Z');
  });

  it('flags and measures, rounding the distance and never giving the point', () => {
    const near = { distance: 300, plots: [{ name: 'Vigna', lat: 45.9505, lon: 13.4705 }] };
    expect(photoView(meta, uploaded, near)).toEqual({
      flags: [],
      takenAt: '2026-07-10T07:00:00.000Z',
      hasPosition: true,
      accuracy: 8,
      device: 'Apple iPhone 14',
      software: '17.5',
      nearestPlot: { name: 'Vigna', distance: 70 },
    });
    const far = { distance: 300, plots: [{ name: 'Campo', lat: 45.99, lon: 13.47 }] };
    expect(photoView(meta, uploaded, far)).toMatchObject({
      flags: ['FAR_FROM_PLOT'],
      nearestPlot: { name: 'Campo', distance: 4400 },
    });
    // Taken after the upload, beyond a margin of ten minutes.
    expect(photoView(meta, new Date('2026-07-10T06:55:00Z'), null)?.flags).toEqual([]);
    expect(photoView(meta, new Date('2026-07-10T06:30:00Z'), null)?.flags).toEqual([
      'TAKEN_AFTER_UPLOAD',
    ]);
    expect(photoView({ ...meta, gps: null, software: 'GIMP 2.10' }, uploaded, far)).toMatchObject({
      flags: ['NO_POSITION', 'EDITED'],
      nearestPlot: null,
    });
    expect(photoView(null, uploaded, far)).toBeNull();
  });
});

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

const fakeOcr = {
  processDocument(): Promise<DocumentOcrResult> {
    return Promise.resolve({
      documentType: 'generic',
      title: 'Foto',
      extractedText: '',
      detectedKeywords: [],
      missingFields: [],
      warnings: [],
      reviewRequired: false,
      extraction: { source: 'plain_text', pages: 1, confidence: null },
    });
  },
};

type Json = { data: Record<string, unknown>; error?: { code: string; message: string } };

describe.runIf(Boolean(DATABASE_URL))('photo metadata in the archive with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const storage = new MemoryStorage();
  let farm = '';
  let admin = '';
  let member = '';
  const as = (who: 'admin' | 'member') =>
    authHeaders(farm, who === 'admin' ? admin : member, who === 'admin' ? 'ADMIN' : 'MEMBER');
  const call = async (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT',
    url: string,
    headers: Record<string, string>,
    payload?: object,
  ) => {
    const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
    return { status: res.statusCode, body: res.json<Json>(), raw: res.body };
  };
  const send = (name: string, content: Buffer, mimeType: string) =>
    call('POST', '/documents', as('admin'), {
      fileName: name,
      mimeType,
      contentBase64: content.toString('base64'),
    });
  const photoOf = (body: Json) => (body.data.file as { photo: Record<string, unknown> }).photo;

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    farm = (
      await new TenantRepository(prisma).createTenant({ name: `Foto ${run}`, module: 'agri' })
    ).id;
    await prisma.tenant.update({ where: { id: farm }, data: { enabledFeatures: ['land'] } });
    const users = new UserRepository(prisma);
    admin = (await users.createUser(farm, { email: `admin-${run}@photo.local`, role: 'ADMIN' })).id;
    member = (await users.createUser(farm, { email: `member-${run}@photo.local`, role: 'MEMBER' }))
      .id;
    const service = new CompanyDocumentService(prisma, { storage, ocrService: fakeOcr });
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3024',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-photo-metadata',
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

  it('keeps the file as sent and tells the plot nearby, without the coordinates', async () => {
    const plot = await call('POST', '/land/plots', as('admin'), {
      name: `Vigna ${run}`,
      reference: { lat: 45.9505, lon: 13.4705 },
    });
    expect(plot.status).toBe(201);
    const plots = await call('GET', '/land/plots', as('admin'));
    expect((plots.body.data as unknown as Array<Record<string, unknown>>)[0]).toMatchObject({
      reference: { lat: 45.9505, lon: 13.4705 },
    });
    expect((await call('GET', '/land/photo-distance', as('admin'))).body.data).toEqual({
      metres: 300,
    });

    const jpeg = jpegWith(phoneTiff(true, {}, '2020:05:01 10:00:00'));
    const res = await send('vigna.jpg', jpeg, 'image/jpeg');
    expect(res.status).toBe(201);
    expect(photoOf(res.body)).toEqual({
      flags: [],
      takenAt: '2020-05-01T09:00:00.000Z',
      hasPosition: true,
      accuracy: 4.5,
      device: 'Samsung SM-A546B',
      software: null,
      nearestPlot: { name: `Vigna ${run}`, distance: 70 },
    });
    // The coordinates never leave the server in 5F-1.
    expect(res.raw).not.toContain('45.95');
    expect(res.raw).not.toContain('13.47');
    const stored = [...storage.files.entries()].find(([k]) => k.startsWith(farm))?.[1];
    expect(stored?.equals(jpeg)).toBe(true);

    // A shorter distance: the same photo is now far from the plot.
    expect((await call('PUT', '/land/photo-distance', as('admin'), { metres: 5 })).status).toBe(
      400,
    );
    expect((await call('PUT', '/land/photo-distance', as('member'), { metres: 50 })).status).toBe(
      403,
    );
    expect((await call('PUT', '/land/photo-distance', as('admin'), { metres: 50 })).status).toBe(
      200,
    );
    const list = await call('GET', '/documents', as('admin'));
    const item = (list.body.data.items as Array<{ file: { photo: { flags: string[] } } }>)[0];
    expect(item.file.photo.flags).toEqual(['FAR_FROM_PLOT']);

    const log = await prisma.auditLog.findMany({
      where: {
        tenantId: farm,
        eventType: { in: ['FIELD_PLOT_CREATED', 'PHOTO_DISTANCE_UPDATED'] },
      },
      select: { payload: true },
    });
    expect(JSON.stringify(log)).not.toContain('45.95');
  });

  it('tells a photo without metadata, without position, edited, or dated after its upload', async () => {
    const bare = await send('nuda.png', pngWith(null), 'image/png');
    expect(photoOf(bare.body)).toMatchObject({ flags: ['NO_METADATA'], hasPosition: false });

    const edited = jpegWith(buildTiff({ 0x0131: { ascii: 'Adobe Photoshop 25.0' } }, null, null));
    expect(photoOf((await send('ritocco.jpg', edited, 'image/jpeg')).body)).toMatchObject({
      flags: ['NO_POSITION', 'EDITED'],
      software: 'Adobe Photoshop 25.0',
    });

    const future = jpegWith(phoneTiff(false, {}, '2099:01:01 10:00:00'));
    expect(photoOf((await send('futuro.jpg', future, 'image/jpeg')).body).flags).toContain(
      'TAKEN_AFTER_UPLOAD',
    );

    const pdf = await call('POST', '/documents', as('admin'), {
      fileName: 'nota.txt',
      mimeType: 'text/plain',
      contentBase64: Buffer.from(`nota ${run}`).toString('base64'),
    });
    expect((pdf.body.data.file as { photo: unknown }).photo).toBeNull();
  });

  it('reads the photos already in the archive, once, without touching the files', async () => {
    const versions = await prisma.companyDocumentVersion.findMany({
      where: { orgId: farm, mimeType: { startsWith: 'image/' } },
      select: { id: true, imageMeta: true, storagePath: true },
    });
    expect(versions.length).toBe(4);
    const before = new Map(versions.map((v) => [v.id, v.imageMeta]));
    const files = new Map(versions.map((v) => [v.storagePath, storage.files.get(v.storagePath)]));
    await prisma.companyDocumentVersion.updateMany({
      where: { orgId: farm, mimeType: { startsWith: 'image/' } },
      data: { imageMeta: Prisma.DbNull },
    });
    // One file is lost: counted and skipped.
    const lost = versions[0].storagePath;
    const kept = storage.files.get(lost)!;
    storage.files.delete(lost);

    const dry = await backfillPhotoMetadata(prisma, storage, { orgId: farm, dryRun: true });
    expect(dry).toMatchObject({ found: 4, written: 0, missingFiles: 1 });

    const report = await backfillPhotoMetadata(prisma, storage, { orgId: farm });
    expect(report).toMatchObject({ found: 4, written: 3, missingFiles: 1 });
    storage.files.set(lost, kept);
    const again = await backfillPhotoMetadata(prisma, storage, { orgId: farm });
    expect(again).toMatchObject({ found: 1, written: 1, missingFiles: 0 });
    expect(await backfillPhotoMetadata(prisma, storage, { orgId: farm })).toMatchObject({
      found: 0,
    });

    const after = await prisma.companyDocumentVersion.findMany({
      where: { orgId: farm, mimeType: { startsWith: 'image/' } },
      select: { id: true, imageMeta: true },
    });
    for (const v of after) expect(v.imageMeta).toEqual(before.get(v.id));
    for (const [path, content] of files)
      expect(storage.files.get(path)?.equals(content!)).toBe(true);
  });
});
