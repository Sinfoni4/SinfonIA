/**
 * Fase 7C-3b-2 (AGR-07): photos on the readings (only added: at most 5, within 7 days, never on a
 * voided reading, only photos or PDFs, by who recorded it or who manages HACCP) and the dossier
 * for an audit of a plant in a period (a ZIP with the PDF, the documents the person may see, the
 * manifest with SHA-256; recorded among the exports and recognised by «Verifica un file»; a
 * delegate needs EXPORT).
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
import { verifyFoodFile } from '../src/core/food-safety/food-safety-export.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { ReadingView } from '../src/core/food-safety/food-readings.service.js';
import type { FoodExportRow } from '../src/core/food-safety/food-safety-export.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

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

describe.runIf(Boolean(DATABASE_URL))('reading photos and audit dossier (Fase 7C-3b-2)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  const storage = new LocalStorageService(mkdtempSync(path.join(tmpdir(), 'food-7c3b2-')));
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', caa: '' };
  const people = { farm: '', member: '', caa: '' };
  const ids = { est: '', cold: '', reading: '', old: '', voided: '', lot: '' };
  const docs = { photo: '', note: '', reserved: '', ddt: '', extra: [] as string[] };
  const contents = { photo: Buffer.alloc(0), ddt: Buffer.alloc(0) };

  type Res = {
    status: number;
    raw: Buffer;
    headers: Record<string, unknown>;
    body: { data?: unknown; error?: { code: string; message: string } };
  };
  const call = (
    method: 'GET' | 'POST',
    url: string,
    orgId: string,
    userId: string,
    body?: unknown,
    role: 'ADMIN' | 'MEMBER' = 'ADMIN',
  ): Promise<Res> =>
    app
      .inject({
        method,
        url,
        headers: authHeaders(orgId, userId, role),
        ...(body === undefined ? {} : { payload: body as object }),
      })
      .then((res) => {
        let parsed: Res['body'] = {};
        try {
          parsed = res.json();
        } catch {
          parsed = {};
        }
        return { status: res.statusCode, raw: res.rawPayload, headers: res.headers, body: parsed };
      });
  const data = <T>(r: Res) => r.body.data as T;
  const farm = (method: 'GET' | 'POST', url: string, body?: unknown) =>
    call(method, url, org.farm, people.farm, body);
  const member = (method: 'GET' | 'POST', url: string, body?: unknown) =>
    call(method, url, org.farm, people.member, body, 'MEMBER');
  const delegation = async (operations: string[]) => {
    const g = await prisma.accessGrant.create({
      data: {
        grantorOrgId: org.farm,
        granteeType: 'ORGANIZATION',
        granteeOrgId: org.caa,
        scope: { types: ['food_safety'] },
        operations: operations as never,
        validUntil: new Date(Date.now() + 30 * DAY),
      },
    });
    await prisma.accessGrantBeneficiary.create({
      data: { grantId: g.id, userId: people.caa, status: 'ACTIVE' },
    });
    return g.id;
  };
  const readings = async () =>
    data<ReadingView[]>(
      await farm(
        'GET',
        `/food-safety/readings?establishmentId=${ids.est}&from=${iso(Date.now() - 20 * DAY)}`,
      ),
    );

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (
      await tenants.createTenant({ name: `Caseificio dossier ${run}`, module: 'agri' })
    ).id;
    await prisma.tenant.update({
      where: { id: org.farm },
      data: { enabledFeatures: ['food_safety'] },
    });
    org.caa = (await tenants.createTenant({ name: `CAA dossier ${run}`, module: 'generic' })).id;
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER' = 'ADMIN') =>
      (await users.createUser(orgId, { email: `${name}-${run}@food7c3b2.local`, role })).id;
    people.farm = await user(org.farm, 'farm');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.caa = await user(org.caa, 'caa');

    const document = async (
      title: string,
      file: { name: string; mime: string; content: Buffer } | null,
      extra: { visibility?: 'ADMINS'; imageMeta?: object } = {},
    ) => {
      const d = await prisma.companyDocument.create({
        data: {
          orgId: org.farm,
          title,
          category: 'other',
          source: 'dashboard',
          ...(extra.visibility ? { visibility: extra.visibility } : {}),
        },
      });
      if (file) {
        const saved = await storage.save(org.farm, file.name, file.content);
        await prisma.companyDocumentVersion.create({
          data: {
            orgId: org.farm,
            documentId: d.id,
            version: 1,
            fileName: file.name,
            mimeType: file.mime,
            fileSize: file.content.length,
            storagePath: saved.storagePath,
            contentHash: createHash('sha256').update(file.content).digest('hex'),
            ...(extra.imageMeta ? { imageMeta: extra.imageMeta } : {}),
          },
        });
      }
      return d.id;
    };
    contents.photo = Buffer.from(`foto della cella ${run} (dato di prova)`);
    docs.photo = await document(
      'Foto cella frigo (dato di prova)',
      { name: 'cella.jpg', mime: 'image/jpeg', content: contents.photo },
      {
        imageMeta: {
          hasExif: true,
          takenAt: '2026-12-01T08:15:00',
          takenOffset: '+01:00',
          gps: { latitude: 45.6, longitude: 13.8 },
          make: null,
          model: null,
          software: null,
        },
      },
    );
    docs.note = await document('Nota di testo (dato di prova)', {
      name: 'nota.txt',
      mime: 'text/plain',
      content: Buffer.from('nota'),
    });
    docs.reserved = await document(
      'Foto riservata (dato di prova)',
      { name: 'riservata.png', mime: 'image/png', content: Buffer.from(`riservata ${run}`) },
      { visibility: 'ADMINS' },
    );
    contents.ddt = Buffer.from(`%PDF-1.4\n% DDT latte ${run} (dato di prova)\n%%EOF\n`);
    docs.ddt = await document('DDT latte (dato di prova)', {
      name: 'ddt.pdf',
      mime: 'application/pdf',
      content: contents.ddt,
    });
    for (let i = 0; i < 4; i++) {
      docs.extra.push(
        await document(`Foto ${i} (dato di prova)`, {
          name: `foto-${i}.jpg`,
          mime: 'image/jpeg',
          content: Buffer.from(`foto ${i} ${run}`),
        }),
      );
    }

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3043',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-food-7c3b2',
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

    ids.est = data<{ id: string }>(
      await farm('POST', '/food-safety/establishments', {
        name: 'Caseificio (dato di prova)',
        activities: ['PROCESSING'],
      }),
    ).id;
    const cold = await farm('POST', '/food-safety/points', {
      establishmentId: ids.est,
      code: 'T1',
      name: 'Cella frigo (dato di prova)',
      kind: 'TEMPERATURE',
      maxValue: '4',
      unit: '°C',
      frequency: 'DAILY',
    });
    expect(cold.status, JSON.stringify(cold.body)).toBe(201);
    ids.cold = data<{ id: string }>(cold).id;
    const reading = async (value: string, measuredAt?: Date) => {
      const r = await farm('POST', '/food-safety/readings', {
        pointId: ids.cold,
        value,
        ...(measuredAt ? { measuredAt: measuredAt.toISOString() } : {}),
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return data<{ id: string }>(r).id;
    };
    ids.reading = await reading('3');
    ids.voided = await reading('2');
    await farm('POST', `/food-safety/readings/${ids.voided}/void`, {
      reason: 'Errore di battitura (dato di prova)',
    });
    // A reading of 10 days ago, written straight in the table: too old for photos.
    const recent = await prisma.foodReading.findUniqueOrThrow({ where: { id: ids.reading } });
    ids.old = (
      await prisma.foodReading.create({
        data: {
          orgId: org.farm,
          establishmentId: ids.est,
          pointId: ids.cold,
          pointVersion: recent.pointVersion,
          measuredAt: new Date(Date.now() - 10 * DAY),
          value: '3',
          maxValue: '4',
          unit: '°C',
          conform: true,
          recordedBy: people.farm,
        },
      })
    ).id;

    const lot = await farm('POST', '/food-safety/lots', {
      establishmentId: ids.est,
      code: `CACIO-${run}`,
      product: 'Caciotta (dato di prova)',
      producedOn: iso(Date.now() - 3 * DAY),
      quantity: '50',
      unit: 'KG',
    });
    expect(lot.status, JSON.stringify(lot.body)).toBe(201);
    ids.lot = data<{ id: string }>(lot).id;
    const input = await farm('POST', `/food-safety/lots/${ids.lot}/inputs`, {
      kind: 'SUPPLIER',
      supplierName: 'Stalla (dato di prova)',
      supplierLot: `LATTE-${run}`,
      receivedOn: iso(Date.now() - 4 * DAY),
      quantity: '500',
      unit: 'L',
      documentId: docs.ddt,
    });
    expect(input.status, JSON.stringify(input.body)).toBe(201);
  });

  afterAll(async () => {
    await app?.close();
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  it('adds photos to a reading and shows them with the shooting date, never the position', async () => {
    const added = await farm('POST', `/food-safety/readings/${ids.reading}/photos`, {
      documentIds: [docs.photo, docs.reserved],
      notes: 'Display della cella (dato di prova)',
    });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect(data<{ added: number }>(added).added).toBe(2);
    // The same photo again is not added twice.
    const again = await farm('POST', `/food-safety/readings/${ids.reading}/photos`, {
      documentIds: [docs.photo],
    });
    expect(data<{ added: number }>(again).added).toBe(0);

    const row = (await readings()).find((r) => r.id === ids.reading)!;
    expect(row.photos).toHaveLength(2);
    const photo = row.photos.find((p) => p.document.id === docs.photo)!;
    expect(photo).toMatchObject({
      document: { title: 'Foto cella frigo (dato di prova)' },
      mimeType: 'image/jpeg',
      takenAt: '2026-12-01T08:15:00',
      notes: 'Display della cella (dato di prova)',
    });
    expect(JSON.stringify(row.photos)).not.toContain('45.6');
    const audit = await prisma.auditLog.count({
      where: { tenantId: org.farm, eventType: 'food_safety.reading.photos_added' },
    });
    expect(audit).toBe(2);
  });

  it('refuses other files, a voided or old reading, more than 5 photos and other people', async () => {
    const text = await farm('POST', `/food-safety/readings/${ids.reading}/photos`, {
      documentIds: [docs.note],
    });
    expect(text.status).toBe(400);
    const voided = await farm('POST', `/food-safety/readings/${ids.voided}/photos`, {
      documentIds: [docs.extra[0]],
    });
    expect(voided.status).toBe(409);
    const old = await farm('POST', `/food-safety/readings/${ids.old}/photos`, {
      documentIds: [docs.extra[0]],
    });
    expect(old.status).toBe(409);
    expect(old.body.error?.message).toContain('7 giorni');
    const many = await farm('POST', `/food-safety/readings/${ids.reading}/photos`, {
      documentIds: docs.extra,
    });
    expect(many.status).toBe(409);
    expect(many.body.error?.message).toContain('5 foto');
    // A member who did not record it (and does not manage HACCP) cannot add photos.
    const notTheirs = await member('POST', `/food-safety/readings/${ids.reading}/photos`, {
      documentIds: [docs.extra[0]],
    });
    expect(notTheirs.status).toBe(403);
    const unknown = await farm('POST', `/food-safety/readings/${randomUUID()}/photos`, {
      documentIds: [docs.extra[0]],
    });
    expect(unknown.status).toBe(404);
  });

  it('never changes nor removes a photo of a reading', async () => {
    const photo = await prisma.foodReadingPhoto.findFirstOrThrow({
      where: { readingId: ids.reading },
    });
    await expect(
      prisma.foodReadingPhoto.update({ where: { id: photo.id }, data: { notes: 'altro' } }),
    ).rejects.toThrow(/never changes|permission denied/);
    await expect(prisma.foodReadingPhoto.delete({ where: { id: photo.id } })).rejects.toThrow(
      /never changes|permission denied/,
    );
  });

  it('builds the audit dossier with the cited documents, recorded and verifiable', async () => {
    const from = iso(Date.now() - 30 * DAY);
    const to = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
    const r = await farm(
      'GET',
      `/food-safety/dossier?establishmentId=${ids.est}&from=${from}&to=${to}`,
    );
    expect(r.status, r.raw.toString().slice(0, 300)).toBe(200);
    expect(String(r.headers['content-type'])).toContain('application/zip');
    const files = unzip(r.raw);
    const pdfName = [...files.keys()].find(
      (n) => n.endsWith('.pdf') && !n.startsWith('documenti/'),
    );
    expect(pdfName).toBeDefined();
    expect(files.get(pdfName!)!.subarray(0, 4).toString()).toBe('%PDF');
    const manifest = JSON.parse(files.get('manifest.json')!.toString()) as {
      establishment: string;
      from: string;
      to: string;
      pdf: { sha256: string };
      documents: Array<{ title: string; path: string | null; citedIn: string[] }>;
      reservedDocuments: number;
    };
    expect(manifest).toMatchObject({ establishment: 'Caseificio (dato di prova)', from, to });
    const titles = manifest.documents.map((d) => d.title);
    expect(titles).toEqual(
      expect.arrayContaining([
        'Foto cella frigo (dato di prova)',
        'Foto riservata (dato di prova)',
        'DDT latte (dato di prova)',
      ]),
    );
    const ddt = manifest.documents.find((d) => d.title === 'DDT latte (dato di prova)')!;
    expect(files.get(ddt.path!)!.equals(contents.ddt)).toBe(true);
    expect(ddt.citedIn[0]).toContain(`CACIO-${run}`);
    expect(files.get('INDICE.txt')!.toString()).toContain('conformità non verificata');

    // Both files are recorded among the exports and recognised by their SHA-256.
    const list = data<FoodExportRow[]>(await farm('GET', '/food-safety/exports'));
    expect(list.map((x) => x.kind)).toEqual(expect.arrayContaining(['dossier', 'package']));
    const actor = {
      orgId: org.farm,
      userId: people.farm,
      documents: 'all' as const,
      seesAll: true,
    };
    expect((await verifyFoodFile(prisma, actor, r.raw)).match).not.toBeNull();
    expect((await verifyFoodFile(prisma, actor, files.get(pdfName!)!)).match).not.toBeNull();
    expect(createHash('sha256').update(files.get(pdfName!)!).digest('hex')).toBe(
      manifest.pdf.sha256,
    );

    // At most 366 days, never in the future; who does not see the whole HACCP gets 403.
    const long = await farm(
      'GET',
      `/food-safety/dossier?establishmentId=${ids.est}&from=${iso(Date.now() - 400 * DAY)}&to=${to}`,
    );
    expect(long.status).toBe(400);
    const plain = await member('GET', `/food-safety/dossier?establishmentId=${ids.est}`);
    expect(plain.status).toBe(403);
  });

  it('gives the dossier to a delegate only with EXPORT, without the reserved files', async () => {
    const readOnly = await delegation(['READ']);
    const refused = await call(
      'GET',
      `/grants/${readOnly}/food-safety/dossier?establishmentId=${ids.est}`,
      org.caa,
      people.caa,
    );
    expect(refused.status).toBe(403);
    const exporting = await delegation(['READ', 'EXPORT']);
    const r = await call(
      'GET',
      `/grants/${exporting}/food-safety/dossier?establishmentId=${ids.est}`,
      org.caa,
      people.caa,
    );
    expect(r.status, r.raw.toString().slice(0, 300)).toBe(200);
    const manifest = JSON.parse(unzip(r.raw).get('manifest.json')!.toString()) as {
      preparedBy: string;
      documents: Array<{ title: string }>;
      reservedDocuments: number;
    };
    expect(manifest.preparedBy).toContain('con la delega');
    expect(manifest.documents.map((d) => d.title)).not.toContain('Foto riservata (dato di prova)');
    expect(manifest.reservedDocuments).toBeGreaterThanOrEqual(1);
  });
});
