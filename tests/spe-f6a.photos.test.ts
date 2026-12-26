/**
 * SPE F6a: the photos of a job. The copy kept has no position, date or device; a photo is measured
 * when it arrives (advice, refusal only when it cannot be read at all); barcodes, QR and DataMatrix
 * are read on the server, without network, and an address in them is only a text. Dato di prova.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prepareZXingModule, writeBarcode, type WriterOptions } from 'zxing-wasm/writer';

import { readMedia, type RouterReaders } from '../src/ai/perception/documents/router.js';
import { readPhotoFile } from '../src/ai/perception/intake/photo-file.js';
import { PERCEPTION_JOB_QUEUED } from '../src/ai/perception/jobs/events.js';
import { processJob } from '../src/ai/perception/jobs/job-processor.js';
import { createJob, getDraft, type JobView } from '../src/ai/perception/jobs/jobs.service.js';
import { registerSchema } from '../src/ai/perception/schemas/index.js';
import { parseGs1, photoCode, validGtin } from '../src/ai/perception/vision/codes.js';
import { PhotoWorker } from '../src/ai/perception/vision/photo-reader.js';
import { photoIssues, qualityOf } from '../src/ai/perception/vision/quality.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';
import { readImageMeta, readOrientation } from '../src/shared/exif.js';

import { buildTiff, phoneTiff } from './helpers/exif-images.js';
import { drawLabel, testPng } from './helpers/photos.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const worker = new PhotoWorker();
afterAll(() => worker.terminate());

// --- files with metadata ----------------------------------------------------------------------------

const EXIF = Buffer.from('Exif\0\0', 'latin1');
function segment(marker: number, body: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}
const jpegOf = (canvas: Canvas, tiff: Buffer) => {
  const plain = canvas.toBuffer('image/jpeg');
  return Buffer.concat([
    plain.subarray(0, 2),
    segment(0xe1, Buffer.concat([EXIF, tiff])),
    segment(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<x>Mario Rossi</x>')),
    segment(0xfe, Buffer.from('commento di Mario Rossi')),
    plain.subarray(2),
    Buffer.from('....ftypmp42 video di Mario Rossi'),
  ]);
};
function pngOf(canvas: Canvas, tiff: Buffer): Buffer {
  const plain = canvas.toBuffer('image/png');
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, body, Buffer.alloc(4)]);
  };
  return Buffer.concat([
    plain.subarray(0, 33), // signature and IHDR
    chunk('eXIf', tiff),
    chunk('tEXt', Buffer.from('Author\0Mario Rossi')),
    plain.subarray(33),
  ]);
}
function webpOf(canvas: Canvas, tiff: Buffer): Buffer {
  const plain = canvas.toBuffer('image/webp');
  const riff = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, 'latin1');
    head.writeUInt32LE(body.length, 4);
    return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
  };
  // It starts with a VP8X chunk: say that EXIF and XMP follow.
  expect(plain.toString('latin1', 12, 16)).toBe('VP8X');
  plain[20] |= 0x0c;
  const body = Buffer.concat([
    Buffer.from('WEBP'),
    plain.subarray(12),
    riff('EXIF', tiff),
    riff('XMP ', Buffer.from('<x>Mario Rossi</x>')),
  ]);
  return riff('RIFF', body);
}
async function pixelsOf(photo: Buffer): Promise<string> {
  const image = await loadImage(photo);
  const g = createCanvas(image.width, image.height).getContext('2d');
  g.drawImage(image, 0, 0);
  const { data } = g.getImageData(0, 0, image.width, image.height);
  return `${image.width}x${image.height} ${createHash('sha256').update(data).digest('hex')}`;
}

describe('the copy kept of a photo (F6a)', () => {
  const canvas = drawLabel({ width: 640, height: 480, lines: ['Etichetta di prova'] });
  const turned = (orientation: number) => phoneTiff(true, { 0x0112: { short: orientation } });

  it.each([
    ['image/jpeg', jpegOf],
    ['image/png', pngOf],
    ['image/webp', webpOf],
  ] as const)(
    '%s: no position, date, device or text; the same pixels, turned the same way',
    async (mime, build) => {
      const photo = build(canvas, turned(6));
      expect(readImageMeta(photo, mime)).toMatchObject({ make: 'Samsung', hasExif: true });
      expect(readImageMeta(photo, mime)!.gps).not.toBeNull();

      const file = readPhotoFile(photo, mime)!;
      expect(file).toMatchObject({ width: 640, height: 480 });
      expect(readImageMeta(file.clean, mime)).toMatchObject({
        gps: null,
        takenAt: null,
        make: null,
        model: null,
        software: null,
      });
      expect(file.clean.includes('Mario Rossi')).toBe(false);
      expect(file.clean.includes('Samsung')).toBe(false);
      expect(readOrientation(file.clean, mime)).toBe(6);
      expect(await pixelsOf(file.clean)).toBe(await pixelsOf(photo));
      // Cleaning a clean photo changes nothing.
      expect(readPhotoFile(file.clean, mime)!.clean.equals(file.clean)).toBe(true);
    },
  );

  it('leaves no EXIF at all when the photo is upright', () => {
    const photo = jpegOf(canvas, buildTiff({ 0x010f: { ascii: 'Samsung' } }, null, null));
    const { clean } = readPhotoFile(photo, 'image/jpeg')!;
    expect(readImageMeta(clean, 'image/jpeg')).toMatchObject({ hasExif: false });
  });

  it('does not keep a file it does not understand', () => {
    const jpeg = canvas.toBuffer('image/jpeg');
    expect(readPhotoFile(jpeg.subarray(0, 60), 'image/jpeg')).toBeNull();
    expect(readPhotoFile(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), 'image/jpeg')).toBeNull();
    const png = canvas.toBuffer('image/png');
    expect(readPhotoFile(png.subarray(0, png.length - 20), 'image/png')).toBeNull();
    const webp = canvas.toBuffer('image/webp');
    expect(readPhotoFile(webp.subarray(0, 40), 'image/webp')).toBeNull();
    expect(readPhotoFile(png, 'image/gif')).toBeNull();
  });
});

describe('how well a photo can be read (F6a)', () => {
  const issuesOf = async (look: Parameters<typeof drawLabel>[0]) =>
    photoIssues(await worker.measure(drawLabel(look).toBuffer('image/jpeg')));

  it.each([
    ['sharp', {}, []],
    ['sharp on white paper', { background: '#ffffff' }, []],
    ['large', { width: 4000, height: 3000 }, []],
    ['blurred', { blur: 4 }, ['BLURRED']],
    ['dark', { dark: 0.8 }, ['DARK']],
    // On paper this dark whatever the text: a reflection is not looked for on very light paper, and
    // the CI server has no fonts.
    ['with a reflection', { glare: true, background: '#cfcabf' }, ['GLARE']],
    ['small', { width: 800, height: 600 }, ['LOW_RESOLUTION']],
  ] as const)('a photo %s', async (_name, look, issues) => {
    expect(await issuesOf(look)).toEqual(issues);
  });

  it('keeps numbers and codes, nothing of what the photo shows', async () => {
    const q = qualityOf(await worker.measure(testPng()));
    expect(Object.keys(q).sort()).toEqual(
      ['brightness', 'glare', 'height', 'issues', 'sharpness', 'width'].sort(),
    );
  });
});

// --- codes --------------------------------------------------------------------------------------------

const require = createRequire(import.meta.url);
const GS = '\u001d';
const GTIN = '08001234567897';

async function withCode(
  text: string,
  format: WriterOptions['format'],
  more: Partial<WriterOptions> = {},
  turn = 0,
): Promise<Buffer> {
  const written = await writeBarcode(text, { format, scale: 4, ...more });
  expect(written.error).toBe('');
  const image = await loadImage(Buffer.from(await written.image!.arrayBuffer()));
  const canvas = createCanvas(1200, 900);
  const g = canvas.getContext('2d');
  g.fillStyle = '#d8d4c8';
  g.fillRect(0, 0, 1200, 900);
  g.translate(600, 450);
  g.rotate(turn);
  g.fillStyle = '#fff';
  g.fillRect(-image.width / 2 - 20, -image.height / 2 - 20, image.width + 40, image.height + 40);
  g.drawImage(image, -image.width / 2, -image.height / 2);
  return canvas.toBuffer('image/png');
}

describe('the codes on a photo (F6a)', () => {
  beforeAll(() => {
    const wasm = readFileSync(require.resolve('zxing-wasm/writer/zxing_writer.wasm'));
    void prepareZXingModule({
      overrides: {
        wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.length),
      },
    });
  });

  it.each([
    ['EAN13', '8001234567897', 'product'],
    ['Code128', 'MATRICOLA-0O1I', 'text'],
    ['DataMatrix', 'LOTTO DI PROVA', 'text'],
    ['QRCode', 'https://etichetta.example/prodotto', 'url'],
  ] as const)('reads a %s without network', async (format, text, kind) => {
    const [code, ...others] = await worker.codes(await withCode(text, format));
    expect(others).toEqual([]);
    expect(code).toMatchObject({ kind, text, gs1: null });
    // In the middle of the photo, as fractions of it.
    expect(code.box.x + code.box.width / 2).toBeCloseTo(0.5, 1);
    expect(code.box.y + code.box.height / 2).toBeCloseTo(0.5, 1);
  });

  it('reads a turned code, a GS1 DataMatrix, and nothing where there is nothing', async () => {
    const turned = await worker.codes(await withCode('8001234567897', 'EAN13', {}, Math.PI / 2));
    expect(turned.map((c) => c.text)).toEqual(['8001234567897']);
    const [gs1] = await worker.codes(
      await withCode(`(01)${GTIN}(17)270600(10)AB-12`, 'DataMatrix', { options: 'gs1' }),
    );
    expect(gs1).toMatchObject({
      kind: 'gs1',
      gs1: { gtin: GTIN, lot: 'AB-12', expiry: '2027-06-30' },
    });
    expect(await worker.codes(testPng())).toEqual([]);
  });

  it('understands a GS1 text whole or not at all', () => {
    const now = new Date('2026-12-24T12:00:00Z');
    expect(parseGs1(`01${GTIN}10L77${GS}17280229${'21'}S9`, now)).toEqual({
      gtin: GTIN,
      lot: 'L77',
      serial: 'S9',
      expiry: '2028-02-29',
      produced: null,
    });
    expect(parseGs1(`01${GTIN}3103001500${'11'}250115`, now)).toMatchObject({
      produced: '2025-01-15',
    });
    // 2027 has no 29 February: no date, rather than another one.
    expect(parseGs1(`01${GTIN}17270229`, now)).toMatchObject({ expiry: null });
    for (const broken of [
      '',
      'LOTTO',
      '0108001234567890', // wrong check digit
      '010800123',
      `10${'A'.repeat(21)}`, // a separator was lost
      `10A${GS}10B`, // two lots
      '05123',
    ]) {
      expect(parseGs1(broken, now), broken).toBeNull();
    }
  });

  it('believes a code is GS1 only when it says so, and checks the digit of a GTIN', () => {
    const box = { x: 0, y: 0, width: 1, height: 1 };
    const text = `01${GTIN}10L77`;
    expect(photoCode({ format: 'Code128', symbology: ']C0', text, box }).kind).toBe('text');
    expect(photoCode({ format: 'Code128', symbology: ']C1', text, box }).kind).toBe('gs1');
    expect([validGtin('8001234567897'), validGtin('8001234567890'), validGtin('80012')]).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('a code that cannot be read is a reason, and the text is read all the same', async () => {
    const tesseract = {
      extract: () => Promise.resolve({ text: 'testo', source: 'ocr_image' as const, pages: 1 }),
    };
    const readers = (codes: () => Promise<never[]>): RouterReaders => ({
      pdf: { extract: () => Promise.reject(new Error()), terminate: () => Promise.resolve() },
      mistral: null,
      tesseract,
      photos: { codes },
    });
    const media = { kind: 'IMAGE' as const, mimeType: 'image/png', content: testPng() };
    const ctx = { mode: 'LOCAL_ONLY' as const, orgCloudOcr: true };
    const failed = await readMedia(
      media,
      ctx,
      readers(() => Promise.reject(new Error('rotto'))),
    );
    expect(failed).toMatchObject({
      available: true,
      pageTexts: ['testo'],
      reason: 'mode=local_only;codes=failed',
    });
    const none = await readMedia(
      media,
      ctx,
      readers(() => Promise.resolve([])),
    );
    expect(none.reason).toBe('mode=local_only;codes=0');
    expect(none.codes).toBeUndefined();
  });
});

// --- through a job --------------------------------------------------------------------------------------

describe.runIf(Boolean(DATABASE_URL))('a photo in a job (F6a)', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let dir: string;
  let storage: LocalStorageService;
  let orgId: string;
  let userId: string;
  const SCHEMA = 'test.photo_code.v1';

  const send = (content: Buffer, key?: string) =>
    createJob(
      prisma,
      { orgId, userId, readAll: true },
      {
        channel: 'API',
        schemaId: SCHEMA,
        ...(key ? { idempotencyKey: key } : {}),
        files: [{ fileName: 'foto.jpg', content }],
      },
      { maxFiles: 3, maxPages: 5, maxFileBytes: 20_000_000 },
      { storage, countPdfPages: () => Promise.resolve(1), photos: worker, mode: 'LOCAL_ONLY' },
    );
  const mediaOf = (job: JobView) =>
    prisma.perceptionMedia.findUniqueOrThrow({ where: { id: job.media[0].id } });
  const refused = async (content: Buffer) =>
    send(content).then(
      () => 'accepted',
      (err: { code?: string }) => err.code,
    );

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    dir = mkdtempSync(path.join(tmpdir(), 'sinfonia-spe-f6a-'));
    storage = new LocalStorageService(dir);
    orgId = (
      await new TenantRepository(prisma).createTenant({ name: `Foto ${run} (dato di prova)` })
    ).id;
    userId = (
      await new UserRepository(prisma).createUser(orgId, {
        email: `foto-${run}@spe.local`,
        role: 'ADMIN',
      })
    ).id;
    registerSchema(
      {
        id: SCHEMA,
        version: '1.0.0',
        title: 'Codice su una foto (prova)',
        reviewPolicy: 'always',
        fields: [{ name: 'code', label: 'Codice', type: 'string', required: false }],
      },
      (docs) => {
        const code = docs[0]?.codes?.[0];
        return [
          {
            data: {
              code: {
                value: code?.text ?? null,
                confidence: code ? 1 : null,
                source: 'barcode',
                evidence: code
                  ? [{ mediaId: docs[0].mediaId, box: code.box, text: code.text }]
                  : [],
              },
            },
            checks: [],
          },
        ];
      },
    );
  });
  afterAll(async () => {
    await prisma.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the copy without position, and finds the same job for the same photo', async () => {
    const photo = jpegOf(drawLabel(), phoneTiff());
    const key = `foto-${run}`;
    const { job } = await send(photo, key);
    expect(job.media[0].quality).toEqual({ width: 1600, height: 1200, ok: true, issues: [] });
    expect(job.media[0].contentHash).toBe(createHash('sha256').update(photo).digest('hex'));
    const kept = await storage.read(orgId, (await mediaOf(job)).storageKey!);
    expect(readImageMeta(kept, 'image/jpeg')).toMatchObject({ hasExif: false, gps: null });
    expect(kept.includes('Mario Rossi')).toBe(false);
    expect(await send(photo, key)).toMatchObject({ replayed: true, job: { id: job.id } });
  });

  it('accepts a poor photo with an advice, and refuses only what cannot be read', async () => {
    const { job } = await send(drawLabel({ blur: 4 }).toBuffer('image/jpeg'));
    expect(job.media[0].quality).toMatchObject({ ok: false, issues: [{ code: 'BLURRED' }] });
    expect(job.media[0].quality!.issues[0].message).toContain('sfocata');

    expect(await refused(testPng({ width: 300, height: 180 }))).toBe('PERCEPTION_PHOTO_TOO_SMALL');
    expect(await refused(testPng().subarray(0, 5000))).toBe('PERCEPTION_PHOTO_UNREADABLE');
    // A header that announces 60000 × 60000 pixels is refused before decoding.
    const huge = Buffer.from(testPng());
    huge.writeUInt32BE(60_000, 16);
    huge.writeUInt32BE(60_000, 20);
    expect(await refused(huge)).toBe('PERCEPTION_PHOTO_TOO_LARGE');
  });

  it('brings the code, its box and the advice to the draft', async () => {
    const canvas = createCanvas(900, 700);
    const g = canvas.getContext('2d');
    g.drawImage(await loadImage(await withCode('https://etichetta.example/x', 'QRCode')), 0, 0);
    const network = vi.spyOn(globalThis, 'fetch');
    const { job } = await send(canvas.toBuffer('image/png'));
    const message = await prisma.outboxMessage.findFirstOrThrow({
      where: { eventType: PERCEPTION_JOB_QUEUED, payload: { path: ['jobId'], equals: job.id } },
    });
    await processJob(
      prisma,
      { tenantId: orgId, payload: message.payload, attempts: 1 },
      {
        storage,
        maxAttempts: 1,
        readers: {
          pdf: { extract: () => Promise.reject(new Error()), terminate: () => Promise.resolve() },
          mistral: null,
          tesseract: {
            extract: () => Promise.resolve({ text: '', source: 'ocr_image' as const, pages: 1 }),
          },
          photos: worker,
        },
      },
    );
    const done = await prisma.perceptionJob.findUniqueOrThrow({
      where: { id: job.id },
      include: { drafts: { include: { evidence: true } }, reads: true },
    });
    expect(done.status).toBe('READ');
    expect(done.reads[0].reason).toBe('mode=local_only;codes=1');
    const [evidence] = done.drafts[0].evidence;
    expect(evidence).toMatchObject({ field: 'code', text: 'https://etichetta.example/x' });
    const box = evidence.box as { x: number; width: number };
    expect(box.x).toBeGreaterThan(0);
    expect(box.width).toBeGreaterThan(0.05);
    const draft = await getDraft(prisma, { orgId, userId, readAll: true }, done.drafts[0].id);
    expect(draft.checks).toContainEqual(
      expect.objectContaining({ code: 'PHOTO_QUALITY', severity: 'WARNING', acceptable: true }),
    );
    // The address of the QR is never opened.
    expect(network).not.toHaveBeenCalled();
    network.mockRestore();
  });

  it('the database keeps the quality as written, and only for photos', async () => {
    const { job } = await send(testPng());
    const { id } = await mediaOf(job);
    await expect(
      prisma.perceptionMedia.update({ where: { id }, data: { quality: { issues: [] } } }),
    ).rejects.toThrow(/never changes/);
    await expect(
      prisma.perceptionMedia.create({
        data: {
          jobId: job.id,
          orgId,
          kind: 'PDF',
          mimeType: 'application/pdf',
          fileName: 'x.pdf',
          byteSize: 1,
          contentHash: 'f'.repeat(64),
          storageKey: 'x',
          quality: { issues: [] },
        },
      }),
    ).rejects.toThrow(/quality_image_only/);
  });
});
