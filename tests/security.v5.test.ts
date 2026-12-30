import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

import ExcelJS from 'exceljs';
import { PDFDocument, rgb } from 'pdf-lib';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { DocumentWorker } from '../src/ai/ocr/document-worker.js';
import { TesseractOcrEngine } from '../src/ai/ocr/text-extraction.js';
import { loadConfig } from '../src/config/config.js';
import { rowsOf } from '../src/core/land/land-import.js';
import { mapErrorToHttp } from '../src/interface/http/errors/error-mapper.js';
import { buildServer } from '../src/interface/http/server.js';
import { imageSize } from '../src/shared/image-size.js';
import { createLogger, errorForLog, pathOnly } from '../src/shared/logger.js';
import { unpacksWithin } from '../src/shared/unpacked-size.js';
import { zip } from '../src/shared/zip.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { ContextService } from '../src/ai/context/context.service.js';
import type { LoginService } from '../src/core/identity/login.service.js';
import type { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import type { InjectOptions } from 'fastify';

/** V5 (docs/consolidamento/PIANO.md): limits, files, headers, logs. Invented data only. */

const pages = mkdtempSync(path.join(os.tmpdir(), 'sinfonia-v5-'));
writeFileSync(path.join(pages, 'index.html'), '<!doctype html><title>prova</title>');

afterAll(() => rmSync(pages, { recursive: true, force: true }));

const config = loadConfig({
  NODE_ENV: 'test',
  PORT: '3017',
  DATABASE_URL: 'postgresql://dummy:dummy@localhost:5432/dummy',
  SERVICE_NAME: 'sinfonia-v5-test',
  ...TEST_AUTH_ENV,
  RATE_LIMIT_PER_MINUTE: '3',
  RATE_LIMIT_TENANT_PER_MINUTE: '6',
  RATE_LIMIT_AUTH_PER_MINUTE: '2',
  WEB_DIST_DIR: pages,
});

/** The logger of the application, writing here. */
function recorded() {
  const lines: string[] = [];
  return { lines, logger: createLogger(config, { write: (line) => void lines.push(line) }) };
}

function server() {
  const { lines, logger } = recorded();
  const list = vi
    .fn()
    .mockResolvedValue({ items: [], total: 0, page: 1, limit: 20, totalPages: 0 });
  const practiceService = { listPracticesPaginated: list } as unknown as PracticeApplicationService;
  const app = buildServer(config, logger, {
    principals: testPrincipals(),
    practiceService,
    interpreterService: new InterpreterService({ complete: vi.fn() }),
    executorService: new ExecutorService({ practiceService }),
    contextService: {} as ContextService,
    decisionEngine: new DecisionEngine(),
    normalizerService: new NormalizerService(),
    login: { startLogin: vi.fn().mockResolvedValue({}) } as unknown as LoginService,
  });
  return { app, lines, list };
}

const admin = () => authHeaders(randomUUID(), randomUUID(), 'ADMIN');

describe('answers and headers', () => {
  const { app, lines, list } = server();
  afterAll(() => app.close());

  it('lets nobody keep a copy of the data, and the pages keep their own rule', async () => {
    const data = await app.inject({ url: '/practices', headers: admin() });
    expect(data.statusCode).toBe(200);
    expect(data.headers['cache-control']).toBe('no-store');
    expect(data.headers['permissions-policy']).toContain('geolocation=()');
    const page = await app.inject({ url: '/app/' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['cache-control']).toBe('no-cache');
    expect(page.headers['permissions-policy']).toContain('camera=(self)');
  });

  it('writes no search in the log', async () => {
    await app.inject({ url: '/practices?search=Rossi%20Prova', headers: admin() });
    const written = lines.join('');
    expect(written).toContain('/practices');
    expect(written).not.toContain('Rossi');
  });

  it('writes where an unexpected error happened, never its message, and tells nobody', async () => {
    list.mockRejectedValueOnce(new Error('valore di prova riservato'));
    const res = await app.inject({ url: '/practices', headers: admin() });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({ success: false, error: { code: 'INTERNAL_ERROR' } });
    const logged = lines.find((l) => l.includes('Unexpected error'));
    expect(logged).toContain('security.v5.test');
    expect(res.body + lines.join('')).not.toContain('riservato');
  });

  it('answers in the usual form to a body that is not JSON', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login/start',
      headers: { 'content-type': 'application/json' },
      payload: '{"email": rotto',
      remoteAddress: '192.0.2.1',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ success: false, error: {} });
  });
});

describe('limits by address', () => {
  const { app } = server();
  afterAll(() => app.close());
  const times = async (n: number, request: (i: number) => InjectOptions) => {
    const statuses: number[] = [];
    for (let i = 0; i < n; i++) {
      statuses.push((await app.inject(request(i))).statusCode);
    }
    return statuses;
  };

  it('lets an office open the pages together, up to the width of an organization', async () => {
    const statuses = await times(7, () => ({ url: '/app/', remoteAddress: '192.0.2.10' }));
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 429]);
  });

  it('keeps the strict limit where a code is asked, not where the access is renewed', async () => {
    const post = (url: string, payload: object) => () => ({
      method: 'POST' as const,
      url,
      payload,
      remoteAddress: '192.0.2.11',
    });
    expect(await times(3, post('/auth/login/start', { email: 'a@sinfonia.test' }))).toEqual([
      202, 202, 429,
    ]);
    const renewed = await times(20, post('/auth/token', { orgId: randomUUID() }));
    expect(new Set(renewed)).toEqual(new Set([401]));
  });

  it('counts a whole IPv6 line as one address', async () => {
    const statuses = await times(3, (i) => ({
      method: 'POST',
      url: '/auth/login/start',
      payload: { email: 'b@sinfonia.test' },
      remoteAddress: `2001:db8:1:2::${i + 1}`,
    }));
    expect(statuses).toEqual([202, 202, 429]);
  });
});

