/**
 * Fase 7B-3 (AGR-09): what leaves SinfonIA about waste (the register of a year, the summary for
 * the MUD, the dossier with its documents, each recorded with its SHA-256) and the delegation
 * «rifiuti» for a CAA or a consultant.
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
import { todayInRome } from '../src/core/compliance/compliance.dates.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createWasteDossier, verifyWasteFile } from '../src/core/waste/waste-export.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { WasteExportRow, WasteSummary } from '../src/core/waste/waste-export.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;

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

describe.runIf(Boolean(DATABASE_URL))('exports, summary and dossier of waste (Fase 7B-3)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  // The last full year: every date of the test is in the past. The year is that of Italy, as in the
  // program: on New Year's night it changes an hour before the UTC one.
  const Y = Number(todayInRome().slice(0, 4)) - 1;
  const storage = new LocalStorageService(mkdtempSync(path.join(tmpdir(), 'waste-7b3-')));
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', caa: '', plain: '' };
  const people = { farm: '', member: '', caa: '', plain: '' };
  const ids = { site: '', oil: '', plant: '', transporter: '', circuit: '', form: '' };
  const docs = { analysis: '', fir: '', fourth: '', reserved: '' };
  const contents = { analysis: Buffer.alloc(0) };

  type Res = {
    status: number;
    raw: Buffer;
    headers: Record<string, unknown>;
    body: { data?: unknown; error?: { code: string; message: string } };
  };
  const call = (
    method: 'GET' | 'POST' | 'PUT',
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
        const json = res.headers['content-type']?.toString().includes('json');
        return {
          status: res.statusCode,
          raw: res.rawPayload,
          headers: res.headers,
          body: json ? res.json() : {},
        };
      });
  const data = <T>(r: { body: { data?: unknown } }) => r.body.data as T;
  const farm = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) =>
    call(method, url, org.farm, people.farm, body);
  const created = async (url: string, body: unknown) => {
    const r = await farm('POST', url, body);
    expect(r.status, `${url}: ${JSON.stringify(r.body)}`).toBe(201);
    return data<{ id: string }>(r).id;
  };
  const delegation = async (types: string[], operations: string[]) => {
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

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    const tenant = async (name: string, module: string, features: string[]) => {
      const id = (await tenants.createTenant({ name: `${name} ${run}`, module })).id;
      await prisma.tenant.update({ where: { id }, data: { enabledFeatures: features } });
      return id;
    };
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER' = 'ADMIN') =>
      (await users.createUser(orgId, { email: `${name}-${run}@waste7b3.local`, role })).id;
    org.farm = await tenant('Azienda fascicolo rifiuti', 'agri', ['waste_records']);
    org.plain = await tenant('Azienda senza rifiuti', 'generic', []);
    org.caa = await tenant('CAA rifiuti', 'generic', []);
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    people.farm = await user(org.farm, 'farm');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.caa = await user(org.caa, 'caa');
    people.plain = await user(org.plain, 'plain');

    const document = async (
      title: string,
      file?: Buffer,
      extra: { visibility?: 'ADMINS' } = {},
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
    contents.analysis = Buffer.from(`%PDF-1.4\n% analisi ${run} (dato di prova)\n%%EOF\n`);
    docs.analysis = await document('Scheda di sicurezza (dato di prova)', contents.analysis);
    docs.fir = await document(
      'FIR copia (dato di prova)',
      Buffer.from(`%PDF-1.4\n% FIR ${run}\n%%EOF\n`),
    );
    docs.fourth = await document(
      'Quarta copia (dato di prova)',
      Buffer.from(`%PDF-1.4\n% quarta ${run}\n%%EOF\n`),
    );
    docs.reserved = await document('Ricevuta riservata (dato di prova)', undefined, {
      visibility: 'ADMINS',
    });

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3038',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-waste-7b3',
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

    ids.site = await created('/waste/sites', {
      name: 'Centro aziendale (dato di prova)',
      storageCriterion: 'TIME',
    });
    ids.oil = await created('/waste/types', {
      siteId: ids.site,
      description: 'Olio esausto (dato di prova)',
      proposedEer: '13 02 05*',
      physicalState: 'LIQUID',
      analysisDocumentId: docs.analysis,
    });
    expect(
      (
        await farm('POST', `/waste/types/${ids.oil}/confirm`, {
          eerCode: '13 02 05*',
          note: 'Scheda di sicurezza (dato di prova)',
        })
      ).status,
    ).toBe(200);
    ids.plant = await created('/waste/partners', {
      kind: 'PLANT',
      name: 'Impianto di prova',
      authorizationNumber: 'AUT-1',
      authorizationExpiresOn: `${Y + 3}-12-31`,
      operations: ['R13'],
      acceptedEer: ['13 02 05*'],
    });
    ids.transporter = await created('/waste/partners', {
      kind: 'TRANSPORTER',
      name: 'Trasporti di prova',
      alboNumber: 'TS-1',
      alboCategories: ['5'],
      alboExpiresOn: `${Y + 3}-12-31`,
    });
    ids.circuit = await created('/waste/partners', { kind: 'CIRCUIT', name: 'Circuito di prova' });

    const load = (operationOn: string, quantity: number) =>
      created('/waste/register', {
        siteId: ids.site,
        typeId: ids.oil,
        movement: 'LOAD',
        operationOn,
        quantity,
        unit: 'L',
      });
    await load(`${Y - 1}-11-10`, 40);
    await load(`${Y}-03-01`, 100);
    ids.form = await created('/waste/forms', {
      siteId: ids.site,
      typeId: ids.oil,
      number: `FIR-${run}`,
      transportOn: `${Y}-04-01`,
      quantity: 120,
      unit: 'L',
      destinationOp: 'R13',
      transporterId: ids.transporter,
      plantId: ids.plant,
      documentId: docs.fir,
    });
    expect(
      (
        await farm('POST', `/waste/forms/${ids.form}/return`, {
          returnedOn: `${Y}-05-01`,
          acceptedQuantity: '118',
          documentId: docs.fourth,
        })
      ).status,
    ).toBe(200);
    await created('/waste/deliveries', {
      siteId: ids.site,
      typeId: ids.oil,
      partnerId: ids.circuit,
      deliveredOn: `${Y}-06-01`,
      quantity: 5,
      unit: 'L',
      receiptNumber: 'R-1',
      documentId: docs.reserved,
    });
  });

  afterAll(async () => {
    await app?.close();
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  it('sums the year by EER code for the MUD, with the storage at start and end', async () => {
    const r = await farm('GET', `/waste/summary?year=${Y}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const s = data<WasteSummary>(r);
    expect(s.lines).toHaveLength(1);
    expect(s.lines[0]).toMatchObject({
      eerCode: '13 02 05*',
      hazardous: true,
      unit: 'L',
      stockAtStart: '40',
      produced: '100',
      withForms: '120',
      withDeliveries: '5',
      otherUnloads: '0',
      stockAtEnd: '15',
    });
    // The accepted quantity of the fourth copy, not the one written on the FIR.
    expect(s.lines[0].destinations).toEqual(
      expect.arrayContaining([
        { name: 'Impianto di prova', operation: 'R13', quantity: '118', via: 'FIR' },
        { name: 'Circuito di prova', operation: null, quantity: '5', via: 'CONFERIMENTO' },
      ]),
    );
    expect(s.notes.join(' ')).toMatch(/non presenta il MUD/);
    expect(s.notes.join(' ')).toMatch(/litri/);
    expect((await farm('GET', `/waste/summary?year=${Y + 2}`)).status).toBe(400);
    const plain = await call('GET', `/waste/summary?year=${Y}`, org.plain, people.plain);
    expect(plain.status).toBe(403);
  });

  it('exports the register of a year as CSV, with its SHA-256 recorded', async () => {
    const r = await farm('GET', `/waste/register/export?year=${Y}&format=csv`);
    expect(r.status).toBe(200);
    expect(String(r.headers['content-type'])).toMatch(/text\/csv/);
    const csv = r.raw.toString('utf8');
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toMatch(/"Motivo dell’annullamento"/);
    expect(csv).toMatch(new RegExp(`"FIR-${run}"`));
    // Only the lines of the year: the load of the year before is in the storage at the start.
    expect(csv.trim().split('\r\n')).toHaveLength(1 + 3);
    const sha = createHash('sha256').update(r.raw).digest('hex');
    expect(r.headers['x-sha256']).toBe(sha);
    const pdf = await farm('GET', `/waste/summary/export?year=${Y}&format=pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.raw.subarray(0, 5).toString()).toBe('%PDF-');

    const list = data<WasteExportRow[]>(await farm('GET', '/waste/exports'));
    expect(list.map((x) => x.kind)).toEqual(expect.arrayContaining(['register', 'summary']));
    expect(list.find((x) => x.sha256 === sha)).toMatchObject({ year: Y, kind: 'register' });
    const actor = { orgId: org.farm, userId: people.farm, documents: 'all' as const };
    expect((await verifyWasteFile(prisma, actor, r.raw)).match).not.toBeNull();
    expect((await verifyWasteFile(prisma, actor, Buffer.from('altro'))).match).toBeNull();
    const audit = await prisma.auditLog.count({
      where: { tenantId: org.farm, eventType: 'WASTE_REGISTER_EXPORTED' },
    });
    expect(audit).toBe(1);
  });

  it('builds the dossier with the documents the person may see, checked by their hash', async () => {
    const r = await farm('GET', `/waste/dossier?year=${Y}`);
    expect(r.status, r.raw.toString().slice(0, 300)).toBe(200);
    const files = unzip(r.raw);
    const names = [...files.keys()];
    expect(names.some((n) => n.endsWith('.pdf') && !n.startsWith('documenti/'))).toBe(true);
    const manifest = JSON.parse(files.get('manifest.json')!.toString()) as {
      year: number;
      documents: Array<{ title: string; path: string | null; sha256: string | null }>;
      reservedDocuments: number;
    };
    expect(manifest.year).toBe(Y);
    expect(manifest.documents.map((d) => d.title)).toEqual([
      'Scheda di sicurezza (dato di prova)',
      'FIR copia (dato di prova)',
      'Quarta copia (dato di prova)',
      'Ricevuta riservata (dato di prova)',
    ]);
    const analysis = manifest.documents[0];
    expect(files.get(analysis.path!)!.equals(contents.analysis)).toBe(true);

    // A member reaches only the documents of the company, not the reserved ones.
    const member = await createWasteDossier(
      prisma,
      storage,
      {
        orgId: org.farm,
        userId: people.member,
        documents: 'organization',
      },
      Y,
    );
    const memberManifest = JSON.parse(unzip(member.content).get('manifest.json')!.toString()) as {
      reservedDocuments: number;
    };
    expect(memberManifest.reservedDocuments).toBe(1);

    // A file changed after it was recorded never leaves.
    const version = await prisma.companyDocumentVersion.findFirstOrThrow({
      where: { documentId: docs.fir },
    });
    const other = await storage.save(org.farm, 'altro.pdf', Buffer.from('%PDF-1.4 altro'));
    await prisma.companyDocumentVersion.update({
      where: { id: version.id },
      data: { storagePath: other.storagePath },
    });
    const changed = await farm('GET', `/waste/dossier?year=${Y}`);
    expect(changed.status).toBe(409);
    expect(changed.body.error?.code).toBe('WASTE_DOSSIER_FILE_CHANGED');
    await prisma.companyDocumentVersion.update({
      where: { id: version.id },
      data: { storagePath: version.storagePath },
    });
  });

  it('lets a CAA read with READ, write with UPDATE and export only with EXPORT', async () => {
    const elsewhere = await delegation(['calls'], ['READ']);
    const none = await call('GET', `/grants/${elsewhere}/waste`, org.caa, people.caa);
    expect(none.status).toBe(403);
    expect(none.body.error?.code).toBe('WASTE_NOT_DELEGATED');

    const reading = await delegation(['waste'], ['READ']);
    const base = `/grants/${reading}/waste`;
    const register = await call('GET', `${base}/register?year=${Y}`, org.caa, people.caa);
    expect(register.status).toBe(200);
    expect(data<unknown[]>(register).length).toBe(3);
    const load = {
      siteId: ids.site,
      typeId: ids.oil,
      movement: 'LOAD',
      operationOn: `${Y}-12-01`,
      quantity: 1,
      unit: 'L',
    };
    expect((await call('POST', `${base}/register`, org.caa, people.caa, load)).status).toBe(403);
    expect(
      (await call('GET', `${base}/register/export?year=${Y}&format=csv`, org.caa, people.caa))
        .status,
    ).toBe(403);
    // Without the archive in the delegation, the analysis cannot be chosen.
    const types = await call('GET', `${base}/types`, org.caa, people.caa);
    expect(types.status).toBe(200);

    const full = await delegation(['waste'], ['READ', 'UPDATE', 'EXPORT']);
    const fbase = `/grants/${full}/waste`;
    const written = await call('POST', `${fbase}/register`, org.caa, people.caa, load);
    expect(written.status, JSON.stringify(written.body)).toBe(201);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId: org.farm, eventType: 'WASTE_REGISTER_ENTRY_ADDED', userId: people.caa },
    });
    expect(audit.payload).toMatchObject({ actorOrgId: org.caa });
    const dossier = await call('GET', `${fbase}/dossier?year=${Y}`, org.caa, people.caa);
    expect(dossier.status).toBe(200);
    // Without «documenti» in the delegation, no file of the archive leaves.
    const manifest = JSON.parse(unzip(dossier.raw).get('manifest.json')!.toString()) as {
      documents: unknown[];
      preparedBy: string;
    };
    expect(manifest.documents).toHaveLength(0);
    expect(manifest.preparedBy).toMatch(/delega/);
    const list = data<WasteExportRow[]>(await call('GET', `${fbase}/exports`, org.caa, people.caa));
    // A delegate sees the files, not the people of the company.
    expect(list.every((x) => x.by === null || x.by === 'con una delega')).toBe(true);
    const used = await prisma.auditLog.count({
      where: { tenantId: org.farm, eventType: 'WASTE_DOSSIER_EXPORTED', userId: people.caa },
    });
    expect(used).toBe(1);
  });

  it('issues a delegation with «rifiuti» only to a company that has the section', async () => {
    const ok = await call('POST', '/grants', org.farm, people.farm, {
      grantee: { orgId: org.caa },
      operations: ['READ'],
      validUntil: new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10),
      waste: true,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const issued = data<Array<{ id: string; waste: boolean }>>(
      await call('GET', '/grants/issued', org.farm, people.farm),
    );
    expect(issued.find((g) => g.id === data<{ id: string }>(ok).id)?.waste).toBe(true);
    const refused = await call('POST', '/grants', org.plain, people.plain, {
      grantee: { orgId: org.caa },
      operations: ['READ'],
      validUntil: new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10),
      waste: true,
    });
    expect(refused.status).toBe(400);
    expect(refused.body.error?.message).toMatch(/Rifiuti e RENTRI/);
  });
});
