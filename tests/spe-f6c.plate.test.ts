/**
 * SPE F6c: the plate of a machine from one or more photos. A character in doubt in the serial
 * number is a question, never a guess. All the data here are invented (dato di prova).
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createCanvas } from '@napi-rs/canvas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { PERCEPTION_JOB_QUEUED } from '../src/ai/perception/jobs/events.js';
import { processJob } from '../src/ai/perception/jobs/job-processor.js';
import { createJob, getDraft } from '../src/ai/perception/jobs/jobs.service.js';
import {
  findSchema,
  MACHINE_PLATE_SCHEMA_ID,
  type DocumentText,
} from '../src/ai/perception/schemas/index.js';
import { serialOptions } from '../src/ai/perception/schemas/machine-plate.js';
import { photoCode } from '../src/ai/perception/vision/codes.js';
import { PhotoWorker } from '../src/ai/perception/vision/photo-reader.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

const { schema, extract, options } = findSchema(MACHINE_PLATE_SCHEMA_ID)!;

const photo = (text: string, more: Partial<DocumentText> = {}): DocumentText => ({
  mediaId: 'foto-1',
  readBy: 'tesseract',
  pages: [text],
  ...more,
});
const read = (...docs: Array<DocumentText | string>) =>
  extract(
    docs.map((d) => (typeof d === 'string' ? photo(d) : d)),
    schema,
    { suppliers: [], capturedAt: new Date('2026-06-01T10:00:00Z') },
  )[0];
const values = (d: ReturnType<typeof read>) =>
  Object.fromEntries(Object.entries(d.data).map(([k, v]) => [k, v.value]));
const codes = (d: ReturnType<typeof read>) => d.checks.map((c) => `${c.code}:${c.ref}`);
const code = (text: string, symbology: string, format = 'Code128') =>
  photoCode({ format, text, symbology, box: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 } });
const serial = (text: string) => values(read(text)).serialNumber;

const PLATE = [
  'MECCANICA DI PROVA S.r.l. - Via Inventata 1, Udine',
  'Modello: TX 200 Plus',
  'Matricola n. AB 23456',
  'Anno di costruzione: 2019',
  'Massa kg 1250   Pressione max 20 bar',
].join('\n');

describe('the plate of a machine (SPE F6c)', () => {
  it('reads manufacturer, model, serial number and year, each with its line', () => {
    const d = read(PLATE);
    expect(values(d)).toEqual({
      manufacturer: 'MECCANICA DI PROVA S.r.l.',
      model: 'TX 200 Plus',
      serialNumber: 'AB 23456',
      year: '2019',
    });
    expect(d.data.serialNumber).toMatchObject({
      source: 'ocr_rule',
      evidence: [{ mediaId: 'foto-1', page: 1, line: 3, text: 'Matricola n. AB 23456' }],
    });
    expect(codes(d)).toEqual(['READ_BY_OCR:serialNumber']);
    expect(d.clarifications).toEqual([]);
  });

  it('reads the labels in other languages, one or two at a time', () => {
    expect(
      values(read('Hersteller: PROVA GmbH\nTyp: K 45\nSerien-Nr.: 778899\nBaujahr 2008')),
    ).toEqual({ manufacturer: 'PROVA GmbH', model: 'K 45', serialNumber: '778899', year: '2008' });
    expect(
      values(
        read(
          'Costruttore / Manufacturer: Prova Macchine\nModello/Model: Z9   Anno/Year: 03/2015\nN. di serie - Serial No. 445566',
        ),
      ),
    ).toEqual({
      manufacturer: 'Prova Macchine',
      model: 'Z9',
      serialNumber: '445566',
      year: '2015',
    });
  });

  it('reads a value under its label, and a table', () => {
    const table = '| Modello | Matricola | Anno |\n|---|---|---|\n| TX 200 | 774455 | 2019 |';
    for (const text of [table, 'Modello   Matricola   Anno\nTX 200   774455   2019']) {
      expect(values(read(text))).toMatchObject({
        model: 'TX 200',
        serialNumber: '774455',
        year: '2019',
      });
    }
    expect(serial('Matricola\n774455')).toBe('774455');
  });

  it('leaves empty what it cannot tell whose it is', () => {
    // Labels one under the other, then the values.
    expect(serial('Modello\nMatricola\nTX200\n774455')).toBeNull();
    // More values than labels.
    expect(serial('Modello Matricola\nTX 200 Plus 774455')).toBeNull();
    expect(serial('Matricola: vedi telaio')).toBeNull();
    const d = read('Irroratrice portata');
    expect(values(d)).toEqual({ manufacturer: null, model: null, serialNumber: null, year: null });
    expect(codes(d)).toContain('FIELD_MISSING:serialNumber');
    expect(codes(d)).toContain('FIELD_MISSING:manufacturer');
    expect(codes(d)).not.toContain('FIELD_MISSING:year');
  });

  it('does not take the numbers of the engine, of an approval or of the inspection body', () => {
    const d = read(
      [
        'Matricola motore 998877',
        'Engine serial no. 998878',
        'Matricola INAIL 2019/2/00345/UD',
        'Omologazione n. 554433',
        'Modello motore: M4',
        'Targa ZZ999ZZ',
        'Matricola 223344',
      ].join('\n'),
    );
    expect(values(d)).toMatchObject({ serialNumber: '223344', model: null });
    expect(d.conflicts).toEqual([]);
  });

  it('takes the manufacturer, never who imports or sells the machine', () => {
    expect(values(read('Importato da VENDITE DI PROVA S.r.l.')).manufacturer).toBeNull();
    const two = read('ALFA DI PROVA S.p.A.\nBETA DI PROVA S.r.l.\nMatricola 223344');
    expect(two.data.manufacturer).toMatchObject({
      value: null,
      resolution: { status: 'ambiguous' },
    });
    expect(two.clarifications).toMatchObject([
      { field: 'manufacturer', options: ['ALFA DI PROVA S.p.A.', 'BETA DI PROVA S.r.l.'] },
    ]);
  });

  it('takes «Tipo» as the model only when it looks like one', () => {
    expect(values(read('Tipo: Irroratrice')).model).toBeNull();
    expect(values(read('Tipo: TX 200')).model).toBe('TX 200');
    expect(values(read('Tipo: A1\nModello: B2')).model).toBe('B2');
  });

  it('refuses a year that cannot be', () => {
    const year = (text: string) => values(read(text)).year;
    expect(year('Anno 2035')).toBeNull();
    expect(year('Anno 1890')).toBeNull();
    expect(year('Anno 2O19')).toBeNull();
    expect(year('Anno 20195')).toBeNull();
    expect(year('Anno 1987')).toBe('1987');
  });
});

describe('a character in doubt in the serial number (SPE F6c)', () => {
  it('is a 0 or a 1 next to a letter, an O or an I next to a digit', () => {
    expect(serialOptions('1001234')).toEqual(['1001234']);
    expect(serialOptions('MOTORI-55')).toEqual(['MOTORI-55']);
    expect(serialOptions('AB0234')).toEqual(['AB0234', 'ABO234']);
    expect(serialOptions('1234I')).toEqual(['1234I', '12341']);
    // Tesseract read so a drawn «SN0O1234»: the right one is among the options.
    expect(serialOptions('SN001234')).toContain('SN0O1234');
    expect(serialOptions('TX-IO')).toContain('TX-10');
    expect(serialOptions('A0B0C0D0E0').length).toBeLessThanOrEqual(5);
  });

  it('is a question, with what was read first and no value chosen', () => {
    const d = read('Matricola AB0234');
    expect(d.data.serialNumber).toMatchObject({
      value: null,
      resolution: { status: 'ambiguous', candidates: ['AB0234', 'ABO234'] },
      evidence: [{ line: 1 }],
    });
    expect(d.clarifications).toMatchObject([
      { field: 'serialNumber', options: ['AB0234', 'ABO234'] },
    ]);
    // It was read: it is not missing.
    expect(codes(d)).not.toContain('FIELD_MISSING:serialNumber');
  });

  it('asks about two groups of digits, and reads a small «l» as doubtful', () => {
    expect(read('Matricola 12345 678').clarifications).toMatchObject([
      { options: ['12345 678', '12345'] },
    ]);
    expect(read('Matricola 45l67').clarifications).toMatchObject([{ options: ['45I67', '45167'] }]);
  });

  it('knows that a 17-character frame number has no O and no I', () => {
    const d = read('N. telaio ZZZTX2OO0K1I34567');
    expect(d.data.serialNumber.value).toBe('ZZZTX2000K1134567');
    expect(d.clarifications).toEqual([]);
  });

  it('has no doubt in a text that is not a photo', () => {
    expect(values(read(photo('Matricola AB0234', { readBy: 'text' }))).serialNumber).toBe('AB0234');
  });

  it('is settled by a code of the plate that says the same number', () => {
    const d = read(photo('Matricola AB0234', { codes: [code('ABO234', ']C0')] }));
    expect(d.data.serialNumber).toMatchObject({ value: 'ABO234', source: 'barcode' });
    expect(d.data.serialNumber.evidence).toHaveLength(2);
    expect(d.clarifications).toEqual([]);
  });

  it('ignores a code that does not say what it is, and trusts a GS1 serial number', () => {
    const other = photo('Matricola 223344', { codes: [code('PZ-99', ']C0')] });
    expect(values(read(other)).serialNumber).toBe('223344');
    const url = photo('x', { codes: [code('https://example.test/223344', ']Q1', 'QRCode')] });
    expect(values(read(url)).serialNumber).toBeNull();
    const gs1 = photo('x', { codes: [code('21AB0234', ']d2', 'DataMatrix')] });
    expect(read(gs1).data.serialNumber).toMatchObject({ value: 'AB0234', source: 'barcode' });
    const both = photo('Matricola 223344', { codes: [code('21998877', ']d2', 'DataMatrix')] });
    expect(read(both).conflicts).toMatchObject([{ field: 'serialNumber' }]);
  });
});

describe('more photos of the same plate (SPE F6c)', () => {
  const second = (text: string) => photo(text, { mediaId: 'foto-2' });

  it('confirms the same value and joins what each one shows', () => {
    const d = read('Modello TX200\nMatricola 223344', second('MATRICOLA 223344\nAnno 2019'));
    expect(values(d)).toMatchObject({ model: 'TX200', serialNumber: '223344', year: '2019' });
    expect(d.data.serialNumber.evidence.map((e) => e.mediaId)).toEqual(['foto-1', 'foto-2']);
    expect(d.conflicts).toEqual([]);
  });

  it('asks when they say different things', () => {
    const d = read('Matricola 223344\nAnno 2019', second('Matricola 223844\nAnno 2018'));
    expect(d.data.serialNumber.value).toBeNull();
    expect(d.data.year.value).toBeNull();
    expect(d.conflicts?.map((c) => c.field)).toEqual(['serialNumber', 'year']);
    expect(d.clarifications?.[0].options).toEqual(['223344', '223844']);
    // An O on one photo and a 0 on the other: the same doubt.
    const twin = read('Matricola 22O44', second('Matricola 22044'));
    expect(twin.clarifications).toMatchObject([{ options: ['22O44', '22044'] }]);
  });
});

describe('what the model copies from a plate (SPE F6c)', () => {
  const copied = (field: string, text: string, confidence = 0.9) =>
    photo('PROVAGRI\nTX200\nMatricola 223344', {
      copied: { from: 'label', values: [{ field, text, confidence }] },
    });

  it('is used only where no rule found anything, and never for the serial number', () => {
    expect(options.label?.fields.map((f) => f.key)).toEqual(['manufacturer', 'model']);
    expect(read(copied('manufacturer', 'PROVAGRI')).data.manufacturer).toMatchObject({
      value: 'PROVAGRI',
      source: 'llm_copy',
      evidence: [{ line: 1 }],
    });
    expect(read(copied('manufacturer', 'PROVAGRI', 0.5)).data.manufacturer.value).toBeNull();
    expect(read(copied('serialNumber', 'TX200')).data.serialNumber.value).toBe('223344');
    const ruled = copied('model', 'PROVAGRI');
    ruled.pages[0] += '\nModello: TX200';
    expect(values(read(ruled)).model).toBe('TX200');
  });
});

describe.runIf(Boolean(DATABASE_URL))('the plate of a machine through a job (SPE F6c)', () => {
  const run = randomUUID().slice(0, 8);
  const worker = new PhotoWorker();
  let prisma: PrismaClient;
  let dir: string;
  let storage: LocalStorageService;
  let actor: { orgId: string; userId: string; readAll: true };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    dir = mkdtempSync(path.join(tmpdir(), 'sinfonia-spe-f6c-'));
    storage = new LocalStorageService(dir);
    const org = await new TenantRepository(prisma).createTenant({
      name: `Targhette ${run} (dato di prova)`,
    });
    const user = await new UserRepository(prisma).createUser(org.id, {
      email: `targhette-${run}@spe.local`,
      role: 'ADMIN',
    });
    actor = { orgId: org.id, userId: user.id, readAll: true };
  });
  afterAll(async () => {
    await worker.terminate();
    await prisma.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  });

  it('joins two photos in one draft, which waits for the doubtful serial number', async () => {
    // Shapes and no text: a server without fonts draws every word the same.
    const image = (bars: number) => {
      const canvas = createCanvas(1200, 900);
      const g = canvas.getContext('2d');
      g.fillStyle = '#ddd';
      g.fillRect(0, 0, 1200, 900);
      g.fillStyle = '#111';
      for (let i = 0; i < bars; i++) g.fillRect(80, 150 + i * 120, 700, 50);
      return canvas.toBuffer('image/png');
    };
    const { job } = await createJob(
      prisma,
      actor,
      {
        channel: 'API',
        schemaId: MACHINE_PLATE_SCHEMA_ID,
        files: [3, 5].map((n) => ({ fileName: `${n}.png`, content: image(n) })),
      },
      { maxFiles: 3, maxPages: 5, maxFileBytes: 20_000_000 },
      { storage, countPdfPages: () => Promise.resolve(1), photos: worker, mode: 'LOCAL_ONLY' },
    );
    const message = await prisma.outboxMessage.findFirstOrThrow({
      where: { eventType: PERCEPTION_JOB_QUEUED, payload: { path: ['jobId'], equals: job.id } },
    });
    const texts = ['PROVA GmbH\nTyp K 45', 'Serien-Nr. AB0234\nBaujahr 2008'];
    const complete = vi.fn();
    await processJob(
      prisma,
      { tenantId: actor.orgId, payload: message.payload, attempts: 1 },
      {
        storage,
        maxAttempts: 1,
        copy: { llm: { complete } },
        readers: {
          pdf: { extract: () => Promise.reject(new Error()), terminate: () => Promise.resolve() },
          mistral: null,
          tesseract: {
            extract: () =>
              Promise.resolve({ text: texts.shift()!, source: 'ocr_image' as const, pages: 1 }),
          },
          photos: worker,
        },
      },
    );
    const { drafts } = await prisma.perceptionJob.findUniqueOrThrow({
      where: { id: job.id },
      include: { drafts: true },
    });
    expect(drafts).toHaveLength(1);
    expect(drafts[0].status).toBe('NEEDS_CLARIFICATION');
    const draft = await getDraft(prisma, actor, drafts[0].id);
    expect(draft.data).toMatchObject({
      manufacturer: { value: 'PROVA GmbH' },
      model: { value: 'K 45' },
      serialNumber: { value: null, resolution: { status: 'ambiguous' } },
      year: { value: '2008' },
    });
    // Nothing leaves the server in local_only.
    expect(complete).not.toHaveBeenCalled();
  });
});
