/**
 * Fase 7D-3b (AGR-04): the dossier of a cellar (a ZIP with the PDF and the documents cited in the
 * operations of the period the person may see, recorded and verifiable), the rules on the cellar in
 * the console (no campaign, a deadline of every year) and their deadlines in «Scadenze», «da
 * verificare» unless the rule is confirmed and applies, once per rule and year.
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
import { createRule, DOMAIN_SCOPES } from '../src/core/pac/pac-rules.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { syncWineObligations } from '../src/core/winery/winery-deadlines.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { WineExportRow } from '../src/core/winery/winery-export.service.js';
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

type Manifest = {
  winery: string;
  pdf: { path: string; sha256: string };
  documents: Array<{
    title: string;
    path: string | null;
    citedIn: string[];
    sha256: string | null;
  }>;
  reservedDocuments: number;
};

describe.runIf(Boolean(DATABASE_URL))('cellar dossier and rules (Fase 7D-3b)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  const storage = new LocalStorageService(mkdtempSync(path.join(tmpdir(), 'winery-7d3b-')));
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', caa: '', other: '' };
  const people = { farm: '', caa: '', author: '' };
  const ids = { winery: '', a: '', wine: '', ddt: '', reserved: '' };
  const ddtContent = Buffer.from(`%PDF-1.4\n% DDT vino ${run} (dato di prova)\n%%EOF\n`);

  type Res = {
    status: number;
    headers: Record<string, unknown>;
    raw: Buffer;
    body: { data?: unknown; error?: { code: string; message: string } };
  };
  const call = (
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    orgId: string,
    userId: string,
    body?: unknown,
  ): Promise<Res> =>
    app
      .inject({
        method,
        url,
        headers: authHeaders(orgId, userId, 'ADMIN'),
        ...(body === undefined ? {} : { payload: body as object }),
      })
      .then((res) => {
        const json = String(res.headers['content-type'] ?? '').includes('json');
        return {
          status: res.statusCode,
          headers: res.headers,
          raw: res.rawPayload,
          body: json ? res.json() : {},
        };
      });
  const data = <T>(r: Res) => r.body.data as T;
  const farm = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) =>
    call(method, url, org.farm, people.farm, body);
  const base = () => `/winery/wineries/${ids.winery}`;
  const op = async (body: object) => {
    const res = await farm('POST', `${base()}/operations`, { acceptWarnings: true, ...body });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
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
    const user = async (orgId: string, name: string) =>
      (await users.createUser(orgId, { email: `${name}-${run}@winery7d3b.local`, role: 'ADMIN' }))
        .id;
    org.farm = await tenant('Azienda vitivinicola fascicolo (dato di prova)', 'agri', ['winery']);
    org.caa = await tenant('CAA fascicolo cantina', 'generic', []);
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    org.other = await tenant('Piattaforma regole (dato di prova)', 'generic', []);
    people.farm = await user(org.farm, 'farm');
    people.caa = await user(org.caa, 'caa');
    people.author = await user(org.other, 'author');

    const document = async (
      title: string,
      file: { name: string; content: Buffer },
      visibility?: 'ADMINS',
    ) => {
      const d = await prisma.companyDocument.create({
        data: {
          orgId: org.farm,
          title,
          category: 'other',
          source: 'dashboard',
          ...(visibility ? { visibility } : {}),
        },
      });
      const saved = await storage.save(org.farm, file.name, file.content);
      await prisma.companyDocumentVersion.create({
        data: {
          orgId: org.farm,
          documentId: d.id,
          version: 1,
          fileName: file.name,
          mimeType: 'application/pdf',
          fileSize: file.content.length,
          storagePath: saved.storagePath,
          contentHash: createHash('sha256').update(file.content).digest('hex'),
        },
      });
      return d.id;
    };
    ids.ddt = await document('DDT vino sfuso (dato di prova)', {
      name: 'ddt.pdf',
      content: ddtContent,
    });
    ids.reserved = await document(
      'Contratto riservato (dato di prova)',
      { name: 'contratto.pdf', content: Buffer.from(`riservato ${run}`) },
      'ADMINS',
    );

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3048',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-winery-7d3b',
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

    ids.winery = data<{ id: string }>(
      await farm('POST', '/winery/wineries', {
        name: 'Cantina fascicolo (dato di prova)',
        registerStartOn: '2026-08-01',
        icqrfCode: 'GO/123',
      }),
    ).id;
    ids.a = data<{ id: string }>(
      await farm('POST', `${base()}/vessels`, { code: 'A', kind: 'TANK', capacityLiters: '1000' }),
    ).id;
    ids.wine = data<{ id: string }>(
      await farm('POST', '/winery/products', {
        name: 'Collio Bianco (dato di prova)',
        category: 'WINE_PDO',
        denomination: 'Collio',
        vintage: 2026,
      }),
    ).id;
    const purchase = {
      kind: 'PURCHASE_IN',
      vesselId: ids.a,
      productId: ids.wine,
      counterpartyName: 'Cantina Fornitrice (dato di prova)',
      documentType: 'DDT',
    };
    await op({
      ...purchase,
      occurredOn: '2026-09-10',
      liters: '500',
      documentNumber: 'F-1',
      documentId: ids.ddt,
    });
    await op({
      ...purchase,
      occurredOn: '2026-09-12',
      liters: '100',
      documentNumber: 'F-2',
      documentId: ids.reserved,
    });
  });

  afterAll(async () => {
    await app?.close();
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  it('builds the dossier with the documents cited, recorded and verifiable', async () => {
    const r = await farm('GET', `${base()}/dossier?from=2026-08-01&to=2026-10-31`);
    expect(r.status, r.raw.toString().slice(0, 300)).toBe(200);
    expect(String(r.headers['content-type'])).toContain('application/zip');
    expect(r.headers['x-sha256']).toBe(createHash('sha256').update(r.raw).digest('hex'));
    const files = unzip(r.raw);
    const manifest = JSON.parse(files.get('manifest.json')!.toString()) as Manifest;
    expect(manifest.winery).toBe('Cantina fascicolo (dato di prova)');
    const pdf = files.get(manifest.pdf.path)!;
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(createHash('sha256').update(pdf).digest('hex')).toBe(manifest.pdf.sha256);
    const titles = manifest.documents.map((d) => d.title);
    expect(titles).toEqual([
      'DDT vino sfuso (dato di prova)',
      'Contratto riservato (dato di prova)',
    ]);
    const ddt = manifest.documents[0];
    expect(ddt.citedIn).toEqual(['operazione 1/2026']);
    expect(files.get(ddt.path!)!.equals(ddtContent)).toBe(true);
    expect(files.get('INDICE.txt')!.toString()).toMatch(/Ogni impronta SHA-256/);

    const list = data<WineExportRow[]>(await farm('GET', '/winery/exports'));
    expect(list.map((x) => x.kind).sort()).toEqual(['dossier', 'package']);
    const check = (content: Buffer) =>
      farm('POST', '/winery/exports/verify', {
        fileName: 'fascicolo.zip',
        contentBase64: content.toString('base64'),
      });
    expect(data<{ match: unknown }>(await check(r.raw)).match).not.toBeNull();
    expect(data<{ match: unknown }>(await check(pdf)).match).not.toBeNull();
    expect((await farm('GET', `${base()}/dossier?from=2023-08-01&to=2024-08-01`)).status).toBe(400);
  });

  it('gives the dossier to a delegate only with EXPORT, the documents only with the archive', async () => {
    const readOnly = await delegation(['winery', 'documents'], ['READ']);
    const url = (g: string) => `/grants/${g}/winery/wineries/${ids.winery}/dossier?from=2026-08-01`;
    expect((await call('GET', url(readOnly), org.caa, people.caa)).status).toBe(403);

    const noArchive = await delegation(['winery'], ['READ', 'EXPORT']);
    const bare = await call('GET', url(noArchive), org.caa, people.caa);
    expect(bare.status).toBe(200);
    const bareManifest = JSON.parse(unzip(bare.raw).get('manifest.json')!.toString()) as Manifest;
    expect(bareManifest.documents).toEqual([]);
    expect(bareManifest.reservedDocuments).toBe(2);

    const withArchive = await delegation(['winery', 'documents'], ['READ', 'EXPORT']);
    const full = await call('GET', url(withArchive), org.caa, people.caa);
    expect(full.status).toBe(200);
    const manifest = JSON.parse(unzip(full.raw).get('manifest.json')!.toString()) as Manifest;
    expect(manifest.documents.map((d) => d.title)).toEqual(['DDT vino sfuso (dato di prova)']);
    expect(manifest.reservedDocuments).toBe(1);
  });

  it('keeps the rules on the cellar without campaign, with a deadline of every year', async () => {
    expect(DOMAIN_SCOPES.WINE).toEqual([
      'WINE_REGISTER',
      'WINE_HARVEST',
      'WINE_PRODUCTION',
      'WINE_STOCK',
      'WINE_OTHER',
    ]);
    expect(DOMAIN_SCOPES.PAC.some((s) => s.startsWith('WINE_'))).toBe(false);
    const author = { userId: people.author };
    const input = { code: `V-DL-${run}`, title: 'Dichiarazione di vendemmia (dato di prova)' };
    await expect(
      createRule(
        prisma,
        author,
        { ...input, deadline: { label: 'X', day: 15, month: 11, yearShift: 1 } },
        'WINE',
      ),
    ).rejects.toThrow(/vitivinicola vale ogni anno/);
    await expect(createRule(prisma, author, { ...input, fromYear: 2026 }, 'WINE')).rejects.toThrow(
      /Le regole vitivinicole non hanno anni di campagna/,
    );
    await expect(
      createRule(prisma, author, { ...input, scope: 'ECOSCHEME' }, 'WINE'),
    ).rejects.toThrow();
  });

  it('gives the published rules on the cellar a deadline in «Scadenze», once per year', async () => {
    const ROLLBACK = new Error('rollback');
    // Published inside a transaction never committed: the other tests never see the rules.
    await prisma
      .$transaction(async (tx) => {
        const publish = async (
          code: string,
          extra: {
            certainty: 'CONFIRMED' | 'TO_VERIFY';
            conditions?: object;
            territory?: string[];
          },
        ) => {
          const rule = await tx.pacRule.create({
            data: { code: `${code}-${run}`, domain: 'WINE', createdBy: people.author },
          });
          await tx.pacRuleVersion.create({
            data: {
              ruleId: rule.id,
              version: 1,
              title: `${code} (dato di prova)`,
              scope: 'WINE_HARVEST',
              state: 'PUBLISHED',
              deadlineLabel: `Scadenza ${code}`,
              deadlineDay: 15,
              deadlineMonth: 1,
              createdBy: people.author,
              certainty: extra.certainty,
              ...(extra.conditions ? { conditions: extra.conditions } : {}),
              ...(extra.territory ? { territory: extra.territory } : {}),
            },
          });
          return rule.id;
        };
        // Applies: the company has DOP products. Confirmed: a confirmed deadline.
        const pdo = await publish('V-DOP', {
          certainty: 'CONFIRMED',
          conditions: { fact: 'wine.pdoPgi', op: 'is', value: true },
        });
        // Does not apply: nothing bottled.
        await publish('V-IMB', {
          certainty: 'CONFIRMED',
          conditions: { fact: 'wine.bottles', op: 'is', value: true },
        });
        // Cannot be evaluated: the region is not in the company profile.
        const region = await publish('V-REG', { certainty: 'CONFIRMED', territory: ['FVG'] });

        const now = new Date('2026-12-12T10:00:00Z');
        expect(await syncWineObligations(tx, org.farm, now)).toBe(2);
        expect(await syncWineObligations(tx, org.farm, now)).toBe(0);
        const deadlines = await tx.complianceDeadline.findMany({
          where: { tenantId: org.farm, category: 'VITIVINICOLO' },
          include: { wineObligation: true },
        });
        const of = (ruleId: string) => deadlines.find((d) => d.wineObligation?.ruleId === ruleId)!;
        expect(of(pdo).dueDate.toISOString().slice(0, 10)).toBe('2027-01-15');
        expect(of(pdo).certainty).toBe('CONFIRMED');
        expect(of(pdo).title).toBe(`Scadenza V-DOP (V-DOP-${run})`);
        expect(of(region).certainty).toBe('TO_VERIFY');
        expect(of(region).wineObligation?.unsure).toBe(true);
        expect(of(region).notes).toMatch(/Non è certo che si applichi/);
        expect(deadlines).toHaveLength(2);

        // A company without the cellar function, or without a started register, gets nothing.
        expect(await syncWineObligations(tx, org.other, now)).toBe(0);
        throw ROLLBACK;
      })
      .catch((e: unknown) => {
        if (e !== ROLLBACK) throw e;
      });
    expect(await prisma.pacRule.findUnique({ where: { code: `V-DOP-${run}` } })).toBeNull();
  });

  it('shows the open deadlines of the cellar in the overview and links them in «Scadenze»', async () => {
    const overview = data<{ deadlines: unknown[] }>(await farm('GET', '/winery'));
    expect(overview.deadlines).toEqual([]);
    const ROLLBACK = new Error('rollback');
    await prisma
      .$transaction(async (tx) => {
        const rule = await tx.pacRule.create({
          data: { code: `V-REG2-${run}`, domain: 'WINE', createdBy: people.author },
        });
        await tx.pacRuleVersion.create({
          data: {
            ruleId: rule.id,
            version: 1,
            title: 'Registro (dato di prova)',
            scope: 'WINE_REGISTER',
            state: 'PUBLISHED',
            deadlineLabel: 'Chiusura del registro',
            deadlineDay: 31,
            deadlineMonth: 7,
            createdBy: people.author,
          },
        });
        expect(await syncWineObligations(tx, org.farm, new Date('2026-12-12T10:00:00Z'))).toBe(1);
        const dl = await tx.complianceDeadline.findFirstOrThrow({
          where: { tenantId: org.farm, category: 'VITIVINICOLO' },
        });
        expect(dl.dueDate.toISOString().slice(0, 10)).toBe('2027-07-31');
        expect(dl.certainty).toBe('TO_VERIFY');
        throw ROLLBACK;
      })
      .catch((e: unknown) => {
        if (e !== ROLLBACK) throw e;
      });
  });
});