/** A white PNG, one bit for each pixel: huge on the screen, tiny on the disk. */
function whitePng(width: number, height: number, rows = height): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(8 + body.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 4 + body.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 1;
  const row = Buffer.alloc(Math.ceil(width / 8) + 1, 0xff);
  row[0] = 0;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: rows }, () => row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('files that open to much more than they weigh', () => {
  const worker = new DocumentWorker();
  afterAll(() => worker.terminate());

  it('reads the size of an image from its header', () => {
    expect(imageSize(whitePng(30, 20))).toEqual({ width: 30, height: 20 });
    const jpeg = Buffer.from('ffd8ffe000040000ffc0000b080190025801011100ffd9', 'hex');
    expect(imageSize(jpeg)).toEqual({ width: 600, height: 400 });
    const webp = Buffer.alloc(30);
    webp.write('RIFF', 0, 'latin1');
    webp.write('WEBPVP8X', 8, 'latin1');
    webp.writeUIntLE(799, 24, 3);
    webp.writeUIntLE(599, 27, 3);
    expect(imageSize(webp)).toEqual({ width: 800, height: 600 });
    expect(imageSize(Buffer.from('ffd8ffda0002', 'hex'))).toBeNull();
    expect(imageSize(Buffer.from('non una foto'))).toBeNull();
  });

  it('does not decode an image of too many pixels, nor one that hides its size', async () => {
    // One row of data is enough: the header says the rest.
    const huge = whitePng(30_000, 30_000, 1);
    await expect(worker.preprocess(huge)).rejects.toThrow('too many pixels');
    const engine = new TesseractOcrEngine();
    await expect(engine.recognize(huge)).rejects.toThrow('too many pixels');
    await expect(engine.recognize(Buffer.from('ffd8ffda0002', 'hex'))).rejects.toThrow('pixels');
    await engine.terminate();
  });

  it('brings a very large photo down before cleaning it', async () => {
    const size = imageSize(await worker.preprocess(whitePng(6000, 5000)));
    expect(size!.width * size!.height).toBeLessThanOrEqual(16_100_000);
    expect(size!.width / size!.height).toBeCloseTo(1.2, 2);
  });

  it('draws a page of an enormous sheet small, and an ordinary one as before', async () => {
    const drawn = async (width: number, height: number) => {
      const pdf = await PDFDocument.create();
      pdf
        .addPage([width, height])
        .drawRectangle({ x: 9, y: 9, width: 90, height: 9, color: rgb(0, 0, 0) });
      const { images } = await worker.extract(Buffer.from(await pdf.save()), {
        maxPages: 1,
        minTextChars: 30,
      });
      return imageSize(images[0])!;
    };
    expect(await drawn(595, 842)).toEqual({ width: 1190, height: 1684 });
    const big = await drawn(14_400, 14_400);
    expect(big.width * big.height).toBeLessThanOrEqual(25_100_000);
  });

  it('opens an Excel file only within the limit, whatever sizes it declares', async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Particelle').addRow(['Comune', 'Foglio']);
    const good = Buffer.from(await workbook.xlsx.writeBuffer());
    expect(await rowsOf({ fileName: 'prova.xlsx', content: good })).toEqual([['Comune', 'Foglio']]);

    const heavy = zip([{ name: 'xl/worksheets/sheet1.xml', content: Buffer.alloc(30 << 20, 32) }]);
    expect(heavy.length).toBeLessThan(100_000);
    await expect(rowsOf({ fileName: 'prova.xlsx', content: heavy })).rejects.toThrow(
      'troppo grande',
    );
    // The author writes «one byte» in the list of the archive.
    const lying = Buffer.from(heavy);
    lying.writeUInt32LE(1, lying.lastIndexOf(Buffer.from('504b0102', 'hex')) + 24);
    expect(await unpacksWithin(lying, 25 << 20)).toBe(false);
    expect(await unpacksWithin(heavy, 31 << 20)).toBe(true);
    // Something before the archive, or no archive at all.
    expect(await unpacksWithin(Buffer.concat([Buffer.from('x'), good]), 25 << 20)).toBe(false);
    expect(await unpacksWithin(Buffer.from('a;b\n1;2'), 25 << 20)).toBe(false);
  });
});

describe('what a log keeps', () => {
  it('cuts the address and the message of an error', () => {
    expect(pathOnly('/documents?search=x#y')).toBe('/documents');
    const err = Object.assign(new Error('riga uno\n    at riservato\nriga tre'), { code: 'P2002' });
    const kept = errorForLog(err);
    expect(kept).toMatchObject({ type: 'Error', code: 'P2002' });
    expect(kept.stack).toContain('security.v5.test');
    expect(JSON.stringify(kept)).not.toContain('riservato');
    expect(errorForLog('testo riservato')).toEqual({ type: 'Error' });
  });

  it('writes only the errors nobody foresaw', () => {
    const error = vi.fn();
    mapErrorToHttp(new Error('x'), { error });
    expect(error).toHaveBeenCalledTimes(1);
    mapErrorToHttp(Object.assign(new Error('x'), { code: 'FST_ERR_X', statusCode: 413 }), {
      error,
    });
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('has every route pass its log to the answer of an error', () => {
    const folder = 'src/interface/http/routes';
    const without = readdirSync(folder).filter((file) =>
      /mapErrorToHttp\(\w+\)/.test(readFileSync(path.join(folder, file), 'utf8')),
    );
    expect(without).toEqual([]);
  });
});
